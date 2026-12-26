import { ValidationError } from "./errors.js";
import type {
  BinaryChoice,
  BucketingConfig,
  ChoiceWeight,
  ChoiceWeights,
  ConvergenceConfig,
  DeepPartial,
  MatchmakingConfig,
  RankingConfig,
  RatingConfig,
} from "./types.js";

/** The five built-in graded choices and their default weights. */
export const BUILT_IN_CHOICES: Readonly<ChoiceWeights> = {
  a_lot: { scoreA: 1.0, weight: 1.8 },
  a_slight: { scoreA: 1.0, weight: 0.7 },
  tie: { scoreA: 0.5, weight: 0.8 },
  b_slight: { scoreA: 0.0, weight: 0.7 },
  b_lot: { scoreA: 0.0, weight: 1.8 },
};

/** Tuned three-choice preset (A / Tie / B) for apps without slight/lot grading. */
export const BINARY_CHOICES: Readonly<Record<BinaryChoice, ChoiceWeight>> = deepFreeze({
  a: { scoreA: 1.0, weight: 1.0 },
  tie: { scoreA: 0.5, weight: 0.7 },
  b: { scoreA: 0.0, weight: 1.0 },
});

const DEFAULT_BUCKET_ORDER = ["S", "A", "B", "C", "D"] as const;
const INITIAL_SIGMA = 25 / 3;

const DEFAULT_CONFIG: RankingConfig = {
  rating: {
    model: "bradley-terry",
    mode: "online",
    initialMu: 25,
    initialSigma: INITIAL_SIGMA,
    beta: 25 / 6,
    minSigma: 0.5,
    sigmaDecay: 1,
    kFactor: 4,
    eloScale: 25,
    batchIterations: 8,
  },
  bucketing: {
    mode: "soft",
    bucketOrder: [...DEFAULT_BUCKET_ORDER],
    bucketSpacing: 1.5,
    bucketSigma: INITIAL_SIGMA * 0.85,
  },
  matchmaking: {
    closenessWeight: 1,
    uncertaintyWeight: 0.75,
    unplayedBonus: 2.5,
    focusTopK: null,
    focusBoundaryWindow: 2,
    focusMultiplier: 1.35,
    cooldownWindow: 2,
    cooldownPenalty: 2.5,
    repeatPenalty: 2.5,
    tiePenalty: 8,
    skipPenalty: 5,
    maxPairRepeats: 2,
    candidateNeighborCount: 16,
    randomSampleSize: 16,
  },
  convergence: {
    separationThreshold: 0.75,
    targetConfidence: 0.8,
    minComparisonsPerItem: 2,
  },
  choices: cloneChoices(BUILT_IN_CHOICES),
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cloneChoices(choices: Readonly<ChoiceWeights>): ChoiceWeights {
  const result: ChoiceWeights = {};
  for (const [name, value] of Object.entries(choices)) {
    result[name] = { scoreA: value.scoreA, weight: value.weight };
  }
  return result;
}

/** Explicit deep clone for plain JSON configuration data. */
export function cloneConfig(config: RankingConfig): RankingConfig {
  return JSON.parse(JSON.stringify(config)) as RankingConfig;
}

function deepMerge(base: unknown, override: unknown, path: string): unknown {
  if (override === undefined) {
    return base;
  }
  if (override === null || typeof override !== "object") {
    return override;
  }
  if (Array.isArray(override)) {
    return override.map((entry, index) => deepMerge(undefined, entry, `${path}[${index}]`));
  }
  if (!isPlainObject(override)) {
    throw new ValidationError(`${path} must be plain JSON data`);
  }
  const baseObject = isPlainObject(base) ? base : {};
  const merged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(baseObject)) {
    merged[key] = deepMerge(undefined, value, `${path}.${key}`);
  }
  for (const [key, value] of Object.entries(override)) {
    if (value !== undefined) {
      merged[key] = deepMerge(baseObject[key], value, `${path}.${key}`);
    }
  }
  return merged;
}

