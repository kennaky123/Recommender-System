import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildArtifactSnapshotFromRows,
  createEmptyArtifactSnapshot,
  NullModelArtifactRepository,
} from '../ModelArtifactRepository';

test('createEmptyArtifactSnapshot returns isReady=false with empty artifact maps', () => {
  const snap = createEmptyArtifactSnapshot(12345);
  assert.equal(snap.loadedAt, 12345);
  assert.equal(snap.isReady, false);
  assert.deepEqual(snap.activeVersions, {});
  assert.equal(snap.globalStats, null);
  assert.equal(snap.svdGlobalStats, null);
  assert.equal(snap.userFactors.size, 0);
  assert.equal(snap.itemSimilarities.size, 0);
  assert.equal(snap.slopeOneDevs.size, 0);
  assert.equal(snap.tfidfTerms.size, 0);
});

test('buildArtifactSnapshotFromRows returns null when no active model_versions exist', () => {
  const snap = buildArtifactSnapshotFromRows({
    versions: [],
    globalStatsRows: [],
    userFactorRows: [],
    itemFactorRows: [],
    itemSimilarityRows: [],
    userSimilarityRows: [],
    tfidfTermRows: [],
  });
  assert.equal(snap, null);
});

test('buildArtifactSnapshotFromRows isolates baseline_bias vs funk_svd and item_knn vs slope_one', () => {
  const snap = buildArtifactSnapshotFromRows(
    {
      versions: [
        { id: 10, modelType: 'baseline_bias', versionTag: 'baseline_bias-v1' },
        { id: 11, modelType: 'funk_svd', versionTag: 'funk_svd-v1' },
        { id: 12, modelType: 'item_knn', versionTag: 'item_knn-v1' },
        { id: 13, modelType: 'slope_one', versionTag: 'slope_one-v1' },
        { id: 14, modelType: 'user_knn', versionTag: 'user_knn-v1' },
        { id: 15, modelType: 'tfidf_cb', versionTag: 'tfidf_cb-v1' },
      ],
      globalStatsRows: [
        { modelVersionId: 10, globalMean: 3.55, totalRatings: 1000, bayesianM: 10 },
        { modelVersionId: 11, globalMean: 3.52, totalRatings: 1000, bayesianM: 10 },
      ],
      userFactorRows: [
        { modelVersionId: 10, userId: 1, userMean: 4.1, userBias: 0.35, latentFactors: null, ratingCount: 12 },
        { modelVersionId: 11, userId: 1, userMean: 4.1, userBias: 0.28, latentFactors: [0.1, -0.2], ratingCount: 12 },
      ],
      itemFactorRows: [
        { modelVersionId: 10, movieId: 100, itemMean: 4.3, itemBias: 0.45, latentFactors: null, ratingCount: 40 },
        { modelVersionId: 11, movieId: 100, itemMean: 4.3, itemBias: 0.31, latentFactors: [0.5, 0.25], ratingCount: 40 },
      ],
      itemSimilarityRows: [
        { modelVersionId: 12, movieId: 100, neighborMovieId: 102, similarityScore: 0.65, coRatingCount: 8, slopeOneDev: null, rankOrder: 2 },
        { modelVersionId: 12, movieId: 100, neighborMovieId: 101, similarityScore: 0.85, coRatingCount: 14, slopeOneDev: null, rankOrder: 1 },
        { modelVersionId: 13, movieId: 100, neighborMovieId: 103, similarityScore: 0.0, coRatingCount: 6, slopeOneDev: -0.45, rankOrder: 1 },
        { modelVersionId: 13, movieId: 100, neighborMovieId: 104, similarityScore: 0.0, coRatingCount: 4, slopeOneDev: null, rankOrder: 2 },
      ],
      userSimilarityRows: [
        { modelVersionId: 14, userId: 1, neighborUserId: 3, similarityScore: 0.42, coRatingCount: 5, rankOrder: 2 },
        { modelVersionId: 14, userId: 1, neighborUserId: 2, similarityScore: 0.77, coRatingCount: 9, rankOrder: 1 },
      ],
      tfidfTermRows: [
        { modelVersionId: 15, movieId: 100, term: 'wormhole', tfidfWeight: 0.75 },
        { modelVersionId: 15, movieId: 100, term: 'space', tfidfWeight: 0.5 },
      ],
    },
    9999
  );

  assert.ok(snap !== null);
  assert.equal(snap.isReady, true);
  assert.equal(snap.loadedAt, 9999);
  assert.equal(snap.activeVersions.funk_svd, 'funk_svd-v1');
  assert.equal(snap.activeVersionIds.baseline_bias, 10);

  assert.equal(snap.globalStats?.globalMean, 3.55);
  assert.equal(snap.svdGlobalStats?.globalMean, 3.52);

  assert.equal(snap.baselineUserBiases.get(1)?.userBias, 0.35);
  const svdUser = snap.userFactors.get(1);
  assert.equal(svdUser?.userBias, 0.28);
  assert.ok(svdUser?.latentFactors instanceof Float32Array);
  assert.ok(Math.abs(svdUser.latentFactors[0] - 0.1) < 1e-6);
  assert.ok(Math.abs(svdUser.latentFactors[1] + 0.2) < 1e-6);

  assert.equal(snap.baselineItemBiases.get(100)?.itemBias, 0.45);
  assert.equal(snap.itemFactors.get(100)?.itemBias, 0.31);
  assert.ok(snap.itemFactors.get(100)?.latentFactors instanceof Float32Array);

  const iknn = snap.itemSimilarities.get(100);
  assert.deepEqual(
    iknn?.map((x) => [x.neighborMovieId, x.rankOrder]),
    [
      [101, 1],
      [102, 2],
    ]
  );

  const s1 = snap.slopeOneDevs.get(100);
  assert.deepEqual(s1, [
    { neighborMovieId: 103, dev: -0.45, coRatingCount: 6, rankOrder: 1 },
  ]);

  const uknn = snap.userSimilarities.get(1);
  assert.deepEqual(
    uknn?.map((x) => x.neighborUserId),
    [2, 3]
  );

  assert.equal(snap.tfidfTerms.get(100)?.get('wormhole'), 0.75);
  assert.equal(snap.tfidfTerms.get(100)?.get('space'), 0.5);
});

test('NullModelArtifactRepository always resolves null for memory-fallback mode', async () => {
  const repo = new NullModelArtifactRepository();
  assert.equal(await repo.loadActiveSnapshot(), null);
});
