import { MediaEntity } from '../../domain/MediaEntity';
import { BaselineBiasStrategy } from './BaselineBiasStrategy';
import {
  clipRating,
  IScoringStrategy,
  normalizeRatingScore,
  ScoringContext,
  StrategyScoreResult,
} from './IScoringStrategy';

/**
 * Item-based Adjusted Cosine kNN CF using precomputed `item_similarities` and baseline offsets.
 */
export class ItemKnnAdjustedStrategy implements IScoringStrategy {
  public readonly name = 'item_knn';
  public readonly weight: number;
  private readonly baselineStrategy: BaselineBiasStrategy;

  public constructor(baselineStrategy: BaselineBiasStrategy, weight = 0.25) {
    this.baselineStrategy = baselineStrategy;
    this.weight = weight;
  }

  public score(
    candidate: MediaEntity,
    context: ScoringContext
  ): StrategyScoreResult {
    const userId = context.user.id;
    const neighbors = context.artifacts.itemSimilarities.get(candidate.id);
    if (!neighbors || neighbors.length === 0 || context.userRatingsMap.size === 0) {
      return this.baselineStrategy.score(candidate, context);
    }

    const bUi = this.baselineStrategy.predictRaw(userId, candidate.id, context);
    let numer = 0;
    let denom = 0;
    let bestAnchorId: number | undefined;
    let bestAnchorStrength = -Infinity;

    for (const nbr of neighbors) {
      const rUj = context.userRatingsMap.get(nbr.neighborMovieId);
      if (rUj === undefined) continue;

      const sim = nbr.similarityScore;
      const bUj = this.baselineStrategy.predictRaw(
        userId,
        nbr.neighborMovieId,
        context
      );
      numer += sim * (rUj - bUj);
      denom += Math.abs(sim);

      if (rUj >= 4.0) {
        const strength = sim * (rUj - 3.0);
        if (strength > bestAnchorStrength) {
          bestAnchorStrength = strength;
          bestAnchorId = nbr.neighborMovieId;
        }
      }
    }

    if (denom <= 1e-12) {
      return this.baselineStrategy.score(candidate, context);
    }

    const raw = clipRating(bUi + numer / denom);
    const anchor =
      bestAnchorId !== undefined
        ? context.mediaById?.get(bestAnchorId)
        : undefined;

    if (anchor) {
      const sharedGenre =
        candidate.genres.find((g) => anchor.genres.includes(g)) ??
        candidate.genres[0] ??
        anchor.genres[0];
      return {
        score: normalizeRatingScore(raw),
        rawPredictedRating: raw,
        explanationCode: 'BECAUSE_RATED_HIGH',
        anchorTitle: anchor.title,
        sharedGenre,
      };
    }

    return {
      score: normalizeRatingScore(raw),
      rawPredictedRating: raw,
      explanationCode: 'PEERS_SIMILAR_TASTE',
    };
  }
}
