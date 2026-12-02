import test from 'node:test';
import assert from 'node:assert/strict';
import { TeamDraftInterleavingService } from '../TeamDraftInterleavingService';

test('TeamDraftInterleavingService interleaves without duplicates and balances team credits', () => {
  const svc = new TeamDraftInterleavingService();
  const listA = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id }));
  const listB = [8, 7, 6, 5, 9, 10, 11, 12].map((id) => ({ id }));
  const draft = svc.interleave(listA, listB, 'switching_hybrid_mmr', 'funk_svd', 8, () => 0.25);
  assert.equal(draft.length, 8);
  assert.equal(new Set(draft.map((d) => d.item.id)).size, 8);
  const countA = draft.filter((d) => d.assignedTeam === 'A').length;
  const countB = draft.filter((d) => d.assignedTeam === 'B').length;
  assert.equal(countA, 4);
  assert.equal(countB, 4);
  assert.deepEqual(
    draft.map((d) => d.position),
    [0, 1, 2, 3, 4, 5, 6, 7]
  );
  assert.equal(draft[0].sourceAlgorithm, 'switching_hybrid_mmr');
  assert.equal(draft[1].sourceAlgorithm, 'funk_svd');
});

test('TeamDraftInterleavingService handles identical, duplicated, asymmetric, and empty lists cleanly', () => {
  const svc = new TeamDraftInterleavingService();

  // Identical lists with internal duplicates -> zero duplicates, 4/4 credit split
  const dupList = [1, 1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id }));
  const identicalRes = svc.draft(dupList, dupList, 'algo_a', 'algo_b', 8, () => 0.75);
  assert.equal(identicalRes.firstTurn, 'B');
  assert.equal(identicalRes.config.method, 'team_draft');
  assert.equal(identicalRes.config.listSize, 8);
  assert.equal(new Set(identicalRes.items.map((e) => e.item.id)).size, 8);
  assert.equal(identicalRes.items.filter((e) => e.assignedTeam === 'A').length, 4);
  assert.equal(identicalRes.items.filter((e) => e.assignedTeam === 'B').length, 4);

  // Asymmetric short listA (2 items) + listB (5 items) -> drains B cleanly without infinite loop
  const shortA = [10, 20].map((id) => ({ id }));
  const longerB = [20, 30, 40, 50, 60].map((id) => ({ id }));
  const asymRes = svc.draft(shortA, longerB, 'algo_a', 'algo_b', 8, () => 0.1);
  assert.equal(asymRes.items.length, 6);
  assert.equal(new Set(asymRes.items.map((e) => e.item.id)).size, 6);
  assert.equal(asymRes.config.listSize, 6);

  // Both empty -> empty result, no throw
  const emptyRes = svc.draft([], [], 'algo_a', 'algo_b', 8, () => 0.1);
  assert.equal(emptyRes.items.length, 0);
  assert.equal(emptyRes.config.listSize, 0);
});

test('TeamDraftInterleavingService coin flip alternates firstTurn fairly across trials', () => {
  const svc = new TeamDraftInterleavingService();
  const listA = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id }));
  const listB = [11, 12, 13, 14, 15, 16, 17, 18].map((id) => ({ id }));
  let state = 12345;
  const seededRng = () => {
    state = (1103515245 * state + 12345) & 0x7fffffff;
    return state / 0x80000000;
  };
  let firstA = 0;
  let firstB = 0;
  for (let i = 0; i < 200; i++) {
    const res = svc.draft(listA, listB, 'a', 'b', 8, seededRng);
    if (res.firstTurn === 'A') firstA += 1;
    else firstB += 1;
  }
  assert.ok(firstA >= 70 && firstB >= 70, `Expected balanced coin flips, got A=${firstA}, B=${firstB}`);
});

import { MovieEntity } from '../../../domain/MovieEntity';
import { InMemoryMediaRepository } from '../../../repositories/InMemoryMediaRepository';
import { InMemoryTelemetryRepository } from '../../../repositories/TelemetryRepository';
import { NullModelArtifactRepository } from '../../../repositories/ModelArtifactRepository';
import { BaselineBiasStrategy } from '../BaselineBiasStrategy';
import { ContextAwareStrategy } from '../ContextAwareStrategy';
import { FunkSvdStrategy } from '../FunkSvdStrategy';
import { HybridRecommendationService } from '../HybridRecommendationService';
import { ItemKnnAdjustedStrategy } from '../ItemKnnAdjustedStrategy';
import { MatchReasonExplainer } from '../MatchReasonExplainer';
import { MmrDiversityReranker } from '../MmrDiversityReranker';
import { ModelArtifactStore } from '../ModelArtifactStore';
import { RecommendationFeedAssembler } from '../RecommendationFeedAssembler';
import { RecommendationIndexStore } from '../RecommendationIndexStore';
import { SlopeOneStrategy } from '../SlopeOneStrategy';
import { SwitchingHybridOrchestrator } from '../SwitchingHybridOrchestrator';
import { TfidfContentStrategy } from '../TfidfContentStrategy';
import { UserKnnStrategy } from '../UserKnnStrategy';

