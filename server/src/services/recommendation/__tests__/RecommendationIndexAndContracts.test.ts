import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MovieEntity } from '../../../domain/MovieEntity';
import { UserEntity } from '../../../domain/UserEntity';
import { createEmptyArtifactSnapshot } from '../../../repositories/ModelArtifactRepository';
import {
  clipRating,
  normalizeRatingScore,
  resolveTimeBucket,
  VectorMath,
} from '../IScoringStrategy';
import { RecommendationIndexStore } from '../RecommendationIndexStore';

function makeMovie(id: number, overrides: Partial<ConstructorParameters<typeof MovieEntity>[0]> = {}) {
  return new MovieEntity({
    id,
    tmdbId: 1000 + id,
    mediaType: 'movie',
    title: `Movie ${id}`,
    provider: 'NETFLIX',
    year: 2020,
    runtimeMinutes: 105,
    ageRating: '15',
    resolution: '4K',
    genres: ['Sci-Fi'],
    tags: ['space'],
    moods: ['mind-bending'],
    synopsis: 'A voyage through deep space.',
    backdropUrl: '',
    ...overrides,
  });
}

test('rating math helpers and resolveTimeBucket follow TDD/Schema exact boundaries', () => {
  assert.equal(clipRating(6.2), 5.0);
  assert.equal(clipRating(-1.0), 0.5);
  assert.equal(clipRating(Number.NaN), 3.0);
  assert.equal(normalizeRatingScore(0.5), 0);
  assert.equal(normalizeRatingScore(5.0), 1);
  assert.ok(Math.abs(normalizeRatingScore(2.75) - 0.5) < 1e-12);

  assert.equal(resolveTimeBucket(5), 'morning');
  assert.equal(resolveTimeBucket(11), 'morning');
  assert.equal(resolveTimeBucket(12), 'afternoon');
  assert.equal(resolveTimeBucket(17), 'afternoon');
  assert.equal(resolveTimeBucket(18), 'evening');
  assert.equal(resolveTimeBucket(21), 'evening');
  assert.equal(resolveTimeBucket(22), 'late_night');
  assert.equal(resolveTimeBucket(0), 'late_night');
  assert.equal(resolveTimeBucket(4), 'late_night');

  assert.ok(
    Math.abs(
      VectorMath.dotFloat32(new Float32Array([0.5, -2.0]), new Float32Array([4.0, 1.5])) -
        -1.0
    ) < 1e-6
  );
});

test('RecommendationIndexStore builds raw itemRatings/userMeans/longTailIds without m.id <= 16 hardcode', async () => {
  const source = fs.readFileSync(
    path.resolve(__dirname, '..', 'RecommendationIndexStore.ts'),
    'utf-8'
  );
  assert.doesNotMatch(source, /m\.id\s*<=\s*16/);

  const movies = Array.from({ length: 40 }, (_, i) => makeMovie(i + 1));
  const ratings = [
    // Popular movie 30 (many ratings) vs quality long-tail movie 35 (2 high ratings)
    ...Array.from({ length: 12 }, (_, u) => ({
      userId: u + 1,
      movieId: 30,
      rating: 4.5,
      ratedAt: '2025-01-01T00:00:00Z',
    })),
    { userId: 1, movieId: 35, rating: 5.0, ratedAt: '2025-01-01T00:00:00Z' },
    { userId: 2, movieId: 35, rating: 4.5, ratedAt: '2025-01-01T00:00:00Z' },
  ];

  const store = new RecommendationIndexStore(
    {
      getAllMedia: async () => movies,
      getMediaById: async () => null,
      searchPaginated: async () => ({ items: [], total: 0, page: 1, totalPages: 1 }),
      upsertExternalMedia: async () => movies[0],
      updateMediaEnrichment: async () => {},
    },
    {
      getAllRatings: async () => ratings,
      getUserRatings: async () => [],
      upsertRating: async () => {},
    }
  );

  const snapshot = await store.getSnapshot();
  assert.equal(snapshot.itemRatings.get(35)?.get(1), 5.0);
  assert.equal(snapshot.userMeans.get(1), 4.75);
  assert.ok(snapshot.longTailIds.includes(35));

  const user = new UserEntity(
    {
      id: 99,
      name: 'New User',
      avatarUrl: '',
      role: 'user',
      onboardingCompleted: true,
      preferredGenres: ['Sci-Fi'],
      preferredMoods: ['mind-bending'],
    },
    [],
    [],
    []
  );
  assert.equal(user.getTopLikedAnchorMovieId(4.0), undefined);
  assert.equal(user.getMeanRating(), undefined);

  const selected = store.selectCandidateMedia(
    snapshot,
    user,
    'all',
    createEmptyArtifactSnapshot(),
    25
  );
  assert.equal(selected.length, 25);
  assert.ok(selected.some((m) => m.id === 35));
});
