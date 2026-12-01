// server/src/controllers/__tests__/CritiqueControllerAndFeed.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { MovieEntity } from '../../domain/MovieEntity';
import { JwtAuthMiddleware } from '../../middleware/JwtAuthMiddleware';
import { createEmptyArtifactSnapshot, NullModelArtifactRepository } from '../../repositories/ModelArtifactRepository';
import { ArtworkResolverService } from '../../services/ArtworkResolverService';
import { BaselineBiasStrategy } from '../../services/recommendation/BaselineBiasStrategy';
import { ContextAwareStrategy } from '../../services/recommendation/ContextAwareStrategy';
import { CritiqueRelaxationService } from '../../services/recommendation/CritiqueRelaxationService';
import { FunkSvdStrategy } from '../../services/recommendation/FunkSvdStrategy';
import { HybridRecommendationService } from '../../services/recommendation/HybridRecommendationService';
import { ItemKnnAdjustedStrategy } from '../../services/recommendation/ItemKnnAdjustedStrategy';
import { MatchReasonExplainer } from '../../services/recommendation/MatchReasonExplainer';
import { MmrDiversityReranker } from '../../services/recommendation/MmrDiversityReranker';
import { ModelArtifactStore } from '../../services/recommendation/ModelArtifactStore';
import { RecommendationFeedAssembler } from '../../services/recommendation/RecommendationFeedAssembler';
import { RecommendationIndexStore } from '../../services/recommendation/RecommendationIndexStore';
import { SlopeOneStrategy } from '../../services/recommendation/SlopeOneStrategy';
import { SwitchingHybridOrchestrator } from '../../services/recommendation/SwitchingHybridOrchestrator';
import { TfidfContentStrategy } from '../../services/recommendation/TfidfContentStrategy';
import { UserKnnStrategy } from '../../services/recommendation/UserKnnStrategy';
import { JwtTokenProvider } from '../../services/auth/JwtTokenProvider';
import { RecommendationController } from '../RecommendationController';

const JARGON_RE = /(SVD|Funk|kNN|Pearson|Slope One|TF-IDF|Bayesian|Borda|MMR|assigned_team)/i;

function makeMovie(
  id: number,
  title: string,
  genres: string[],
  overrides: Partial<ConstructorParameters<typeof MovieEntity>[0]> = {}
): MovieEntity {
  return new MovieEntity({
    id,
    tmdbId: 8000 + id,
    mediaType: 'movie',
    title,
    provider: 'NETFLIX',
    year: 2022,
    runtimeMinutes: 100,
    ageRating: '15',
    resolution: '4K',
    genres,
    tags: genres.map((g) => g.toLowerCase()),
    moods: ['mind-bending'],
    synopsis: `${title} explores ${genres.join(' ')}.`,
    backdropUrl: `/backdrops/${id}.jpg`,
    ...overrides,
  });
}

test('RecommendationFeedAssembler contains zero id<=16 or showcasePriority hardcodes', () => {
  const source = fs.readFileSync(
    path.resolve(__dirname, '../../services/recommendation/RecommendationFeedAssembler.ts'),
    'utf-8'
  );
  assert.doesNotMatch(source, /id\s*<=\s*16/);
  assert.doesNotMatch(source, /showcasePriority/);
  assert.doesNotMatch(source, /\.id\s*===\s*1\b/);
});

