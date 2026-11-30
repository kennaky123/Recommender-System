import { MediaEntity } from '../../domain/MediaEntity';
import { ExplanationCode } from '../../domain/types';
import { BaselineBiasStrategy } from './BaselineBiasStrategy';
import { ContextAwareStrategy } from './ContextAwareStrategy';
import { FunkSvdStrategy } from './FunkSvdStrategy';
import {
  clipRating,
  RATING_MAX,
  RATING_MIN,
  ScoringContext,
  StrategyScoreResult,
} from './IScoringStrategy';
import { ItemKnnAdjustedStrategy } from './ItemKnnAdjustedStrategy';
import {
  MatchReasonExplainer,
  ScoredSignalContribution,
} from './MatchReasonExplainer';
import { SlopeOneStrategy } from './SlopeOneStrategy';
import { TfidfContentStrategy } from './TfidfContentStrategy';
import { UserKnnStrategy } from './UserKnnStrategy';

export type ScoringMode =
  | 'switching'
  | 'borda'
  | 'funk_svd'
  | 'item_knn'
  | 'user_knn'
  | 'slope_one'
  | 'tfidf_cb'
  | 'baseline_bias';

export type HybridTier = 'cold' | 'warm' | 'fallback';

export interface ColdTierWeights {
  tfidf: 0.65;
  bayesian: 0.25;
  context: 0.1;
}

export interface WarmTierWeights {
  funkSvd: 0.35;
  itemKnn: 0.25;
  userKnn: 0.15;
  tfidf: 0.15;
  context: 0.1;
}

export interface HybridScoreOutput {
  score: number;
  rawPredictedRating?: number;
  tier: HybridTier;
  explanationCode: ExplanationCode;
  matchReason: string;
}

export interface ComponentScoresOutput {
  baselineBias: StrategyScoreResult;
  bayesianPrior: StrategyScoreResult;
  funkSvd: StrategyScoreResult;
  itemKnn: StrategyScoreResult;
  userKnn: StrategyScoreResult;
  slopeOne: StrategyScoreResult;
  tfidf: StrategyScoreResult;
  context: StrategyScoreResult;
  hybrid: HybridScoreOutput;
}

export interface SwitchingHybridDeps {
  baseline: BaselineBiasStrategy;
  funkSvd: FunkSvdStrategy;
  itemKnn: ItemKnnAdjustedStrategy;
  userKnn: UserKnnStrategy;
  slopeOne: SlopeOneStrategy;
  tfidf: TfidfContentStrategy;
  context: ContextAwareStrategy;
  explainer: MatchReasonExplainer;
}

const COLD_WEIGHTS: ColdTierWeights = {
  tfidf: 0.65,
  bayesian: 0.25,
  context: 0.1,
};

const WARM_WEIGHTS: WarmTierWeights = {
  funkSvd: 0.35,
  itemKnn: 0.25,
  userKnn: 0.15,
  tfidf: 0.15,
  context: 0.1,
};

/**
 * Coordinates 7 scoring strategies across Cold-Start, Warm CF+CB, Fallback, Single-Model, and Borda modes.
 */
export class SwitchingHybridOrchestrator {
  public static readonly COLD_START_THRESHOLD = 8;

  private readonly deps: SwitchingHybridDeps;

  public constructor(deps: SwitchingHybridDeps) {
    this.deps = deps;
  }

  public static getWeightsForTier(
    userRatingsCount: number
  ): ColdTierWeights | WarmTierWeights {
    return userRatingsCount < SwitchingHybridOrchestrator.COLD_START_THRESHOLD
      ? COLD_WEIGHTS
      : WARM_WEIGHTS;
  }

  private resolveTier(context: ScoringContext): HybridTier {
    if (!context.artifacts.isReady) return 'fallback';
    return context.userRatingsMap.size <
      SwitchingHybridOrchestrator.COLD_START_THRESHOLD
      ? 'cold'
      : 'warm';
  }

  private resolveFallbackCommunityRating(
    candidate: MediaEntity,
    context: ScoringContext,
    bayesianResult?: StrategyScoreResult
  ): number {
    return (
      bayesianResult?.communityRating ??
      context.avgMap.get(candidate.id)?.avg ??
      context.globalMean
    );
  }

  private toContribution(
    weight: number,
    res: StrategyScoreResult
  ): ScoredSignalContribution {
    return {
      weight,
      score: res.score,
      explanationCode: res.explanationCode,
      anchorTitle: res.anchorTitle,
      sharedGenre: res.sharedGenre,
      genre: res.genre,
      communityRating: res.communityRating,
      reason: res.reason,
      boost: res.boost,
    };
  }

