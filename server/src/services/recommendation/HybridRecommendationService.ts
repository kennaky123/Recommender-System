import { MediaEntity } from '../../domain/MediaEntity';
import {
  MoodTag,
  NavCategory,
  RecommendationFeedDTO,
  RecommendedMovieDTO,
} from '../../domain/types';
import { UserEntity } from '../../domain/UserEntity';
import {
  IMediaCatalogRepository,
  IRatingRepository,
  IStorageStatusProvider,
  IUserProfileRepository,
  IWatchHistoryRepository,
  IWatchlistRepository,
  ModelArtifactSnapshot,
} from '../../repositories/interfaces/RepositoryInterfaces';
import { IArtworkResolver } from '../ArtworkResolverService';
import {
  IExternalMediaProvider,
  IRecommendationCacheInvalidator,
  IRecommendationService,
} from '../interfaces/ServiceInterfaces';
import {
  IScoringStrategy,
  resolveTimeBucket,
  ScoringContext,
} from './IScoringStrategy';
import { MatchReasonExplainer } from './MatchReasonExplainer';
import { IModelArtifactStore } from './ModelArtifactStore';
import { RecommendationFeedAssembler } from './RecommendationFeedAssembler';
import {
  RecommendationIndexSnapshot,
  RecommendationIndexStore,
} from './RecommendationIndexStore';
import { SwitchingHybridOrchestrator } from './SwitchingHybridOrchestrator';

export interface HybridRecommenderDeps {
  storageStatus: IStorageStatusProvider;
  ratingRepo: IRatingRepository;
  watchlistRepo: IWatchlistRepository;
  watchHistoryRepo: IWatchHistoryRepository;
  userProfileRepo: IUserProfileRepository;
  externalProvider: IExternalMediaProvider;
  indexStore: RecommendationIndexStore;
  artifactStore: IModelArtifactStore;
  orchestrator: SwitchingHybridOrchestrator;
  explainer: MatchReasonExplainer;
  assembler: RecommendationFeedAssembler;
  strategies?: IScoringStrategy[];
  artworkResolver?: IArtworkResolver;
  catalogRepo?: IMediaCatalogRepository;
}

/**
 * Clean SOLID orchestrator coordinating IndexStore, ModelArtifactStore,
 * SwitchingHybridOrchestrator, Explainer, and FeedAssembler.
 */