function fail(path: string, message: string): never {
  throw new ValidationError(`${path} ${message}`);
}

function requireObject(
  value: unknown,
  path: string,
  allowedKeys: readonly string[],
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    fail(path, "must be a plain object");
  }
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) {
      fail(path, `contains unknown key "${key}"`);
    }
  }
  return value;
}

function requireFiniteNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(path, "must be a finite number");
  }
  return value;
}

function requirePositive(value: unknown, path: string): number {
  const number = requireFiniteNumber(value, path);
  if (number <= 0) {
    fail(path, "must be greater than 0");
  }
  return number;
}

function requireNonNegative(value: unknown, path: string): number {
  const number = requireFiniteNumber(value, path);
  if (number < 0) {
    fail(path, "must be greater than or equal to 0");
  }
  return number;
}

function requireIntegerAtLeast(value: unknown, path: string, minimum: number): number {
  const number = requireFiniteNumber(value, path);
  if (!Number.isInteger(number) || number < minimum) {
    fail(path, `must be an integer >= ${minimum}`);
  }
  return number;
}

function requireProbability(value: unknown, path: string): number {
  const number = requireFiniteNumber(value, path);
  if (number <= 0 || number > 1) {
    fail(path, "must be in (0, 1]");
  }
  return number;
}

const RATING_KEYS = [
  "model",
  "mode",
  "initialMu",
  "initialSigma",
  "beta",
  "minSigma",
  "sigmaDecay",
  "kFactor",
  "eloScale",
  "batchIterations",
] as const;

const BUCKETING_KEYS = ["mode", "bucketOrder", "bucketSpacing", "bucketSigma"] as const;

const MATCHMAKING_KEYS = [
  "closenessWeight",
  "uncertaintyWeight",
  "unplayedBonus",
  "focusTopK",
  "focusBoundaryWindow",
  "focusMultiplier",
  "cooldownWindow",
  "cooldownPenalty",
  "repeatPenalty",
  "tiePenalty",
  "skipPenalty",
  "maxPairRepeats",
  "candidateNeighborCount",
  "randomSampleSize",
] as const;

const CONVERGENCE_KEYS = [
  "separationThreshold",
  "targetConfidence",
  "minComparisonsPerItem",
] as const;

const TOP_LEVEL_KEYS = ["rating", "bucketing", "matchmaking", "convergence", "choices"] as const;

function validateRating(value: unknown): RatingConfig {
  const object = requireObject(value, "config.rating", RATING_KEYS);
  const model = object.model;
  if (model !== "bradley-terry" && model !== "elo") {
    fail("config.rating.model", 'must be "bradley-terry" or "elo"');
  }
  const mode = object.mode;
  if (mode !== "online" && mode !== "batch-refined") {
    fail("config.rating.mode", 'must be "online" or "batch-refined"');
  }
  return {
    model,
    mode,
    initialMu: requireFiniteNumber(object.initialMu, "config.rating.initialMu"),
    initialSigma: requirePositive(object.initialSigma, "config.rating.initialSigma"),
    beta: requirePositive(object.beta, "config.rating.beta"),
    minSigma: requirePositive(object.minSigma, "config.rating.minSigma"),
    sigmaDecay: requirePositive(object.sigmaDecay, "config.rating.sigmaDecay"),
    kFactor: requirePositive(object.kFactor, "config.rating.kFactor"),
    eloScale: requirePositive(object.eloScale, "config.rating.eloScale"),
    batchIterations: requireIntegerAtLeast(
      object.batchIterations,
      "config.rating.batchIterations",
      1,
    ),
  };
}

