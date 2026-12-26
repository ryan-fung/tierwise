import { describe, expect, it } from "vitest";
import type {
  ComparisonEvent,
  EngineState,
  Matchmaker,
  Rating,
  RatingModel,
  SessionSnapshot,
} from "../src/index.js";
import {
  createActiveMatchmaker,
  estimateConvergence,
  RankingSession,
  resolveConfig,
  ValidationError,
} from "../src/index.js";

function expectValidationError(action: () => unknown): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    return;
  }
  throw new Error("Expected a ValidationError");
}

function cloneSnapshot(snapshot: SessionSnapshot): Record<string, unknown> {
  return JSON.parse(JSON.stringify(snapshot)) as Record<string, unknown>;
}

describe("RankingSession basics", () => {
  it("handles empty, one-item, and two-item sessions", () => {
    const empty = new RankingSession();
    expect(empty.getRanking()).toEqual([]);
    expect(empty.nextPair()).toBeNull();
    expect(empty.getConvergence()).toMatchObject({
      isConverged: true,
      progress: 1,
      totalAdjacentPairs: 0,
    });

    const one = new RankingSession({ items: ["a"] });
    const oneRanking = one.getRanking();
    expect(oneRanking).toHaveLength(1);
    expect(oneRanking[0]).toMatchObject({ id: "a", rank: 1, mu: 25, comparisons: 0, bucket: null });
    expect(one.nextPair()).toBeNull();

    const two = new RankingSession({ items: ["a", "b"] });
    expect(two.getRanking()).toHaveLength(2);
    expect(two.nextPair()).not.toBeNull();
    expect(two.getConvergence().isConverged).toBe(false);
  });

  it("seeds bucket priors and exposes ranking fields with confidence intervals", () => {
    const session = new RankingSession({
      items: ["a", "b", "c"],
      buckets: { a: "High", b: "Low", c: null },
      config: { bucketing: { bucketOrder: ["High", "Medium", "Low"] } },
    });
    const ranking = session.getRanking();
    expect(ranking.map((row) => row.id)).toEqual(["a", "c", "b"]);
    const first = ranking[0];
    expect(first?.mu).toBeCloseTo(37.5, 12);
    expect(first?.bucket).toBe("High");
    expect(first?.sigma).toBeCloseTo((25 / 3) * 0.85, 12);
    expect(first?.ciLow).toBeCloseTo((first?.mu ?? 0) - 1.96 * (first?.sigma ?? 0), 12);
    expect(first?.ciHigh).toBeCloseTo((first?.mu ?? 0) + 1.96 * (first?.sigma ?? 0), 12);
    expect(ranking[1]?.bucket).toBeNull();
    expect(ranking[2]?.bucket).toBe("Low");
  });

  it("orders strict rankings by bucket first and soft rankings by mu", () => {
    const bucketing = {
      bucketOrder: ["High", "Medium", "Low"],
      bucketSpacing: 0.1,
      mode: "strict" as const,
    };
    const strict = new RankingSession({
      config: { bucketing },
      items: ["s", "a", "z"],
      buckets: { s: "High", a: "Low", z: "Low" },
    });
    const soft = new RankingSession({
      config: { bucketing: { ...bucketing, mode: "soft" } },
      items: ["s", "a", "z"],
      buckets: { s: "High", a: "Low", z: "Low" },
    });
    for (let i = 0; i < 3; i += 1) {
      strict.recordComparison("a", "z", "a_lot");
      soft.recordComparison("a", "z", "a_lot");
    }
    expect(strict.getRanking().map((row) => row.id)).toEqual(["s", "a", "z"]);
    expect(soft.getRanking().map((row) => row.id)).toEqual(["a", "s", "z"]);
  });

  it("rejects duplicate items on creation and runtime duplicates", () => {
    expectValidationError(() => new RankingSession({ items: ["a", "b", "a"] }));
    const session = new RankingSession({ items: ["a"] });
    expectValidationError(() => session.addItem("a"));
  });

  it("validates seed values", () => {
    expectValidationError(() => new RankingSession({ seed: 1.5 }));
    expectValidationError(() => new RankingSession({ seed: Number.NaN }));
  });
});