export class HybridRecommendationService
  implements IRecommendationService, IRecommendationCacheInvalidator
{
  private readonly deps: HybridRecommenderDeps;

  public constructor(deps: HybridRecommenderDeps) {
    this.deps = deps;
  }

  public invalidateCache(): void {
    this.deps.indexStore.invalidate();
  }

  private async loadUserEntity(userId: number): Promise<UserEntity> {
    const [profile, ratings, watchlistIds, watchHistory] = await Promise.all([
      this.deps.userProfileRepo.getUserProfile(userId),
      this.deps.ratingRepo.getUserRatings(userId),
      this.deps.watchlistRepo.getWatchlist(userId),
      this.deps.watchHistoryRepo.getWatchHistory(userId),
    ]);
    return new UserEntity(profile, ratings, watchlistIds, watchHistory);
  }

  private scoreCandidate(
    candidate: MediaEntity,
    context: ScoringContext
  ): RecommendedMovieDTO {
    const scored = this.deps.orchestrator.scoreCandidate(
      candidate,
      context,
      'switching'
    );
    const matchScore = Math.round(
      Math.max(72, Math.min(99, 68 + scored.score * 31))
    );
    const userRating = context.user.getRatingFor(candidate.id);

    const stats = context.avgMap.get(candidate.id) ?? {
      avg: 4.0,
      count: 0,
      bayesian: 4.0,
    };
    const hist = context.user.getWatchProgress(candidate.id);

    return {
      ...candidate.toDTO(),
      matchScore,
      matchReason: scored.matchReason,
      userRating,
      inMyList: context.user.isInWatchlist(candidate.id),
      progressPercent: hist?.progressPercent,
      lastSeason: hist?.lastSeason,
      lastEpisode: hist?.lastEpisode,
      communityRating: stats.avg,
      ratingCount: stats.count,
    };
  }

  public async generateFeed(
    userId: number,
    mood: MoodTag = 'all',
    category: NavCategory = 'home'
  ): Promise<RecommendationFeedDTO> {
    const [snapshot, artifacts, user] = await Promise.all([
      this.deps.indexStore.getSnapshot(),
      this.deps.artifactStore.getSnapshot(),
      this.loadUserEntity(userId),
    ]);

    const anchorId = user.getTopLikedAnchorMovieId(4.0);
    const anchorMedia =
      anchorId !== undefined ? snapshot.mediaById.get(anchorId) : undefined;
    const clientHour = new Date().getHours();

    const context: ScoringContext = {
      user,
      mood,
      anchorMedia,
      userPreferenceVector: user.buildPreferenceVector(snapshot.featureVectors),
      likedSeedItems: user.getLikedSeedItems(),
      featureVectors: snapshot.featureVectors,
      itemVectors: snapshot.itemVectors,
      avgMap: snapshot.avgMap,
      artifacts,
      contextPayload: {
        timeBucket: resolveTimeBucket(clientHour),
        clientHour,
        device: 'CABIN DISPLAY 8K',
        mood,
      },
      userRatingsMap: user.getRatingsMap(),
      userMean: user.getMeanRating(),
      itemRatings: snapshot.itemRatings,
      userMeans: snapshot.userMeans,
      globalMean: artifacts.globalStats?.globalMean ?? snapshot.globalMean,
      mediaById: snapshot.mediaById,
      svdFoldedUserCache: new Map(),
      tfidfUserProfileCache: new Map(),
    };

    const candidates = this.deps.indexStore.selectCandidateMedia(
      snapshot,
      user,
      mood,
      artifacts
    );
    const scoredPool = candidates.map((m) => this.scoreCandidate(m, context));

    const continueWatching = user.historyRecords
      .map((h) => snapshot.mediaById.get(h.movieId))
      .filter((m): m is MediaEntity => Boolean(m))
      .map((m) => this.scoreCandidate(m, context));

    const myList = user.watchlistIds
      .map((id) => snapshot.mediaById.get(id))
      .filter((m): m is MediaEntity => Boolean(m))
      .map((m) => this.scoreCandidate(m, context));

    const feed = this.deps.assembler.assemble({
      scoredPool,
      continueWatching,
      myList,
      anchorMedia,
      user,
      mood,
      category,
      snapshot,
      strategies: this.deps.strategies ?? [],
      storageMode: this.deps.storageStatus.getStorageMode(),
      tmdbEnabled: this.deps.externalProvider.isConfigured(),
    });

    if (!this.deps.artworkResolver) {
      return feed;
    }

    const resolver = this.deps.artworkResolver;
    const persist = this.deps.catalogRepo
      ? (id: number, backdropUrl: string) =>
          this.deps.catalogRepo!.updateMediaEnrichment(id, { backdropUrl })
      : undefined;

    const allFeedItems: RecommendedMovieDTO[] = [
      feed.heroFeatured,
      ...feed.continueWatching,
      ...feed.newForYou,
      ...(feed.becauseYouWatched?.items ?? []),
      ...feed.popularSuggestions,
      ...feed.myList,
    ].filter((m): m is RecommendedMovieDTO => Boolean(m));
    const hydratedList =
      allFeedItems.length > 0
        ? await resolver.hydrateItems(allFeedItems, persist)
        : [];
    const urlById = new Map(hydratedList.map((m) => [m.id, m.backdropUrl]));
    const applyUrl = (m: RecommendedMovieDTO): RecommendedMovieDTO => {
      const nextUrl = urlById.get(m.id);
      return nextUrl && nextUrl !== m.backdropUrl
        ? { ...m, backdropUrl: nextUrl }
        : m;
    };

    return {
      ...feed,
      heroFeatured: feed.heroFeatured
        ? applyUrl(feed.heroFeatured)
        : feed.heroFeatured,
      continueWatching: feed.continueWatching.map(applyUrl),
      newForYou: feed.newForYou.map(applyUrl),
      becauseYouWatched: feed.becauseYouWatched
        ? {
            ...feed.becauseYouWatched,
            items: feed.becauseYouWatched.items.map(applyUrl),
          }
        : null,
      popularSuggestions: feed.popularSuggestions.map(applyUrl),
      myList: feed.myList.map(applyUrl),
    };
  }

  public async getSimilarMedia(
    movieId: number,
    userId = 1,
    limit = 6
  ): Promise<RecommendedMovieDTO[]> {
    const [snapshot, artifacts, user] = await Promise.all([
      this.deps.indexStore.getSnapshot(),
      this.deps.artifactStore.getSnapshot(),
      this.loadUserEntity(userId),
    ]);

    const target = snapshot.mediaById.get(movieId);
    if (!target) return [];

    const candidates = this.buildSimilarCandidatePool(
      target,
      snapshot,
      user,
      artifacts
    );
    return this.deps.assembler.rankSimilarFromPool(
      target,
      candidates,
      snapshot,
      limit
    );
  }

  private buildSimilarCandidatePool(
    target: MediaEntity,
    snapshot: RecommendationIndexSnapshot,
    user: UserEntity,
    artifacts: ModelArtifactSnapshot
  ): RecommendedMovieDTO[] {
    const candidates: RecommendedMovieDTO[] = [];
    const seen = new Set<number>([target.id]);

    const pushMedia = (m: MediaEntity) => {
      if (seen.has(m.id) || candidates.length >= 300) return;
      seen.add(m.id);
      const stats = snapshot.avgMap.get(m.id) ?? {
        avg: 4.0,
        count: 0,
        bayesian: 4.0,
      };
      const hist = user.getWatchProgress(m.id);
      candidates.push({
        ...m.toDTO(),
        matchScore: 80,
        matchReason: `SIMILAR TO ${target.title}`,
        userRating: user.getRatingFor(m.id),
        inMyList: user.isInWatchlist(m.id),
        progressPercent: hist?.progressPercent,
        lastSeason: hist?.lastSeason,
        lastEpisode: hist?.lastEpisode,
        communityRating: stats.avg,
        ratingCount: stats.count,
      });
    };

    const artifactNeighbors = artifacts.itemSimilarities.get(target.id);
    if (artifactNeighbors) {
      for (const nbr of artifactNeighbors) {
        const media = snapshot.mediaById.get(nbr.neighborMovieId);
        if (media) pushMedia(media);
        if (candidates.length >= 300) return candidates;
      }
    }

    for (const m of snapshot.mediaList) {
      if (seen.has(m.id)) continue;
      const sharesGenre = m.genres.some((g) => target.genres.includes(g));
      if (sharesGenre) {
        pushMedia(m);
        if (candidates.length >= 300) return candidates;
      }
    }

    for (const m of snapshot.mediaList) {
      if (candidates.length >= 300) break;
      pushMedia(m);
    }

    return candidates;
  }
}
