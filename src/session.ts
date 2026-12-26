import { seedBucketPriors } from "./bucketing/seeder.js";
import { cloneConfig, mergeConfig, resolveConfig, validateConfig } from "./config.js";
import { SeparationConvergenceEstimator } from "./convergence/separation.js";
import type { ConvergenceEstimator } from "./convergence/types.js";
import { ValidationError } from "./errors.js";
import { ActiveMatchmaker } from "./matchmaking/active.js";
import type { EngineState, Matchmaker } from "./matchmaking/types.js";
import { canonicalPair, compareIds, pairKey } from "./pairs.js";
import type { RatingModel } from "./rating/index.js";
import { createRatingModel } from "./rating/index.js";
import { assignTiers } from "./tiering/assign-tiers.js";
import type {
  ComparisonEvent,
  ConvergenceStatus,
  DeepPartial,
  ItemId,
  RankedItem,
  RankingConfig,
  Rating,
  SessionSnapshot,
  TierGroup,
  TieringOptions,
} from "./types.js";

export interface RankingSessionOptions {
  seed?: number;
  config?: DeepPartial<RankingConfig>;
  items?: ItemId[];
  buckets?: Record<ItemId, string | null>;
  excluded?: ItemId[];
  history?: ComparisonEvent[];
  skippedPairs?: [ItemId, ItemId][];
  /** Optional custom matchmaker (runtime only; not serialized). */
  matchmaker?: Matchmaker;
  /** Optional custom convergence estimator (runtime only; not serialized). */
  convergenceEstimator?: ConvergenceEstimator;
  /** Optional custom rating model (runtime only; not serialized). */
  ratingModel?: RatingModel;
}

const SNAPSHOT_KEYS = [
  "version",
  "seed",
  "config",
  "items",
  "buckets",
  "excluded",
  "history",
  "skippedPairs",
] as const;

const EVENT_KEYS = ["id", "a", "b", "choice", "timestamp"] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertSeed(seed: unknown, path: string): number {
  if (typeof seed !== "number" || !Number.isFinite(seed) || !Number.isInteger(seed)) {
    throw new ValidationError(`${path} must be a finite integer`);
  }
  return seed;
}

function copyEvent(event: ComparisonEvent): ComparisonEvent {
  const copy: ComparisonEvent = { id: event.id, a: event.a, b: event.b, choice: event.choice };
  if (event.timestamp !== undefined) {
    copy.timestamp = event.timestamp;
  }
  return copy;
}

function validateEvent(
  raw: unknown,
  choices: RankingConfig["choices"],
  knownItems: ReadonlySet<ItemId>,
  seenIds: Set<string>,
): ComparisonEvent {
  if (!isPlainObject(raw)) {
    throw new ValidationError("history entries must be plain objects");
  }
  for (const key of Object.keys(raw)) {
    if (!(EVENT_KEYS as readonly string[]).includes(key)) {
      throw new ValidationError(`history entry contains unknown key "${key}"`);
    }
  }
  if (typeof raw.id !== "string" || raw.id.length === 0) {
    throw new ValidationError("history event id must be a non-empty string");
  }
  if (seenIds.has(raw.id)) {
    throw new ValidationError(`Duplicate history event id "${raw.id}"`);
  }
  seenIds.add(raw.id);
  if (typeof raw.a !== "string" || !knownItems.has(raw.a)) {
    throw new ValidationError(
      `history event "${raw.id}" references unknown item "${String(raw.a)}"`,
    );
  }
  if (typeof raw.b !== "string" || !knownItems.has(raw.b)) {
    throw new ValidationError(
      `history event "${raw.id}" references unknown item "${String(raw.b)}"`,
    );
  }
  if (raw.a === raw.b) {
    throw new ValidationError(`history event "${raw.id}" compares item "${raw.a}" with itself`);
  }
  if (typeof raw.choice !== "string" || !Object.hasOwn(choices, raw.choice)) {
    throw new ValidationError(
      `history event "${raw.id}" uses unknown choice "${String(raw.choice)}"`,
    );
  }
  const event: ComparisonEvent = { id: raw.id, a: raw.a, b: raw.b, choice: raw.choice };
  if (raw.timestamp !== undefined) {
    if (typeof raw.timestamp !== "number" || !Number.isFinite(raw.timestamp)) {
      throw new ValidationError(`history event "${raw.id}" has an invalid timestamp`);
    }
    event.timestamp = raw.timestamp;
  }
  return event;
}