describe("bucket and item management", () => {
  it("assigns and replaces buckets atomically", () => {
    const config = { bucketing: { bucketOrder: ["High", "Medium", "Low"] } };
    const session = new RankingSession({
      items: ["a", "b", "c"],
      buckets: { a: "High", b: "Low" },
      config,
    });
    session.assignBucket("a", "Medium");
    session.assignBucket("b", null);
    expect(session.serialize().buckets).toEqual({ a: "Medium", b: null, c: null });

    session.setBuckets({ c: "Low" });
    expect(session.serialize().buckets).toEqual({ a: null, b: null, c: "Low" });

    expectValidationError(() => session.setBuckets({ a: "Bogus" }));
    expectValidationError(() => session.setBuckets({ unknown: "High" }));
    expectValidationError(() => session.setBuckets(null as unknown as Record<string, null>));
    expect(session.serialize().buckets).toEqual({ a: null, b: null, c: "Low" });

    expectValidationError(() => session.assignBucket("unknown", "High"));
    expectValidationError(() => session.assignBucket("a", "Bogus"));
    expectValidationError(() => session.assignBucket("a", undefined as unknown as null));
    expect(session.serialize().buckets).toEqual({ a: null, b: null, c: "Low" });
  });

  it("excludes and restores items without losing them", () => {
    const session = new RankingSession({ items: ["a", "b", "c"] });
    session.recordComparison("a", "b", "a_lot");
    session.excludeItem("a");
    expect(session.getRanking().map((row) => row.id)).not.toContain("a");
    expect(session.nextPair()).not.toBeNull();
    expect(session.nextPair()?.a).not.toBe("a");
    expect(session.nextPair()?.b).not.toBe("a");
    expect(session.serialize()).toMatchObject({ items: ["a", "b", "c"], excluded: ["a"] });

    session.includeItem("a");
    expect(session.getRanking().map((row) => row.id)).toContain("a");
    expect(session.serialize().excluded).toEqual([]);

    session.excludeItem("a");
    session.excludeItem("a");
    session.includeItem("a");
    session.includeItem("a");
    expectValidationError(() => session.excludeItem("nope"));
    expectValidationError(() => session.includeItem("nope"));
  });

  it("adds and removes items and purges removed history", () => {
    const session = new RankingSession({
      items: ["a", "b"],
      config: { bucketing: { bucketOrder: ["High", "Low"] } },
    });
    session.addItem("c", "High");
    expect(session.getRanking()[0]?.id).toBe("c");
    expect(session.serialize().buckets).toEqual({ a: null, b: null, c: "High" });
    expectValidationError(() => session.addItem("c"));
    expectValidationError(() => session.addItem("d", "Nope"));

    session.recordComparison("a", "b", "a_lot");
    session.recordComparison("b", "c", "a_lot");
    session.skipPair("a", "c");
    session.excludeItem("c");
    session.removeItem("c");
    expect(session.serialize().items).toEqual(["a", "b"]);
    expect(session.serialize().history).toHaveLength(1);
    expect(session.serialize().skippedPairs).toEqual([]);
    expect(session.serialize().excluded).toEqual([]);
    expectValidationError(() => session.removeItem("c"));

    session.addItem("c");
    expect(session.getRanking().find((row) => row.id === "c")?.comparisons).toBe(0);
  });
});

