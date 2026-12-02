import {
  PlaybackDevice,
  RecommendationFeedDTO,
  WatchProgressRecord,
} from '../domain/types';
import {
  IMediaCatalogRepository,
  IRatingRepository,
  IStorageStatusProvider,
  ITelemetryRepository,
  IUserProfileRepository,
  IWatchHistoryRepository,
  IWatchlistRepository,
} from '../repositories/interfaces/RepositoryInterfaces';
import {
  IRecommendationCacheInvalidator,
  IRecommendationService,
  IUserActivityService,
} from './interfaces/ServiceInterfaces';
import { resolveTimeBucket } from './recommendation/IScoringStrategy';

export interface UserActivityServiceDeps {
  storageStatus: IStorageStatusProvider;
  catalogRepo: IMediaCatalogRepository;
  ratingRepo: IRatingRepository;
  watchlistRepo: IWatchlistRepository;
  watchHistoryRepo: IWatchHistoryRepository;
  userProfileRepo: IUserProfileRepository;
  telemetryRepo?: ITelemetryRepository;
  recommender: IRecommendationService;
  cacheInvalidator: IRecommendationCacheInvalidator;
}

/**
 * Application service managing user profile, ratings, watchlist, and playback progress (ISP + DIP).
 */
export class UserActivityService implements IUserActivityService {
  private readonly deps: UserActivityServiceDeps;

  public constructor(deps: UserActivityServiceDeps) {
    this.deps = deps;
  }

  public async getProfileSummary(userId: number) {
    const [profile, ratings, watchlist, watchHistory] = await Promise.all([
      this.deps.userProfileRepo.getUserProfile(userId),
      this.deps.ratingRepo.getUserRatings(userId),
      this.deps.watchlistRepo.getWatchlist(userId),
      this.deps.watchHistoryRepo.getWatchHistory(userId),
    ]);

    const ratedTitles = await Promise.all(
      ratings.map(async (r) => {
        const media = await this.deps.catalogRepo.getMediaById(r.movieId);
        return {
          ...r,
          movieTitle: media?.title ?? `Movie #${r.movieId}`,
        };
      })
    );

    return {
      profile,
      storageMode: this.deps.storageStatus.getStorageMode(),
      ratings: ratedTitles,
      watchlistCount: watchlist.length,
      watchHistoryCount: watchHistory.length,
    };
  }

  public async getWatchlist(userId: number): Promise<number[]> {
    return this.deps.watchlistRepo.getWatchlist(userId);
  }

  public async toggleWatchlist(
    userId: number,
    movieId: number
  ): Promise<{ inMyList: boolean; feed: RecommendationFeedDTO }> {
    const inMyList = await this.deps.watchlistRepo.toggleWatchlist(
      userId,
      movieId
    );
    if (this.deps.telemetryRepo && movieId > 0) {
      try {
        await this.deps.telemetryRepo.logEvents(userId, [
          {
            movieId,
            eventType: inMyList ? 'watchlist_add' : 'watchlist_remove',
          },
        ]);
      } catch (err) {
        console.warn(
          `[Telemetry] Failed to log watchlist event: ${(err as Error).message}`
        );
      }
    }
    const feed = await this.deps.recommender.generateFeed(userId, 'all', 'home', {
      isAuthenticated: true,
      skipTelemetry: true,
    });
    return { inMyList, feed };
  }

  public async rateMedia(
    userId: number,
    movieId: number,
    rating: number,
    attribution?: { sessionId?: string; impressionId?: number }
  ): Promise<{
    ok: true;
    movieId: number;
    rating: number;
    feed: RecommendationFeedDTO;
  }> {
    await this.deps.ratingRepo.upsertRating(
      userId,
      movieId,
      rating,
      'explicit_ui'
    );
    this.deps.cacheInvalidator.invalidateCache();
    if (this.deps.telemetryRepo && movieId > 0) {
      try {
        await this.deps.telemetryRepo.logEvents(userId, [
          {
            movieId,
            sessionId: attribution?.sessionId,
            impressionId: attribution?.impressionId,
            eventType: 'rate',
            eventValue: rating,
          },
        ]);
      } catch (err) {
        console.warn(
          `[Telemetry] Failed to log rate event: ${(err as Error).message}`
        );
      }
    }
    const feed = await this.deps.recommender.generateFeed(userId, 'all', 'home', {
      isAuthenticated: true,
      skipTelemetry: true,
    });
    return { ok: true, movieId, rating, feed };
  }

  public async recordWatchProgress(
    userId: number,
    movieId: number,
    progressSeconds: number,
    durationSeconds: number,
    season = 1,
    episode = 1,
    context?: {
      device?: PlaybackDevice;
      clientHour?: number;
      sessionId?: string;
      impressionId?: number;
    }
  ): Promise<{ record: WatchProgressRecord; feed: RecommendationFeedDTO }> {
    const history = await this.deps.watchHistoryRepo.getWatchHistory(userId);
    const prevPercent =
      history.find((h) => h.movieId === movieId)?.progressPercent ?? 0;
    const timeBucket = resolveTimeBucket(
      context?.clientHour ?? new Date().getHours()
    );

    const record = await this.deps.watchHistoryRepo.upsertWatchProgress(
      userId,
      movieId,
      progressSeconds,
      durationSeconds,
      season,
      episode,
      {
        device: context?.device,
        timeBucket,
      }
    );

    if (record.progressPercent >= 50 || record.completed) {
      this.deps.cacheInvalidator.invalidateCache();
    }

    if (this.deps.telemetryRepo && movieId > 0) {
      const milestones: Array<{
        threshold: number;
        eventType: 'play_25' | 'play_50' | 'play_complete';
      }> = [
        { threshold: 25, eventType: 'play_25' },
        { threshold: 50, eventType: 'play_50' },
        { threshold: 90, eventType: 'play_complete' },
      ];
      const crossed = milestones
        .filter(
          (m) => prevPercent < m.threshold && record.progressPercent >= m.threshold
        )
        .map((m) => ({
          movieId,
          sessionId: context?.sessionId,
          impressionId: context?.impressionId,
          eventType: m.eventType,
          eventValue: record.progressPercent,
          contextPayload: {
            device: context?.device,
            timeBucket,
          },
        }));

      if (crossed.length > 0) {
        try {
          await this.deps.telemetryRepo.logEvents(userId, crossed);
        } catch (err) {
          console.warn(
            `[Telemetry] Failed to log watch milestones: ${(err as Error).message}`
          );
        }
      }
    }

    const feed = await this.deps.recommender.generateFeed(userId, 'all', 'home', {
      isAuthenticated: true,
      device: context?.device,
      clientHour: context?.clientHour,
      skipTelemetry: true,
    });
    return { record, feed };
  }
}
