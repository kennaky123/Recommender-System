// server/src/services/__tests__/TelemetryAndFeedbackLoop.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { MovieEntity } from '../../domain/MovieEntity';
import { InMemoryMediaRepository } from '../../repositories/InMemoryMediaRepository';
import { InMemoryTelemetryRepository } from '../../repositories/TelemetryRepository';
import { NullModelArtifactRepository } from '../../repositories/ModelArtifactRepository';
import { BaselineBiasStrategy } from '../recommendation/BaselineBiasStrategy';
import { ContextAwareStrategy } from '../recommendation/ContextAwareStrategy';
import { CritiqueRelaxationService } from '../recommendation/CritiqueRelaxationService';
import { FunkSvdStrategy } from '../recommendation/FunkSvdStrategy';
import { HybridRecommendationService } from '../recommendation/HybridRecommendationService';
import { ItemKnnAdjustedStrategy } from '../recommendation/ItemKnnAdjustedStrategy';
import { MatchReasonExplainer } from '../recommendation/MatchReasonExplainer';
import { MmrDiversityReranker } from '../recommendation/MmrDiversityReranker';
import { ModelArtifactStore } from '../recommendation/ModelArtifactStore';
import { RecommendationFeedAssembler } from '../recommendation/RecommendationFeedAssembler';
import { RecommendationIndexStore } from '../recommendation/RecommendationIndexStore';
import { SlopeOneStrategy } from '../recommendation/SlopeOneStrategy';
import { SwitchingHybridOrchestrator } from '../recommendation/SwitchingHybridOrchestrator';
import { TfidfContentStrategy } from '../recommendation/TfidfContentStrategy';
import { UserKnnStrategy } from '../recommendation/UserKnnStrategy';
import { UserActivityService } from '../UserActivityService';

function createRecommender(telemetryRepo: InMemoryTelemetryRepository | { recordSessionWithImpressions: () => Promise<never>; logEvents: () => Promise<never> }) {
  const mediaRepo = new InMemoryMediaRepository();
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

  const service = new HybridRecommendationService({
    storageStatus: mediaRepo,
    ratingRepo: mediaRepo,
    watchlistRepo: mediaRepo,
    watchHistoryRepo: mediaRepo,
    userProfileRepo: mediaRepo,
    externalProvider: {
      isConfigured: () => false,
      searchMulti: async () => ({ items: [], total: 0, totalPages: 1 }),
      fetchPopular: async () => ({ items: [], total: 0, totalPages: 1 }),
      enrichMedia: async (e: MovieEntity) => e,
    },
    indexStore: new RecommendationIndexStore(mediaRepo, mediaRepo),
    artifactStore: new ModelArtifactStore(new NullModelArtifactRepository(), { logger: { warn: () => {} } }),
    orchestrator,
    explainer,
    assembler: new RecommendationFeedAssembler(mmrReranker, explainer),
    mmrReranker,
    critiqueService,
    catalogRepo: mediaRepo,
    telemetryRepo: telemetryRepo as never,
  });

  return { mediaRepo, service };
}

test('HybridRecommendationService attaches sessionId/impressionId silently without exposing assignedTeam and survives telemetry errors', async () => {
  const telemetry = new InMemoryTelemetryRepository({ warn: () => {} });
  const { service } = createRecommender(telemetry);

  const feed = await service.generateFeed(1, 'all', 'home', { clientHour: 22, device: 'CREW TABLET' });
  assert.ok(feed.heroFeatured.sessionId);
  assert.ok(feed.heroFeatured.impressionId);
  assert.equal('assignedTeam' in feed.heroFeatured, false);
  assert.equal('assigned_team' in feed.heroFeatured, false);
  for (const item of feed.newForYou) {
    assert.ok(item.sessionId);
    assert.ok(item.impressionId);
  }
  assert.ok(telemetry.getBufferedSessions().some((s) => s.placement === 'home_for_you'));

  const critique = await service.critiqueRecommendations({ userId: 1, genre: 'Sci-Fi', limit: 6 });
  assert.equal(critique.items[0].sessionId, critique.sessionId);
  assert.ok(critique.items[0].impressionId);
  assert.ok(telemetry.getBufferedEvents().some((e) => e.eventType === 'critique_apply'));

  const broken = createRecommender({
    recordSessionWithImpressions: async () => { throw new Error('telemetry db down'); },
    logEvents: async () => { throw new Error('telemetry db down'); },
  });
  const resilientFeed = await broken.service.generateFeed(1, 'all', 'home');
  assert.ok(resilientFeed.newForYou.length > 0);
});

