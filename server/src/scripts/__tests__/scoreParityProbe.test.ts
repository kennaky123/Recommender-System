// server/src/scripts/__tests__/scoreParityProbe.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MovieEntity } from '../../domain/MovieEntity';
import { UserEntity } from '../../domain/UserEntity';
import { createEmptyArtifactSnapshot } from '../../repositories/ModelArtifactRepository';
import { RecommendationIndexSnapshot } from '../../services/recommendation/RecommendationIndexStore';
import {
  PARITY_COMPONENTS,
  parseProbeRequest,
  scoreParityPairs,
} from '../scoreParityProbe';

function makeMovie(
  id: number,
  overrides: Partial<ConstructorParameters<typeof MovieEntity>[0]> = {}
): MovieEntity {
  return new MovieEntity({
    id,
    tmdbId: 5000 + id,
    mediaType: 'movie',
    title: `Film ${id}`,
    provider: 'NETFLIX',
    year: 2021,
    runtimeMinutes: 100,
    ageRating: '15',
    resolution: '8K',
    genres: ['Sci-Fi'],
    tags: ['space'],
    moods: ['mind-bending', 'epic'],
    synopsis: 'A space exploration drama.',
    backdropUrl: '',
    ...overrides,
  });
}

test('parseProbeRequest accepts both bare array shorthand and structured {context, pairs} and pins deterministic context', () => {
  const fromArray = parseProbeRequest(
    JSON.stringify([{ userId: 1, movieId: 10 }])
  );
  assert.deepEqual(fromArray.pairs, [{ userId: 1, movieId: 10 }]);
  assert.deepEqual(fromArray.context, {
    clientHour: 20,
    device: 'CABIN DISPLAY 8K',
    mood: 'all',
  });

  const fromObject = parseProbeRequest(
    JSON.stringify({
      context: { clientHour: 0, device: 'CREW TABLET', mood: 'mind-bending' },
      pairs: [{ userId: 2, movieId: 20 }],
    })
  );
  assert.equal(fromObject.context.clientHour, 0);
  assert.equal(fromObject.context.device, 'CREW TABLET');
  assert.equal(fromObject.context.mood, 'mind-bending');
  assert.deepEqual(fromObject.pairs, [{ userId: 2, movieId: 20 }]);

  assert.throws(() => parseProbeRequest('[]'));
  assert.throws(() =>
    parseProbeRequest(JSON.stringify({ pairs: [{ userId: 0, movieId: 1 }] }))
  );
  assert.throws(() =>
    parseProbeRequest(
      JSON.stringify({
        context: { clientHour: 24 },
        pairs: [{ userId: 1, movieId: 1 }],
      })
    )
  );
});

