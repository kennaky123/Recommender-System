import test from 'node:test';
import assert from 'node:assert/strict';
import { MovieEntity } from '../../../domain/MovieEntity';
import { NullModelArtifactRepository, createEmptyArtifactSnapshot } from '../../../repositories/ModelArtifactRepository';
import { ArtworkResolverService } from '../../ArtworkResolverService';
import { BaselineBiasStrategy } from '../BaselineBiasStrategy';
import { ContextAwareStrategy } from '../ContextAwareStrategy';
import { FunkSvdStrategy } from '../FunkSvdStrategy';
import { HybridRecommendationService } from '../HybridRecommendationService';
import { ItemKnnAdjustedStrategy } from '../ItemKnnAdjustedStrategy';
import { MatchReasonExplainer } from '../MatchReasonExplainer';
import { ModelArtifactStore } from '../ModelArtifactStore';
import { RecommendationFeedAssembler } from '../RecommendationFeedAssembler';
import { RecommendationIndexStore } from '../RecommendationIndexStore';
import { SlopeOneStrategy } from '../SlopeOneStrategy';
import { SwitchingHybridOrchestrator } from '../SwitchingHybridOrchestrator';
import { TfidfContentStrategy } from '../TfidfContentStrategy';
import { UserKnnStrategy } from '../UserKnnStrategy';

const JARGON_RE = /(SVD|Funk|kNN|Pearson|Slope One|TF-IDF|Bayesian|Borda|MMR|assigned_team)/i;

function makeMovie(id: number, title: string, genre: string): MovieEntity {
  return new MovieEntity({
    id,
    tmdbId: 5000 + id,
    mediaType: 'movie',
    title,
    provider: 'NETFLIX',
    year: 2023,
    runtimeMinutes: 105,
    ageRating: '15',
    resolution: '4K',
    genres: [genre],
    tags: [genre.toLowerCase()],
    moods: ['mind-bending'],
    synopsis: `${title} explores ${genre}.`,
    backdropUrl: '/backdrops/test.jpg',
  });
}

function buildService(
  artifactStore: ModelArtifactStore,
  options: { withArtworkResolver?: boolean; movies?: MovieEntity[] } = {}
) {
  const movies = options.movies ?? [
    makeMovie(101, 'Starfall', 'Sci-Fi'),
    makeMovie(102, 'Orbit', 'Sci-Fi'),
    makeMovie(103, 'Laugh Track', 'Comedy'),
  ];
  const ratings = [
    { userId: 1, movieId: 101, rating: 5.0, ratedAt: '2025-01-01T00:00:00Z' },
  ];
  const catalogRepo = {
    getAllMedia: async () => movies,
    getMediaById: async (id: number) => movies.find((m) => m.id === id) ?? null,
    searchPaginated: async () => ({ items: [], total: 0, page: 1, totalPages: 1 }),
    upsertExternalMedia: async () => movies[0],
    updateMediaEnrichment: async () => {},
  };
  const ratingRepo = {
    getAllRatings: async () => ratings,
    getUserRatings: async () => ratings,
    upsertRating: async () => {},
  };
  const baseline = new BaselineBiasStrategy();
  const explainer = new MatchReasonExplainer();
  const orchestrator = new SwitchingHybridOrchestrator({
    baseline,
    funkSvd: new FunkSvdStrategy(baseline),
    itemKnn: new ItemKnnAdjustedStrategy(baseline),
    userKnn: new UserKnnStrategy(baseline),
    slopeOne: new SlopeOneStrategy(baseline),
    tfidf: new TfidfContentStrategy(),
    context: new ContextAwareStrategy(),
    explainer,
  });

  const externalProvider = {
    isConfigured: () => false,
    searchMulti: async () => ({ items: [], total: 0, totalPages: 1 }),
    fetchPopular: async () => ({ items: [], total: 0, totalPages: 1 }),
    enrichMedia: async (entity: MovieEntity) => entity,
  };

  return new HybridRecommendationService({
    storageStatus: { getStorageMode: () => 'memory-fallback', getCatalogCounts: async () => ({ movieCount: movies.length, ratingCount: 1 }) },
    ratingRepo,
    watchlistRepo: { getWatchlist: async () => [], toggleWatchlist: async () => true },
    watchHistoryRepo: { getWatchHistory: async () => [], upsertWatchProgress: async () => { throw new Error('unused'); } },
    userProfileRepo: {
      getUserProfile: async () => ({
        id: 1,
        name: 'Voyager',
        avatarUrl: '',
        role: 'user',
        onboardingCompleted: true,
        preferredGenres: ['Sci-Fi'],
        preferredMoods: ['mind-bending'],
      }),
    },
    externalProvider,
    indexStore: new RecommendationIndexStore(catalogRepo, ratingRepo),
    artifactStore,
    orchestrator,
    explainer,
    assembler: new RecommendationFeedAssembler(),
    artworkResolver: options.withArtworkResolver
      ? new ArtworkResolverService(externalProvider)
      : undefined,
  });
}

test('HybridRecommendationService generates natural-reason feed in both Domain B fallback and active-artifact modes', async () => {
  // 1. Fallback mode (NullModelArtifactRepository -> isReady = false)
  const fallbackStore = new ModelArtifactStore(new NullModelArtifactRepository(), {
    logger: { warn: () => {} },
  });
  const feedFallback = await buildService(fallbackStore).generateFeed(1, 'all', 'home');
  assert.ok(feedFallback.newForYou.length > 0);
  for (const item of feedFallback.newForYou) {
    assert.ok(item.matchReason.length > 0);
    assert.doesNotMatch(item.matchReason, JARGON_RE);
  }

  // 2. Active artifact mode (Domain B ready)
  const snap = createEmptyArtifactSnapshot();
  snap.isReady = true;
  snap.activeVersions = { tfidf_cb: 'tf-v1', baseline_bias: 'b-v1' };
  snap.globalStats = { globalMean: 3.8, totalRatings: 10, bayesianM: 10 };
  snap.tfidfTerms.set(101, new Map([['sci-fi', 1.0]]));
  snap.tfidfTerms.set(102, new Map([['sci-fi', 1.0]]));
  snap.tfidfTerms.set(103, new Map([['comedy', 1.0]]));
  const activeStore = new ModelArtifactStore({ loadActiveSnapshot: async () => snap });
  const feedActive = await buildService(activeStore).generateFeed(1, 'all', 'home');
  assert.ok(feedActive.newForYou.length > 0);
  for (const item of feedActive.newForYou) {
    assert.doesNotMatch(item.matchReason, JARGON_RE);
  }
});

test('HybridRecommendationService handles empty category pool with artworkResolver without throwing on undefined heroFeatured', async () => {
  const fallbackStore = new ModelArtifactStore(new NullModelArtifactRepository(), {
    logger: { warn: () => {} },
  });
  const feedShows = await buildService(fallbackStore, { withArtworkResolver: true }).generateFeed(
    1,
    'all',
    'shows'
  );
  assert.equal(feedShows.newForYou.length, 0);
  assert.equal(feedShows.heroFeatured, undefined);
});