  private combineSwitching(
    candidate: MediaEntity,
    context: ScoringContext,
    parts: {
      bayesianPrior: StrategyScoreResult;
      funkSvd: StrategyScoreResult;
      itemKnn: StrategyScoreResult;
      userKnn: StrategyScoreResult;
      tfidf: StrategyScoreResult;
      contextScore: StrategyScoreResult;
    }
  ): HybridScoreOutput {
    const tier = this.resolveTier(context);
    let score: number;
    let contributions: ScoredSignalContribution[];

    if (tier === 'warm') {
      score =
        WARM_WEIGHTS.funkSvd * parts.funkSvd.score +
        WARM_WEIGHTS.itemKnn * parts.itemKnn.score +
        WARM_WEIGHTS.userKnn * parts.userKnn.score +
        WARM_WEIGHTS.tfidf * parts.tfidf.score +
        WARM_WEIGHTS.context * parts.contextScore.score;

      contributions = [
        this.toContribution(WARM_WEIGHTS.funkSvd, parts.funkSvd),
        this.toContribution(WARM_WEIGHTS.itemKnn, parts.itemKnn),
        this.toContribution(WARM_WEIGHTS.userKnn, parts.userKnn),
        this.toContribution(WARM_WEIGHTS.tfidf, parts.tfidf),
        this.toContribution(WARM_WEIGHTS.context, parts.contextScore),
      ];
    } else {
      score =
        COLD_WEIGHTS.tfidf * parts.tfidf.score +
        COLD_WEIGHTS.bayesian * parts.bayesianPrior.score +
        COLD_WEIGHTS.context * parts.contextScore.score;

      contributions = [
        this.toContribution(COLD_WEIGHTS.tfidf, parts.tfidf),
        this.toContribution(COLD_WEIGHTS.bayesian, parts.bayesianPrior),
        this.toContribution(COLD_WEIGHTS.context, parts.contextScore),
      ];
    }

    score = Math.max(0, Math.min(1, score));
    const rawPredictedRating = clipRating(
      RATING_MIN + (RATING_MAX - RATING_MIN) * score
    );
    const explained = this.deps.explainer.explainContribution(contributions, {
      communityRating: this.resolveFallbackCommunityRating(
        candidate,
        context,
        parts.bayesianPrior
      ),
    });

    return {
      score,
      rawPredictedRating,
      tier,
      explanationCode: explained.code,
      matchReason: explained.text,
    };
  }

  public scoreCandidate(
    candidate: MediaEntity,
    context: ScoringContext,
    mode: ScoringMode = 'switching'
  ): HybridScoreOutput {
    const tier = this.resolveTier(context);

    if (mode !== 'switching' && mode !== 'borda') {
      let res: StrategyScoreResult;
      switch (mode) {
        case 'baseline_bias':
          res = this.deps.baseline.score(candidate, context);
          break;
        case 'funk_svd':
          res = this.deps.funkSvd.score(candidate, context);
          break;
        case 'item_knn':
          res = this.deps.itemKnn.score(candidate, context);
          break;
        case 'user_knn':
          res = this.deps.userKnn.score(candidate, context);
          break;
        case 'slope_one':
          res = this.deps.slopeOne.score(candidate, context);
          break;
        case 'tfidf_cb':
          res = this.deps.tfidf.score(candidate, context);
          break;
      }

      const clampedScore = Math.max(0, Math.min(1, res.score));
      const explained = this.deps.explainer.explainContribution(
        [this.toContribution(1, res)],
        {
          communityRating:
            res.communityRating ??
            this.resolveFallbackCommunityRating(candidate, context),
        }
      );

      return {
        score: clampedScore,
        rawPredictedRating:
          res.rawPredictedRating ??
          clipRating(RATING_MIN + (RATING_MAX - RATING_MIN) * clampedScore),
        tier,
        explanationCode: explained.code,
        matchReason: explained.text,
      };
    }

    if (tier === 'warm') {
      return this.combineSwitching(candidate, context, {
        bayesianPrior: this.deps.baseline.scoreBayesianPrior(candidate, context),
        funkSvd: this.deps.funkSvd.score(candidate, context),
        itemKnn: this.deps.itemKnn.score(candidate, context),
        userKnn: this.deps.userKnn.score(candidate, context),
        tfidf: this.deps.tfidf.score(candidate, context),
        contextScore: this.deps.context.score(candidate, context),
      });
    }

    const emptyNeutral: StrategyScoreResult = { score: 0.5 };
    return this.combineSwitching(candidate, context, {
      bayesianPrior: this.deps.baseline.scoreBayesianPrior(candidate, context),
      funkSvd: emptyNeutral,
      itemKnn: emptyNeutral,
      userKnn: emptyNeutral,
      tfidf: this.deps.tfidf.score(candidate, context),
      contextScore: this.deps.context.score(candidate, context),
    });
  }

