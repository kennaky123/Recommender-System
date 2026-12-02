// server/src/controllers/__tests__/OnboardingAndTelemetry.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { InMemoryTelemetryRepository } from '../../repositories/TelemetryRepository';
import { JwtTokenProvider } from '../../services/auth/JwtTokenProvider';
import { JwtAuthMiddleware } from '../../middleware/JwtAuthMiddleware';
import { TelemetryController } from '../TelemetryController';

test('InMemoryTelemetryRepository enforces 500-event FIFO ring-buffer and logs ephemeral warning once', async () => {
  const warnings: string[] = [];
  const repo = new InMemoryTelemetryRepository({ warn: (m) => warnings.push(m) });

  const persisted = await repo.recordSessionWithImpressions({
    userId: 1,
    placement: 'home_for_you',
    activeStrategy: 'switching_hybrid_mmr',
    contextPayload: { timeBucket: 'evening' },
    impressions: [
      { movieId: 10, position: 0, sourceAlgorithm: 'switching_hybrid_mmr', matchScore: 95 },
      { movieId: 11, position: 1, sourceAlgorithm: 'switching_hybrid_mmr', matchScore: 91 },
    ],
  });
  assert.match(persisted.sessionId, /^[0-9a-f-]{36}$/i);
  assert.equal(persisted.impressionIdsByPosition.size, 2);

  for (let i = 0; i < 520; i++) {
    await repo.logEvents(1, [{ movieId: i + 1, eventType: 'click' }]);
  }
  assert.equal(repo.getBufferedEventCount(), 500);
  const events = repo.getBufferedEvents();
  assert.equal(events[0].movieId, 21);
  assert.equal(events[499].movieId, 520);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Running in memory-fallback; logs are ephemeral/i);
});

test('TelemetryController accepts guest & JWT batch/single events and rejects invalid payloads with 400', async () => {
  const repo = new InMemoryTelemetryRepository({ warn: () => {} });
  const tokens = new JwtTokenProvider({ jwtSecret: 'test-secret', jwtExpiresIn: '1h' });
  const mw = new JwtAuthMiddleware(tokens, 'internal');

  const app = express();
  app.use(express.json());
  app.use('/api', new TelemetryController(repo, mw).getRouter());

  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const guestRes = await fetch(`${base}/api/telemetry/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            movieId: 5,
            sessionId: '00000000-0000-4000-8000-000000000001',
            impressionId: 4,
            eventType: 'click',
          },
        ],
      }),
    });
    assert.equal(guestRes.status, 200);
    const guestJson = (await guestRes.json()) as { ok: boolean; accepted: number };
    assert.equal(guestJson.ok, true);
    assert.equal(guestJson.accepted, 1);

    const jwt = tokens.sign({ userId: 7, email: 'u7@spacex.vod', name: 'U7', role: 'user' });
    const authRes = await fetch(`${base}/api/telemetry/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ movieId: 8, eventType: 'play_start' }),
    });
    assert.equal(authRes.status, 200);

    const badRes = await fetch(`${base}/api/telemetry/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: [] }),
    });
    assert.equal(badRes.status, 400);

    const buffered = repo.getBufferedEvents();
    assert.equal(buffered.length, 2);
    assert.equal(buffered[0].userId, null);
    assert.equal(buffered[1].userId, 7);
    assert.equal(buffered[1].eventType, 'play_start');
  } finally {
    server.close();
  }
});

import { InMemoryMediaRepository } from '../../repositories/InMemoryMediaRepository';
import { OnboardingService } from '../../services/OnboardingService';
import { OnboardingController } from '../OnboardingController';

test('OnboardingService selects up to 12 unique diverse candidates across 6 clusters even on 16-movie fallback', async () => {
  const mediaRepo = new InMemoryMediaRepository();
  const telemetryRepo = new InMemoryTelemetryRepository({ warn: () => {} });
  let invalidated = 0;
  const service = new OnboardingService({
    catalogRepo: mediaRepo,
    ratingRepo: mediaRepo,
    onboardingRepo: mediaRepo,
    telemetryRepo,
    cacheInvalidator: { invalidateCache: () => { invalidated += 1; } },
    recommender: {
      generateFeed: async () => ({
        heroFeatured: {} as never,
        newForYou: [],
        popularSuggestions: [],
        becauseYouWatched: null,
        continueWatching: [],
        myList: [],
        hiddenGems: [],
        onboardingRequired: false,
        storageMode: 'memory-fallback',
        tmdbEnabled: false,
        engineStats: {
          totalMovies: 16,
          totalRatings: 0,
          userRatingsCount: 3,
          weights: { contentBased: 0.65, collaborative: 0, popularityPrior: 0.25 },
        },
      }),
      getSimilarMedia: async () => [],
      critiqueRecommendations: async () => { throw new Error('unused'); },
    },
    artworkResolver: {
      needsHydration: () => false,
      hydrateItems: async (items) => items,
    },
  });

  const { candidates, availableGenres, availableMoods } = await service.getCandidates();
  assert.ok(candidates.length >= 8 && candidates.length <= 12);
  assert.equal(new Set(candidates.map((c) => c.id)).size, candidates.length);
  assert.ok(availableGenres.length >= 6);
  assert.ok(!availableMoods.includes('all'));

  const completed = await service.completeOnboarding(1, {
    skipped: false,
    preferredGenres: ['Sci-Fi', 'Thriller'],
    preferredMoods: ['mind-bending'],
    ratings: candidates.slice(0, 3).map((c) => ({ movieId: c.id, rating: 4.5 })),
  });
  assert.equal(completed.ok, true);
  assert.equal(completed.profile.onboardingCompleted, true);
  assert.equal(completed.feed.onboardingRequired, false);
  assert.equal(invalidated, 1);
  assert.equal(telemetryRepo.getBufferedEventCount(), 3);
});

test('OnboardingController requires JWT (401) and routes GET /candidates & POST /complete with authUser.userId', async () => {
  const calls: Array<{ fn: string; userId?: number; skipped?: boolean }> = [];
  const fakeOnboarding = {
    getCandidates: async () => {
      calls.push({ fn: 'candidates' });
      return { candidates: [], availableGenres: ['Sci-Fi', 'Drama'], availableMoods: ['epic'] };
    },
    completeOnboarding: async (userId: number, input: { skipped: boolean }) => {
      calls.push({ fn: 'complete', userId, skipped: input.skipped });
      return {
        ok: true as const,
        profile: {
          id: userId,
          name: 'Elena',
          avatarUrl: '',
          role: 'user' as const,
          onboardingCompleted: true,
          preferredGenres: [],
          preferredMoods: [],
        },
        feed: { onboardingRequired: false } as never,
      };
    },
  };
  const tokens = new JwtTokenProvider({ jwtSecret: 'test-secret', jwtExpiresIn: '1h' });
  const mw = new JwtAuthMiddleware(tokens, 'internal');

  const app = express();
  app.use(express.json());
  app.use('/api', new OnboardingController(fakeOnboarding as never, mw).getRouter());

  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const r401a = await fetch(`${base}/api/onboarding/candidates`);
    assert.equal(r401a.status, 401);
    const r401b = await fetch(`${base}/api/onboarding/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skipped: true }),
    });
    assert.equal(r401b.status, 401);

    const jwt = tokens.sign({ userId: 42, email: 'e@spacex.vod', name: 'Elena', role: 'user' });
    const candRes = await fetch(`${base}/api/onboarding/candidates`, {
      headers: { Authorization: `Bearer ${jwt}` },
    });
    assert.equal(candRes.status, 200);

    const badComplete = await fetch(`${base}/api/onboarding/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ skipped: false, preferredGenres: ['Sci-Fi'], ratings: [] }),
    });
    assert.equal(badComplete.status, 400);

    const skipRes = await fetch(`${base}/api/onboarding/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ skipped: true }),
    });
    assert.equal(skipRes.status, 200);
    assert.deepEqual(calls, [
      { fn: 'candidates' },
      { fn: 'complete', userId: 42, skipped: true },
    ]);
  } finally {
    server.close();
  }
});

