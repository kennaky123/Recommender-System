import crypto from 'node:crypto';
import { IInterleavingConfig } from '../../config/IConfig';
import { InterleavingConfig } from '../../db/drizzleSchema';
import { MediaEntity } from '../../domain/MediaEntity';
import {
  CritiqueRequestInput,
  CritiqueResponseDTO,
  MoodTag,
  NavCategory,
  RecommendationContextInput,
  RecommendationFeedDTO,
  RecommendationImpressionInput,
  RecommendationPlacement,
  RecommendationSessionInput,
  RecommendedMovieDTO,
} from '../../domain/types';
import { UserEntity } from '../../domain/UserEntity';
import {
  IMediaCatalogRepository,
  IRatingRepository,
  IStorageStatusProvider,
  ITelemetryRepository,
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
  CritiqueCandidate,
  CritiqueRelaxationService,
} from './CritiqueRelaxationService';
import {
  IScoringStrategy,
  resolveTimeBucket,
  ScoringContext,
  VectorMath,
} from './IScoringStrategy';
import { MatchReasonExplainer } from './MatchReasonExplainer';
import { MmrDiversityReranker, MmrScoredCandidate } from './MmrDiversityReranker';
import { IModelArtifactStore } from './ModelArtifactStore';
import { RecommendationFeedAssembler } from './RecommendationFeedAssembler';
import {
  RecommendationIndexSnapshot,
  RecommendationIndexStore,
} from './RecommendationIndexStore';
import {
  ScoringMode,
  SwitchingHybridOrchestrator,
} from './SwitchingHybridOrchestrator';
import {
  InterleavingTeam,
  TeamDraftInterleavingService,
  TeamDraftResult,
} from './TeamDraftInterleavingService';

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
  mmrReranker?: MmrDiversityReranker;
  critiqueService?: CritiqueRelaxationService;
  strategies?: IScoringStrategy[];
  artworkResolver?: IArtworkResolver;
  catalogRepo?: IMediaCatalogRepository;
  telemetryRepo?: ITelemetryRepository;
  interleavingService?: TeamDraftInterleavingService;
  interleavingConfig?: IInterleavingConfig;
  interleavingRng?: () => number;
}

const SINGLE_MODE_ALGOS = new Set<ScoringMode>([
  'funk_svd',
  'item_knn',
  'user_knn',
  'slope_one',
  'tfidf_cb',
  'baseline_bias',
]);

/**
 * Clean SOLID orchestrator coordinating IndexStore, ModelArtifactStore,
 * SwitchingHybridOrchestrator, Explainer, MMR, CritiqueRelaxation, and FeedAssembler.
 */
