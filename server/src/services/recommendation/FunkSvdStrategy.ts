import { MediaEntity } from '../../domain/MediaEntity';
import { BaselineBiasStrategy } from './BaselineBiasStrategy';
import {
  clipRating,
  FoldedSvdUserState,
  IScoringStrategy,
  normalizeRatingScore,
  ScoringContext,
  StrategyScoreResult,
  VectorMath,
} from './IScoringStrategy';

export interface FunkSvdStrategyOptions {
  weight?: number;
  foldSteps?: number;
  lr?: number;
  reg?: number;
}

/**
 * Matrix Factorization (Funk SVD with Bias) with frozen-item 5-step online folding-in.
 */
export class FunkSvdStrategy implements IScoringStrategy {
  public readonly name = 'funk_svd';
  public readonly weight: number;
  private readonly baselineStrategy: BaselineBiasStrategy;
  private readonly foldSteps: number;
  private readonly lr: number;
  private readonly reg: number;

  public constructor(
    baselineStrategy: BaselineBiasStrategy,
    options: FunkSvdStrategyOptions = {}
  ) {
    this.baselineStrategy = baselineStrategy;
    this.weight = options.weight ?? 0.35;
    this.foldSteps = options.foldSteps ?? 5;
    this.lr = options.lr ?? 0.005;
    this.reg = options.reg ?? 0.02;
  }

  private resolveUserState(
    userId: number,
    mu: number,
    context: ScoringContext
  ): FoldedSvdUserState {
    const cached = context.svdFoldedUserCache?.get(userId);
    if (cached) return cached;

    const stored = context.artifacts.userFactors.get(userId);
    if (
      stored &&
      stored.latentFactors !== null &&
      stored.ratingCount === context.userRatingsMap.size
    ) {
      const state: FoldedSvdUserState = {
        userBias: stored.userBias,
        latentFactors: stored.latentFactors,
        folded: false,
      };
      context.svdFoldedUserCache?.set(userId, state);
      return state;
    }

    const ratedWithFactors: Array<[number, number]> = [];
    for (const [movieId, rating] of context.userRatingsMap.entries()) {
      const item = context.artifacts.itemFactors.get(movieId);
      if (item?.latentFactors && item.latentFactors.length > 0) {
        ratedWithFactors.push([movieId, rating]);
      }
    }

    if (ratedWithFactors.length === 0) {
      const fallbackState: FoldedSvdUserState = {
        userBias: stored?.userBias ?? 0,
        latentFactors: stored?.latentFactors ?? new Float32Array(0),
        folded: false,
      };
      context.svdFoldedUserCache?.set(userId, fallbackState);
      return fallbackState;
    }

    ratedWithFactors.sort((a, b) => a[0] - b[0]);

    const firstItemFactors = context.artifacts.itemFactors.get(
      ratedWithFactors[0][0]
    )!.latentFactors!;
    const k = stored?.latentFactors?.length ?? firstItemFactors.length;
    let bu = stored?.userBias ?? 0;
    const pu = stored?.latentFactors
      ? Float64Array.from(stored.latentFactors)
      : new Float64Array(k);

    for (let step = 0; step < this.foldSteps; step += 1) {
      for (const [movieId, rating] of ratedWithFactors) {
        const item = context.artifacts.itemFactors.get(movieId)!;
        const qi = item.latentFactors!;
        const len = Math.min(k, qi.length);
        let dot = 0;
        for (let d = 0; d < len; d += 1) {
          dot += pu[d] * qi[d];
        }
        const err = rating - (mu + bu + item.itemBias + dot);
        if (!Number.isFinite(err)) continue;
        bu += this.lr * (err - this.reg * bu);
        for (let d = 0; d < len; d += 1) {
          pu[d] += this.lr * (err * qi[d] - this.reg * pu[d]);
        }
      }
    }

    const foldedState: FoldedSvdUserState = {
      userBias: bu,
      latentFactors: Float32Array.from(pu),
      folded: true,
    };
    context.svdFoldedUserCache?.set(userId, foldedState);
    return foldedState;
  }

  public score(
    candidate: MediaEntity,
    context: ScoringContext
  ): StrategyScoreResult {
    const { artifacts } = context;
    if (!artifacts.isReady || artifacts.itemFactors.size === 0) {
      return this.baselineStrategy.score(candidate, context);
    }

    const mu =
      artifacts.svdGlobalStats?.globalMean ??
      artifacts.globalStats?.globalMean ??
      context.globalMean;

    const userState = this.resolveUserState(context.user.id, mu, context);
    const item = artifacts.itemFactors.get(candidate.id);
    const dot =
      item?.latentFactors && userState.latentFactors.length > 0
        ? VectorMath.dotFloat32(userState.latentFactors, item.latentFactors)
        : 0;

    const raw = clipRating(
      mu + userState.userBias + (item?.itemBias ?? 0) + dot
    );

    return {
      score: normalizeRatingScore(raw),
      rawPredictedRating: raw,
      explanationCode: 'PEERS_SIMILAR_TASTE',
    };
  }
}
