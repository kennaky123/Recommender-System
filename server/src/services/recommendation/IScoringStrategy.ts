import { MediaEntity } from '../../domain/MediaEntity';
import {
  ExplanationCode,
  MoodTag,
  PlaybackDevice,
  TimeBucket,
} from '../../domain/types';
import { SeedPreferenceItem, UserEntity } from '../../domain/UserEntity';
import { ModelArtifactSnapshot } from '../../repositories/interfaces/RepositoryInterfaces';

export const RATING_MIN = 0.5;
export const RATING_MAX = 5.0;

export function clipRating(score: number): number {
  if (!Number.isFinite(score)) return 3.0;
  return Math.max(RATING_MIN, Math.min(RATING_MAX, score));
}

export function normalizeRatingScore(predictedRating: number): number {
  const clipped = clipRating(predictedRating);
  return (clipped - RATING_MIN) / (RATING_MAX - RATING_MIN);
}

export function resolveTimeBucket(clientHour: number): TimeBucket {
  const hour = Number.isFinite(clientHour)
    ? ((Math.floor(clientHour) % 24) + 24) % 24
    : new Date().getHours();
  if (hour >= 5 && hour <= 11) return 'morning';
  if (hour >= 12 && hour <= 17) return 'afternoon';
  if (hour >= 18 && hour <= 21) return 'evening';
  return 'late_night';
}

export interface MediaRatingStats {
  avg: number;
  count: number;
  bayesian: number;
}

export interface ScoringContextPayload {
  timeBucket: TimeBucket;
  clientHour: number;
  device: PlaybackDevice;
  mood: MoodTag;
}

export interface FoldedSvdUserState {
  userBias: number;
  latentFactors: Float32Array;
  folded: boolean;
}

export interface ScoringContext {
  user: UserEntity;
  mood: MoodTag;
  anchorMedia?: MediaEntity;
  userPreferenceVector: Map<string, number>;
  likedSeedItems: SeedPreferenceItem[];
  featureVectors: Map<number, Map<string, number>>;
  itemVectors: Map<number, Map<number, number>>;
  avgMap: Map<number, MediaRatingStats>;
  artifacts: ModelArtifactSnapshot;
  contextPayload: ScoringContextPayload;
  userRatingsMap: Map<number, number>;
  userMean?: number;
  itemRatings: Map<number, Map<number, number>>;
  userMeans: Map<number, number>;
  globalMean: number;
  mediaById?: Map<number, MediaEntity>;
  svdFoldedUserCache?: Map<number, FoldedSvdUserState>;
  tfidfUserProfileCache?: Map<number, Map<string, number>>;
}

export interface StrategyScoreResult {
  score: number;
  rawPredictedRating?: number;
  explanationCode?: ExplanationCode;
  anchorTitle?: string;
  sharedGenre?: string;
  genre?: string;
  communityRating?: number;
  reason?: string;
  boost?: boolean;
}

/**
 * Open/Closed Principle (OCP):
 * Strategies compute both normalized scores and optional human-readable explanations.
 */
export interface IScoringStrategy {
  readonly name: string;
  readonly weight: number;
  score(candidate: MediaEntity, context: ScoringContext): StrategyScoreResult;
}

export class VectorMath {
  public static cosineSimilarity<K>(
    a: Map<K, number>,
    b: Map<K, number>
  ): number {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (const val of a.values()) normA += val * val;
    for (const val of b.values()) normB += val * val;
    if (normA === 0 || normB === 0) return 0;

    const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
    for (const [key, valA] of smaller.entries()) {
      const valB = larger.get(key);
      if (valB !== undefined) {
        dot += valA * valB;
      }
    }
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  public static dotFloat32(
    a: ArrayLike<number>,
    b: ArrayLike<number>
  ): number {
    const len = Math.min(a.length, b.length);
    let sum = 0;
    for (let i = 0; i < len; i += 1) {
      sum += a[i] * b[i];
    }
    return sum;
  }
}
