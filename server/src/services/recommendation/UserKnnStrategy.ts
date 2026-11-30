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
 * User-based Pearson kNN CF using precomputed `user_similarities` and raw neighbor ratings.
 */
export class UserKnnStrategy implements IScoringStrategy {
  public readonly name = 'user_knn';
  public readonly weight: number;
  private readonly baselineStrategy: BaselineBiasStrategy;

  public constructor(baselineStrategy: BaselineBiasStrategy, weight = 0.15) {
    this.baselineStrategy = baselineStrategy;
    this.weight = weight;
  }

  public score(
    candidate: MediaEntity,
    context: ScoringContext
  ): StrategyScoreResult {
    const userId = context.user.id;
    const userMean =
      context.artifacts.baselineUserBiases.get(userId)?.userMean ??
      context.userMeans.get(userId) ??
      context.userMean;
    const neighbors = context.artifacts.userSimilarities.get(userId);
    const movieRaters = context.itemRatings.get(candidate.id);

    if (
      userMean === undefined ||
      !neighbors ||
      neighbors.length === 0 ||
      !movieRaters
    ) {
      return this.baselineStrategy.score(candidate, context);
    }

    let numer = 0;
    let denom = 0;

    for (const nbr of neighbors) {
      const rVi = movieRaters.get(nbr.neighborUserId);
      if (rVi === undefined) continue;

      const nbrMean =
        context.artifacts.baselineUserBiases.get(nbr.neighborUserId)?.userMean ??
        context.userMeans.get(nbr.neighborUserId);
      if (nbrMean === undefined) continue;

      const sim = nbr.similarityScore;
      numer += sim * (rVi - nbrMean);
      denom += Math.abs(sim);
    }

    if (denom <= 1e-12) {
      return this.baselineStrategy.score(candidate, context);
    }

    const raw = clipRating(userMean + numer / denom);
    return {
      score: normalizeRatingScore(raw),
      rawPredictedRating: raw,
      explanationCode: 'PEERS_SIMILAR_TASTE',
    };
  }
}
