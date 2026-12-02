export type MediaType = 'movie' | 'tv';
export type ProviderName =
  | 'NETFLIX'
  | 'HBOmax'
  | 'Disney+'
  | 'sky cinema'
  | 'sky one';
export type MoodTag =
  | 'all'
  | 'dramatic'
  | 'intense'
  | 'fun'
  | 'calm'
  | 'mind-bending'
  | 'epic';
export type UserRole = 'user' | 'researcher' | 'admin';
export type NavCategory = 'home' | 'films' | 'shows';
export type CatalogSort = 'popular' | 'newest' | 'title';
export type TimeBucket = 'morning' | 'afternoon' | 'evening' | 'late_night';
export type PlaybackDevice =
  | 'CABIN DISPLAY 8K'
  | 'CREW TABLET'
  | 'SPACE-X VR HEADSET';
export type ExplanationCode =
  | 'BECAUSE_RATED_HIGH'
  | 'PEERS_SIMILAR_TASTE'
  | 'ONBOARDING_MATCH'
  | 'CONTEXT_LATE_NIGHT'
  | 'CONTEXT_CABIN_8K'
  | 'HIDDEN_GEM_DISCOVERY'
  | 'POPULAR_BASELINE';

const VALID_MOOD_TAGS = new Set<MoodTag>([
  'all',
  'dramatic',
  'intense',
  'fun',
  'calm',
  'mind-bending',
  'epic',
]);

export function normalizeUserRole(value: unknown): UserRole {
  if (value === 'user' || value === 'researcher' || value === 'admin') {
    return value;
  }
  return 'user';
}

export function normalizeMoodTags(values: unknown): MoodTag[] {
  if (!Array.isArray(values)) return [];
  const result: MoodTag[] = [];
  for (const item of values) {
    if (typeof item === 'string' && VALID_MOOD_TAGS.has(item as MoodTag)) {
      result.push(item as MoodTag);
    }
  }
  return result;
}

export interface Episode {
  season: number;
  episode: number;
  title: string;
  runtimeMinutes: number;
  synopsis: string;
  backdropUrl: string;
}

export interface MovieDTO {
  id: number;
  movielensId?: number | null;
  tmdbId: number;
  imdbId?: string | null;
  mediaType: MediaType;
  title: string;
  provider: ProviderName;
  year: number;
  runtimeMinutes: number;
  ageRating: string;
  resolution: '8K' | '4K' | 'HD';
  genres: string[];
  tags: string[];
  moods: MoodTag[];
  synopsis: string;
  backdropUrl: string;
  trailerYoutubeId?: string | null;
  seasonsCount?: number;
  episodes?: Episode[];
  source?: 'local' | 'movielens' | 'tmdb';
}

export interface UserProfile {
  id: number;
  name: string;
  email?: string | null;
  avatarUrl: string;
  role: UserRole;
  onboardingCompleted: boolean;
  preferredGenres: string[];
  preferredMoods: MoodTag[];
}

export interface AuthUserRecord {
  id: number;
  name: string;
  email: string;
  passwordHash: string;
  avatarUrl: string;
  role: UserRole;
  onboardingCompleted: boolean;
  preferredGenres: string[];
  preferredMoods: MoodTag[];
}

export interface PublicUserDTO {
  id: number;
  name: string;
  email: string;
  avatarUrl: string;
  role: UserRole;
  onboardingCompleted: boolean;
  preferredGenres: string[];
  preferredMoods: MoodTag[];
}

export interface AuthResponseDTO {
  token: string;
  user: PublicUserDTO;
}

export interface RatingRecord {
  userId: number;
  movieId: number;
  rating: number;
  ratedAt: string;
}

export interface WatchProgressRecord {
  userId: number;
  movieId: number;
  progressSeconds: number;
  durationSeconds: number;
  progressPercent: number;
  lastSeason: number;
  lastEpisode: number;
  completed?: boolean;
  updatedAt: string;
}

export interface RecommendedMovieDTO extends MovieDTO {
  matchScore: number;
  matchReason: string;
  userRating?: number;
  inMyList: boolean;
  progressPercent?: number;
  lastSeason?: number;
  lastEpisode?: number;
  communityRating: number;
  ratingCount: number;
  sessionId?: string;
  impressionId?: number;
  explanationCode?: ExplanationCode;
}

