import { MediaEntity } from '../../domain/MediaEntity';
import {
  AuthUserRecord,
  MovieDTO,
  OnboardingCompleteInput,
  PaginatedCatalogResult,
  PersistedSessionResult,
  RatingRecord,
  RatingSource,
  RecommendationSessionInput,
  SearchPaginatedParams,
  TelemetryEventInput,
  UserProfile,
  WatchProgressContext,
  WatchProgressRecord,
} from '../../domain/types';

/**
 * Interface Segregation Principle (ISP):
 * Narrow role-based repository contracts so services depend only on the operations they use.
 */
export interface IStorageStatusProvider {
  getStorageMode(): 'postgres' | 'memory-fallback';
  getCatalogCounts(): Promise<{ movieCount: number; ratingCount: number }>;
}

export interface IMediaCatalogRepository {
  getAllMedia(): Promise<MediaEntity[]>;
  getMediaById(id: number): Promise<MediaEntity | null>;
  searchPaginated(params: SearchPaginatedParams): Promise<PaginatedCatalogResult>;
  upsertExternalMedia(dto: Omit<MovieDTO, 'id'>): Promise<MediaEntity>;
  updateMediaEnrichment(
    id: number,
    fields: Partial<
      Pick<
        MovieDTO,
        | 'backdropUrl'
        | 'synopsis'
        | 'runtimeMinutes'
        | 'trailerYoutubeId'
        | 'seasonsCount'
      >
    >
  ): Promise<void>;
}

export interface IRatingRepository {
  getAllRatings(): Promise<RatingRecord[]>;
  getUserRatings(userId: number): Promise<RatingRecord[]>;
  upsertRating(
    userId: number,
    movieId: number,
    rating: number,
    source?: RatingSource
  ): Promise<void>;
}

export interface IWatchlistRepository {
  getWatchlist(userId: number): Promise<number[]>;
  toggleWatchlist(userId: number, movieId: number): Promise<boolean>;
}

export interface IWatchHistoryRepository {
  getWatchHistory(userId: number): Promise<WatchProgressRecord[]>;
  upsertWatchProgress(
    userId: number,
    movieId: number,
    progressSeconds: number,
    durationSeconds: number,
    season?: number,
    episode?: number,
    context?: WatchProgressContext
  ): Promise<WatchProgressRecord>;
}

export interface IOnboardingRepository {
  completeOnboarding(
    userId: number,
    input: OnboardingCompleteInput
  ): Promise<UserProfile>;
}

export interface ITelemetryRepository {
  recordSessionWithImpressions(
    input: RecommendationSessionInput
  ): Promise<PersistedSessionResult>;
  logEvents(
    userId: number | null,
    events: TelemetryEventInput[]
  ): Promise<number>;
}

export interface IUserProfileRepository {
  getUserProfile(userId: number): Promise<UserProfile>;
}

export interface IAuthUserRepository {
  findUserByEmail(email: string): Promise<AuthUserRecord | null>;
  findUserById(id: number): Promise<AuthUserRecord | null>;
  createAuthUser(input: {
    name: string;
    email: string;
    passwordHash: string;
    avatarUrl: string;
  }): Promise<AuthUserRecord>;
}

export const MODEL_TYPES = [
  'baseline_bias',
  'user_knn',
  'item_knn',
  'funk_svd',
  'slope_one',
  'tfidf_cb',
] as const;

export type ModelType = (typeof MODEL_TYPES)[number];

export interface GlobalModelStatsRecord {
  globalMean: number;
  totalRatings: number;
  bayesianM: number;
}

export interface UserBiasRecord {
  userMean: number;
  userBias: number;
  ratingCount: number;
}

export interface ItemBiasRecord {
  itemMean: number;
  itemBias: number;
  ratingCount: number;
}

export type UserFactorRecord = UserBiasRecord & {
  latentFactors: Float32Array | null;
};

export type ItemFactorRecord = ItemBiasRecord & {
  latentFactors: Float32Array | null;
};

export interface ItemSimilarityNeighbor {
  neighborMovieId: number;
  similarityScore: number;
  coRatingCount: number;
  rankOrder: number;
}

export interface SlopeOneDeviation {
  neighborMovieId: number;
  dev: number;
  coRatingCount: number;
  rankOrder: number;
}

export interface UserSimilarityNeighbor {
  neighborUserId: number;
  similarityScore: number;
  coRatingCount: number;
  rankOrder: number;
}

export interface ModelArtifactSnapshot {
  loadedAt: number;
  isReady: boolean;
  activeVersions: Partial<Record<ModelType, string>>;
  activeVersionIds: Partial<Record<ModelType, number>>;
  globalStats: GlobalModelStatsRecord | null;
  svdGlobalStats: GlobalModelStatsRecord | null;
  baselineUserBiases: Map<number, UserBiasRecord>;
  baselineItemBiases: Map<number, ItemBiasRecord>;
  userFactors: Map<number, UserFactorRecord>;
  itemFactors: Map<number, ItemFactorRecord>;
  itemSimilarities: Map<number, ItemSimilarityNeighbor[]>;
  slopeOneDevs: Map<number, SlopeOneDeviation[]>;
  userSimilarities: Map<number, UserSimilarityNeighbor[]>;
  tfidfTerms: Map<number, Map<string, number>>;
}

export interface IModelArtifactRepository {
  loadActiveSnapshot(): Promise<ModelArtifactSnapshot | null>;
}