test('HybridRecommendationService produces MMR newForYou, hydrated hiddenGems, onboardingRequired, and extreme critique results', async () => {
  const movies: MovieEntity[] = [
    ...Array.from({ length: 6 }, (_, i) =>
      makeMovie(101 + i, `Popular Action ${i + 1}`, ['Action', 'Sci-Fi'], { year: 2023 })
    ),
    ...Array.from({ length: 6 }, (_, i) =>
      makeMovie(201 + i, `Hidden Gem ${i + 1}`, [i % 2 === 0 ? 'Sci-Fi' : 'Mystery'], {
        year: 2016 + i,
        runtimeMinutes: 95 + i * 5,
        backdropUrl: '',
      })
    ),
  ];

  // Popular items have 10 ratings; long-tail items have 2 high ratings (bayesian >= 3.7)
  const ratings = [
    ...movies.slice(0, 6).flatMap((m) =>
      Array.from({ length: 10 }, (_, u) => ({
        userId: u + 2,
        movieId: m.id,
        rating: 4.5,
        ratedAt: '2025-01-01T00:00:00Z',
      }))
    ),
    ...movies.slice(6).flatMap((m) => [
      { userId: 2, movieId: m.id, rating: 5.0, ratedAt: '2025-01-02T00:00:00Z' },
      { userId: 3, movieId: m.id, rating: 5.0, ratedAt: '2025-01-02T00:00:00Z' },
    ]),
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
    getUserRatings: async () => [],
    upsertRating: async () => {},
  };

  const baseline = new BaselineBiasStrategy();
  const explainer = new MatchReasonExplainer();
  const mmrReranker = new MmrDiversityReranker();
  const critiqueService = new CritiqueRelaxationService(mmrReranker);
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
    isConfigured: () => true,
    searchMulti: async (query: string) => ({
      items: [
        makeMovie(999, query, ['Sci-Fi'], {
          backdropUrl: `/hydrated/${query.toLowerCase().replace(/\s+/g, '-')}.jpg`,
        }),
      ],
      total: 1,
      totalPages: 1,
    }),
    fetchPopular: async () => ({ items: [], total: 0, totalPages: 1 }),
    enrichMedia: async (entity: MovieEntity) =>
      new MovieEntity({ ...entity.toDTO(), backdropUrl: `/hydrated/${entity.id}.jpg` }),
  };
  const artifactStore = new ModelArtifactStore(new NullModelArtifactRepository(), {
    logger: { warn: () => {} },
  });

  const service = new HybridRecommendationService({
    storageStatus: { getStorageMode: () => 'memory-fallback', getCatalogCounts: async () => ({ movieCount: movies.length, ratingCount: ratings.length }) },
    ratingRepo,
    watchlistRepo: { getWatchlist: async () => [], toggleWatchlist: async () => true },
    watchHistoryRepo: { getWatchHistory: async () => [], upsertWatchProgress: async () => { throw new Error('unused'); } },
    userProfileRepo: {
      getUserProfile: async () => ({
        id: 1,
        name: 'New Passenger',
        avatarUrl: '',
        role: 'user',
        onboardingCompleted: false,
        preferredGenres: ['Sci-Fi'],
        preferredMoods: ['mind-bending'],
      }),
    },
    externalProvider,
    indexStore: new RecommendationIndexStore(catalogRepo, ratingRepo),
    artifactStore,
    orchestrator,
    explainer,
    assembler: new RecommendationFeedAssembler(mmrReranker, explainer),
    mmrReranker,
    critiqueService,
    artworkResolver: new ArtworkResolverService(externalProvider),
    catalogRepo,
  });

  const guestFeed = await service.generateFeed(1, 'all', 'home', {
    clientHour: 0,
    device: 'CREW TABLET',
    isAuthenticated: false,
  });
  assert.equal(guestFeed.onboardingRequired, false);
  assert.ok(guestFeed.hiddenGems.length > 0);
  for (const gem of guestFeed.hiddenGems) {
    assert.equal(gem.explanationCode, 'HIDDEN_GEM_DISCOVERY');
    assert.doesNotMatch(gem.matchReason, JARGON_RE);
    assert.match(gem.backdropUrl, /\/hydrated\//);
  }
  for (let i = 2; i < guestFeed.newForYou.length; i++) {
    assert.ok(
      !(
        guestFeed.newForYou[i].genres[0] === guestFeed.newForYou[i - 1].genres[0] &&
        guestFeed.newForYou[i - 1].genres[0] === guestFeed.newForYou[i - 2].genres[0]
      )
    );
  }

  const authFeed = await service.generateFeed(1, 'all', 'home', { isAuthenticated: true });
  assert.equal(authFeed.onboardingRequired, true);

  const critiqueRes = await service.critiqueRecommendations({
    userId: 1,
    genre: 'Sci-Fi',
    mood: 'mind-bending',
    maxRuntimeMinutes: 45,
    minYear: 2026,
    preferHiddenGem: true,
    limit: 8,
  });
  assert.match(critiqueRes.sessionId, /^[0-9a-f-]{36}$/i);
  assert.ok(critiqueRes.items.length >= 1);
  assert.ok(critiqueRes.relaxedConstraints.length >= 2);
  assert.equal(critiqueRes.totalMatchedBeforeRelax, 0);
});