  public scoreComponents(
    candidate: MediaEntity,
    context: ScoringContext
  ): ComponentScoresOutput {
    const baselineBias = this.deps.baseline.score(candidate, context);
    const bayesianPrior = this.deps.baseline.scoreBayesianPrior(
      candidate,
      context
    );
    const funkSvd = this.deps.funkSvd.score(candidate, context);
    const itemKnn = this.deps.itemKnn.score(candidate, context);
    const userKnn = this.deps.userKnn.score(candidate, context);
    const slopeOne = this.deps.slopeOne.score(candidate, context);
    const tfidf = this.deps.tfidf.score(candidate, context);
    const contextScore = this.deps.context.score(candidate, context);

    const hybrid = this.combineSwitching(candidate, context, {
      bayesianPrior,
      funkSvd,
      itemKnn,
      userKnn,
      tfidf,
      contextScore,
    });

    return {
      baselineBias,
      bayesianPrior,
      funkSvd,
      itemKnn,
      userKnn,
      slopeOne,
      tfidf,
      context: contextScore,
      hybrid,
    };
  }

  public computeBordaScores(
    candidates: MediaEntity[],
    context: ScoringContext,
    options: { m?: number; cfWeight?: number; cbWeight?: number } = {}
  ): Array<{
    candidate: MediaEntity;
    score: number;
    bordaRaw: number;
    explanationCode: ExplanationCode;
    matchReason: string;
  }> {
    const m = options.m ?? 50;
    const cfWeight = options.cfWeight ?? 0.6;
    const cbWeight = options.cbWeight ?? 0.4;
    const isWarmReady =
      context.artifacts.isReady &&
      context.userRatingsMap.size >=
        SwitchingHybridOrchestrator.COLD_START_THRESHOLD;

    const evaluated = candidates.map((candidate) => {
      const cbRes = this.deps.tfidf.score(candidate, context);
      const bayesianRes = this.deps.baseline.scoreBayesianPrior(
        candidate,
        context
      );

      let cfScore: number;
      let cfRes: StrategyScoreResult;
      if (isWarmReady) {
        const svd = this.deps.funkSvd.score(candidate, context);
        const iknn = this.deps.itemKnn.score(candidate, context);
        const uknn = this.deps.userKnn.score(candidate, context);
        cfScore = (0.35 * svd.score + 0.25 * iknn.score + 0.15 * uknn.score) / 0.75;
        const bestCf = [
          { w: 0.35, res: svd },
          { w: 0.25, res: iknn },
          { w: 0.15, res: uknn },
        ].sort((a, b) => b.w * b.res.score - a.w * a.res.score)[0].res;
        cfRes = { ...bestCf, score: cfScore };
      } else {
        cfScore = bayesianRes.score;
        cfRes = bayesianRes;
      }

      return {
        candidate,
        cfScore,
        cbScore: cbRes.score,
        cfRes,
        cbRes,
        bayesianRes,
      };
    });

    const cfOrder = [...evaluated]
      .sort((a, b) => b.cfScore - a.cfScore || a.candidate.id - b.candidate.id)
      .slice(0, m);
    const cbOrder = [...evaluated]
      .sort((a, b) => b.cbScore - a.cbScore || a.candidate.id - b.candidate.id)
      .slice(0, m);

    const cfRankMap = new Map<number, number>(
      cfOrder.map((entry, idx) => [entry.candidate.id, idx])
    );
    const cbRankMap = new Map<number, number>(
      cbOrder.map((entry, idx) => [entry.candidate.id, idx])
    );

    const denom = m * (cfWeight + cbWeight);

    return evaluated
      .map((entry) => {
        const rankCf = cfRankMap.get(entry.candidate.id);
        const rankCb = cbRankMap.get(entry.candidate.id);
        const cfPts = rankCf !== undefined ? Math.max(0, m - rankCf) : 0;
        const cbPts = rankCb !== undefined ? Math.max(0, m - rankCb) : 0;
        const bordaRaw = cfWeight * cfPts + cbWeight * cbPts;
        const score =
          denom > 0 ? Math.max(0, Math.min(1, bordaRaw / denom)) : 0;

        const explained = this.deps.explainer.explainContribution(
          [
            this.toContribution(cfWeight, entry.cfRes),
            this.toContribution(cbWeight, entry.cbRes),
          ],
          {
            communityRating: this.resolveFallbackCommunityRating(
              entry.candidate,
              context,
              entry.bayesianRes
            ),
          }
        );

        return {
          candidate: entry.candidate,
          score,
          bordaRaw,
          explanationCode: explained.code,
          matchReason: explained.text,
        };
      })
      .sort((a, b) => b.score - a.score || a.candidate.id - b.candidate.id);
  }
}