import { DrizzleMediaRepository } from '../../repositories/DrizzleMediaRepository';

test('DrizzleMediaRepository.completeOnboarding rejects missing userId with 401 instead of falling back to user #1 or failing FK', async () => {
  let insertedRatings = false;
  const fakeDb = {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        update: () => ({
          set: () => ({
            where: () => ({
              returning: async () => [],
            }),
          }),
        }),
        select: () => ({
          from: () => ({
            where: async () => [{ id: 1 }],
          }),
        }),
        insert: () => {
          insertedRatings = true;
          return {
            values: () => ({
              onConflictDoUpdate: async () => {},
            }),
          };
        },
      };
      return fn(tx);
    },
  };
  const repo = new DrizzleMediaRepository({ db: fakeDb } as never);
  await assert.rejects(
    () =>
      repo.completeOnboarding(999999, {
        skipped: false,
        preferredGenres: ['Sci-Fi', 'Drama'],
        preferredMoods: ['epic'],
        ratings: [{ movieId: 1, rating: 5 }],
      }),
    (err: unknown) => {
      assert.equal((err as { statusCode?: number }).statusCode, 401);
      return true;
    }
  );
  assert.equal(insertedRatings, false);

  const tokens = new JwtTokenProvider({ jwtSecret: 'test-secret', jwtExpiresIn: '1h' });
  const mw = new JwtAuthMiddleware(tokens, 'internal');
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    new OnboardingController(
      {
        getCandidates: async () => ({ candidates: [], availableGenres: [], availableMoods: [] }),
        completeOnboarding: async (uid, input) => {
          const profile = await repo.completeOnboarding(uid, input);
          return { ok: true, profile, feed: {} as never };
        },
      },
      mw
    ).getRouter()
  );
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as { port: number }).port;
  try {
    const jwt = tokens.sign({ userId: 999999, email: 'stale@spacex.vod', name: 'Stale', role: 'user' });
    const res = await fetch(`http://127.0.0.1:${port}/api/onboarding/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ skipped: true }),
    });
    assert.equal(res.status, 401);
  } finally {
    server.close();
  }
});
