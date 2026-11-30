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
 * Weighted Slope One CF using precomputed pairwise deviations `dev_{j,i} = mean(r_uj - r_ui)`.
 */
export class SlopeOneStrategy implements IScoringStrategy {
  public readonly name = 'slope_one';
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
    const devs = context.artifacts.slopeOneDevs.get(candidate.id);
    if (!devs || devs.length === 0 || context.userRatingsMap.size === 0) {
      return this.baselineStrategy.score(candidate, context);
    }

    let numer = 0;
    let denom = 0;

    for (const entry of devs) {
      if (entry.coRatingCount <= 0) continue;
      const rUj = context.userRatingsMap.get(entry.neighborMovieId);
      if (rUj === undefined) continue;

      numer += (rUj - entry.dev) * entry.coRatingCount;
      denom += entry.coRatingCount;
    }

    if (denom <= 0) {
      return this.baselineStrategy.score(candidate, context);
    }

    const raw = clipRating(numer / denom);
    return {
      score: normalizeRatingScore(raw),
      rawPredictedRating: raw,
      explanationCode: 'PEERS_SIMILAR_TASTE',
    };
  }
}