describe("comparisons, skips, and undo", () => {
  it("validates comparisons and choice names", () => {
    const session = new RankingSession({
      items: ["a", "b"],
      config: { choices: { smash: { scoreA: 1, weight: 2 } } },
    });
    expectValidationError(() => session.recordComparison("a", "a", "a_lot"));
    expectValidationError(() => session.recordComparison("x", "a", "a_lot"));
    expectValidationError(() => session.recordComparison("a", "x", "a_lot"));
    expectValidationError(() => session.recordComparison("a", "b", "nope"));
    expect(session.serialize().history).toEqual([]);

    session.recordComparison("a", "b", "smash");
    const history = session.serialize().history;
    expect(history).toEqual([{ id: "cmp-1", a: "a", b: "b", choice: "smash" }]);
    expect(history[0]?.timestamp).toBeUndefined();
    expect(session.getRanking()[0]?.id).toBe("a");
  });

  it("keeps event ids unique when loaded history used cmp-N ids", () => {
    const session = new RankingSession({
      items: ["a", "b"],
      history: [{ id: "cmp-2", a: "a", b: "b", choice: "a_lot" }],
    });
    session.recordComparison("a", "b", "b_lot");
    expect(session.serialize().history.map((event) => event.id)).toEqual(["cmp-2", "cmp-3"]);
  });

  it("skips pairs canonically, deduplicates skips, and clears skip on comparison", () => {
    const session = new RankingSession({ items: ["a", "b", "c"] });
    session.skipPair("b", "a");
    session.skipPair("a", "b");
    expect(session.serialize().skippedPairs).toEqual([["a", "b"]]);
    const pair = session.nextPair();
    expect(pair).not.toBeNull();
    expect([pair?.a, pair?.b].sort()).not.toEqual(["a", "b"]);

    session.recordComparison("a", "b", "a_lot");
    expect(session.serialize().skippedPairs).toEqual([]);
    expectValidationError(() => session.skipPair("a", "a"));
    expectValidationError(() => session.skipPair("x", "a"));
    expectValidationError(() => session.skipPair("a", "x"));
  });

  it("unskips pairs regardless of order, restores matchmaking and convergence, and validates inputs", () => {
    const two = new RankingSession({ items: ["a", "b"] });
    two.skipPair("a", "b");
    expect(two.serialize().skippedPairs).toEqual([["a", "b"]]);
    expect(two.nextPair()).toBeNull();
    expect(two.getConvergence().resolvedAdjacentPairs).toBe(1);

    two.unskipPair("b", "a");
    expect(two.serialize().skippedPairs).toEqual([]);
    expect(two.nextPair()).toEqual({ a: "a", b: "b" });
    expect(two.getConvergence().resolvedAdjacentPairs).toBe(0);

    // Idempotent when pair is not skipped.
    two.unskipPair("a", "b");
    expect(two.serialize().skippedPairs).toEqual([]);

    const three = new RankingSession({ items: ["a", "b", "c"] });
    three.skipPair("a", "b");
    three.skipPair("b", "c");
    three.unskipPair("b", "a");
    expect(three.serialize().skippedPairs).toEqual([["b", "c"]]);
    const restored = RankingSession.deserialize(
      JSON.parse(JSON.stringify(three.serialize())) as unknown,
    );
    expect(restored.serialize().skippedPairs).toEqual([["b", "c"]]);

    expectValidationError(() => three.unskipPair("a", "a"));
    expectValidationError(() => three.unskipPair("x", "a"));
    expectValidationError(() => three.unskipPair("a", "x"));
  });

  it("undoes comparison history in steps and handles empty history", () => {
    const session = new RankingSession({ items: ["a", "b", "c"] });
    expect(session.undo()).toBe(false);
    expect(session.undo(0)).toBe(false);
    expect(session.undo(-1)).toBe(false);
    expect(session.undo(1.5)).toBe(false);

    session.recordComparison("a", "b", "a_lot");
    const afterOne = JSON.stringify(session.serialize());
    session.recordComparison("b", "c", "a_slight");
    const afterTwo = JSON.stringify(session.serialize());
    session.recordComparison("c", "a", "b_lot");
    const afterThree = JSON.stringify(session.getRanking());

    expect(session.undo()).toBe(true);
    expect(JSON.stringify(session.serialize())).toBe(afterTwo);
    expect(session.undo(1)).toBe(true);
    expect(JSON.stringify(session.serialize())).toBe(afterOne);
    expect(session.undo(5)).toBe(true);
    expect(session.serialize().history).toEqual([]);
    expect(session.undo()).toBe(false);
    expect(session.undo(5)).toBe(false);
    expect(JSON.stringify(session.getRanking())).not.toBe(afterThree);
  });
});