test('UserActivityService invalidates cache only at >=50% progress and emits non-duplicate watch milestones', async () => {
  const mediaRepo = new InMemoryMediaRepository();
  const telemetry = new InMemoryTelemetryRepository({ warn: () => {} });
  let invalidations = 0;

  const userService = new UserActivityService({
    storageStatus: mediaRepo,
    catalogRepo: mediaRepo,
    ratingRepo: mediaRepo,
    watchlistRepo: mediaRepo,
    watchHistoryRepo: mediaRepo,
    userProfileRepo: mediaRepo,
    telemetryRepo: telemetry,
    cacheInvalidator: { invalidateCache: () => { invalidations += 1; } },
    recommender: {
      generateFeed: async () => ({
        heroFeatured: {} as never,
        newForYou: [],
        popularSuggestions: [],
        becauseYouWatched: null,
        continueWatching: [],
        myList: [],
        hiddenGems: [],
        storageMode: 'memory-fallback',
        tmdbEnabled: false,
        engineStats: {
          totalMovies: 16,
          totalRatings: 0,
          userRatingsCount: 0,
          weights: { contentBased: 0.65, collaborative: 0, popularityPrior: 0.25 },
        },
      }),
      getSimilarMedia: async () => [],
      critiqueRecommendations: async () => { throw new Error('unused'); },
    },
  });

  // 0% -> 30%: play_25 only, no cache invalidation
  await userService.recordWatchProgress(1, 2, 300, 1000, 1, 1, { device: 'CREW TABLET', clientHour: 23 });
  assert.equal(invalidations, 0);
  assert.deepEqual(telemetry.getBufferedEvents().map((e) => e.eventType), ['play_25']);

  // 30% -> 60%: play_50 + invalidates cache
  await userService.recordWatchProgress(1, 2, 600, 1000, 1, 1, { device: 'CREW TABLET', clientHour: 23 });
  assert.equal(invalidations, 1);
  assert.deepEqual(telemetry.getBufferedEvents().map((e) => e.eventType), ['play_25', 'play_50']);

  // 60% -> 95%: play_complete + invalidates cache, completed=true
  const doneRes = await userService.recordWatchProgress(1, 2, 950, 1000, 1, 1, { device: 'CREW TABLET', clientHour: 23 });
  assert.equal(invalidations, 2);
  assert.equal(doneRes.record.completed, true);
  assert.deepEqual(telemetry.getBufferedEvents().map((e) => e.eventType), ['play_25', 'play_50', 'play_complete']);

  // 95% -> 96%: does not duplicate play_25/50/complete
  await userService.recordWatchProgress(1, 2, 960, 1000, 1, 1);
  assert.equal(telemetry.getBufferedEvents().length, 3);

  // Jump 0% -> 95% on another movie emits all 3 crossed milestones once
  await userService.recordWatchProgress(1, 3, 950, 1000, 1, 1);
  assert.deepEqual(
    telemetry.getBufferedEvents().slice(3).map((e) => e.eventType),
    ['play_25', 'play_50', 'play_complete']
  );

  await userService.rateMedia(1, 4, 5.0, {
    sessionId: '00000000-0000-4000-8000-000000000001',
    impressionId: 7,
  });
  const lastEvent = telemetry.getBufferedEvents().at(-1);
  assert.equal(lastEvent?.eventType, 'rate');
  assert.equal(lastEvent?.eventValue, 5);
  assert.equal(lastEvent?.impressionId, 7);
});

test('UserActivityService suppresses unviewed home impression logging while preserving auth/device context', async () => {
  const telemetry = new InMemoryTelemetryRepository({ warn: () => {} });
  const { mediaRepo, service } = createRecommender(telemetry);
  let invalidations = 0;

  const userService = new UserActivityService({
    storageStatus: mediaRepo,
    catalogRepo: mediaRepo,
    ratingRepo: mediaRepo,
    watchlistRepo: mediaRepo,
    watchHistoryRepo: mediaRepo,
    userProfileRepo: mediaRepo,
    telemetryRepo: telemetry,
    cacheInvalidator: {
      invalidateCache: () => {
        invalidations += 1;
        service.invalidateCache();
      },
    },
    recommender: service,
  });

  const progressRes = await userService.recordWatchProgress(
    1,
    2,
    600,
    1000,
    1,
    1,
    { device: 'CREW TABLET', clientHour: 23 }
  );
  assert.equal(invalidations, 1);
  assert.equal(progressRes.feed.onboardingRequired, true);
  assert.equal(
    telemetry.getBufferedSessions().length,
    0,
    'Mutation refresh feeds must not log unrendered home impressions'
  );
  assert.deepEqual(
    telemetry.getBufferedEvents().map((e) => e.eventType),
    ['play_25', 'play_50']
  );
});