function validateBucketing(value: unknown, rating: RatingConfig): BucketingConfig {
  const object = requireObject(value, "config.bucketing", BUCKETING_KEYS);
  const mode = object.mode;
  if (mode !== "soft" && mode !== "strict") {
    fail("config.bucketing.mode", 'must be "soft" or "strict"');
  }
  if (!Array.isArray(object.bucketOrder) || object.bucketOrder.length === 0) {
    fail("config.bucketing.bucketOrder", "must be a non-empty array of bucket names");
  }
  const seen = new Set<string>();
  const bucketOrder: string[] = [];
  for (const [index, entry] of object.bucketOrder.entries()) {
    if (typeof entry !== "string" || entry.length === 0) {
      fail(`config.bucketing.bucketOrder[${index}]`, "must be a non-empty string");
    }
    if (seen.has(entry)) {
      fail(`config.bucketing.bucketOrder[${index}]`, `duplicates bucket "${entry}"`);
    }
    seen.add(entry);
    bucketOrder.push(entry);
  }
  const bucketSigma = requirePositive(object.bucketSigma, "config.bucketing.bucketSigma");
  if (bucketSigma < rating.minSigma) {
    fail("config.bucketing.bucketSigma", "must be >= config.rating.minSigma");
  }
  if (rating.initialSigma < rating.minSigma) {
    fail("config.rating.initialSigma", "must be >= config.rating.minSigma");
  }
  return {
    mode,
    bucketOrder,
    bucketSpacing: requireNonNegative(object.bucketSpacing, "config.bucketing.bucketSpacing"),
    bucketSigma,
  };
}

function validateMatchmaking(value: unknown): MatchmakingConfig {
  const object = requireObject(value, "config.matchmaking", MATCHMAKING_KEYS);
  let focusTopK: number | null = null;
  if (object.focusTopK !== null) {
    focusTopK = requireIntegerAtLeast(object.focusTopK, "config.matchmaking.focusTopK", 1);
  }
  return {
    closenessWeight: requireNonNegative(
      object.closenessWeight,
      "config.matchmaking.closenessWeight",
    ),
    uncertaintyWeight: requireNonNegative(
      object.uncertaintyWeight,
      "config.matchmaking.uncertaintyWeight",
    ),
    unplayedBonus: requireNonNegative(object.unplayedBonus, "config.matchmaking.unplayedBonus"),
    focusTopK,
    focusBoundaryWindow: requireIntegerAtLeast(
      object.focusBoundaryWindow,
      "config.matchmaking.focusBoundaryWindow",
      0,
    ),
    focusMultiplier: requireNonNegative(
      object.focusMultiplier,
      "config.matchmaking.focusMultiplier",
    ),
    cooldownWindow: requireIntegerAtLeast(
      object.cooldownWindow,
      "config.matchmaking.cooldownWindow",
      0,
    ),
    cooldownPenalty: requireNonNegative(
      object.cooldownPenalty,
      "config.matchmaking.cooldownPenalty",
    ),
    repeatPenalty: requireNonNegative(object.repeatPenalty, "config.matchmaking.repeatPenalty"),
    tiePenalty: requireNonNegative(object.tiePenalty, "config.matchmaking.tiePenalty"),
    skipPenalty: requireNonNegative(object.skipPenalty, "config.matchmaking.skipPenalty"),
    maxPairRepeats: requireIntegerAtLeast(
      object.maxPairRepeats,
      "config.matchmaking.maxPairRepeats",
      1,
    ),
    candidateNeighborCount: requireIntegerAtLeast(
      object.candidateNeighborCount,
      "config.matchmaking.candidateNeighborCount",
      1,
    ),
    randomSampleSize: requireIntegerAtLeast(
      object.randomSampleSize,
      "config.matchmaking.randomSampleSize",
      0,
    ),
  };
}

function validateConvergence(value: unknown): ConvergenceConfig {
  const object = requireObject(value, "config.convergence", CONVERGENCE_KEYS);
  return {
    separationThreshold: requireProbability(
      object.separationThreshold,
      "config.convergence.separationThreshold",
    ),
    targetConfidence: requireProbability(
      object.targetConfidence,
      "config.convergence.targetConfidence",
    ),
    minComparisonsPerItem: requireIntegerAtLeast(
      object.minComparisonsPerItem,
      "config.convergence.minComparisonsPerItem",
      0,
    ),
  };
}