export class HybridRecommendationService
  implements IRecommendationService, IRecommendationCacheInvalidator
{
  private readonly deps: HybridRecommenderDeps;
  private readonly mmrReranker: MmrDiversityReranker;
  private readonly critiqueService: CritiqueRelaxationService;
  private readonly warnedUnknownAlgos = new Set<string>();

  public constructor(deps: HybridRecommenderDeps) {
    this.deps = deps;
    this.mmrReranker = deps.mmrReranker ?? new MmrDiversityReranker();
    this.critiqueService =
      deps.critiqueService ?? new CritiqueRelaxationService(this.mmrReranker);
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

  private buildScoringContext(params: {
    user: UserEntity;
    mood: MoodTag;
    anchorMedia: MediaEntity | undefined;
    snapshot: RecommendationIndexSnapshot;
    artifacts: ModelArtifactSnapshot;
    clientHour: number;
    device: 'CABIN DISPLAY 8K' | 'CREW TABLET' | 'SPACE-X VR HEADSET';
  }): ScoringContext {
    const { user, mood, anchorMedia, snapshot, artifacts, clientHour, device } =
      params;
    return {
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
        device,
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
  }

  private toRecommendedDto(
    candidate: MediaEntity,
    scored: {
      score: number;
      matchReason: string;
      explanationCode: RecommendedMovieDTO['explanationCode'];
    },
    context: ScoringContext
  ): { dto: RecommendedMovieDTO; relevance: number } {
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
      relevance: scored.score,
      dto: {
        ...candidate.toDTO(),
        matchScore,
        matchReason: scored.matchReason,
        explanationCode: scored.explanationCode,
        userRating,
        inMyList: context.user.isInWatchlist(candidate.id),
        progressPercent: hist?.progressPercent,
        lastSeason: hist?.lastSeason,
        lastEpisode: hist?.lastEpisode,
        communityRating: stats.avg,
        ratingCount: stats.count,
      },
    };
  }

  private scoreCandidate(
    candidate: MediaEntity,
    context: ScoringContext,
    mode: ScoringMode = 'switching'
  ): { dto: RecommendedMovieDTO; relevance: number } {
    const scored = this.deps.orchestrator.scoreCandidate(
      candidate,
      context,
      mode
    );
    return this.toRecommendedDto(candidate, scored, context);
  }

  private selectHomeForYouCandidates(
    candidates: MediaEntity[],
    mood: MoodTag,
    category: NavCategory,
    user: UserEntity
  ): MediaEntity[] {
    const filterByCategory = (items: MediaEntity[]): MediaEntity[] => {
      if (category === 'films') return items.filter((m) => m.mediaType === 'movie');
      if (category === 'shows') return items.filter((m) => m.mediaType === 'tv');
      return items;
    };

    const moodMatches =
      mood === 'all' ? candidates : candidates.filter((m) => m.matchesMood(mood));
    const categoryPool = filterByCategory(moodMatches);
    const pool =
      categoryPool.length > 0 ? categoryPool : filterByCategory(candidates);

    const seenIds = new Set<number>([
      ...user.historyRecords.map((h) => h.movieId),
      ...user.getRatingsMap().keys(),
    ]);
    const unseen = pool.filter((m) => !seenIds.has(m.id));
    return unseen.length >= 8 ? unseen : pool;
  }

  private resolveInterleavingAlgorithm(algorithmName: string): string {
    const normalized = algorithmName.trim().toLowerCase();
    if (normalized === 'hybrid_borda' || normalized === 'borda_hybrid') {
      return 'borda_hybrid';
    }
    if (
      normalized === 'switching_hybrid_mmr' ||
      normalized === 'switching_hybrid' ||
      SINGLE_MODE_ALGOS.has(normalized as ScoringMode)
    ) {
      return normalized;
    }
    if (!this.warnedUnknownAlgos.has(normalized)) {
      this.warnedUnknownAlgos.add(normalized);
      console.warn(
        `[Interleaving] Unknown algorithm '${algorithmName}'; falling back to 'switching_hybrid'`
      );
    }
    return 'switching_hybrid';
  }

  private rankCandidatesForAlgorithm(
    candidates: MediaEntity[],
    context: ScoringContext,
    snapshot: RecommendationIndexSnapshot,
    artifacts: ModelArtifactSnapshot,
    algorithmName: string,
    limit: number
  ): RecommendedMovieDTO[] {
    if (candidates.length === 0 || limit <= 0) return [];
    const normalized = this.resolveInterleavingAlgorithm(algorithmName);

    if (normalized === 'borda_hybrid') {
      return this.deps.orchestrator
        .computeBordaScores(candidates, context)
        .slice(0, limit)
        .map(
          (entry) =>
            this.toRecommendedDto(
              entry.candidate,
              {
                score: entry.score,
                matchReason: entry.matchReason,
                explanationCode: entry.explanationCode,
              },
              context
            ).dto
        );
    }

    if (normalized === 'switching_hybrid_mmr') {
      const dtoById = new Map<number, RecommendedMovieDTO>();
      const mmrCandidates: MmrScoredCandidate[] = candidates.map((m) => {
        const { dto, relevance } = this.scoreCandidate(m, context, 'switching');
        dtoById.set(m.id, dto);
        return {
          movieId: m.id,
          primaryGenre: m.genres[0] ?? '',
          genres: m.genres,
          relevance,
          tfidfVector: this.resolveVector(m.id, snapshot, artifacts),
          bayesianAvg: snapshot.avgMap.get(m.id)?.bayesian ?? dto.communityRating,
          ratingCount: dto.ratingCount,
        };
      });
      return this.mmrReranker
        .rerank(mmrCandidates, limit, MmrDiversityReranker.DEFAULT_LAMBDA_REL)
        .map((c) => dtoById.get(c.movieId)!)
        .filter((m): m is RecommendedMovieDTO => Boolean(m));
    }

    let mode: ScoringMode = 'switching';
    if (normalized === 'switching_hybrid') {
      mode = 'switching';
    } else if (SINGLE_MODE_ALGOS.has(normalized as ScoringMode)) {
      mode = normalized as ScoringMode;
    }

    return candidates
      .map((m) => this.scoreCandidate(m, context, mode))
      .sort((a, b) => b.relevance - a.relevance || a.dto.id - b.dto.id)
      .slice(0, limit)
      .map((entry) => entry.dto);
  }

  private resolveVector(
    movieId: number,
    snapshot: RecommendationIndexSnapshot,
    artifacts: ModelArtifactSnapshot
  ): Map<string, number> {
    const precomputed = artifacts.tfidfTerms.get(movieId);
    if (precomputed && precomputed.size > 0) {
      return precomputed;
    }
    return (
      snapshot.featureVectors.get(movieId) ??
      snapshot.mediaById.get(movieId)?.buildFeatureVector() ??
      new Map<string, number>()
    );
  }

  private computeMedianRatingCount(
    snapshot: RecommendationIndexSnapshot
  ): number {
    const counts: number[] = [];
    for (const stats of snapshot.avgMap.values()) {
      if (stats.count > 0) counts.push(stats.count);
    }
    if (counts.length === 0) return 0;
    counts.sort((a, b) => a - b);
    const mid = Math.floor(counts.length / 2);
    return counts.length % 2 === 1
      ? counts[mid]
      : (counts[mid - 1] + counts[mid]) / 2;
  }

  private async attachSilentSession(
    placement: RecommendationPlacement,
    items: RecommendedMovieDTO[],
    meta: {
      userId: number;
      activeStrategy: string;
      contextPayload: RecommendationSessionInput['contextPayload'];
      interleavingConfig?: InterleavingConfig | null;
      impressionMetaByPos?: Map<
        number,
        { assignedTeam: InterleavingTeam | 'SINGLE'; sourceAlgorithm: string }
      >;
    }
  ): Promise<{ sessionId?: string; items: RecommendedMovieDTO[] }> {
    const telemetryRepo = this.deps.telemetryRepo;
    if (!telemetryRepo || items.length === 0) {
      return { items };
    }

    const impressions: RecommendationImpressionInput[] = items
      .map((item, position) => ({ item, position }))
      .filter(({ item }) => item.id > 0)
      .map(({ item, position }) => {
        const posMeta = meta.impressionMetaByPos?.get(position);
        return {
          movieId: item.id,
          position,
          predictedScore: Number.isFinite(item.matchScore)
            ? Number((0.5 + ((item.matchScore - 68) / 31) * 4.5).toFixed(4))
            : null,
          matchScore: item.matchScore,
          assignedTeam: posMeta?.assignedTeam ?? ('SINGLE' as const),
          sourceAlgorithm: posMeta?.sourceAlgorithm ?? meta.activeStrategy,
          explanationCode: item.explanationCode ?? null,
          explanationText: item.matchReason ?? null,
        };
      });

    if (impressions.length === 0) {
      return { items };
    }

    try {
      const persisted = await telemetryRepo.recordSessionWithImpressions({
        userId: meta.userId,
        placement,
        activeStrategy: meta.activeStrategy,
        contextPayload: meta.contextPayload,
        interleavingConfig: meta.interleavingConfig ?? null,
        impressions,
      });

      const attributed = items.map((item, position) => {
        const impressionId = persisted.impressionIdsByPosition.get(position);
        return impressionId !== undefined
          ? {
              ...item,
              sessionId: persisted.sessionId,
              impressionId,
            }
          : item;
      });

      return { sessionId: persisted.sessionId, items: attributed };
    } catch (err) {
      console.warn(
        `[Telemetry] Failed to persist silent session (${placement}): ${(err as Error).message}`
      );
      return { items };
    }
  }

  public async generateFeed(
    userId: number,
    mood: MoodTag = 'all',
    category: NavCategory = 'home',
    contextInput?: RecommendationContextInput
  ): Promise<RecommendationFeedDTO> {
    const [snapshot, artifacts, user] = await Promise.all([
      this.deps.indexStore.getSnapshot(),
      this.deps.artifactStore.getSnapshot(),
      this.loadUserEntity(userId),
    ]);

    const anchorId = user.getTopLikedAnchorMovieId(4.0);
    const anchorMedia =
      anchorId !== undefined ? snapshot.mediaById.get(anchorId) : undefined;
    const clientHour = contextInput?.clientHour ?? new Date().getHours();
    const device = contextInput?.device ?? 'CABIN DISPLAY 8K';

    const context = this.buildScoringContext({
      user,
      mood,
      anchorMedia,
      snapshot,
      artifacts,
      clientHour,
      device,
    });

    const candidates = this.deps.indexStore.selectCandidateMedia(
      snapshot,
      user,
      mood,
      artifacts
    );
    const scoredEntries = candidates.map((m) => this.scoreCandidate(m, context));
    const scoredPool = scoredEntries.map((entry) => entry.dto);
    const relevanceById = new Map<number, number>(
      scoredEntries.map((entry) => [entry.dto.id, entry.relevance])
    );

    const continueWatching = user.historyRecords
      .map((h) => snapshot.mediaById.get(h.movieId))
      .filter((m): m is MediaEntity => Boolean(m))
      .map((m) => this.scoreCandidate(m, context).dto);

    const myList = user.watchlistIds
      .map((id) => snapshot.mediaById.get(id))
      .filter((m): m is MediaEntity => Boolean(m))
      .map((m) => this.scoreCandidate(m, context).dto);

    let finalFeed = this.deps.assembler.assemble({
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
      relevanceById,
      artifacts,
      isAuthenticated: contextInput?.isAuthenticated,
    });

    let interleavingDraft: TeamDraftResult<RecommendedMovieDTO> | null = null;
    const interleavingCfg = this.deps.interleavingConfig;
    if (
      interleavingCfg?.interleavingEnabled &&
      this.deps.interleavingService &&
      interleavingCfg.interleavingPlacement === 'home_for_you'
    ) {
      const forYouCandidates = this.selectHomeForYouCandidates(
        candidates,
        mood,
        category,
        user
      );
      if (forYouCandidates.length > 0) {
        const algoA = this.resolveInterleavingAlgorithm(
          interleavingCfg.interleavingAlgoA
        );
        const algoB = this.resolveInterleavingAlgorithm(
          interleavingCfg.interleavingAlgoB
        );
        const listA = this.rankCandidatesForAlgorithm(
          forYouCandidates,
          context,
          snapshot,
          artifacts,
          algoA,
          8
        );
        const listB = this.rankCandidatesForAlgorithm(
          forYouCandidates,
          context,
          snapshot,
          artifacts,
          algoB,
          8
        );
        interleavingDraft = this.deps.interleavingService.draft(
          listA,
          listB,
          algoA,
          algoB,
          8,
          this.deps.interleavingRng
        );
        if (interleavingDraft.items.length > 0) {
          finalFeed = {
            ...finalFeed,
            newForYou: interleavingDraft.items.map((entry) => entry.item),
          };
        }
      }
    }

    if (this.deps.artworkResolver) {
      const resolver = this.deps.artworkResolver;
      const persist = this.deps.catalogRepo
        ? (id: number, backdropUrl: string) =>
            this.deps.catalogRepo!.updateMediaEnrichment(id, { backdropUrl })
        : undefined;

      const allFeedItems: RecommendedMovieDTO[] = [
        finalFeed.heroFeatured,
        ...finalFeed.continueWatching,
        ...finalFeed.newForYou,
        ...(finalFeed.becauseYouWatched?.items ?? []),
        ...finalFeed.hiddenGems,
        ...finalFeed.popularSuggestions,
        ...finalFeed.myList,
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

      finalFeed = {
        ...finalFeed,
        heroFeatured: finalFeed.heroFeatured
          ? applyUrl(finalFeed.heroFeatured)
          : finalFeed.heroFeatured,
        continueWatching: finalFeed.continueWatching.map(applyUrl),
        newForYou: finalFeed.newForYou.map(applyUrl),
        becauseYouWatched: finalFeed.becauseYouWatched
          ? {
              ...finalFeed.becauseYouWatched,
              items: finalFeed.becauseYouWatched.items.map(applyUrl),
            }
          : null,
        hiddenGems: finalFeed.hiddenGems.map(applyUrl),
        popularSuggestions: finalFeed.popularSuggestions.map(applyUrl),
        myList: finalFeed.myList.map(applyUrl),
      };
    }

    if (contextInput?.skipTelemetry) {
      return finalFeed;
    }

    const activeStrategy = artifacts.isReady
      ? user.ratingsCount >= 8
        ? 'switching_hybrid_mmr'
        : 'tfidf_cold_start_mmr'
      : 'runtime_tfidf_fallback';
    const sessionContext: RecommendationSessionInput['contextPayload'] = {
      ...context.contextPayload,
      category,
    };

    const forYouImpressionMeta =
      interleavingDraft && interleavingDraft.items.length > 0
        ? new Map(
            interleavingDraft.items.map((entry) => [
              entry.position,
              {
                assignedTeam: entry.assignedTeam,
                sourceAlgorithm: entry.sourceAlgorithm,
              },
            ])
          )
        : undefined;

    const [heroSession, forYouSession, becauseSession, gemsSession] =
      await Promise.all([
        this.attachSilentSession(
          'home_hero',
          finalFeed.heroFeatured ? [finalFeed.heroFeatured] : [],
          { userId, activeStrategy, contextPayload: sessionContext }
        ),
        this.attachSilentSession('home_for_you', finalFeed.newForYou, {
          userId,
          activeStrategy: interleavingDraft
            ? 'team_draft_interleaving'
            : activeStrategy,
          contextPayload: sessionContext,
          interleavingConfig: interleavingDraft?.config ?? null,
          impressionMetaByPos: forYouImpressionMeta,
        }),
        this.attachSilentSession(
          'home_because_watched',
          finalFeed.becauseYouWatched?.items ?? [],
          {
            userId,
            activeStrategy: artifacts.isReady
              ? 'item_knn_tfidf_because'
              : 'runtime_because_fallback',
            contextPayload: sessionContext,
          }
        ),
        this.attachSilentSession('home_hidden_gems', finalFeed.hiddenGems, {
          userId,
          activeStrategy: 'hidden_gems_long_tail',
          contextPayload: sessionContext,
        }),
      ]);

    return {
      ...finalFeed,
      heroFeatured: heroSession.items[0] ?? finalFeed.heroFeatured,
      newForYou: forYouSession.items,
      becauseYouWatched: finalFeed.becauseYouWatched
        ? {
            ...finalFeed.becauseYouWatched,
            items: becauseSession.items,
          }
        : null,
      hiddenGems: gemsSession.items,
    };
  }

  public async critiqueRecommendations(
    input: CritiqueRequestInput
  ): Promise<CritiqueResponseDTO> {
    const userId = input.userId ?? 1;
    const limit = Math.max(1, Math.min(24, input.limit ?? 12));
    const mood: MoodTag = input.mood ?? 'all';
    const clientHour = input.clientHour ?? new Date().getHours();
    const device = input.device ?? 'CABIN DISPLAY 8K';

    const [snapshot, artifacts, user] = await Promise.all([
      this.deps.indexStore.getSnapshot(),
      this.deps.artifactStore.getSnapshot(),
      this.loadUserEntity(userId),
    ]);

    const baseMovie =
      input.baseMovieId !== undefined
        ? snapshot.mediaById.get(input.baseMovieId)
        : undefined;
    const anchorId = user.getTopLikedAnchorMovieId(4.0);
    const anchorMedia =
      baseMovie ??
      (anchorId !== undefined ? snapshot.mediaById.get(anchorId) : undefined);

    const context = this.buildScoringContext({
      user,
      mood,
      anchorMedia,
      snapshot,
      artifacts,
      clientHour,
      device,
    });

    const medianRatingCount = this.computeMedianRatingCount(snapshot);
    const longTailSet = new Set<number>(snapshot.longTailIds);

    interface CritiqueMediaEntry extends CritiqueCandidate {
      media: MediaEntity;
      bayesian: number;
    }

    const critiqueEntries: CritiqueMediaEntry[] = [];
    for (const media of snapshot.mediaList) {
      if (input.baseMovieId !== undefined && media.id === input.baseMovieId) {
        continue;
      }
      const stats = snapshot.avgMap.get(media.id) ?? {
        avg: 4.0,
        count: 0,
        bayesian: 4.0,
      };
      const isHiddenGem =
        (stats.count > 0 &&
          (medianRatingCount <= 0 || stats.count <= medianRatingCount) &&
          stats.bayesian >= MmrDiversityReranker.DEFAULT_MIN_BAYESIAN_AVG) ||
        longTailSet.has(media.id);

      critiqueEntries.push({
        id: media.id,
        genres: media.genres,
        moods: media.moods,
        runtimeMinutes: media.runtimeMinutes,
        year: media.year,
        isHiddenGem,
        score: stats.bayesian,
        primaryGenre: media.genres[0] ?? '',
        media,
        bayesian: stats.bayesian,
      });
    }

    const { matched, relaxedConstraints, totalMatchedBeforeRelax } =
      this.critiqueService.filterWithRelaxation(
        critiqueEntries,
        {
          genre: input.genre,
          mood: input.mood,
          maxRuntimeMinutes: input.maxRuntimeMinutes,
          minYear: input.minYear,
          preferHiddenGem: input.preferHiddenGem,
        },
        Math.min(4, limit)
      );

    let boundedMatched = matched;
    if (boundedMatched.length > 300) {
      const baseGenres = new Set(
        (baseMovie?.genres ?? []).map((g) => g.toLowerCase())
      );
      boundedMatched = [...boundedMatched]
        .sort((a, b) => {
          const overlapA =
            baseGenres.size > 0 &&
            a.genres.some((g) => baseGenres.has(g.toLowerCase()))
              ? 1
              : 0;
          const overlapB =
            baseGenres.size > 0 &&
            b.genres.some((g) => baseGenres.has(g.toLowerCase()))
              ? 1
              : 0;
          if (overlapB !== overlapA) return overlapB - overlapA;
          if (b.bayesian !== a.bayesian) return b.bayesian - a.bayesian;
          return a.id - b.id;
        })
        .slice(0, 300);
    }

    const baseVector = baseMovie
      ? this.resolveVector(baseMovie.id, snapshot, artifacts)
      : undefined;

    const scoredDtoById = new Map<number, RecommendedMovieDTO>();
    const mmrCandidates: MmrScoredCandidate[] = boundedMatched.map((entry) => {
      const { dto, relevance } = this.scoreCandidate(entry.media, context);
      const candVector = this.resolveVector(entry.id, snapshot, artifacts);
      let finalScore = relevance;

      if (baseVector) {
        const baseContentSim = Math.max(
          0,
          VectorMath.cosineSimilarity(baseVector, candVector)
        );
        finalScore = 0.6 * relevance + 0.4 * baseContentSim;
      }

      const finalDto: RecommendedMovieDTO = {
        ...dto,
        matchScore: Math.round(
          Math.max(72, Math.min(99, 68 + finalScore * 31))
        ),
      };
      scoredDtoById.set(entry.id, finalDto);

      return {
        movieId: entry.id,
        primaryGenre: entry.genres[0] ?? '',
        genres: entry.genres,
        relevance: finalScore,
        tfidfVector: candVector,
        bayesianAvg: entry.bayesian,
        ratingCount: dto.ratingCount,
      };
    });

    let items = this.mmrReranker
      .rerank(mmrCandidates, limit, MmrDiversityReranker.DEFAULT_LAMBDA_REL)
      .map((c) => scoredDtoById.get(c.movieId)!)
      .filter((m): m is RecommendedMovieDTO => Boolean(m));

    if (this.deps.artworkResolver && items.length > 0) {
      const persist = this.deps.catalogRepo
        ? (id: number, backdropUrl: string) =>
            this.deps.catalogRepo!.updateMediaEnrichment(id, { backdropUrl })
        : undefined;
      items = await this.deps.artworkResolver.hydrateItems(items, persist);
    }

    const critiqueContext: RecommendationSessionInput['contextPayload'] = {
      ...context.contextPayload,
      category: 'discover',
      critiqueApplied: {
        maxRuntimeMinutes: input.maxRuntimeMinutes,
        minYear: input.minYear,
        preferHiddenGem: input.preferHiddenGem,
        genre: input.genre,
        mood: input.mood,
      },
    };
    const attached = await this.attachSilentSession('discover_critique', items, {
      userId,
      activeStrategy: artifacts.isReady
        ? 'critique_hybrid_mmr'
        : 'critique_runtime_fallback',
      contextPayload: critiqueContext,
    });
    const sessionId = attached.sessionId ?? crypto.randomUUID();
    const targetMovieId = input.baseMovieId ?? attached.items[0]?.id;
    if (this.deps.telemetryRepo && targetMovieId && targetMovieId > 0) {
      try {
        await this.deps.telemetryRepo.logEvents(userId, [
          {
            movieId: targetMovieId,
            sessionId: attached.sessionId,
            impressionId: attached.items.find((m) => m.id === targetMovieId)
              ?.impressionId,
            eventType: 'critique_apply',
            contextPayload: {
              ...critiqueContext,
              relaxedConstraints,
            },
          },
        ]);
      } catch (err) {
        console.warn(
          `[Telemetry] Failed to log critique_apply: ${(err as Error).message}`
        );
      }
    }

    return {
      sessionId,
      items: attached.items,
      relaxedConstraints,
      totalMatchedBeforeRelax,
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
    const ranked = this.deps.assembler.rankSimilarFromPool(
      target,
      candidates,
      snapshot,
      limit,
      artifacts
    );
    const attached = await this.attachSilentSession('detail_similar', ranked, {
      userId,
      activeStrategy: artifacts.isReady
        ? 'item_knn_tfidf_similar'
        : 'runtime_similar_fallback',
      contextPayload: {
        category: 'detail',
      },
    });
    return attached.items;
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
        matchReason: `Vì bạn đánh giá cao ${target.title}`,
        explanationCode: 'BECAUSE_RATED_HIGH',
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
