import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { JwtTokenProvider } from '../../services/auth/JwtTokenProvider';
import { JwtAuthMiddleware } from '../../middleware/JwtAuthMiddleware';
import { InternalController } from '../InternalController';

function startInternalTestServer(opts?: { shouldFailReload?: boolean }) {
  const callOrder: string[] = [];
  const tokenProvider = new JwtTokenProvider({
    jwtSecret: 'test-secret',
    jwtExpiresIn: '1h',
  });
  const authMiddleware = new JwtAuthMiddleware(tokenProvider, 'internal-secret-42');

  const controller = new InternalController(
    {
      getSnapshot: async () => {
        throw new Error('not used');
      },
      invalidate: () => {
        callOrder.push('store.invalidate');
      },
      reload: async () => {
        callOrder.push('store.reload');
        if (opts?.shouldFailReload) {
          throw new Error('Failed to load Domain B');
        }
        return { baseline_bias: 'bb-v2', funk_svd: 'svd-v2' };
      },
    },
    {
      invalidateCache: () => {
        callOrder.push('recommender.invalidateCache');
      },
    },
    authMiddleware
  );

  const app = express();
  app.use(express.json());
  app.use('/api', controller.getRouter());
  return { app, tokenProvider, callOrder };
}

test('POST /api/internal/cache/invalidate enforces auth 401/403 and reloads store before recommender cache', async () => {
  const { app, tokenProvider, callOrder } = startInternalTestServer();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    const res401 = await fetch(`${base}/api/internal/cache/invalidate`, { method: 'POST' });
    assert.equal(res401.status, 401);

    const userJwt = tokenProvider.sign({ userId: 5, email: 'u@x.io', name: 'U', role: 'user' });
    const res403 = await fetch(`${base}/api/internal/cache/invalidate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userJwt}` },
    });
    assert.equal(res403.status, 403);
    assert.equal(callOrder.length, 0);

    const resToken = await fetch(`${base}/api/internal/cache/invalidate`, {
      method: 'POST',
      headers: { 'x-internal-token': 'internal-secret-42' },
    });
    assert.equal(resToken.status, 200);
    const body = (await resToken.json()) as {
      ok: boolean;
      activeVersions: Record<string, string>;
      reloadedAt: string;
    };
    assert.equal(body.ok, true);
    assert.deepEqual(body.activeVersions, { baseline_bias: 'bb-v2', funk_svd: 'svd-v2' });
    assert.ok(!Number.isNaN(Date.parse(body.reloadedAt)));
    assert.deepEqual(callOrder, ['store.reload', 'recommender.invalidateCache']);

    const researcherJwt = tokenProvider.sign({
      userId: 9,
      email: 'r@x.io',
      name: 'R',
      role: 'researcher',
    });
    const resResearcher = await fetch(`${base}/api/internal/cache/invalidate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${researcherJwt}` },
    });
    assert.equal(resResearcher.status, 200);
  } finally {
    server.close();
  }
});

test('POST /api/internal/cache/invalidate returns 500 and skips recommender invalidation if reload throws', async () => {
  const { app, callOrder } = startInternalTestServer({ shouldFailReload: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/internal/cache/invalidate`, {
      method: 'POST',
      headers: { 'x-internal-token': 'internal-secret-42' },
    });
    assert.equal(res.status, 500);
    assert.deepEqual(callOrder, ['store.reload']);
  } finally {
    server.close();
  }
});
