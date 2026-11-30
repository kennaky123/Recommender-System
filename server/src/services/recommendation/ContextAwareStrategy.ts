import { MediaEntity } from '../../domain/MediaEntity';
import {
  IScoringStrategy,
  ScoringContext,
  StrategyScoreResult,
} from './IScoringStrategy';

/**
 * Passive Context-Aware scorer (TDD §3.9): adjusts around neutral 0.5 for timeBucket, device, and mood.
 */
export class ContextAwareStrategy implements IScoringStrategy {
  public readonly name = 'context_aware';
  public readonly weight: number;

  public constructor(weight = 0.1) {
    this.weight = weight;
  }

  public score(
    candidate: MediaEntity,
    context: ScoringContext
  ): StrategyScoreResult {
    const { timeBucket, device } = context.contextPayload;
    const activeMood = context.mood ?? context.contextPayload.mood;

    let score = 0.5;
    const preferCompact =
      timeBucket === 'late_night' || device === 'CREW TABLET';

    if (preferCompact) {
      if (candidate.runtimeMinutes <= 115) {
        score += 0.08;
      } else if (candidate.runtimeMinutes > 150) {
        score -= 0.05;
      }
    }

    const cabin8kBoost =
      device === 'CABIN DISPLAY 8K' &&
      (candidate.resolution === '8K' || candidate.moods.includes('epic'));
    if (cabin8kBoost) {
      score += 0.06;
    }

    if (activeMood !== 'all' && candidate.matchesMood(activeMood)) {
      score += 0.12;
    }

    score = Math.max(0, Math.min(1, score));

    if (timeBucket === 'late_night' && candidate.runtimeMinutes <= 115) {
      return {
        score,
        explanationCode: 'CONTEXT_LATE_NIGHT',
      };
    }

    if (cabin8kBoost) {
      return {
        score,
        explanationCode: 'CONTEXT_CABIN_8K',
      };
    }

    return { score };
  }
}