export interface RecommendationFeedDTO {
  heroFeatured: RecommendedMovieDTO;
  newForYou: RecommendedMovieDTO[];
  popularSuggestions: RecommendedMovieDTO[];
  becauseYouWatched: {
    anchorTitle: string;
    items: RecommendedMovieDTO[];
  } | null;
  continueWatching: RecommendedMovieDTO[];
  myList: RecommendedMovieDTO[];
  hiddenGems: RecommendedMovieDTO[];
  onboardingRequired?: boolean;
  storageMode: 'postgres' | 'memory-fallback';
  tmdbEnabled: boolean;
  engineStats: {
    totalMovies: number;
    totalRatings: number;
    userRatingsCount: number;
    weights: {
      contentBased: number;
      collaborative: number;
      popularityPrior: number;
    };
  };
}

export interface RecommendationContextInput {
  clientHour?: number;
  device?: PlaybackDevice;
  isAuthenticated?: boolean;
  skipTelemetry?: boolean;
}

export interface CritiqueRequestInput {
  userId?: number;
  baseMovieId?: number;
  genre?: string;
  mood?: MoodTag;
  maxRuntimeMinutes?: number;
  minYear?: number;
  preferHiddenGem?: boolean;
  limit?: number;
  clientHour?: number;
  device?: PlaybackDevice;
}

export interface CritiqueResponseDTO {
  sessionId: string;
  items: RecommendedMovieDTO[];
  relaxedConstraints: string[];
  totalMatchedBeforeRelax: number;
}

export interface SearchPaginatedParams {
  userId?: number;
  query?: string;
  mood?: MoodTag;
  genre?: string;
  mediaType?: 'all' | 'movie' | 'tv';
  sort?: CatalogSort;
  page?: number;
  limit?: number;
}

export interface PaginatedCatalogResult {
  items: RecommendedMovieDTO[];
  total: number;
  page: number;
  totalPages: number;
  tmdbEnabled?: boolean;
  source?: string;
}

export type RatingSource =
  | 'movielens'
  | 'explicit_ui'
  | 'onboarding'
  | 'persona_sim';

export type RecommendationPlacement =
  | 'home_hero'
  | 'home_for_you'
  | 'home_because_watched'
  | 'home_hidden_gems'
  | 'detail_similar'
  | 'discover_critique';

export type InteractionEventType =
  | 'click'
  | 'hover_focus'
  | 'play_start'
  | 'play_25'
  | 'play_50'
  | 'play_complete'
  | 'watchlist_add'
  | 'watchlist_remove'
  | 'rate'
  | 'critique_apply';

export type OnboardingCandidateDTO = Pick<
  MovieDTO,
  | 'id'
  | 'tmdbId'
  | 'mediaType'
  | 'title'
  | 'year'
  | 'runtimeMinutes'
  | 'genres'
  | 'moods'
  | 'backdropUrl'
  | 'synopsis'
> & {
  communityRating: number;
  ratingCount: number;
};

export interface OnboardingCompleteInput {
  skipped: boolean;
  preferredGenres: string[];
  preferredMoods: MoodTag[];
  ratings: Array<{ movieId: number; rating: number }>;
}

export interface TelemetryEventInput {
  movieId: number;
  sessionId?: string;
  impressionId?: number;
  eventType: InteractionEventType;
  eventValue?: number;
  contextPayload?: Record<string, unknown>;
}

export interface WatchProgressContext {
  device?: PlaybackDevice;
  timeBucket?: TimeBucket;
}

export interface RecommendationImpressionInput {
  movieId: number;
  position: number;
  predictedScore?: number | null;
  matchScore?: number | null;
  assignedTeam?: 'A' | 'B' | 'SINGLE';
  sourceAlgorithm: string;
  explanationCode?: string | null;
  explanationText?: string | null;
}

export interface RecommendationSessionInput {
  userId: number | null;
  placement: RecommendationPlacement;
  activeStrategy: string;
  contextPayload: {
    timeBucket?: TimeBucket;
    clientHour?: number;
    device?: PlaybackDevice | string;
    mood?: string;
    category?: string;
    critiqueApplied?: {
      maxRuntimeMinutes?: number;
      minYear?: number;
      preferHiddenGem?: boolean;
      genre?: string;
      mood?: string;
    };
  };
  interleavingConfig?: {
    method: 'team_draft';
    algoA: string;
    algoB: string;
    firstTurn: 'A' | 'B';
    listSize: number;
  } | null;
  impressions: RecommendationImpressionInput[];
}

export interface PersistedSessionResult {
  sessionId: string;
  impressionIdsByPosition: Map<number, number>;
}