function buildServiceWithInterleaving(options: {
  enabled: boolean;
  algoA?: string;
  algoB?: string;
  telemetryRepo?:
    | InMemoryTelemetryRepository
    | {
        recordSessionWithImpressions: () => Promise<never>;
        logEvents: () => Promise<never>;
      };
}) {
  const mediaRepo = new InMemoryMediaRepository();
  const telemetryRepo =
    options.telemetryRepo ?? new InMemoryTelemetryRepository({ warn: () => {} });
  const baseline = new BaselineBiasStrategy();
  const explainer = new MatchReasonExplainer();
  const mmrReranker = new MmrDiversityReranker();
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
    artifactStore: new ModelArtifactStore(new NullModelArtifactRepository(), {
      logger: { warn: () => {} },
    }),
    orchestrator,
    explainer,
    assembler: new RecommendationFeedAssembler(mmrReranker, explainer),
    mmrReranker,
    catalogRepo: mediaRepo,
    telemetryRepo: telemetryRepo as never,
    interleavingService: new TeamDraftInterleavingService(),
    interleavingConfig: {
      interleavingEnabled: options.enabled,
      interleavingPlacement: 'home_for_you',
      interleavingAlgoA: options.algoA ?? 'switching_hybrid_mmr',
      interleavingAlgoB: options.algoB ?? 'funk_svd',
    },
    interleavingRng: () => 0.25,
  });

  return { service, telemetryRepo };
}

test('HybridRecommendationService silently interleaves home_for_you into Domain C without leaking assignedTeam to DTO', async () => {
  const telemetry = new InMemoryTelemetryRepository({ warn: () => {} });
  const { service } = buildServiceWithInterleaving({
    enabled: true,
    algoA: 'switching_hybrid_mmr',
    algoB: 'borda_hybrid',
    telemetryRepo: telemetry,
  });

  const feed = await service.generateFeed(1, 'all', 'home');
  assert.equal(feed.newForYou.length, 8);
  assert.equal(new Set(feed.newForYou.map((m) => m.id)).size, 8);
  for (const item of feed.newForYou) {
    assert.ok(item.sessionId);
    assert.ok(item.impressionId);
    assert.equal('assignedTeam' in item, false);
    assert.equal('assigned_team' in item, false);
    assert.equal('sourceAlgorithm' in item, false);
  }

  const session = telemetry
    .getBufferedSessions()
    .find((s) => s.placement === 'home_for_you');
  assert.ok(session);
  assert.equal(session.activeStrategy, 'team_draft_interleaving');
  assert.deepEqual(session.interleavingConfig, {
    method: 'team_draft',
    algoA: 'switching_hybrid_mmr',
    algoB: 'borda_hybrid',
    firstTurn: 'A',
    listSize: 8,
  });
  const teamACount = session.impressions.filter((i) => i.assignedTeam === 'A').length;
  const teamBCount = session.impressions.filter((i) => i.assignedTeam === 'B').length;
  assert.equal(teamACount, 4);
  assert.equal(teamBCount, 4);
});

test('HybridRecommendationService keeps SINGLE when interleaving disabled and survives unknown algo or telemetry error', async () => {
  const disabledTel = new InMemoryTelemetryRepository({ warn: () => {} });
  const disabled = buildServiceWithInterleaving({
    enabled: false,
    telemetryRepo: disabledTel,
  });
  await disabled.service.generateFeed(1, 'all', 'home');
  const singleSession = disabledTel
    .getBufferedSessions()
    .find((s) => s.placement === 'home_for_you');
  assert.ok(singleSession);
  assert.equal(singleSession.interleavingConfig ?? null, null);
  assert.ok(singleSession.impressions.every((i) => i.assignedTeam === 'SINGLE'));

  // Unknown algorithm + failing telemetry must still return valid HTTP-200 feed
  const resilient = buildServiceWithInterleaving({
    enabled: true,
    algoA: 'unknown_algo_name',
    algoB: 'funk_svd',
    telemetryRepo: {
      recordSessionWithImpressions: async () => {
        throw new Error('telemetry db offline');
      },
      logEvents: async () => {
        throw new Error('telemetry db offline');
      },
    },
  });
  const feed = await resilient.service.generateFeed(1, 'all', 'home');
  assert.equal(feed.newForYou.length, 8);
  assert.equal('assignedTeam' in feed.newForYou[0], false);
});

test('HybridRecommendationService resolves hybrid_borda alias and persists canonical fallback algorithm in Domain C', async () => {
  const bordaTel = new InMemoryTelemetryRepository({ warn: () => {} });
  const bordaSvc = buildServiceWithInterleaving({
    enabled: true,
    algoA: 'hybrid_borda',
    algoB: 'unknown_algo_name',
    telemetryRepo: bordaTel,
  });

  const feed = await bordaSvc.service.generateFeed(1, 'all', 'home');
  assert.equal(feed.newForYou.length, 8);

  const session = bordaTel
    .getBufferedSessions()
    .find((s) => s.placement === 'home_for_you');
  assert.ok(session);
  assert.deepEqual(session.interleavingConfig, {
    method: 'team_draft',
    algoA: 'borda_hybrid',
    algoB: 'switching_hybrid',
    firstTurn: 'A',
    listSize: 8,
  });
  const teamA = session.impressions.filter((i) => i.assignedTeam === 'A');
  const teamB = session.impressions.filter((i) => i.assignedTeam === 'B');
  assert.ok(teamA.length > 0 && teamA.every((i) => i.sourceAlgorithm === 'borda_hybrid'));
  assert.ok(teamB.length > 0 && teamB.every((i) => i.sourceAlgorithm === 'switching_hybrid'));
});