function validateChoices(value: unknown): ChoiceWeights {
  if (!isPlainObject(value)) {
    fail("config.choices", "must be a plain object");
  }
  const entries = Object.entries(value);
  if (entries.length === 0) {
    fail("config.choices", "must define at least one choice");
  }
  const result: ChoiceWeights = {};
  for (const [name, weightValue] of entries) {
    if (name.length === 0) {
      fail("config.choices", "choice names must be non-empty strings");
    }
    const weight = requireObject(weightValue, `config.choices.${name}`, ["scoreA", "weight"]);
    const scoreA = requireFiniteNumber(weight.scoreA, `config.choices.${name}.scoreA`);
    if (scoreA < 0 || scoreA > 1) {
      fail(`config.choices.${name}.scoreA`, "must be in [0, 1]");
    }
    result[name] = {
      scoreA,
      weight: requirePositive(weight.weight, `config.choices.${name}.weight`),
    };
  }
  return result;
}

/** Validate an unknown value as a complete RankingConfig. */
export function validateConfig(value: unknown): RankingConfig {
  const object = requireObject(value, "config", TOP_LEVEL_KEYS);
  const rating = validateRating(object.rating);
  const bucketing = validateBucketing(object.bucketing, rating);
  const matchmaking = validateMatchmaking(object.matchmaking);
  const convergence = validateConvergence(object.convergence);
  const choices = validateChoices(object.choices);
  return { rating, bucketing, matchmaking, convergence, choices };
}

/** Merge a partial configuration over an existing full configuration. */
export function mergeConfig(
  base: RankingConfig,
  partial?: DeepPartial<RankingConfig>,
): RankingConfig {
  const cloned = cloneConfig(base);
  const merged = partial === undefined ? cloned : deepMerge(cloned, partial, "config");
  return validateConfig(merged);
}

/** Merge a partial configuration over defaults and validate the result. */
export function resolveConfig(partial?: DeepPartial<RankingConfig>): RankingConfig {
  return mergeConfig(DEFAULT_CONFIG, partial);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

/** Default configuration (frozen; use resolveConfig for a mutable copy). */
export const defaultConfig: RankingConfig = deepFreeze(cloneConfig(DEFAULT_CONFIG));

const QUICK_ALBUM_OVERRIDES: DeepPartial<RankingConfig> = {
  rating: { beta: 0.75, sigmaDecay: 1.5 },
  bucketing: { bucketSigma: 6.5 },
  matchmaking: {
    closenessWeight: 5,
    repeatPenalty: 0.15,
    cooldownPenalty: 0.3,
    maxPairRepeats: 40,
    focusTopK: null,
  },
  convergence: {
    separationThreshold: 0.8,
    targetConfidence: 0.85,
    minComparisonsPerItem: 2,
  },
};

const LARGE_PLAYLIST_OVERRIDES: DeepPartial<RankingConfig> = {
  rating: { sigmaDecay: 1.1 },
  matchmaking: {
    uncertaintyWeight: 1.4,
    unplayedBonus: 4,
    focusTopK: 25,
    focusBoundaryWindow: 3,
    focusMultiplier: 1.25,
    randomSampleSize: 24,
  },
  convergence: {
    minComparisonsPerItem: 1,
  },
};

const STRICT_TIER_LIST_OVERRIDES: DeepPartial<RankingConfig> = {
  bucketing: { mode: "strict" },
  matchmaking: { focusTopK: null },
};

/** Ready-made configurations; all returned objects are deeply frozen. */
export const presets: Readonly<{
  balanced: RankingConfig;
  quickAlbum: RankingConfig;
  largePlaylist: RankingConfig;
  strictTierList: RankingConfig;
}> = deepFreeze({
  balanced: resolveConfig({
    convergence: { targetConfidence: 0.8 },
  }),
  quickAlbum: resolveConfig(QUICK_ALBUM_OVERRIDES),
  largePlaylist: resolveConfig(LARGE_PLAYLIST_OVERRIDES),
  strictTierList: resolveConfig(STRICT_TIER_LIST_OVERRIDES),
});

export type { ChoiceWeight };
