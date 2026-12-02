import { z } from 'zod';
import { ValidationIssue } from './RequestValidationError';

export function formatZodIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.join('.') : 'root',
    message: issue.message,
  }));
}

function emptyToUndefined(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  return value;
}

function parseEnvBoolean(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === '') return undefined;
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
      return true;
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'no') {
      return false;
    }
    return value;
  }
  return value;
}

function optionalPositiveInt(defaultVal: number, maxVal?: number) {
  let numSchema = z.coerce.number().int().positive();
  if (maxVal !== undefined) {
    numSchema = numSchema.max(maxVal);
  }
  return z.preprocess(emptyToUndefined, numSchema.default(defaultVal));
}

function optionalEnum<T extends [string, ...string[]]>(
  enumSchema: z.ZodEnum<T>,
  defaultVal: T[number]
) {
  return z.preprocess(emptyToUndefined, enumSchema.default(defaultVal));
}

function optionalTrimmedString(defaultVal: string) {
  return z.preprocess(
    emptyToUndefined,
    z.string().trim().min(1).default(defaultVal)
  );
}

export const moodTagSchema = z.enum([
  'all',
  'dramatic',
  'intense',
  'fun',
  'calm',
  'mind-bending',
  'epic',
]);

export const navCategorySchema = z.enum(['home', 'films', 'shows']);

export const playbackDeviceSchema = z.enum([
  'CABIN DISPLAY 8K',
  'CREW TABLET',
  'SPACE-X VR HEADSET',
]);

export const catalogCategorySchema = z.enum(['all', 'films', 'shows']);
export const mediaTypeFilterSchema = z.enum(['all', 'movie', 'tv']);
export const catalogSortSchema = z.enum(['popular', 'newest', 'title']);
export const catalogSourceSchema = z.enum(['auto', 'postgres', 'tmdb']);
export const interleavingPlacementSchema = z.enum([
  'home_hero',
  'home_for_you',
  'home_because_watched',
  'home_hidden_gems',
  'detail_similar',
  'discover_critique',
]);

/**
 * Runtime environment schema validated during AppConfig initialization.
 */
export const envSchema = z.object({
  PORT: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().positive().default(5050)
  ),
  DATABASE_URL: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .trim()
      .min(1)
      .default('postgresql://spacex:spacex_secret@localhost:5433/spacex_vod')
  ),
  TMDB_API_KEY: z.string().trim().default(''),
  TMDB_ACCESS_TOKEN: z.string().trim().default(''),
  JWT_SECRET: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .trim()
      .min(1)
      .default('spacex_vod_dev_jwt_secret_change_me')
  ),
  JWT_EXPIRES_IN: z.preprocess(
    emptyToUndefined,
    z.string().trim().min(1).default('7d')
  ),
  INTERNAL_API_TOKEN: z.string().trim().default('spacex_internal_dev_token'),
  INTERLEAVING_ENABLED: z.preprocess(parseEnvBoolean, z.boolean().default(false)),
  INTERLEAVING_PLACEMENT: optionalEnum(
    interleavingPlacementSchema,
    'home_for_you'
  ),
  INTERLEAVING_ALGO_A: optionalTrimmedString('switching_hybrid_mmr'),
  INTERLEAVING_ALGO_B: optionalTrimmedString('funk_svd'),
});

export const registerBodySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Name must be at least 2 characters')
    .max(60, 'Name must be under 60 characters'),
  email: z.string().trim().email('Please enter a valid email address'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .regex(/[A-Z]/, 'Password must include an uppercase letter')
    .regex(/[0-9]/, 'Password must include a number'),
});

