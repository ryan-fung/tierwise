# Duelsort

[![CI](https://github.com/ryan-fung/duelsort/actions/workflows/ci.yml/badge.svg)](https://github.com/ryan-fung/duelsort/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/node-%3E%3D22-339933?logo=nodejs&logoColor=white)](https://nodejs.org/)
[![Zero runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)](package.json)

Duelsort is a zero-dependency TypeScript library for ranking items with quick buckets and graded pairwise comparisons. It works for any domain because every item is an opaque string ID. The library contains no UI, storage, or domain-specific code.

[![npm version](https://img.shields.io/npm/v/duelsort)](https://www.npmjs.com/package/duelsort)

## How it works

Duelsort turns a series of small decisions into a ranked list:

1. **Quick bucket.** You place each item in a rough bucket such as `Love`, `Like`, or `Meh`. Buckets give the ranking a starting point.
2. **Graded comparisons.** Duelsort asks you to compare two items and record how strongly you prefer one over the other.
3. **Rank and group.** When the ranking is ready, Duelsort returns a sorted list and can split it into tiers.

```text
Quick buckets  ──▶  Graded comparisons  ──▶  Ranked list and tiers
Love / Like / Meh   A lot, slight, or tie    S / A / B / C
```

Duelsort handles three jobs:

- It stores comparison history and recalculates ratings from that history.
- It chooses the next useful pair to compare.
- It estimates when the ranking is ready and builds tier groups.

Your application provides the item names, the buttons or prompts, and any storage.

## Requirements

- Node.js 22 or later. Duelsort is tested on Node.js 22, 24, and 26.
- An ESM project, or a bundler that supports ESM packages.
- npm or another package manager that can install packages from the npm registry.

Duelsort has no runtime dependencies. See the [npm package page](https://www.npmjs.com/package/duelsort) for the current release.

## Install Duelsort

Run this command in your project:

```bash
npm install duelsort
```

Then import the package in your code:

```ts
import { RankingSession, presets } from "duelsort";
```

To lock a specific release, install it with an exact version. For example:

```bash
npm install duelsort@0.2.0
```

## Quick start

This example ranks four foods with custom bucket names. Replace the fixed `choice` value with input from your UI.

```ts
import { presets, RankingSession } from "duelsort";

const session = new RankingSession({
  seed: 42,
  config: {
    ...presets.quickAlbum,
    bucketing: {
      ...presets.quickAlbum.bucketing,
      bucketOrder: ["Love", "Like", "Meh"],
    },
  },
  items: ["pizza", "tacos", "sushi", "pasta"],
  buckets: {
    pizza: "Love",
    tacos: "Like",
    sushi: "Love",
    pasta: null,
  },
});

while (!session.getConvergence().isConverged) {
  const pair = session.nextPair();
  if (pair === null) {
    break;
  }

  // Ask the user to compare pair.a with pair.b.
  // This example always records a slight win for pair.a.
  session.recordComparison(pair.a, pair.b, "a_slight");
}

console.log(session.getRanking());
console.log(session.getTiers(["S", "A", "B"]));
```

## Use Duelsort in your project

Follow these steps to add Duelsort to an app, CLI, or backend service.

### 1. Choose a preset

Presets provide tested starting settings. Start with `presets.quickAlbum` for a typical list of 8 to 25 items.

| Preset | Use it for | Bucket mode | Main behavior |
| --- | --- | --- | --- |
| `presets.quickAlbum` | Lists of 8 to 25 items | Soft | Focuses on nearby items and stops sooner |
| `presets.balanced` | General-purpose ranking | Soft | Balanced defaults for matching and convergence |
| `presets.largePlaylist` | Lists of 50 to 300 items | Soft | Samples pairs for large lists and boosts uncertain items |
| `presets.strictTierList` | Hard tier lists such as S, A, B, C, D | Strict | Compares items only inside the same bucket |

You can change any setting after you create a session. For details, see [Configure Duelsort](#configure-duelsort).

### 2. Create a session

Pass a list of item IDs, optional bucket assignments, and a configuration.

```ts
import { presets, RankingSession } from "duelsort";

const session = new RankingSession({
  seed: 42,
  config: presets.quickAlbum,
  items: ["item-1", "item-2", "item-3"],
  buckets: {
    "item-1": "S",
    "item-2": "A",
    "item-3": null,
  },
});
```

Keep these rules in mind:

- Item IDs must be unique strings. A duplicate item ID throws `ValidationError`.
- A bucket value must be `null` or a name from `bucketOrder`.
- The default bucket order is `["S", "A", "B", "C", "D"]`, from highest to lowest.
- If you use your own bucket names, set `config.bucketing.bucketOrder` to match. List the highest bucket first.
- `null` means unassigned. Unassigned items use the neutral starting rating.
- The same seed and the same recorded actions always produce the same result.

### 3. Ask for comparisons

Use `nextPair()` to get the next pair. The method returns `{ a, b }` or `null` when no legal pair remains.

Ask the user which item they prefer and how strongly. Then pass that answer to `recordComparison(a, b, choice)`.

| Choice | What it means |
| --- | --- |
| `"a_lot"` | `a` is much better than `b` |
| `"a_slight"` | `a` is slightly better than `b` |
| `"tie"` | `a` and `b` are equal |
| `"b_slight"` | `b` is slightly better than `a` |
| `"b_lot"` | `b` is much better than `a` |

The choice always refers to the order of the two arguments. If `pair.a` is pizza and `pair.b` is pasta, `"b_lot"` means pasta is much better.

You can add custom choices in `config.choices`. For example:

```ts
const session = new RankingSession({
  items: ["item-1", "item-2"],
  config: {
    choices: {
      smash: { scoreA: 1, weight: 2.5 },
    },
  },
});

session.recordComparison("item-1", "item-2", "smash");
```

A custom choice needs a `scoreA` value from `0` to `1` and a positive `weight`. A `scoreA` of `0.5` counts as a tie.

### 4. Show progress and stop

Call `getConvergence()` to show a progress bar or stop the comparison loop.

```ts
const status = session.getConvergence();

console.log(status.progress);             // Number from 0 to 1
console.log(status.isConverged);          // true when adjacent pairs are resolved
console.log(status.confidence);           // Average separation of adjacent pairs
console.log(status.estimatedRemaining);   // Rough number of questions left
```

| Field | Meaning |
| --- | --- |
| `progress` | Overall progress from `0` to `1`. It is the lower of pair separation progress and coverage progress. |
| `isConverged` | `true` when all adjacent pairs are resolved and every active item has enough comparisons. |
| `confidence` | Average probability that the item above another item is better across adjacent pairs. |
| `estimatedRemaining` | A rough estimate of how many more questions are needed. It is `0` when converged. |
| `resolvedAdjacentPairs` | Number of adjacent pairs that are already separated or marked as resolved. |
| `totalAdjacentPairs` | Number of adjacent pairs being checked. |

Stop when `isConverged` is `true` or when `nextPair()` returns `null`. An explicitly tied or skipped adjacent pair counts as resolved, so genuine ties do not cause an endless loop.

To show a percentage in a UI, multiply `progress` by 100:

```ts
const percent = Math.round(session.getConvergence().progress * 100);
```

### 5. Show the ranked list

Call `getRanking()` to get active items in order from best to worst.

```ts
const ranking = session.getRanking();

for (const row of ranking) {
  console.log(row.rank, row.id, row.mu, row.sigma);
}
```

Each row contains these fields:

| Field | Meaning |
| --- | --- |
| `id` | The item ID. |
| `rank` | Position in the list, starting at `1`. |
| `mu` | Estimated strength. Higher is better. |
| `sigma` | Uncertainty. Lower means more confidence. |
| `ciLow` | Lower end of the 95% confidence interval: `mu - 1.96 * sigma`. |
| `ciHigh` | Upper end of the 95% confidence interval: `mu + 1.96 * sigma`. |
| `comparisons` | Number of comparisons recorded for this item. |
| `bucket` | Bucket name or `null` when unassigned. |

Excluded items do not appear in the ranking. In strict bucket mode, items are ordered by bucket first and by `mu` inside each bucket.

### 6. Build tiers

Call `getTiers(tierLabels, options)` to group the ranked list.

```ts
const tiers = session.getTiers(["S", "A", "B", "C"], {
  strategy: "natural-breaks",
});

for (const group of tiers) {
  console.log(group.label, group.items.map((item) => item.id));
}
```

List tier labels from highest to lowest. These strategies are available:

| Strategy | How it groups items |
| --- | --- |
| `"natural-breaks"` | Finds natural gaps in `mu` with a 1D clustering algorithm. This is the default. |
| `"quantile"` | Splits the ranked list into groups of nearly equal size. Top groups take any extra items. |
| `"z-score"` | Groups items by standard deviation bands around the average `mu`. |
| `"bucket"` | Keeps the original bucket groups. Group labels are the bucket names or `"Unassigned"`. |

The `natural-breaks` strategy accepts `minTierSize` to limit how small a non-empty group can be. An empty group has `minMu: null` and `maxMu: null`.

If you use strict buckets, the `"bucket"` strategy matches the ranking order.

### 7. Save and restore progress

Snapshots are plain JSON. Store them in local storage, a database, a file, or any other place your app uses.

```ts
const snapshot = session.serialize();
const savedText = JSON.stringify(snapshot);

// Later, in the same app or another process:
const restored = RankingSession.deserialize(JSON.parse(savedText));
```

The restored session returns the same ranking, convergence status, tiers, and next pair as the original session.

A snapshot stores the seed, configuration, items, buckets, excluded items, comparison history, and skipped pairs. `deserialize()` checks the full structure and throws `ValidationError` when data is invalid.

For a simple save-and-resume flow, call `serialize()` after each answer and replace the saved snapshot.

### 8. Let users correct mistakes

Your UI can expose these actions when needed:

| Method | Effect |
| --- | --- |
| `session.undo(steps)` | Removes the last `steps` comparison events. Returns `false` when there is nothing to undo. |
| `session.skipPair(a, b)` | Stops asking about a pair and marks that pair as resolved. |
| `session.unskipPair(a, b)` | Restores a previously skipped pair (order-independent, idempotent). |
| `session.excludeItem(id)` | Removes an item from matchmaking, rankings, convergence, and tiers. |
| `session.includeItem(id)` | Restores an excluded item. |
| `session.assignBucket(id, bucket)` | Moves one item to a bucket or to `null`. |
| `session.setBuckets(assignments)` | Replaces all bucket assignments. Items not listed become `null`. |
| `session.addItem(id, bucket)` | Adds an item. Duplicate IDs throw `ValidationError`. |
| `session.removeItem(id)` | Removes an item and any history or skips that refer to it. |
| `session.reconfigure(partialConfig)` | Changes settings and replays the existing history. |

`undo()` affects comparison history only so `SessionSnapshot` v1 stays deterministic across save/restore. Apps that want a single Undo button across comparisons, skips, and exclusions can keep a small UI action stack and call `undo()`, `unskipPair(a, b)`, or `includeItem(id)`.

`recordComparison()` accepts repeated pairs when needed. A pair is no longer offered after a tie, a skip, or the configured repeat limit.

## How buckets and comparisons work

### Soft and strict buckets

| Mode | How pairs are chosen | How the ranking is ordered |
| --- | --- | --- |
| Soft (default) | Any two active items can be paired. | By `mu` from highest to lowest. |
| Strict | Only items in the same bucket can be paired. | By bucket order first, then by `mu` inside each bucket. |

In strict mode, unassigned items form their own group and appear after named buckets. Strict mode works best when every item has a bucket.

Buckets only set starting ratings. In soft mode, a low-bucket item can move above a high-bucket item after enough wins.

Bucket spacing is centered on the neutral starting rating. With three buckets, the middle bucket and unassigned items start at `initialMu`, while the top and bottom buckets sit one spacing step above and below it. Bucketed items also start with a slightly smaller `sigma` than unassigned items.

### Built-in comparison choices

The default choices and weights are:

| Choice | `scoreA` | `weight` |
| --- | ---: | ---: |
| `a_lot` | 1.0 | 1.8 |
| `a_slight` | 1.0 | 0.7 |
| `tie` | 0.5 | 0.8 |
| `b_slight` | 0.0 | 0.7 |
| `b_lot` | 0.0 | 1.8 |

For apps using a 3-choice binary UI (`A`, `Tie`, `B`) without a slight/lot split, pass the exported `BINARY_CHOICES` constant (`a: { scoreA: 1.0, weight: 1.0 }`, `tie: { scoreA: 0.5, weight: 0.7 }`, `b: { scoreA: 0.0, weight: 1.0 }`):

```ts
import { BINARY_CHOICES, mergeConfig, presets, RankingSession } from "duelsort";

const session = new RankingSession({
  items: ["player-1", "player-2", "player-3"],
  config: mergeConfig(presets.largePlaylist, { choices: BINARY_CHOICES }),
});
```

The default rating model is graded Bradley-Terry. It stores a strength value `mu` and an uncertainty value `sigma` for each item. A strong win moves `mu` more than a slight win. Each comparison also reduces `sigma`, but `sigma` never drops below `minSigma`.

For an alternative model, set `config.rating.model` to `"elo"`. For iterative refinement over the history, set `config.rating.mode` to `"batch-refined"`. You can also supply a custom rating model. See [Extend Duelsort](#extend-duelsort).

## Configure Duelsort

Use `resolveConfig(partialConfig)` to merge changes over the defaults and validate the result. The returned object is a complete configuration, which is a plain JSON object.

```ts
import { resolveConfig } from "duelsort";

const config = resolveConfig({
  rating: { beta: 1, mode: "batch-refined" },
  bucketing: {
    mode: "soft",
    bucketOrder: ["High", "Medium", "Low"],
    bucketSpacing: 1.5,
    bucketSigma: 6.5,
  },
  matchmaking: {
    focusTopK: 10,
    cooldownWindow: 2,
  },
  convergence: {
    separationThreshold: 0.8,
    minComparisonsPerItem: 2,
  },
  choices: {
    favorite: { scoreA: 1, weight: 2.5 },
  },
});
```

The configuration has five sections:

- `rating` controls the rating model, starting values, learning weights, minimum uncertainty, and batch refinement.
- `bucketing` controls soft or strict mode, bucket order, bucket spacing, and the starting uncertainty for bucketed items.
- `matchmaking` controls how Duelsort scores candidate pairs. It includes weights for closeness, uncertainty, unplayed items, optional top-K focus, cooldown penalties, repeat penalties, and large-list sampling.
- `convergence` controls the separation threshold, target confidence, and minimum comparisons per item.
- `choices` maps answer names to `{ scoreA, weight }` objects.

The exported `presets` table shows working values for each section. You can clone a preset with `cloneConfig(preset)`, merge changes with `mergeConfig(currentConfig, partialConfig)`, or validate unknown data with `validateConfig(value)`. `defaultConfig` and every preset are deeply frozen.

For exact field names and defaults, see [src/config.ts](src/config.ts).

## Extend Duelsort

The default modules cover common cases. You can replace the rating model, matchmaker, or convergence estimator without changing your session code.

Runtime objects passed to a session are not serialized. A restored snapshot builds the default modules from its saved configuration. Use configuration options when a custom object must survive snapshot restore.

### Custom rating model

Implement the `RatingModel` interface and pass an instance as `ratingModel`.

```ts
import { RankingSession } from "duelsort";
import type { Rating, RatingModel } from "duelsort";

class MarginModel implements RatingModel {
  initialRating(mu = 25, sigma = 5): Rating {
    return { mu, sigma, comparisons: 0, wins: 0, losses: 0, ties: 0 };
  }

  update(a: Rating, b: Rating, scoreA: number, weight: number): [Rating, Rating] {
    const delta = weight * (scoreA - 0.5) * 2;
    const tie = scoreA === 0.5;
    const aWon = scoreA > 0.5;

    return [
      {
        ...a,
        mu: a.mu + delta,
        comparisons: a.comparisons + 1,
        wins: a.wins + (tie || !aWon ? 0 : 1),
        losses: a.losses + (tie || aWon ? 0 : 1),
        ties: a.ties + (tie ? 1 : 0),
      },
      {
        ...b,
        mu: b.mu - delta,
        comparisons: b.comparisons + 1,
        wins: b.wins + (tie || aWon ? 0 : 1),
        losses: b.losses + (tie || !aWon ? 0 : 1),
        ties: b.ties + (tie ? 1 : 0),
      },
    ];
  }

  winProbability(a: Rating, b: Rating): number {
    return 1 / (1 + Math.exp(-(a.mu - b.mu) / 5));
  }
}

const session = new RankingSession({
  items: ["a", "b"],
  ratingModel: new MarginModel(),
});
```

`update()` must return new rating objects and update the outcome counters: `comparisons`, `wins`, `losses`, and `ties`. `recomputeAll()` is optional and enables batch-refined mode.

### Custom matchmaker

Implement the `Matchmaker` interface and pass it as `matchmaker`.

```ts
import { RankingSession } from "duelsort";
import type { EngineState, Matchmaker, PairSelection } from "duelsort";

const firstTwo: Matchmaker = {
  selectNextPair(state: EngineState): PairSelection | null {
    const active = state.items.filter((id) => !state.excluded.includes(id));
    const [a, b] = active;
    return a !== undefined && b !== undefined ? { a, b } : null;
  },
};

const session = new RankingSession({
  items: ["a", "b", "c"],
  matchmaker: firstTwo,
});
```

To use the built-in logic outside a session, call `session.getState()` and pass the result to `createActiveMatchmaker().selectNextPair(state)` or `estimateConvergence(state)`. A custom convergence estimator can be passed as `convergenceEstimator`.

## Use snapshots in other languages

[`conformance/vectors.json`](conformance/vectors.json) contains five golden scenarios for cross-language ports:

1. `soft-bucket-small` covers soft buckets, graded answers, a skip, and bucket changes.
2. `strict-bucket-tier-list` covers strict bucket ordering and ties.
3. `undo-reconfigure-batch` covers undo, deterministic event IDs, batch refinement, and weight changes.
4. `tie-heavy` covers tied and skipped pairs with a converged result and a `null` next pair.
5. `elo-excluded-custom-choice` covers Elo ratings, custom choices, exclusion, add and remove, and bucket tiers.

Each scenario includes the full starting snapshot, an ordered action list, optional tier requests, and expected results. [`tests/conformance.test.ts`](tests/conformance.test.ts) checks every numeric value within `1e-6`.

When you port Duelsort, keep these rules:

- Sort ranks by `mu` from highest to lowest, then by item ID in lexicographic order. In strict mode, sort by bucket index first.
- Order candidate pairs canonically by item ID.
- For more than 200 active items, matchmaking uses a seeded random sample. The 32-bit seed mix is in [`src/matchmaking/active.ts`](src/matchmaking/active.ts). For 200 items or fewer, all pairs are evaluated without random sampling.
- Session event IDs use `cmp-(history.length + 1)` and skip any existing ID that collides.
- Session comparisons do not add timestamps. Timestamps already stored in a snapshot are preserved.

Run `npm run conformance:generate` after an intentional behavior change, then review the diff carefully. Conformance values are a contract for ports.

## Contribute to Duelsort

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request. It covers:

- Development environment setup with the pinned Node.js and npm versions.
- Commands for tests, linting, type checking, builds, and the terminal demo.
- Coding rules for strict TypeScript, deterministic behavior, snapshots, and tests.
- Branch naming, Conventional Commits, pull requests, and required checks.
- How to update conformance vectors and how maintainers publish releases.

A short start:

```bash
git clone https://github.com/ryan-fung/duelsort.git
cd duelsort
npm ci
npm test
```

## License and attribution

Duelsort is licensed under the Apache License, Version 2.0. See [`LICENSE`](LICENSE) for the full license text, including the patent grant.

Duelsort is copyright 2026 Ryan Fung. Downstream distributions that include or derive from Duelsort must retain the [`NOTICE`](NOTICE) file and its attribution notices, as required by Apache-2.0. The license permits personal, open-source, and commercial use.
