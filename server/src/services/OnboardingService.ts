import {
  MoodTag,
  OnboardingCandidateDTO,
  OnboardingCompleteInput,
  RecommendationFeedDTO,
  UserProfile,
} from '../domain/types';
import {
  IMediaCatalogRepository,
  IOnboardingRepository,
  IRatingRepository,
  ITelemetryRepository,
} from '../repositories/interfaces/RepositoryInterfaces';
import { IArtworkResolver } from './ArtworkResolverService';
import {
  IOnboardingService,
  IRecommendationCacheInvalidator,
  IRecommendationService,
} from './interfaces/ServiceInterfaces';

export const DEFAULT_ONBOARDING_CLUSTERS = [
  'Sci-Fi',
  'Action',
  'Drama',
  'Comedy',
  'Thriller',
  'Animation',
];

export const AVAILABLE_ONBOARDING_GENRES = [
  'Sci-Fi',
  'Action',
  'Drama',
  'Adventure',
  'Thriller',
  'Animation',
  'Comedy',
  'Horror',
];

export const AVAILABLE_ONBOARDING_MOODS: MoodTag[] = [
  'mind-bending',
  'epic',
  'intense',
  'dramatic',
  'fun',
  'calm',
];

export interface OnboardingServiceDeps {
  catalogRepo: IMediaCatalogRepository;
  ratingRepo: IRatingRepository;
  onboardingRepo: IOnboardingRepository;
  telemetryRepo?: ITelemetryRepository;
  cacheInvalidator: IRecommendationCacheInvalidator;
  recommender: IRecommendationService;
  artworkResolver?: Pick<IArtworkResolver, 'needsHydration' | 'hydrateItems'>;
}

/**
 * Selects a diverse 12-title anchor pool across 6 genre clusters and commits cold-start onboarding preferences.
 */
export class OnboardingService implements IOnboardingService {
  private readonly deps: OnboardingServiceDeps;

  public constructor(deps: OnboardingServiceDeps) {
    this.deps = deps;
  }

  public async getCandidates(): Promise<{
    candidates: OnboardingCandidateDTO[];
    availableGenres: string[];
    availableMoods: MoodTag[];
  }> {
    const [allMedia, allRatings] = await Promise.all([
      this.deps.catalogRepo.getAllMedia(),
      this.deps.ratingRepo.getAllRatings(),
    ]);

    const sumByMovie = new Map<number, number>();
    const countByMovie = new Map<number, number>();
    for (const r of allRatings) {
      sumByMovie.set(r.movieId, (sumByMovie.get(r.movieId) ?? 0) + r.rating);
      countByMovie.set(r.movieId, (countByMovie.get(r.movieId) ?? 0) + 1);
    }

    const ranked = allMedia
      .map((entity) => {
        const count = countByMovie.get(entity.id) ?? 0;
        const sum = sumByMovie.get(entity.id) ?? 0;
        const mean = count > 0 ? sum / count : 3.5;
        const bayesian = (count * mean + 10 * 3.5) / (count + 10);
        return {
          entity,
          ratingCount: count,
          communityRating: Number(mean.toFixed(1)),
          bayesian,
        };
      })
      .sort((a, b) => {
        const hasA = a.ratingCount > 0 ? 1 : 0;
        const hasB = b.ratingCount > 0 ? 1 : 0;
        if (hasB !== hasA) return hasB - hasA;
        if (b.bayesian !== a.bayesian) return b.bayesian - a.bayesian;
        if (b.ratingCount !== a.ratingCount) return b.ratingCount - a.ratingCount;
        return a.entity.id - b.entity.id;
      });

    const pickedIds = new Set<number>();
    const picked: typeof ranked = [];

    for (const cluster of DEFAULT_ONBOARDING_CLUSTERS) {
      const clusterLower = cluster.toLowerCase();
      let clusterCount = 0;
      for (const entry of ranked) {
        if (pickedIds.has(entry.entity.id)) continue;
        const matchesCluster = entry.entity.genres.some(
          (g) => g.toLowerCase() === clusterLower
        );
        if (!matchesCluster) continue;
        pickedIds.add(entry.entity.id);
        picked.push(entry);
        clusterCount += 1;
        if (clusterCount >= 2 || picked.length >= 12) break;
      }
      if (picked.length >= 12) break;
    }

    if (picked.length < 12) {
      for (const entry of ranked) {
        if (pickedIds.has(entry.entity.id)) continue;
        pickedIds.add(entry.entity.id);
        picked.push(entry);
        if (picked.length >= 12) break;
      }
    }

    const rawDtos = picked.map(({ entity, communityRating, ratingCount }) => {
      const dto = entity.toDTO();
      return {
        id: dto.id,
        tmdbId: dto.tmdbId,
        imdbId: dto.imdbId,
        mediaType: dto.mediaType,
        title: dto.title,
        year: dto.year,
        runtimeMinutes: dto.runtimeMinutes,
        genres: dto.genres,
        moods: dto.moods,
        backdropUrl: dto.backdropUrl,
        synopsis: dto.synopsis,
        communityRating,
        ratingCount,
      };
    });

    const hydrated = this.deps.artworkResolver
      ? await this.deps.artworkResolver.hydrateItems(rawDtos, (id, backdropUrl) =>
          this.deps.catalogRepo.updateMediaEnrichment(id, { backdropUrl })
        )
      : rawDtos;

    const candidates: OnboardingCandidateDTO[] = hydrated.map(
      ({ imdbId: _imdbId, ...candidate }) => candidate
    );

    return {
      candidates,
      availableGenres: [...AVAILABLE_ONBOARDING_GENRES],
      availableMoods: [...AVAILABLE_ONBOARDING_MOODS],
    };
  }

  public async completeOnboarding(
    userId: number,
    input: OnboardingCompleteInput
  ): Promise<{
    ok: true;
    profile: UserProfile;
    feed: RecommendationFeedDTO;
  }> {
    const profile = await this.deps.onboardingRepo.completeOnboarding(
      userId,
      input
    );
    this.deps.cacheInvalidator.invalidateCache();

    if (!input.skipped && input.ratings.length > 0 && this.deps.telemetryRepo) {
      const validRatings = input.ratings.filter((r) => r.movieId > 0);
      if (validRatings.length > 0) {
        try {
          await this.deps.telemetryRepo.logEvents(
            userId,
            validRatings.map((r) => ({
              movieId: r.movieId,
              eventType: 'rate' as const,
              eventValue: r.rating,
              contextPayload: { source: 'onboarding' },
            }))
          );
        } catch (err) {
          console.warn(
            `[Telemetry] Failed to log onboarding ratings: ${(err as Error).message}`
          );
        }
      }
    }

    const preferredMood =
      input.preferredMoods.find((m) => m !== 'all') ?? 'all';
    const feed = await this.deps.recommender.generateFeed(
      userId,
      preferredMood,
      'home',
      { isAuthenticated: true }
    );

    return {
      ok: true,
      profile,
      feed,
    };
  }
}
