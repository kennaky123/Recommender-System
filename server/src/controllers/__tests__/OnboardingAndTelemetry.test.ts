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