describe("reconfigure and replay", () => {
  it("replays history under changed tuning and matches a fresh session", () => {
    const session = new RankingSession({ items: ["a", "b", "c"], seed: 77 });
    session.recordComparison("a", "b", "a_lot");
    session.recordComparison("b", "c", "a_slight");
    session.recordComparison("c", "a", "b_lot");
    const before = session.getRanking();
    const beforeSigmaA = before.find((row) => row.id === "a")?.sigma ?? Number.NaN;

    session.reconfigure({ rating: { sigmaDecay: 1.8 }, choices: { a_lot: { weight: 2.4 } } });
    const after = session.getRanking();
    expect(after.find((row) => row.id === "a")?.sigma).toBeLessThan(beforeSigmaA);
    expect(after.find((row) => row.id === "a")?.comparisons).toBe(
      before.find((row) => row.id === "a")?.comparisons,
    );
    expect(JSON.stringify(after)).not.toBe(JSON.stringify(before));

    const snapshot = session.serialize();
    const fresh = new RankingSession({
      seed: snapshot.seed,
      config: snapshot.config,
      items: snapshot.items,
      buckets: snapshot.buckets,
      history: snapshot.history,
      skippedPairs: snapshot.skippedPairs,
    });
    expect(JSON.stringify(fresh.getRanking())).toBe(JSON.stringify(session.getRanking()));

    session.reconfigure({ rating: { model: "elo" } });
    expect(session.serialize().config.rating.model).toBe("elo");
    expect(JSON.stringify(session.getRanking())).not.toBe(JSON.stringify(after));
    for (const row of session.getRanking()) {
      expect(Number.isFinite(row.mu)).toBe(true);
      expect(Number.isFinite(row.sigma)).toBe(true);
    }
  });

  it("rejects invalid reconfigure calls atomically", () => {
    const session = new RankingSession({
      items: ["a"],
      buckets: { a: "Low" },
      config: { bucketing: { bucketOrder: ["High", "Medium", "Low"] } },
    });
    const before = JSON.stringify(session.serialize());
    expectValidationError(() =>
      session.reconfigure({ bucketing: { bucketOrder: ["High", "Medium"] } }),
    );
    expectValidationError(() => session.reconfigure({ rating: { beta: -1 } }));
    expectValidationError(() => session.reconfigure({ matchmaking: { focusTopK: 0 } }));
    expectValidationError(() => session.reconfigure(null as unknown as Record<string, never>));
    expect(JSON.stringify(session.serialize())).toBe(before);

    session.reconfigure({ bucketing: { bucketOrder: ["High", "Low"] } });
    expect(session.serialize().config.bucketing.bucketOrder).toEqual(["High", "Low"]);
  });

  it("supports batch-refined replay and Elo models with untouched counters", () => {
    const events: [string, string, string][] = [
      ["a", "b", "a_lot"],
      ["b", "c", "a_slight"],
      ["c", "a", "b_lot"],
      ["a", "c", "tie"],
    ];
    const online = new RankingSession({ items: ["a", "b", "c"] });
    const batch = new RankingSession({
      items: ["a", "b", "c"],
      config: { rating: { mode: "batch-refined", batchIterations: 6 } },
    });
    const elo = new RankingSession({
      items: ["a", "b", "c"],
      config: { rating: { model: "elo" } },
    });
    for (const [a, b, choice] of events) {
      online.recordComparison(a, b, choice);
      batch.recordComparison(a, b, choice);
      elo.recordComparison(a, b, choice);
    }
    const onlineRows = online.getRanking();
    const batchRows = batch.getRanking();
    expect(batchRows.map((row) => row.comparisons)).toEqual(
      onlineRows.map((row) => row.comparisons),
    );
    expect(JSON.stringify(batchRows)).not.toBe(JSON.stringify(onlineRows));
    for (const row of [...batchRows, ...elo.getRanking()]) {
      expect(Number.isFinite(row.mu)).toBe(true);
      expect(Number.isFinite(row.sigma)).toBe(true);
      expect(row.sigma).toBeGreaterThanOrEqual(0.5);
    }
    const restored = RankingSession.deserialize(
      JSON.parse(JSON.stringify(batch.serialize())) as unknown,
    );
    expect(JSON.stringify(restored.getRanking())).toBe(JSON.stringify(batchRows));
  });
});