function validateSkippedPairs(
  rawPairs: unknown,
  knownItems: ReadonlySet<ItemId>,
): [ItemId, ItemId][] {
  if (!Array.isArray(rawPairs)) {
    throw new ValidationError("skippedPairs must be an array");
  }
  const seen = new Set<string>();
  const result: [ItemId, ItemId][] = [];
  for (const [index, raw] of rawPairs.entries()) {
    if (!Array.isArray(raw) || raw.length !== 2) {
      throw new ValidationError(`skippedPairs[${index}] must be a pair of item ids`);
    }
    const [first, second] = raw as [unknown, unknown];
    if (typeof first !== "string" || !knownItems.has(first)) {
      throw new ValidationError(
        `skippedPairs[${index}] references unknown item "${String(first)}"`,
      );
    }
    if (typeof second !== "string" || !knownItems.has(second)) {
      throw new ValidationError(
        `skippedPairs[${index}] references unknown item "${String(second)}"`,
      );
    }
    if (first === second) {
      throw new ValidationError(`skippedPairs[${index}] cannot skip an item against itself`);
    }
    const key = pairKey(first, second);
    if (seen.has(key)) {
      throw new ValidationError(`skippedPairs[${index}] duplicates an existing skipped pair`);
    }
    seen.add(key);
    result.push([first, second]);
  }
  return result;
}

/**
 * Stateful, deterministic facade over the pure ranking engine.
 *
 * Ratings are always derived by replaying bucket priors plus comparison
 * history, so undo, reconfigure, and snapshot restoration need no caches.
 */
export class RankingSession {
  private _seed: number;
  private _config: RankingConfig;
  private _items: ItemId[];
  private _buckets: Record<ItemId, string | null>;
  private _excluded: Set<ItemId>;
  private _history: ComparisonEvent[];
  private _skippedPairs: [ItemId, ItemId][];
  private readonly _matchmaker: Matchmaker;
  private readonly _convergence: ConvergenceEstimator;
  private readonly _ratingModel: RatingModel | undefined;

