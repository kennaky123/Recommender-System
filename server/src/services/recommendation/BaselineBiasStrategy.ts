import { MediaEntity } from '../../domain/MediaEntity';
import {
  clipRating,
  IScoringStrategy,
  normalizeRatingScore,
  ScoringContext,
  StrategyScoreResult,
} from './IScoringStrategy';

/**
 * Regularized alternating baseline bias predictor (`mu + b_u + b_i`) and Bayesian prior.
 */
export class BaselineBiasStrategy implements IScoringStrategy {
  public readonly name = 'baseline_bias';
  public readonly weight: number;

  public constructor(weight = 1.0) {
    this.weight = weight;
  }

  public predictRaw(
    userId: number,
    movieId: number,
    context: ScoringContext
  ): number {
    const mu = context.artifacts.globalStats?.globalMean ?? context.globalMean;
    const bu = context.artifacts.baselineUserBiases.get(userId)?.userBias ?? 0;
    const bi =
      context.artifacts.baselineItemBiases.get(movieId)?.itemBias ?? 0;
    return mu + bu + bi;
  }

  public score(
    candidate: MediaEntity,
    context: ScoringContext
  ): StrategyScoreResult {
    const raw = clipRating(
      this.predictRaw(context.user.id, candidate.id, context)
    );
    return {
      score: normalizeRatingScore(raw),
      rawPredictedRating: raw,
      explanationCode: 'POPULAR_BASELINE',
      communityRating: Number(raw.toFixed(1)),
    };
  }

  public scoreBayesianPrior(
    candidate: MediaEntity,
    context: ScoringContext
  ): StrategyScoreResult {
    let rawPrior: number;
    if (context.artifacts.isReady && context.artifacts.globalStats) {
      const mu = context.artifacts.globalStats.globalMean;
      const m = context.artifacts.globalStats.bayesianM;
      const itemEntry = context.artifacts.baselineItemBiases.get(candidate.id);
      const v = itemEntry?.ratingCount ?? 0;
      const itemMean = itemEntry?.itemMean ?? mu;
      const denom = v + m;
      rawPrior = denom > 0 ? (v * itemMean + m * mu) / denom : mu;
    } else {
      rawPrior =
        context.avgMap.get(candidate.id)?.bayesian ?? context.globalMean;
    }

    const raw = clipRating(rawPrior);
    return {
      score: normalizeRatingScore(raw),
      rawPredictedRating: raw,
      explanationCode: 'POPULAR_BASELINE',
      communityRating: Number(raw.toFixed(1)),
    };
  }
}
