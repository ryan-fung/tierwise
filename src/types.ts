/** Opaque identifier for any item being ranked. */
export type ItemId = string;

/** Gaussian skill belief plus outcome counters for one item. */
export interface Rating {
  mu: number;
  sigma: number;
  comparisons: number;
  wins: number;
  losses: number;
  ties: number;
}

/** Maps a graded choice to a Bradley-Terry / Elo outcome. */
export interface ChoiceWeight {
  /** Expected score for side A in [0, 1]. 0.5 is treated as a tie. */
  scoreA: number;
  /** Positive weight (confidence / intensity) of the choice. */
  weight: number;
}

/** Extensible choice-name -> weight table. */
export type ChoiceWeights = Record<string, ChoiceWeight>;

export type BuiltInChoice = "a_lot" | "a_slight" | "tie" | "b_slight" | "b_lot";

export type BinaryChoice = "a" | "tie" | "b";

/** Any choice name; built-ins are always available and custom names come from config.choices. */
export type Choice = string;

/** Immutable comparison action stored in session history. */
export interface ComparisonEvent {
  id: string;
  a: ItemId;
  b: ItemId;
  choice: string;
  timestamp?: number;
}

export type BucketMode = "soft" | "strict";

export type RatingModelKind = "bradley-terry" | "elo";

export type RatingUpdateMode = "online" | "batch-refined";

export interface RatingConfig {
  model: RatingModelKind;
  mode: RatingUpdateMode;
  initialMu: number;
  initialSigma: number;
  beta: number;
  minSigma: number;
  /** Multiplier applied to the Fisher-information variance shrink. */
  sigmaDecay: number;
  /** Elo K factor. */
  kFactor: number;
  /** Elo logistic scale in mu units. */
  eloScale: number;
  /** Damped refinement passes used by batch-refined models. */
  batchIterations: number;
}

export interface BucketingConfig {
  mode: BucketMode;
  /** Ordered bucket names from highest to lowest. */
  bucketOrder: string[];
  /** Adjacent-bucket mu spacing as a multiple of rating.initialSigma. */
  bucketSpacing: number;
  /** Initial sigma for items that have a bucket assignment. */
  bucketSigma: number;
}

export interface MatchmakingConfig {
  closenessWeight: number;
  uncertaintyWeight: number;
  /** Additive bonus per item that has zero comparisons. */
  unplayedBonus: number;
  /** Optional top-K focus window; null disables it. */
  focusTopK: number | null;
  /** Extra ranks below focusTopK that are also considered near the cutoff. */
  focusBoundaryWindow: number;
  focusMultiplier: number;
  cooldownWindow: number;
  cooldownPenalty: number;
  repeatPenalty: number;
  tiePenalty: number;
  skipPenalty: number;
  /** Maximum times a decisive pair may be compared before it is exhausted. */
  maxPairRepeats: number;
  /** Neighbor count used by the large-N candidate generator. */
  candidateNeighborCount: number;
  /** Seeded random partner samples for under-compared items at large N. */
  randomSampleSize: number;
}

export interface ConvergenceConfig {
  separationThreshold: number;
  targetConfidence: number;
  minComparisonsPerItem: number;
}

export interface RankingConfig {
  rating: RatingConfig;
  bucketing: BucketingConfig;
  matchmaking: MatchmakingConfig;
  convergence: ConvergenceConfig;
  choices: ChoiceWeights;
}

export type DeepPartial<T> = T extends readonly (infer U)[]
  ? readonly DeepPartial<U>[]
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

/** Plain JSON snapshot schema for a full session. */
export interface SessionSnapshot {
  version: 1;
  seed: number;
  config: RankingConfig;
  items: ItemId[];
  buckets: Record<ItemId, string | null>;
  excluded: ItemId[];
  history: ComparisonEvent[];
  skippedPairs: [ItemId, ItemId][];
}

/** Derived presentation-ready row for one active item. */
export interface RankedItem {
  id: ItemId;
  rank: number;
  mu: number;
  sigma: number;
  ciLow: number;
  ciHigh: number;
  comparisons: number;
  bucket: string | null;
}

export interface ConvergenceStatus {
  progress: number;
  isConverged: boolean;
  confidence: number;
  estimatedRemaining: number;
  resolvedAdjacentPairs: number;
  totalAdjacentPairs: number;
}

export type TieringStrategy = "natural-breaks" | "quantile" | "z-score" | "bucket";

export interface TieringOptions {
  strategy?: TieringStrategy;
  /** Optional minimum items per non-empty tier for clustering strategies. */
  minTierSize?: number;
}

export interface TierGroup {
  label: string;
  items: RankedItem[];
  minMu: number | null;
  maxMu: number | null;
}