export const loginBodySchema = z.object({
  email: z.string().trim().email('Please enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

export const listMoviesQuerySchema = z.object({
  page: optionalPositiveInt(1),
  limit: optionalPositiveInt(24, 60),
});

export const catalogQuerySchema = z.object({
  userId: optionalPositiveInt(1),
  category: optionalEnum(catalogCategorySchema, 'all'),
  mediaType: optionalEnum(mediaTypeFilterSchema, 'all'),
  genre: optionalTrimmedString('ALL'),
  mood: optionalEnum(moodTagSchema, 'all'),
  sort: optionalEnum(catalogSortSchema, 'popular'),
  page: optionalPositiveInt(1),
  limit: optionalPositiveInt(24, 60),
  source: optionalEnum(catalogSourceSchema, 'auto'),
});

export const searchQuerySchema = z.object({
  userId: optionalPositiveInt(1),
  q: z.string().optional().default(''),
  mood: optionalEnum(moodTagSchema, 'all'),
  genre: optionalTrimmedString('ALL'),
  mediaType: optionalEnum(mediaTypeFilterSchema, 'all'),
  page: optionalPositiveInt(1),
  limit: optionalPositiveInt(24, 60),
});

export const ensureMovieBodySchema = z.object({
  tmdbId: z.coerce
    .number()
    .int()
    .positive('tmdbId must be a positive integer'),
  title: z.string().trim().min(1, 'title is required'),
  movielensId: z.coerce.number().int().nullable().optional(),
  imdbId: z.string().nullable().optional(),
  mediaType: z.enum(['movie', 'tv']).optional(),
  provider: z
    .enum(['NETFLIX', 'HBOmax', 'Disney+', 'sky cinema', 'sky one'])
    .optional(),
  year: z.coerce.number().int().min(1880).max(2100).optional(),
  runtimeMinutes: z.coerce.number().int().positive().optional(),
  ageRating: z.string().optional(),
  resolution: z.enum(['8K', '4K', 'HD']).optional(),
  genres: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  moods: z.array(moodTagSchema).optional(),
  synopsis: z.string().optional(),
  backdropUrl: z.string().optional(),
  trailerYoutubeId: z.string().nullable().optional(),
  seasonsCount: z.coerce.number().int().positive().optional(),
  episodes: z
    .array(
      z.object({
        season: z.number(),
        episode: z.number(),
        title: z.string(),
        runtimeMinutes: z.number(),
        synopsis: z.string(),
        backdropUrl: z.string(),
      })
    )
    .optional(),
});

export const movieIdParamSchema = z.object({
  id: z.coerce.number().int().positive('Invalid movie id'),
});

export const similarMoviesQuerySchema = z.object({
  userId: optionalPositiveInt(1),
  limit: optionalPositiveInt(6, 24),
});

export const recommendationsQuerySchema = z.object({
  userId: optionalPositiveInt(1),
  mood: optionalEnum(moodTagSchema, 'all'),
  category: optionalEnum(navCategorySchema, 'home'),
  clientHour: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).max(23).optional()
  ),
  device: z.preprocess(emptyToUndefined, playbackDeviceSchema.optional()),
});

export const critiqueBodySchema = z.object({
  userId: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().positive().optional()
  ),
  baseMovieId: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().positive().optional()
  ),
  genre: z.preprocess(
    emptyToUndefined,
    z.string().trim().min(1).max(60).optional()
  ),
  mood: z.preprocess(emptyToUndefined, moodTagSchema.optional()),
  maxRuntimeMinutes: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(45).max(240).optional()
  ),
  minYear: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1950).max(2030).optional()
  ),
  preferHiddenGem: z.preprocess(emptyToUndefined, z.boolean().optional()),
  limit: optionalPositiveInt(12, 24),
  clientHour: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).max(23).optional()
  ),
  device: z.preprocess(emptyToUndefined, playbackDeviceSchema.optional()),
});

export const userIdParamSchema = z.object({
  userId: z.coerce.number().int().positive('Invalid userId'),
});

export const watchlistToggleParamsSchema = z.object({
  userId: z.coerce.number().int().positive('Invalid userId'),
  movieId: z.coerce.number().int().positive('Invalid movieId'),
});