  constructor(options: RankingSessionOptions = {}) {
    this._seed = assertSeed(options.seed ?? 1, "seed");
    this._config = resolveConfig(options.config);
    const bucketOrder = new Set(this._config.bucketing.bucketOrder);

    const rawItems: unknown = options.items ?? [];
    if (!Array.isArray(rawItems)) {
      throw new ValidationError("items must be an array");
    }
    const items: ItemId[] = [];
    const itemSet = new Set<ItemId>();
    for (const [index, item] of rawItems.entries()) {
      if (typeof item !== "string") {
        throw new ValidationError(`items[${index}] must be a string`);
      }
      if (itemSet.has(item)) {
        throw new ValidationError(`Duplicate item id "${item}"`);
      }
      itemSet.add(item);
      items.push(item);
    }
    this._items = items;

    const buckets = Object.create(null) as Record<ItemId, string | null>;
    for (const item of items) {
      buckets[item] = null;
    }
    if (options.buckets !== undefined) {
      if (!isPlainObject(options.buckets)) {
        throw new ValidationError("buckets must be a plain object");
      }
      for (const [item, bucket] of Object.entries(options.buckets)) {
        if (!itemSet.has(item)) {
          throw new ValidationError(`Bucket assignment references unknown item "${item}"`);
        }
        if (bucket !== null && (typeof bucket !== "string" || !bucketOrder.has(bucket))) {
          throw new ValidationError(`Unknown bucket "${String(bucket)}" for item "${item}"`);
        }
        buckets[item] = bucket;
      }
    }
    this._buckets = buckets;

    const excluded = new Set<ItemId>();
    if (options.excluded !== undefined) {
      if (!Array.isArray(options.excluded)) {
        throw new ValidationError("excluded must be an array");
      }
      for (const item of options.excluded) {
        if (typeof item !== "string" || !itemSet.has(item)) {
          throw new ValidationError(`Excluded list references unknown item "${String(item)}"`);
        }
        if (excluded.has(item)) {
          throw new ValidationError(`Excluded list duplicates item "${item}"`);
        }
        excluded.add(item);
      }
    }
    this._excluded = excluded;

    const seenEventIds = new Set<string>();
    const history: ComparisonEvent[] = [];
    if (options.history !== undefined) {
      if (!Array.isArray(options.history)) {
        throw new ValidationError("history must be an array");
      }
      for (const raw of options.history) {
        history.push(validateEvent(raw, this._config.choices, itemSet, seenEventIds));
      }
    }
    this._history = history;

    this._skippedPairs = validateSkippedPairs(options.skippedPairs ?? [], itemSet);

    if (
      options.matchmaker !== undefined &&
      typeof options.matchmaker.selectNextPair !== "function"
    ) {
      throw new ValidationError("matchmaker must implement selectNextPair(state)");
    }
    if (
      options.convergenceEstimator !== undefined &&
      typeof options.convergenceEstimator.estimate !== "function"
    ) {
      throw new ValidationError("convergenceEstimator must implement estimate(state)");
    }
    if (
      options.ratingModel !== undefined &&
      (typeof options.ratingModel.initialRating !== "function" ||
        typeof options.ratingModel.update !== "function" ||
        typeof options.ratingModel.winProbability !== "function")
    ) {
      throw new ValidationError(
        "ratingModel must implement initialRating, update, and winProbability",
      );
    }
    this._matchmaker = options.matchmaker ?? new ActiveMatchmaker();
    this._convergence = options.convergenceEstimator ?? new SeparationConvergenceEstimator();
    this._ratingModel = options.ratingModel;
  }

  /** Derived pure-engine state for custom matchmakers or estimators. */
  getState(): EngineState {
    const model = this._ratingModel ?? createRatingModel(this._config.rating);
    const priors = seedBucketPriors(this._items, this._buckets, this._config);
    const initialRatings = Object.create(null) as Record<ItemId, Rating>;
    for (const item of this._items) {
      const prior = priors[item];
      if (prior !== undefined) {
        initialRatings[item] = model.initialRating(prior.mu, prior.sigma);
      }
    }
    let ratings = Object.create(null) as Record<ItemId, Rating>;
    for (const item of this._items) {
      const rating = initialRatings[item];
      if (rating !== undefined) {
        ratings[item] = { ...rating };
      }
    }

    for (const event of this._history) {
      const ratingA = ratings[event.a];
      const ratingB = ratings[event.b];
      const choice = this._config.choices[event.choice];
      if (ratingA === undefined || ratingB === undefined) {
        throw new ValidationError(`History event "${event.id}" references an unknown item`);
      }
      if (choice === undefined) {
        throw new ValidationError(
          `History event "${event.id}" uses unknown choice "${event.choice}"`,
        );
      }
      const [nextA, nextB] = model.update(ratingA, ratingB, choice.scoreA, choice.weight);
      ratings[event.a] = nextA;
      ratings[event.b] = nextB;
    }

    if (this._config.rating.mode === "batch-refined" && model.recomputeAll !== undefined) {
      const replayHistory = this._history.map(copyEvent);
      const initialCopy = Object.create(null) as Record<ItemId, Rating>;
      for (const [id, rating] of Object.entries(initialRatings)) {
        initialCopy[id] = { ...rating };
      }
      ratings = model.recomputeAll(
        ratings,
        {
          initialRatings: initialCopy,
          events: replayHistory,
          choices: this._config.choices,
        },
        this._config.rating.batchIterations,
      );
    }

    const bucketCopy = Object.fromEntries(
      this._items.map((item) => [item, this._buckets[item] ?? null]),
    ) as Record<ItemId, string | null>;

    return {
      seed: this._seed,
      config: cloneConfig(this._config),
      items: [...this._items],
      buckets: bucketCopy,
      excluded: [...this._excluded],
      ratings,
      history: this._history.map(copyEvent),
      skippedPairs: this._skippedPairs.map(
        ([first, second]) => [first, second] as [ItemId, ItemId],
      ),
      ratingModel: model,
    };
  }

