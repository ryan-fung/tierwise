import { describe, expect, it } from "vitest";
import {
  BINARY_CHOICES,
  cloneConfig,
  defaultConfig,
  mergeConfig,
  presets,
  resolveConfig,
  ValidationError,
  validateConfig,
} from "../src/index.js";

describe("configuration", () => {
  it("exposes the documented defaults", () => {
    expect(defaultConfig.rating.initialMu).toBe(25);
    expect(defaultConfig.rating.initialSigma).toBeCloseTo(25 / 3, 12);
    expect(defaultConfig.rating.beta).toBeCloseTo(25 / 6, 12);
    expect(defaultConfig.rating.minSigma).toBe(0.5);
    expect(defaultConfig.rating.model).toBe("bradley-terry");
    expect(defaultConfig.rating.mode).toBe("online");
    expect(defaultConfig.bucketing.mode).toBe("soft");
    expect(defaultConfig.bucketing.bucketOrder).toEqual(["S", "A", "B", "C", "D"]);
    expect(defaultConfig.convergence.minComparisonsPerItem).toBe(2);
    expect(defaultConfig.choices.a_lot).toEqual({ scoreA: 1, weight: 1.8 });
    expect(defaultConfig.choices.tie).toEqual({ scoreA: 0.5, weight: 0.8 });
  });

  it("deep-merges partial configuration without mutating defaults", () => {
    const resolved = resolveConfig({
      rating: { beta: 10 },
      bucketing: { bucketOrder: ["High", "Low"] },
      matchmaking: { focusTopK: 5 },
      choices: { smash: { scoreA: 1, weight: 3 } },
    });

    expect(resolved.rating.beta).toBe(10);
    expect(resolved.rating.initialMu).toBe(25);
    expect(resolved.bucketing.bucketOrder).toEqual(["High", "Low"]);
    expect(resolved.matchmaking.focusTopK).toBe(5);
    expect(resolved.matchmaking.cooldownWindow).toBe(2);
    expect(resolved.choices.smash).toEqual({ scoreA: 1, weight: 3 });
    expect(resolved.choices.a_lot).toEqual({ scoreA: 1, weight: 1.8 });
    expect(defaultConfig.rating.beta).toBeCloseTo(25 / 6, 12);

    resolved.rating.beta = 99;
    expect(defaultConfig.rating.beta).toBeCloseTo(25 / 6, 12);
  });

  it("supports disabling focusTopK with null", () => {
    const resolved = resolveConfig({ matchmaking: { focusTopK: 8 } });
    expect(resolved.matchmaking.focusTopK).toBe(8);
    const cleared = resolveConfig({ matchmaking: { focusTopK: null } });
    expect(cleared.matchmaking.focusTopK).toBeNull();
  });

  it("provides the requested frozen presets", () => {
    expect(presets.balanced.convergence.targetConfidence).toBe(0.8);
    expect(presets.balanced.bucketing.mode).toBe("soft");
    expect(presets.balanced.rating.model).toBe("bradley-terry");

    expect(presets.quickAlbum.rating.sigmaDecay).toBeGreaterThan(
      presets.balanced.rating.sigmaDecay,
    );
    expect(presets.quickAlbum.convergence.separationThreshold).toBeGreaterThan(
      presets.balanced.convergence.separationThreshold,
    );

    expect(presets.largePlaylist.matchmaking.uncertaintyWeight).toBeGreaterThan(
      presets.balanced.matchmaking.uncertaintyWeight,
    );
    expect(presets.largePlaylist.matchmaking.focusTopK).not.toBeNull();
    expect(presets.largePlaylist.convergence.minComparisonsPerItem).toBe(1);

    expect(presets.strictTierList.bucketing.mode).toBe("strict");
    expect(Object.isFrozen(presets.balanced)).toBe(true);
    expect(Object.isFrozen(presets.balanced.rating)).toBe(true);
    expect(() => {
      presets.balanced.matchmaking.cooldownWindow = 99;
    }).toThrow(TypeError);
  });

  it("clones deeply", () => {
    const original = resolveConfig();
    const copy = cloneConfig(original);
    expect(copy).toEqual(original);
    expect(copy).not.toBe(original);
    expect(copy.rating).not.toBe(original.rating);
    expect(copy.choices).not.toBe(original.choices);
  });

  it("rejects malformed configurations with ValidationError", () => {
    const badConfigs: unknown[] = [
      null,
      {},
      { ...resolveConfig(), unexpected: true },
      { ...resolveConfig(), rating: { ...resolveConfig().rating, model: "glicko" } },
      { ...resolveConfig(), rating: { ...resolveConfig().rating, initialSigma: -1 } },
      { ...resolveConfig(), rating: { ...resolveConfig().rating, initialSigma: 0.1 } },
      { ...resolveConfig(), rating: { ...resolveConfig().rating, batchIterations: 0 } },
      { ...resolveConfig(), bucketing: { ...resolveConfig().bucketing, bucketOrder: [] } },
      {
        ...resolveConfig(),
        bucketing: { ...resolveConfig().bucketing, bucketOrder: ["A", "A"] },
      },
      {
        ...resolveConfig(),
        matchmaking: { ...resolveConfig().matchmaking, focusTopK: 0 },
      },
      {
        ...resolveConfig(),
        matchmaking: { ...resolveConfig().matchmaking, closenessWeight: -1 },
      },
      {
        ...resolveConfig(),
        convergence: { ...resolveConfig().convergence, separationThreshold: 1.5 },
      },
      { ...resolveConfig(), choices: {} },
      { ...resolveConfig(), choices: { good: { scoreA: 1.2, weight: 1 } } },
      { ...resolveConfig(), choices: { bad: { scoreA: 1 } } },
    ];

    for (const bad of badConfigs) {
      expect(() => validateConfig(bad)).toThrow(ValidationError);
    }

    expect(() => resolveConfig({ bucketing: { bucketOrder: [] } })).toThrow(ValidationError);
    expect(() => resolveConfig({ matchmaking: { focusTopK: -1 } })).toThrow(ValidationError);
    expect(() => resolveConfig({ choices: { custom: { scoreA: 1 } } as unknown as never })).toThrow(
      ValidationError,
    );
  });

  it("validates a resolved config unchanged", () => {
    const resolved = resolveConfig();
    expect(validateConfig(resolved)).toEqual(resolved);
    expect(BUILT_IN_CHOICE_KEYS).toEqual(["a_lot", "a_slight", "tie", "b_slight", "b_lot"]);
  });

  it("exports frozen BINARY_CHOICES and merges cleanly with presets", () => {
    expect(BINARY_CHOICES).toEqual({
      a: { scoreA: 1.0, weight: 1.0 },
      tie: { scoreA: 0.5, weight: 0.7 },
      b: { scoreA: 0.0, weight: 1.0 },
    });
    expect(Object.isFrozen(BINARY_CHOICES)).toBe(true);
    expect(Object.isFrozen(BINARY_CHOICES.a)).toBe(true);
    expect(() => {
      (BINARY_CHOICES.a as { weight: number }).weight = 2;
    }).toThrow(TypeError);

    const merged = mergeConfig(presets.largePlaylist, { choices: BINARY_CHOICES });
    expect(merged.choices.a).toEqual({ scoreA: 1.0, weight: 1.0 });
    expect(merged.choices.tie).toEqual({ scoreA: 0.5, weight: 0.7 });
    expect(merged.choices.b).toEqual({ scoreA: 0.0, weight: 1.0 });
    expect(validateConfig(merged)).toEqual(merged);
  });
});

const BUILT_IN_CHOICE_KEYS = ["a_lot", "a_slight", "tie", "b_slight", "b_lot"];