export const submitRatingBodySchema = z.object({
  movieId: z.coerce
    .number()
    .int()
    .positive('movieId must be a positive integer'),
  rating: z.coerce
    .number()
    .min(0.5, 'rating must be between 0.5 and 5.0')
    .max(5, 'rating must be between 0.5 and 5.0'),
  sessionId: z.preprocess(emptyToUndefined, z.string().uuid().optional()),
  impressionId: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().positive().optional()
  ),
});

export const watchProgressBodySchema = z.object({
  movieId: z.coerce
    .number()
    .int()
    .positive('movieId must be a positive integer'),
  progressSeconds: z.coerce
    .number()
    .min(0, 'progressSeconds must be >= 0'),
  durationSeconds: z.coerce
    .number()
    .positive('durationSeconds must be > 0'),
  season: optionalPositiveInt(1),
  episode: optionalPositiveInt(1),
  device: z.preprocess(emptyToUndefined, playbackDeviceSchema.optional()),
  clientHour: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).max(23).optional()
  ),
  sessionId: z.preprocess(emptyToUndefined, z.string().uuid().optional()),
  impressionId: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().positive().optional()
  ),
});

export const interactionEventTypeSchema = z.enum([
  'click',
  'hover_focus',
  'play_start',
  'play_25',
  'play_50',
  'play_complete',
  'watchlist_add',
  'watchlist_remove',
  'rate',
  'critique_apply',
]);

export const onboardingCompleteBodySchema = z
  .object({
    skipped: z.boolean().default(false),
    preferredGenres: z
      .array(z.string().trim().min(1).max(60))
      .max(12)
      .default([]),
    preferredMoods: z.array(moodTagSchema).max(6).default([]),
    ratings: z
      .array(
        z.object({
          movieId: z.coerce.number().int().positive(),
          rating: z.coerce.number().min(0.5).max(5.0),
        })
      )
      .max(24)
      .default([]),
  })
  .superRefine((val, ctx) => {
    const distinctGenres = new Set(
      val.preferredGenres.map((g) => g.trim().toLowerCase()).filter(Boolean)
    );
    if (!val.skipped && distinctGenres.size < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['preferredGenres'],
        message: 'Select at least 2 distinct preferred genres or skip onboarding',
      });
    }
  })
  .transform((val) => {
    const dedupedRatings = new Map<number, number>();
    for (const item of val.ratings) {
      dedupedRatings.set(item.movieId, item.rating);
    }
    const uniqueRatings = Array.from(dedupedRatings.entries())
      .slice(0, 12)
      .map(([movieId, rating]) => ({ movieId, rating }));
    const genreMap = new Map<string, string>();
    for (const g of val.preferredGenres) {
      const trimmed = g.trim();
      const key = trimmed.toLowerCase();
      if (trimmed && !genreMap.has(key)) {
        genreMap.set(key, trimmed);
      }
    }
    return {
      skipped: val.skipped,
      preferredGenres: Array.from(genreMap.values()),
      preferredMoods: Array.from(
        new Set(val.preferredMoods.filter((m) => m !== 'all'))
      ),
      ratings: uniqueRatings,
    };
  });

export const telemetryEventItemSchema = z.object({
  movieId: z.coerce.number().int().positive(),
  sessionId: z.preprocess(emptyToUndefined, z.string().uuid().optional()),
  impressionId: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().positive().optional()
  ),
  eventType: interactionEventTypeSchema,
  eventValue: z.preprocess(
    emptyToUndefined,
    z.coerce.number().finite().optional()
  ),
  contextPayload: z.record(z.unknown()).optional(),
});

export const telemetryEventsBodySchema = z.preprocess(
  (raw) => {
    if (
      raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      !('events' in raw) &&
      ('movieId' in raw || 'eventType' in raw)
    ) {
      return { events: [raw] };
    }
    return raw;
  },
  z.object({
    events: z.array(telemetryEventItemSchema).min(1).max(100),
  })
);