  assignBucket(id: ItemId, bucket: string | null): void {
    this.assertKnownItem(id);
    this.assertBucket(bucket, id);
    this._buckets[id] = bucket;
  }

  setBuckets(assignments: Record<ItemId, string | null>): void {
    if (!isPlainObject(assignments)) {
      throw new ValidationError("assignments must be a plain object");
    }
    const entries = Object.entries(assignments);
    for (const [item, bucket] of entries) {
      this.assertKnownItem(item);
      this.assertBucket(bucket, item);
    }
    const next = Object.create(null) as Record<ItemId, string | null>;
    for (const item of this._items) {
      next[item] = null;
    }
    for (const [item, bucket] of entries) {
      next[item] = bucket;
    }
    this._buckets = next;
  }

  excludeItem(id: ItemId): void {
    this.assertKnownItem(id);
    this._excluded.add(id);
  }

  includeItem(id: ItemId): void {
    this.assertKnownItem(id);
    this._excluded.delete(id);
  }

  addItem(id: ItemId, bucket: string | null = null): void {
    if (typeof id !== "string") {
      throw new ValidationError("Item id must be a string");
    }
    if (this._items.includes(id)) {
      throw new ValidationError(`Duplicate item id "${id}"`);
    }
    this.assertBucket(bucket, id);
    this._items = [...this._items, id];
    this._buckets[id] = bucket;
  }

  removeItem(id: ItemId): void {
    this.assertKnownItem(id);
    this._items = this._items.filter((item) => item !== id);
    delete this._buckets[id];
    this._excluded.delete(id);
    this._history = this._history.filter((event) => event.a !== id && event.b !== id);
    this._skippedPairs = this._skippedPairs.filter(
      ([first, second]) => first !== id && second !== id,
    );
  }

  nextPair(): { a: ItemId; b: ItemId } | null {
    const selected = this._matchmaker.selectNextPair(this.getState());
    if (selected === null) {
      return null;
    }
    return { a: selected.a, b: selected.b };
  }

  recordComparison(a: ItemId, b: ItemId, choice: string): void {
    this.assertKnownItem(a);
    this.assertKnownItem(b);
    if (a === b) {
      throw new ValidationError(`Cannot compare item "${a}" with itself`);
    }
    if (typeof choice !== "string" || !Object.hasOwn(this._config.choices, choice)) {
      throw new ValidationError(`Unknown choice "${String(choice)}"`);
    }

    const existingIds = new Set(this._history.map((event) => event.id));
    let sequence = this._history.length + 1;
    while (existingIds.has(`cmp-${sequence}`)) {
      sequence += 1;
    }
    const entry: ComparisonEvent = {
      id: `cmp-${sequence}`,
      a,
      b,
      choice,
    };
    this._history = [...this._history, entry];

    const key = pairKey(a, b);
    if (this._skippedPairs.some(([first, second]) => pairKey(first, second) === key)) {
      this._skippedPairs = this._skippedPairs.filter(
        ([first, second]) => pairKey(first, second) !== key,
      );
    }
  }

  skipPair(a: ItemId, b: ItemId): void {
    this.assertKnownItem(a);
    this.assertKnownItem(b);
    if (a === b) {
      throw new ValidationError(`Cannot skip item "${a}" against itself`);
    }
    const key = pairKey(a, b);
    if (!this._skippedPairs.some(([first, second]) => pairKey(first, second) === key)) {
      this._skippedPairs = [...this._skippedPairs, canonicalPair(a, b)];
    }
  }