describe("serialization", () => {
  function buildFullSession(): RankingSession {
    const session = new RankingSession({
      seed: 1234,
      config: {
        rating: { mode: "batch-refined", batchIterations: 4 },
        bucketing: { bucketOrder: ["Love", "Like", "Meh"] },
        matchmaking: { focusTopK: 2 },
      },
      items: ["a", "b", "c", "d", "e", "f"],
      buckets: { a: "Love", b: "Like", c: "Meh", d: null, e: "Love" },
    });
    const pair1 = session.nextPair();
    if (pair1 === null) {
      throw new Error("expected pair");
    }
    session.recordComparison(pair1.a, pair1.b, "a_lot");
    const pair2 = session.nextPair();
    if (pair2 === null) {
      throw new Error("expected pair");
    }
    session.recordComparison(pair2.a, pair2.b, "tie");
    session.skipPair("a", "f");
    session.excludeItem("e");
    return session;
  }

  it("round-trips JSON snapshots with identical rankings and next pairs", () => {
    const session = buildFullSession();
    const snapshot = session.serialize();
    expect(Object.getPrototypeOf(snapshot)).toBe(Object.prototype);
    expect(snapshot).toMatchObject({
      version: 1,
      seed: 1234,
      items: ["a", "b", "c", "d", "e", "f"],
      buckets: { a: "Love", b: "Like", c: "Meh", d: null, e: "Love", f: null },
      excluded: ["e"],
    });

    const json = JSON.stringify(snapshot);
    const parsed = JSON.parse(json) as unknown;
    expect(parsed).toEqual(snapshot);
    const restored = RankingSession.deserialize(parsed);

    const rankingBefore = JSON.stringify(session.getRanking());
    const rankingAfter = JSON.stringify(restored.getRanking());
    expect(rankingAfter).toBe(rankingBefore);
    expect(restored.getConvergence()).toEqual(session.getConvergence());
    expect(restored.getTiers(["S", "A", "B"])).toEqual(session.getTiers(["S", "A", "B"]));
    expect(restored.nextPair()).toEqual(session.nextPair());
    expect(JSON.stringify(restored.serialize())).toBe(json);

    restored.includeItem("e");
    expect(restored.getRanking().some((row) => row.id === "e")).toBe(true);
  });

  it("does not mutate serialized state when predicting the next pair", () => {
    const session = buildFullSession();
    const before = JSON.stringify(session.serialize());
    session.nextPair();
    session.getConvergence();
    session.getRanking();
    expect(JSON.stringify(session.serialize())).toBe(before);
  });

  it("preserves optional timestamps and handles proto-like item ids safely", () => {
    const timestamped = new RankingSession({
      items: ["a", "b"],
      history: [{ id: "old", a: "a", b: "b", choice: "a_lot", timestamp: 42 }],
    });
    expect(timestamped.serialize().history[0]?.timestamp).toBe(42);

    const buckets = Object.fromEntries([
      ["__proto__", "High"],
      ["b", "Low"],
    ]);
    const weird = new RankingSession({
      items: ["__proto__", "b"],
      buckets,
      config: { bucketing: { bucketOrder: ["High", "Low"] } },
    });
    const restored = RankingSession.deserialize(
      JSON.parse(JSON.stringify(weird.serialize())) as unknown,
    );
    expect(Object.entries(restored.serialize().buckets)).toEqual([
      ["__proto__", "High"],
      ["b", "Low"],
    ]);
    expect(restored.getRanking().map((row) => row.id)).toEqual(["__proto__", "b"]);
  });

  it("throws ValidationError for corrupt snapshots", () => {
    const base = buildFullSession().serialize();
    const baseEvent = base.history[0];
    if (baseEvent === undefined) {
      throw new Error("expected history");
    }
    const corruptions: ((copy: Record<string, unknown>) => void)[] = [
      (copy) => {
        copy.version = 2;
      },
      (copy) => {
        delete copy.config;
      },
      (copy) => {
        copy.extra = true;
      },
      (copy) => {
        copy.seed = 1.5;
      },
      (copy) => {
        copy.config = {};
      },
      (copy) => {
        copy.items = "a,b";
      },
      (copy) => {
        copy.items = ["a", "a"];
      },
      (copy) => {
        copy.buckets = { a: "Love" };
      },
      (copy) => {
        copy.buckets = { ...(copy.buckets as object), ghost: null };
      },
      (copy) => {
        const buckets = copy.buckets as Record<string, unknown>;
        buckets.a = "Unknown";
      },
      (copy) => {
        copy.excluded = ["ghost"];
      },
      (copy) => {
        copy.excluded = ["a", "a"];
      },
      (copy) => {
        copy.history = "nope";
      },
      (copy) => {
        copy.history = [{ ...baseEvent, b: "ghost" }];
      },
      (copy) => {
        copy.history = [{ ...baseEvent, b: baseEvent.a }];
      },
      (copy) => {
        copy.history = [baseEvent, { ...baseEvent }];
      },
      (copy) => {
        copy.history = [{ ...baseEvent, choice: "unknown" }];
      },
      (copy) => {
        copy.history = [{ ...baseEvent, timestamp: "yesterday" }];
      },
      (copy) => {
        copy.history = [{ ...baseEvent, extra: true }];
      },
      (copy) => {
        copy.skippedPairs = [["a"]];
      },
      (copy) => {
        copy.skippedPairs = [["a", "a"]];
      },
      (copy) => {
        copy.skippedPairs = [["a", "ghost"]];
      },
      (copy) => {
        copy.skippedPairs = [
          ["a", "b"],
          ["b", "a"],
        ];
      },
    ];

    for (const corrupt of corruptions) {
      const copy = cloneSnapshot(base);
      corrupt(copy);
      expectValidationError(() => RankingSession.deserialize(copy));
    }
    for (const value of [null, [], "snapshot", 42, undefined]) {
      expectValidationError(() => RankingSession.deserialize(value));
    }
  });

  it("rejects configs whose custom choice is missing from snapshot history", () => {
    const base = cloneSnapshot(buildFullSession().serialize());
    const history = base.history as ComparisonEvent[];
    const event = history[0];
    if (event === undefined) {
      throw new Error("expected history");
    }
    history[0] = { ...event, choice: "smash" };
    expectValidationError(() => RankingSession.deserialize(base));
  });
});

