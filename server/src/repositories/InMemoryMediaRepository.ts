import {
  SEED_MOVIES,
  SEED_RATINGS,
  SEED_USERS,
  SEED_WATCHLIST,
  SEED_WATCH_HISTORY,
} from '../db/seedData';
import { MediaEntity } from '../domain/MediaEntity';
import { MediaFactory } from '../domain/MediaFactory';
import {
  AuthUserRecord,
  CatalogSort,
  MovieDTO,
  OnboardingCompleteInput,
  PaginatedCatalogResult,
  RatingRecord,
  RatingSource,
  RecommendedMovieDTO,
  SearchPaginatedParams,
  UserProfile,
  WatchProgressContext,
  WatchProgressRecord,
} from '../domain/types';
import { RatingValue, WatchProgressValue } from '../domain/ValueObjects';
import { BcryptPasswordHasher } from '../services/auth/BcryptPasswordHasher';
import { IMediaRepository } from './IMediaRepository';

/**
 * In-memory fallback repository behaviorally substitutable for PostgresMediaRepository (LSP).
 */
export class InMemoryMediaRepository implements IMediaRepository {
  private readonly mediaList: MediaEntity[];
  private readonly authUsers: AuthUserRecord[];
  private readonly ratings: RatingRecord[];
  private readonly watchlist = new Map<number, number[]>();
  private readonly watchHistory = new Map<number, WatchProgressRecord[]>();