test('RecommendationController applies optionalAuth override, passes clientHour=0, and exposes POST /recommendations/critique', async () => {
  const calls: Array<{ type: string; userId: number; clientHour?: number; device?: string }> = [];
  const fakeService = {
    generateFeed: async (
      userId: number,
      _mood = 'all',
      _category = 'home',
      ctx?: { clientHour?: number; device?: string; isAuthenticated?: boolean }
    ) => {
      calls.push({ type: 'feed', userId, clientHour: ctx?.clientHour, device: ctx?.device });
      return {
        heroFeatured: {} as never,
        newForYou: [],
        popularSuggestions: [],
        becauseYouWatched: null,
        continueWatching: [],
        myList: [],
        hiddenGems: [],
        onboardingRequired: Boolean(ctx?.isAuthenticated),
        storageMode: 'memory-fallback' as const,
        tmdbEnabled: false,
        engineStats: {
          totalMovies: 0,
          totalRatings: 0,
          userRatingsCount: 0,
          weights: { contentBased: 0.65, collaborative: 0, popularityPrior: 0.25 },
        },
      };
    },
    getSimilarMedia: async () => [],
    critiqueRecommendations: async (input: { userId?: number; clientHour?: number; device?: string }) => {
      calls.push({ type: 'critique', userId: input.userId ?? 1, clientHour: input.clientHour, device: input.device });
      return {
        sessionId: '00000000-0000-4000-8000-000000000001',
        items: [],
        relaxedConstraints: ['Đã mở rộng thời lượng'],
        totalMatchedBeforeRelax: 0,
      };
    },
  };

  const tokens = new JwtTokenProvider({ jwtSecret: 'test-secret', jwtExpiresIn: '1h' });
  const mw = new JwtAuthMiddleware(tokens, 'internal');
  const app = express();
  app.use(express.json());
  app.use('/api', new RecommendationController(fakeService as never, mw).getRouter());

  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const guestRes = await fetch(`${base}/api/recommendations?userId=2&clientHour=0&device=CREW%20TABLET`);
    assert.equal(guestRes.status, 200);
    assert.deepEqual(calls[0], { type: 'feed', userId: 2, clientHour: 0, device: 'CREW TABLET' });

    const jwt = tokens.sign({ userId: 7, email: 'u7@spacex.vod', name: 'U7', role: 'user' });
    const authRes = await fetch(`${base}/api/recommendations?userId=2&clientHour=23`, {
      headers: { Authorization: `Bearer ${jwt}` },
    });
    assert.equal(authRes.status, 200);
    assert.deepEqual(calls[1], { type: 'feed', userId: 7, clientHour: 23, device: undefined });

    const critiqueRes = await fetch(`${base}/api/recommendations/critique`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ userId: 2, maxRuntimeMinutes: 90, preferHiddenGem: true }),
    });
    assert.equal(critiqueRes.status, 200);
    assert.equal(calls[2].userId, 7);

    const badCritique = await fetch(`${base}/api/recommendations/critique`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxRuntimeMinutes: 10 }),
    });
    assert.equal(badCritique.status, 400);
  } finally {
    server.close();
  }
});
