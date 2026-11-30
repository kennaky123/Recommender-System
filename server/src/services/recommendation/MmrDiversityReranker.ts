import { VectorMath } from './IScoringStrategy';

export interface MmrScoredCandidate {
  movieId: number;
  primaryGenre: string;
  genres: string[];
  relevance: number;
  tfidfVector: Map<string, number>;
  bayesianAvg?: number;
  ratingCount?: number;
}

export interface HiddenGemsOptions {
  totalUsers?: number;
  medianRatingCount?: number;
  minBayesianAvg?: number;
  excludeIds?: ReadonlySet<number>;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function normalizePrimaryGenre(item: MmrScoredCandidate): string {
  return (item.primaryGenre || item.genres[0] || '').trim().toLowerCase();
}

function deduplicateByMovieId<T extends MmrScoredCandidate>(items: T[]): T[] {
  const byId = new Map<number, T>();
  for (const item of items) {
    const existing = byId.get(item.movieId);
    if (!existing || item.relevance > existing.relevance) {
      byId.set(item.movieId, item);
    }
  }
  return Array.from(byId.values());
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Single Responsibility: applies Maximal Marginal Relevance (MMR) diversity re-ranking
 * and selects long-tail Hidden Gems with normalized novelty weighting.
 */
export class MmrDiversityReranker {
  public static readonly DEFAULT_LAMBDA_REL = 0.75;
  public static readonly DEFAULT_MIN_BAYESIAN_AVG = 3.7;
  public static readonly MAX_CONSECUTIVE_PRIMARY_GENRE = 2;

  public rerank<T extends MmrScoredCandidate>(
    items: T[],
    limit: number,
    lambdaRel: number = MmrDiversityReranker.DEFAULT_LAMBDA_REL
  ): T[] {
    if (limit <= 0 || items.length === 0) {
      return [];
    }

    const remaining = deduplicateByMovieId(items);
    const targetCount = Math.min(limit, remaining.length);
    const lambda = clamp01(lambdaRel);
    const selected: T[] = [];

    while (selected.length < targetCount && remaining.length > 0) {
      let blockedGenre = '';
      if (selected.length >= MmrDiversityReranker.MAX_CONSECUTIVE_PRIMARY_GENRE) {
        const tailGenre = normalizePrimaryGenre(selected[selected.length - 1]);
        const prevGenre = normalizePrimaryGenre(selected[selected.length - 2]);
        if (tailGenre !== '' && tailGenre === prevGenre) {
          blockedGenre = tailGenre;
        }
      }

      const diversePool =
        blockedGenre !== ''
          ? remaining.filter(
              (item) => normalizePrimaryGenre(item) !== blockedGenre
            )
          : remaining;
      const pool = diversePool.length > 0 ? diversePool : remaining;

      let bestItem = pool[0];
      let bestMmr = -Infinity;

      for (const candidate of pool) {
        let maxSim = 0;
        if (selected.length > 0) {
          for (const chosen of selected) {
            const rawSim = VectorMath.cosineSimilarity(
              candidate.tfidfVector,
              chosen.tfidfVector
            );
            const sim = Number.isFinite(rawSim) ? Math.max(0, rawSim) : 0;
            if (sim > maxSim) {
              maxSim = sim;
            }
          }
        }

        const mmrScore = lambda * candidate.relevance - (1 - lambda) * maxSim;
        if (
          mmrScore > bestMmr + 1e-12 ||
          (Math.abs(mmrScore - bestMmr) <= 1e-12 &&
            (candidate.relevance > bestItem.relevance ||
              (candidate.relevance === bestItem.relevance &&
                candidate.movieId < bestItem.movieId)))
        ) {
          bestMmr = mmrScore;
          bestItem = candidate;
        }
      }

      selected.push(bestItem);
      const removeIdx = remaining.indexOf(bestItem);
      if (removeIdx >= 0) {
        remaining.splice(removeIdx, 1);
      }
    }

    return selected;
  }

  public selectHiddenGems<T extends MmrScoredCandidate>(
    items: T[],
    limit: number,
    options: HiddenGemsOptions = {}
  ): T[] {
    if (limit <= 0 || items.length === 0) {
      return [];
    }

    const deduped = deduplicateByMovieId(items);
    const positiveCounts = deduped
      .map((item) => item.ratingCount ?? 0)
      .filter((count) => count > 0);

    const medianRatingCount =
      options.medianRatingCount !== undefined &&
      Number.isFinite(options.medianRatingCount) &&
      options.medianRatingCount > 0
        ? options.medianRatingCount
        : computeMedian(positiveCounts);

    if (medianRatingCount <= 0) {
      return [];
    }

    const minBayesianAvg =
      options.minBayesianAvg ?? MmrDiversityReranker.DEFAULT_MIN_BAYESIAN_AVG;

    const eligible = deduped.filter((item) => {
      const count = item.ratingCount ?? 0;
      const bayesian = item.bayesianAvg ?? 0;
      return (
        count > 0 &&
        count <= medianRatingCount &&
        bayesian >= minBayesianAvg &&
        !options.excludeIds?.has(item.movieId)
      );
    });

    if (eligible.length === 0) {
      return [];
    }

    const maxGemRatingCount = Math.max(
      ...eligible.map((item) => item.ratingCount ?? 0)
    );
    const effectiveTotalUsers = Math.max(
      2,
      options.totalUsers ?? 0,
      maxGemRatingCount + 2
    );
    const maxNovelty = Math.log2(effectiveTotalUsers);

    const originalById = new Map<number, T>();
    const scoredGems = eligible.map((item) => {
      originalById.set(item.movieId, item);
      const ratingCount = item.ratingCount ?? 0;
      const rawNovelty = Math.log2(effectiveTotalUsers / (1 + ratingCount));
      const noveltyNorm = maxNovelty > 0 ? clamp01(rawNovelty / maxNovelty) : 0;
      const gemRelevance = 0.7 * clamp01(item.relevance) + 0.3 * noveltyNorm;
      return {
        ...item,
        relevance: gemRelevance,
      };
    });

    const ranked = this.rerank(
      scoredGems,
      limit,
      MmrDiversityReranker.DEFAULT_LAMBDA_REL
    );
    return ranked
      .map((item) => originalById.get(item.movieId))
      .filter((item): item is T => item !== undefined);
  }
}
