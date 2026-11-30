import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyArtifactSnapshot } from '../../../repositories/ModelArtifactRepository';
import { ModelArtifactSnapshot } from '../../../repositories/interfaces/RepositoryInterfaces';
import { ModelArtifactStore } from '../ModelArtifactStore';

function makeReadySnapshot(version: string, loadedAt: number): ModelArtifactSnapshot {
  const empty = createEmptyArtifactSnapshot(loadedAt);
  return {
    ...empty,
    loadedAt,
    isReady: true,
    activeVersions: { funk_svd: version },
    activeVersionIds: { funk_svd: version === 'v1' ? 1 : 2 },
    globalStats: { globalMean: 3.5, totalRatings: 100, bayesianM: 10 },
    svdGlobalStats: { globalMean: 3.5, totalRatings: 100, bayesianM: 10 },
  };
}

test('ModelArtifactStore returns empty ready=false snapshot and logs warning when Domain B has no active models', async () => {
  const warnings: string[] = [];
  const store = new ModelArtifactStore(
    { loadActiveSnapshot: async () => null },
    { logger: { warn: (msg: string) => warnings.push(msg) } }
  );
  const snap = await store.getSnapshot();
  assert.equal(snap.isReady, false);
  assert.equal(snap.userFactors.size, 0);
  assert.ok(
    warnings.some((w) =>
      w.includes('[RecSys] No active precomputed artifacts; using runtime TF-IDF + Popularity fallback')
    )
  );
});

test('ModelArtifactStore caches within 5-min TTL, deduplicates concurrent loads, and reloads after expiry', async () => {
  let clock = 1_000;
  let loadCalls = 0;
  const store = new ModelArtifactStore(
    {
      loadActiveSnapshot: async () => {
        loadCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return makeReadySnapshot(`v${loadCalls}`, clock);
      },
    },
    { ttlMs: 5 * 60 * 1000, now: () => clock }
  );

  const [s1, s2, s3] = await Promise.all([
    store.getSnapshot(),
    store.getSnapshot(),
    store.getSnapshot(),
  ]);
  assert.equal(loadCalls, 1);
  assert.equal(s1, s2);
  assert.equal(s2, s3);
  assert.equal(s1.activeVersions.funk_svd, 'v1');

  clock += 4 * 60 * 1000;
  const cached = await store.getSnapshot();
  assert.equal(loadCalls, 1);
  assert.equal(cached.activeVersions.funk_svd, 'v1');

  clock += 60 * 1000 + 1;
  const refreshed = await store.getSnapshot();
  assert.equal(loadCalls, 2);
  assert.equal(refreshed.activeVersions.funk_svd, 'v2');
});

test('ModelArtifactStore reload atomically swaps versions and prevents stale getSnapshot overwrite', async () => {
  let resolveSlowGet!: (snap: ModelArtifactSnapshot) => void;
  let callIndex = 0;
  const store = new ModelArtifactStore({
    loadActiveSnapshot: () => {
      callIndex += 1;
      if (callIndex === 1) {
        return new Promise<ModelArtifactSnapshot>((resolve) => {
          resolveSlowGet = resolve;
        });
      }
      return Promise.resolve(makeReadySnapshot('v2', 2000));
    },
  });

  const pendingGet = store.getSnapshot();
  const reloadedVersions = await store.reload();
  assert.deepEqual(reloadedVersions, { funk_svd: 'v2' });

  resolveSlowGet(makeReadySnapshot('v1-stale', 1000));
  await pendingGet;

  const current = await store.getSnapshot();
  assert.equal(current.activeVersions.funk_svd, 'v2');
});

test('ModelArtifactStore preserves live snapshot on reload error and falls back cleanly on cold DB error', async () => {
  const warnings: string[] = [];
  let shouldFail = true;
  const coldStore = new ModelArtifactStore(
    {
      loadActiveSnapshot: async () => {
        if (shouldFail) throw new Error('DB connection refused');
        return makeReadySnapshot('v1', 100);
      },
    },
    { logger: { warn: (msg: string) => warnings.push(msg) } }
  );
  const coldSnap = await coldStore.getSnapshot();
  assert.equal(coldSnap.isReady, false);
  assert.ok(warnings.length >= 1);

  shouldFail = false;
  await coldStore.reload();
  assert.equal((await coldStore.getSnapshot()).activeVersions.funk_svd, 'v1');

  shouldFail = true;
  await assert.rejects(() => coldStore.reload(), /DB connection refused/);
  const stillLive = await coldStore.getSnapshot();
  assert.equal(stillLive.isReady, true);
  assert.equal(stillLive.activeVersions.funk_svd, 'v1');
});