describe("resilience and pure-core parity", () => {
  it("keeps ratings finite through repeated contradictory cycles", () => {
    const session = new RankingSession({ items: ["A", "B", "C"] });
    for (let round = 0; round < 20; round += 1) {
      session.recordComparison("A", "B", "a_lot");
      session.recordComparison("B", "C", "a_lot");
      session.recordComparison("C", "A", "a_lot");
    }
    for (const row of session.getRanking()) {
      expect(Number.isFinite(row.mu)).toBe(true);
      expect(Number.isFinite(row.sigma)).toBe(true);
      expect(row.sigma).toBeGreaterThanOrEqual(0.5);
      expect(row.comparisons).toBe(40);
    }
    const convergence = session.getConvergence();
    expect(Number.isFinite(convergence.progress)).toBe(true);
    expect(convergence.progress).toBeGreaterThanOrEqual(0);
    expect(convergence.progress).toBeLessThanOrEqual(1);
    expect(session.nextPair()).toBeNull();
  });

  it("terminates gracefully when every pair is tied", () => {
    const session = new RankingSession({ items: ["a", "b", "c", "d"] });
    let steps = 0;
    for (;;) {
      const pair = session.nextPair();
      if (pair === null) {
        break;
      }
      session.recordComparison(pair.a, pair.b, "tie");
      steps += 1;
      expect(steps).toBeLessThanOrEqual(6);
    }
    expect(steps).toBe(6);
    expect(session.nextPair()).toBeNull();
    expect(session.getConvergence().isConverged).toBe(true);
  });

  it("terminates gracefully when every pair is skipped", () => {
    const session = new RankingSession({ items: ["a", "b", "c", "d"] });
    let steps = 0;
    for (;;) {
      const pair = session.nextPair();
      if (pair === null) {
        break;
      }
      session.skipPair(pair.a, pair.b);
      steps += 1;
      expect(steps).toBeLessThanOrEqual(6);
    }
    expect(steps).toBe(6);
    expect(session.nextPair()).toBeNull();
    const convergence = session.getConvergence();
    expect(convergence.resolvedAdjacentPairs).toBe(3);
    expect(convergence.isConverged).toBe(false);
    expect(convergence.estimatedRemaining).toBeGreaterThan(0);
  });

  it("terminates for two tied or two skipped items", () => {
    const tied = new RankingSession({ items: ["a", "b"] });
    const tiePair = tied.nextPair();
    expect(tiePair).not.toBeNull();
    if (tiePair !== null) {
      tied.recordComparison(tiePair.a, tiePair.b, "tie");
    }
    expect(tied.nextPair()).toBeNull();

    const skipped = new RankingSession({ items: ["a", "b"] });
    const skipPair = skipped.nextPair();
    expect(skipPair).not.toBeNull();
    if (skipPair !== null) {
      skipped.skipPair(skipPair.a, skipPair.b);
    }
    expect(skipped.nextPair()).toBeNull();
  });

  it("exposes pure-core parity and supports custom matchmakers", () => {
    const session = new RankingSession({ items: ["a", "b", "c"] });
    session.recordComparison("a", "b", "a_lot");
    const state: EngineState = session.getState();
    expect(state.config.rating.model).toBe("bradley-terry");
    expect(state.ratings.a?.comparisons).toBe(1);

    const purePair = createActiveMatchmaker().selectNextPair(state);
    const sessionPair = session.nextPair();
    expect(purePair?.a).toBe(sessionPair?.a);
    expect(purePair?.b).toBe(sessionPair?.b);
    expect(estimateConvergence(state)).toEqual(session.getConvergence());

    const custom: Matchmaker = {
      selectNextPair: () => ({ a: "c", b: "a" }),
    };
    const customSession = new RankingSession({ items: ["a", "b", "c"], matchmaker: custom });
    expect(customSession.nextPair()).toEqual({ a: "c", b: "a" });

    const customModel: RatingModel = {
      initialRating: (mu = 25, sigma = 5): Rating => ({
        mu,
        sigma,
        comparisons: 0,
        wins: 0,
        losses: 0,
        ties: 0,
      }),
      update: (a, b, scoreA, weight): [Rating, Rating] => {
        const delta = weight * (scoreA - 0.5);
        return [
          { ...a, mu: a.mu + delta, comparisons: a.comparisons + 1 },
          { ...b, mu: b.mu - delta, comparisons: b.comparisons + 1 },
        ];
      },
      winProbability: (a, b) => 1 / (1 + Math.exp(-(a.mu - b.mu) / 5)),
    };
    const customModelSession = new RankingSession({
      items: ["a", "b"],
      ratingModel: customModel,
    });
    expect(customModelSession.getState().ratingModel).toBe(customModel);
    customModelSession.recordComparison("a", "b", "a_slight");
    expect(customModelSession.getRanking()[0]?.mu).toBeGreaterThan(25);
    expectValidationError(
      () =>
        new RankingSession({
          items: ["a"],
          ratingModel: {} as unknown as RatingModel,
        }),
    );
  });

  it("returns tiers through the session and validates labels", () => {
    const session = new RankingSession({ items: ["a", "b", "c"] });
    session.recordComparison("a", "b", "a_lot");
    session.recordComparison("b", "c", "a_lot");
    const groups = session.getTiers(["S", "A", "B"], { strategy: "quantile" });
    expect(groups.map((group) => group.items.length)).toEqual([1, 1, 1]);
    expect(groups.flatMap((group) => group.items.map((item) => item.id))).toEqual(
      session.getRanking().map((row) => row.id),
    );
    expectValidationError(() => session.getTiers([]));
    expect(resolveConfig().convergence.targetConfidence).toBe(0.8);
  });
});