  unskipPair(a: ItemId, b: ItemId): void {
    this.assertKnownItem(a);
    this.assertKnownItem(b);
    if (a === b) {
      throw new ValidationError(`Cannot unskip item "${a}" against itself`);
    }
    const key = pairKey(a, b);
    if (this._skippedPairs.some(([first, second]) => pairKey(first, second) === key)) {
      this._skippedPairs = this._skippedPairs.filter(
        ([first, second]) => pairKey(first, second) !== key,
      );
    }
  }

  undo(steps = 1): boolean {
    if (typeof steps !== "number" || !Number.isInteger(steps) || steps < 1) {
      return false;
    }
    if (this._history.length === 0) {
      return false;
    }
    const removeCount = Math.min(steps, this._history.length);
    this._history = this._history.slice(0, this._history.length - removeCount);
    return true;
  }

  reconfigure(partialConfig: DeepPartial<RankingConfig>): void {
    const nextConfig = mergeConfig(this._config, partialConfig);
    const allowedBuckets = new Set(nextConfig.bucketing.bucketOrder);
    for (const item of this._items) {
      const bucket = this._buckets[item] ?? null;
      if (bucket !== null && !allowedBuckets.has(bucket)) {
        throw new ValidationError(
          `Cannot remove bucket "${bucket}" while item "${item}" is assigned to it`,
        );
      }
    }
    this._config = nextConfig;
  }

  getRanking(): RankedItem[] {
    const state = this.getState();
    const excluded = new Set(state.excluded);
    const active = state.items.filter((id) => !excluded.has(id) && state.ratings[id] !== undefined);
    const strict = state.config.bucketing.mode === "strict";
    const bucketOrder = state.config.bucketing.bucketOrder;
    const bucketIndex = new Map<string, number>();
    for (const [index, bucket] of bucketOrder.entries()) {
      bucketIndex.set(bucket, index);
    }

    active.sort((a, b) => {
      if (strict) {
        const bucketA = state.buckets[a] ?? null;
        const bucketB = state.buckets[b] ?? null;
        const rankA =
          bucketA === null ? bucketOrder.length : (bucketIndex.get(bucketA) ?? bucketOrder.length);
        const rankB =
          bucketB === null ? bucketOrder.length : (bucketIndex.get(bucketB) ?? bucketOrder.length);
        if (rankA !== rankB) {
          return rankA - rankB;
        }
      }
      const ratingA = state.ratings[a];
      const ratingB = state.ratings[b];
      const muA = ratingA?.mu ?? Number.NEGATIVE_INFINITY;
      const muB = ratingB?.mu ?? Number.NEGATIVE_INFINITY;
      if (muA !== muB) {
        return muB - muA;
      }
      return compareIds(a, b);
    });

    return active.map((id, index) => {
      const rating = state.ratings[id];
      if (rating === undefined) {
        throw new ValidationError(`Missing rating for item "${id}"`);
      }
      return {
        id,
        rank: index + 1,
        mu: rating.mu,
        sigma: rating.sigma,
        ciLow: rating.mu - 1.96 * rating.sigma,
        ciHigh: rating.mu + 1.96 * rating.sigma,
        comparisons: rating.comparisons,
        bucket: state.buckets[id] ?? null,
      };
    });
  }

  getConvergence(): ConvergenceStatus {
    return this._convergence.estimate(this.getState());
  }

  getTiers(tierLabels: string[], options?: TieringOptions): TierGroup[] {
    return assignTiers(this.getRanking(), tierLabels, options);
  }