  public constructor() {
    this.mediaList = SEED_MOVIES.map((dto) =>
      MediaFactory.fromDTO(structuredClone(dto))
    );
    const hasher = new BcryptPasswordHasher(10);
    this.authUsers = SEED_USERS.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.id === 1 ? 'claude@spacex.vod' : `crew${u.id}@spacex.vod`,
      passwordHash: u.id === 1 ? hasher.hash('SpaceX@2026') : '',
      avatarUrl: u.avatarUrl,
      role: u.role,
      onboardingCompleted: u.onboardingCompleted,
      preferredGenres: [...u.preferredGenres],
      preferredMoods: [...u.preferredMoods],
    }));
    this.ratings = structuredClone(SEED_RATINGS);

    for (const w of SEED_WATCHLIST) {
      const list = this.watchlist.get(w.userId) ?? [];
      list.push(w.movieId);
      this.watchlist.set(w.userId, list);
    }
    for (const h of SEED_WATCH_HISTORY) {
      const list = this.watchHistory.get(h.userId) ?? [];
      list.push({ ...h });
      this.watchHistory.set(h.userId, list);
    }
  }

  public getStorageMode(): 'memory-fallback' {
    return 'memory-fallback';
  }

  public async getCatalogCounts(): Promise<{
    movieCount: number;
    ratingCount: number;
  }> {
    return {
      movieCount: this.mediaList.length,
      ratingCount: this.ratings.length,
    };
  }

  public async getAllMedia(): Promise<MediaEntity[]> {
    return [...this.mediaList];
  }

  public async getMediaById(id: number): Promise<MediaEntity | null> {
    return this.mediaList.find((m) => m.id === id) ?? null;
  }

  public async searchPaginated(
    params: SearchPaginatedParams
  ): Promise<PaginatedCatalogResult> {
    const userId = params.userId ?? 1;
    const q = (params.query ?? '').trim().toLowerCase();
    const mood = params.mood ?? 'all';
    const genre = params.genre ?? 'ALL';
    const mediaType = params.mediaType ?? 'all';
    const sort: CatalogSort = params.sort ?? 'popular';
    const limit = Math.max(1, Math.min(60, params.limit ?? 24));
    const page = Math.max(1, params.page ?? 1);

    const filtered = this.mediaList.filter((m) => {
      const matchesQ =
        !q ||
        m.title.toLowerCase().includes(q) ||
        m.synopsis.toLowerCase().includes(q) ||
        m.genres.some((g) => g.toLowerCase().includes(q)) ||
        m.tags.some((t) => t.toLowerCase().includes(q)) ||
        m.provider.toLowerCase().includes(q);
      const matchesMood = m.matchesMood(mood);
      const matchesGenre = m.hasGenre(genre);
      const matchesMedia = mediaType === 'all' || m.mediaType === mediaType;
      return matchesQ && matchesMood && matchesGenre && matchesMedia;
    });

    const watchlistSet = new Set(this.watchlist.get(userId) ?? []);
    const userRatings = new Map(
      this.ratings.filter((r) => r.userId === userId).map((r) => [r.movieId, r.rating])
    );
    const histMap = new Map(
      (this.watchHistory.get(userId) ?? []).map((h) => [h.movieId, h])
    );

    const enriched: RecommendedMovieDTO[] = filtered.map((m) => {
      const rs = this.ratings.filter((r) => r.movieId === m.id);
      const cnt = rs.length;
      const avg = cnt > 0 ? rs.reduce((s, r) => s + r.rating, 0) / cnt : 4.2;
      const h = histMap.get(m.id);
      return {
        ...m.toDTO(),
        matchScore: Math.round(Math.min(99, 68 + (avg / 5) * 28)),
        matchReason:
          cnt > 0 ? `${avg.toFixed(1)}★ (${cnt} RATINGS)` : `TMDB #${m.tmdbId}`,
        userRating: userRatings.get(m.id),
        inMyList: watchlistSet.has(m.id),
        progressPercent: h?.progressPercent,
        lastSeason: h?.lastSeason,
        lastEpisode: h?.lastEpisode,
        communityRating: Number(avg.toFixed(2)),
        ratingCount: cnt,
      };
    });

    enriched.sort((a, b) => {
      if (sort === 'newest') return b.year - a.year;
      if (sort === 'title') return a.title.localeCompare(b.title);
      return b.ratingCount - a.ratingCount || a.id - b.id;
    });

    const total = enriched.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const start = (page - 1) * limit;
    return {
      items: enriched.slice(start, start + limit),
      total,
      page,
      totalPages,
    };
  }

  public async upsertExternalMedia(
    dto: Omit<MovieDTO, 'id'>
  ): Promise<MediaEntity> {
    const existing = this.mediaList.find(
      (m) => m.tmdbId === dto.tmdbId && m.mediaType === dto.mediaType
    );
    if (existing) return existing;
    const nextId = Math.max(0, ...this.mediaList.map((m) => m.id)) + 1;
    const created = MediaFactory.fromDTO({ ...dto, id: nextId });
    this.mediaList.push(created);
    return created;
  }

  public async updateMediaEnrichment(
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
  ): Promise<void> {
    const idx = this.mediaList.findIndex((m) => m.id === id);
    if (idx >= 0) {
      const merged = { ...this.mediaList[idx].toDTO(), ...fields };
      this.mediaList[idx] = MediaFactory.fromDTO(merged);
    }
  }

  public async getAllRatings(): Promise<RatingRecord[]> {
    return [...this.ratings];
  }

  public async getUserRatings(userId: number): Promise<RatingRecord[]> {
    return this.ratings
      .filter((r) => r.userId === userId)
      .sort((a, b) => b.ratedAt.localeCompare(a.ratedAt));
  }

  public async upsertRating(
    userId: number,
    movieId: number,
    rating: number,
    _source: RatingSource = 'explicit_ui'
  ): Promise<void> {
    const normalized = RatingValue.create(rating);
    const now = new Date().toISOString();
    const idx = this.ratings.findIndex(
      (r) => r.userId === userId && r.movieId === movieId
    );
    if (idx >= 0) {
      this.ratings[idx] = { userId, movieId, rating: normalized.value, ratedAt: now };
    } else {
      this.ratings.push({ userId, movieId, rating: normalized.value, ratedAt: now });
    }
  }

  public async getWatchlist(userId: number): Promise<number[]> {
    return [...(this.watchlist.get(userId) ?? [])];
  }

  public async toggleWatchlist(userId: number, movieId: number): Promise<boolean> {
    const current = this.watchlist.get(userId) ?? [];
    if (current.includes(movieId)) {
      this.watchlist.set(
        userId,
        current.filter((id) => id !== movieId)
      );
      return false;
    }
    this.watchlist.set(userId, [movieId, ...current]);
    return true;
  }

  public async getWatchHistory(userId: number): Promise<WatchProgressRecord[]> {
    const list = this.watchHistory.get(userId) ?? [];
    return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public async upsertWatchProgress(
    userId: number,
    movieId: number,
    progressSeconds: number,
    durationSeconds: number,
    season = 1,
    episode = 1,
    _context?: WatchProgressContext
  ): Promise<WatchProgressRecord> {
    const progress = WatchProgressValue.create(progressSeconds, durationSeconds);
    const list = this.watchHistory.get(userId) ?? [];
    const idx = list.findIndex((h) => h.movieId === movieId);
    const prev = idx >= 0 ? list[idx] : undefined;
    const record: WatchProgressRecord = {
      userId,
      movieId,
      progressSeconds: progress.progressSeconds,
      durationSeconds: progress.durationSeconds,
      progressPercent: progress.progressPercent,
      lastSeason: season,
      lastEpisode: episode,
      completed: progress.progressPercent >= 90 || Boolean(prev?.completed),
      updatedAt: new Date().toISOString(),
    };
    if (idx >= 0) {
      list[idx] = record;
    } else {
      list.unshift(record);
    }
    this.watchHistory.set(userId, list);
    return record;
  }

  public async completeOnboarding(
    userId: number,
    input: OnboardingCompleteInput
  ): Promise<UserProfile> {
    let target = this.authUsers.find((u) => u.id === userId);
    if (!target) {
      target = {
        id: userId,
        name: `Crew #${userId}`,
        email: `crew${userId}@spacex.vod`,
        passwordHash: '',
        avatarUrl: '/backdrops/claude-patterson.jpg',
        role: 'user',
        onboardingCompleted: false,
        preferredGenres: [],
        preferredMoods: [],
      };
      this.authUsers.push(target);
    }

    target.onboardingCompleted = true;
    if (!input.skipped) {
      target.preferredGenres = [...input.preferredGenres];
      target.preferredMoods = input.preferredMoods.filter((m) => m !== 'all');
      const existingMovieIds = new Set(this.mediaList.map((m) => m.id));
      for (const item of input.ratings) {
        if (existingMovieIds.has(item.movieId)) {
          await this.upsertRating(userId, item.movieId, item.rating, 'onboarding');
        }
      }
    }

    return {
      id: target.id,
      name: target.name,
      email: target.email,
      avatarUrl: target.avatarUrl,
      role: target.role,
      onboardingCompleted: target.onboardingCompleted,
      preferredGenres: [...target.preferredGenres],
      preferredMoods: [...target.preferredMoods],
    };
  }

  private cloneAuthUser(u: AuthUserRecord): AuthUserRecord {
    return {
      ...u,
      preferredGenres: [...u.preferredGenres],
      preferredMoods: [...u.preferredMoods],
    };
  }

  public async getUserProfile(userId: number): Promise<UserProfile> {
    const u = this.authUsers.find((x) => x.id === userId) ?? this.authUsers[0];
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      avatarUrl: u.avatarUrl,
      role: u.role,
      onboardingCompleted: u.onboardingCompleted,
      preferredGenres: [...u.preferredGenres],
      preferredMoods: [...u.preferredMoods],
    };
  }

  public async findUserByEmail(email: string): Promise<AuthUserRecord | null> {
    const lower = email.trim().toLowerCase();
    const found = this.authUsers.find((u) => u.email.toLowerCase() === lower);
    return found ? this.cloneAuthUser(found) : null;
  }

  public async findUserById(id: number): Promise<AuthUserRecord | null> {
    const found = this.authUsers.find((u) => u.id === id);
    return found ? this.cloneAuthUser(found) : null;
  }

  public async createAuthUser(input: {
    name: string;
    email: string;
    passwordHash: string;
    avatarUrl: string;
  }): Promise<AuthUserRecord> {
    const nextId = Math.max(0, ...this.authUsers.map((u) => u.id)) + 1;
    const created: AuthUserRecord = {
      id: nextId,
      name: input.name,
      email: input.email,
      passwordHash: input.passwordHash,
      avatarUrl: input.avatarUrl,
      role: 'user',
      onboardingCompleted: false,
      preferredGenres: [],
      preferredMoods: [],
    };
    this.authUsers.push(created);
    return this.cloneAuthUser(created);
  }
}