test('scoreParityPairs scores cold (<8) and warm (>=8) users deterministically with pinned context and activeVersions', async () => {
  const movies = Array.from({ length: 12 }, (_, idx) => makeMovie(idx + 1));
  const mediaById = new Map(movies.map((m) => [m.id, m]));
  const featureVectors = new Map(
    movies.map((m) => [m.id, m.buildFeatureVector()])
  );

  const artifacts = createEmptyArtifactSnapshot(1700000000000);
  artifacts.isReady = true;
  artifacts.activeVersions = {
    baseline_bias: 'baseline_bias-v1',
    funk_svd: 'funk_svd-v1',
    item_knn: 'item_knn-v1',
    user_knn: 'user_knn-v1',
    slope_one: 'slope_one-v1',
    tfidf_cb: 'tfidf_cb-v1',
  };
  artifacts.globalStats = { globalMean: 3.5, totalRatings: 50, bayesianM: 10 };
  artifacts.svdGlobalStats = {
    globalMean: 3.5,
    totalRatings: 50,
    bayesianM: 10,
  };
  artifacts.baselineUserBiases.set(1, {
    userMean: 4.2,
    userBias: 0.3,
    ratingCount: 2,
  });
  artifacts.baselineUserBiases.set(2, {
    userMean: 3.8,
    userBias: 0.1,
    ratingCount: 9,
  });
  for (const m of movies) {
    artifacts.baselineItemBiases.set(m.id, {
      itemMean: 4.0,
      itemBias: 0.2,
      ratingCount: 15,
    });
    artifacts.itemFactors.set(m.id, {
      itemMean: 4.0,
      itemBias: 0.15,
      ratingCount: 15,
      latentFactors: new Float32Array([0.2, -0.1, 0.3, 0.05]),
    });
    artifacts.tfidfTerms.set(
      m.id,
      new Map([
        ['sci-fi', 0.8],
        ['space', 0.6],
      ])
    );
  }
  artifacts.userFactors.set(2, {
    userMean: 3.8,
    userBias: 0.1,
    ratingCount: 9,
    latentFactors: new Float32Array([0.5, 0.2, 0.4, -0.1]),
  });

  const indexSnapshot: RecommendationIndexSnapshot = {
    builtAt: 1700000000000,
    mediaList: movies,
    mediaById,
    featureVectors,
    itemVectors: new Map(),
    avgMap: new Map(
      movies.map((m) => [m.id, { avg: 4.0, count: 15, bayesian: 3.8 }])
    ),
    topPopularIds: movies.map((m) => m.id),
    totalRatings: 50,
    globalMean: 3.5,
    itemRatings: new Map(),
    userMeans: new Map([
      [1, 4.2],
      [2, 3.8],
    ]),
    longTailIds: [],
  };

  const coldUser = new UserEntity(
    {
      id: 1,
      name: 'Cold',
      avatarUrl: '',
      role: 'user',
      onboardingCompleted: true,
      preferredGenres: ['Sci-Fi'],
      preferredMoods: ['mind-bending'],
    },
    [
      { userId: 1, movieId: 1, rating: 4.5, ratedAt: '2026-01-01T00:00:00Z' },
      { userId: 1, movieId: 2, rating: 4.0, ratedAt: '2026-01-02T00:00:00Z' },
    ],
    [],
    []
  );
  const warmUser = new UserEntity(
    {
      id: 2,
      name: 'Warm',
      avatarUrl: '',
      role: 'user',
      onboardingCompleted: true,
      preferredGenres: [],
      preferredMoods: [],
    },
    Array.from({ length: 9 }, (_, i) => ({
      userId: 2,
      movieId: i + 1,
      rating: 4.0,
      ratedAt: '2026-01-01T00:00:00Z',
    })),
    [],
    []
  );

  let loadCalls = 0;
  const usersById = new Map([
    [1, coldUser],
    [2, warmUser],
  ]);
  const response = await scoreParityPairs(
    {
      context: { clientHour: 23, device: 'CREW TABLET', mood: 'mind-bending' },
      pairs: [
        { userId: 1, movieId: 11 },
        { userId: 1, movieId: 12 },
        { userId: 2, movieId: 12 },
      ],
    },
    {
      loadIndexSnapshot: async () => indexSnapshot,
      loadArtifactSnapshot: async () => artifacts,
      loadUserEntity: async (uid) => {
        loadCalls += 1;
        return usersById.get(uid)!;
      },
    }
  );

  assert.equal(loadCalls, 2); // Cached per userId across repeated pairs
  assert.equal(response.context.timeBucket, 'late_night');
  assert.deepEqual(response.activeVersions, artifacts.activeVersions);
  assert.equal(response.results.length, 3);
  assert.equal(response.results[0].tier, 'cold');
  assert.equal(response.results[0].userRatingsCount, 2);
  assert.equal(response.results[2].tier, 'warm');
  assert.equal(response.results[2].userRatingsCount, 9);

  for (const row of response.results) {
    for (const key of PARITY_COMPONENTS) {
      const val = row.scores[key];
      assert.ok(
        Number.isFinite(val) && val >= 0 && val <= 1,
        `${key} out of range: ${val}`
      );
    }
  }
});

test('server/package.json defines parity:probe script', () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf-8')
  ) as { scripts: Record<string, string> };
  assert.equal(
    pkg.scripts['parity:probe'],
    'tsx src/scripts/scoreParityProbe.ts'
  );
});