  serialize(): SessionSnapshot {
    const buckets: Record<ItemId, string | null> = {};
    for (const item of this._items) {
      Object.defineProperty(buckets, item, {
        value: this._buckets[item] ?? null,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return {
      version: 1,
      seed: this._seed,
      config: cloneConfig(this._config),
      items: [...this._items],
      buckets,
      excluded: [...this._excluded],
      history: this._history.map(copyEvent),
      skippedPairs: this._skippedPairs.map(
        ([first, second]) => [first, second] as [ItemId, ItemId],
      ),
    };
  }

  static deserialize(snapshot: unknown): RankingSession {
    try {
      if (!isPlainObject(snapshot)) {
        throw new ValidationError("Invalid snapshot: expected a plain object");
      }
      for (const key of Object.keys(snapshot)) {
        if (!(SNAPSHOT_KEYS as readonly string[]).includes(key)) {
          throw new ValidationError(`Invalid snapshot: unknown key "${key}"`);
        }
      }
      for (const key of SNAPSHOT_KEYS) {
        if (!Object.hasOwn(snapshot, key)) {
          throw new ValidationError(`Invalid snapshot: missing key "${key}"`);
        }
      }
      if (snapshot.version !== 1) {
        throw new ValidationError(
          `Invalid snapshot: unsupported version "${String(snapshot.version)}"`,
        );
      }

      const seed = assertSeed(snapshot.seed, "snapshot.seed");
      const config = validateConfig(snapshot.config);

      if (!Array.isArray(snapshot.items)) {
        throw new ValidationError("Invalid snapshot: items must be an array");
      }
      const itemSet = new Set<ItemId>();
      for (const [index, item] of snapshot.items.entries()) {
        if (typeof item !== "string") {
          throw new ValidationError(`Invalid snapshot: items[${index}] must be a string`);
        }
        if (itemSet.has(item)) {
          throw new ValidationError(`Invalid snapshot: duplicate item id "${item}"`);
        }
        itemSet.add(item);
      }
      if (!isPlainObject(snapshot.buckets)) {
        throw new ValidationError("Invalid snapshot: buckets must be a plain object");
      }
      const bucketObject = snapshot.buckets;
      for (const key of Object.keys(bucketObject)) {
        if (!itemSet.has(key)) {
          throw new ValidationError(`Invalid snapshot: buckets references unknown item "${key}"`);
        }
      }
      for (const item of itemSet) {
        if (!Object.hasOwn(bucketObject, item)) {
          throw new ValidationError(
            `Invalid snapshot: buckets is missing assignment for item "${item}"`,
          );
        }
      }
      if (!Array.isArray(snapshot.excluded)) {
        throw new ValidationError("Invalid snapshot: excluded must be an array");
      }
      if (!Array.isArray(snapshot.history)) {
        throw new ValidationError("Invalid snapshot: history must be an array");
      }
      for (const raw of snapshot.history) {
        if (
          isPlainObject(raw) &&
          typeof raw.choice === "string" &&
          !Object.hasOwn(config.choices, raw.choice)
        ) {
          throw new ValidationError(
            `Invalid snapshot: history uses unknown choice "${raw.choice}"`,
          );
        }
      }
      if (!Array.isArray(snapshot.skippedPairs)) {
        throw new ValidationError("Invalid snapshot: skippedPairs must be an array");
      }

      const session = new RankingSession({
        seed,
        config,
        items: snapshot.items as ItemId[],
        buckets: bucketObject as Record<ItemId, string | null>,
        excluded: snapshot.excluded as ItemId[],
        history: snapshot.history as ComparisonEvent[],
        skippedPairs: snapshot.skippedPairs as [ItemId, ItemId][],
      });
      session._config = cloneConfig(config);
      return session;
    } catch (error) {
      if (error instanceof ValidationError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new ValidationError(`Invalid snapshot: ${message}`);
    }
  }

  private assertKnownItem(id: unknown): asserts id is ItemId {
    if (typeof id !== "string" || !this._items.includes(id)) {
      throw new ValidationError(`Unknown item id "${String(id)}"`);
    }
  }

  private assertBucket(bucket: unknown, item: ItemId): asserts bucket is string | null {
    if (bucket === null) {
      return;
    }
    if (typeof bucket !== "string" || !this._config.bucketing.bucketOrder.includes(bucket)) {
      throw new ValidationError(`Unknown bucket "${String(bucket)}" for item "${item}"`);
    }
  }
}
