import test from 'node:test';
import assert from 'node:assert/strict';
import { MovieEntity } from '../../../domain/MovieEntity';
import { UserEntity } from '../../../domain/UserEntity';
import { createEmptyArtifactSnapshot } from '../../../repositories/ModelArtifactRepository';
import { ScoringContext } from '../IScoringStrategy';
import { BaselineBiasStrategy } from '../BaselineBiasStrategy';
import { ItemKnnAdjustedStrategy } from '../ItemKnnAdjustedStrategy';
import { UserKnnStrategy } from '../UserKnnStrategy';
import { SlopeOneStrategy } from '../SlopeOneStrategy';

function makeMovie(id: number, title: string, genres: string[]): MovieEntity {
  return new MovieEntity({
    id,
    tmdbId: 2000 + id,
    mediaType: 'movie',
    title,
    provider: 'NETFLIX',
    year: 2019,
    runtimeMinutes: 110,
    ageRating: '15',
    resolution: '4K',
    genres,
    tags: [],
    moods: ['dramatic'],
    synopsis: '',
    backdropUrl: '',
  });
}

function buildContext(): { ctx: ScoringContext; target: MovieEntity; anchor: MovieEntity } {
  const anchor = makeMovie(10, 'Interstellar', ['Sci-Fi', 'Drama']);
  const other = makeMovie(11, 'Gravity', ['Sci-Fi']);
  const target = makeMovie(20, 'Arrival', ['Sci-Fi', 'Mystery']);

  const artifacts = createEmptyArtifactSnapshot();
  artifacts.isReady = true;
  artifacts.activeVersions = {
    baseline_bias: 'b-v1',
    item_knn: 'i-v1',
    user_knn: 'u-v1',
    slope_one: 's1-v1',
  };
  artifacts.globalStats = { globalMean: 3.5, totalRatings: 100, bayesianM: 10.0 };
  artifacts.baselineUserBiases.set(1, { userMean: 4.0, userBias: 0.2, ratingCount: 2 });
  artifacts.baselineUserBiases.set(2, { userMean: 3.2, userBias: -0.1, ratingCount: 5 });
  artifacts.baselineUserBiases.set(3, { userMean: 3.0, userBias: 0.0, ratingCount: 3 });
  artifacts.baselineItemBiases.set(10, { itemMean: 4.4, itemBias: 0.3, ratingCount: 20 });
  artifacts.baselineItemBiases.set(11, { itemMean: 3.6, itemBias: -0.1, ratingCount: 10 });
  artifacts.baselineItemBiases.set(20, { itemMean: 4.2, itemBias: 0.4, ratingCount: 15 });

  // Different funk_svd biases to verify CF strategies stay isolated on baseline_bias
  artifacts.svdGlobalStats = { globalMean: 2.0, totalRatings: 100, bayesianM: 10.0 };
  artifacts.userFactors.set(1, { userMean: 4.0, userBias: -1.5, ratingCount: 2, latentFactors: null });
  artifacts.itemFactors.set(20, { itemMean: 4.2, itemBias: -1.5, ratingCount: 15, latentFactors: null });

  artifacts.itemSimilarities.set(20, [
    { neighborMovieId: 10, similarityScore: 0.8, coRatingCount: 12, rankOrder: 1 },
    { neighborMovieId: 11, similarityScore: 0.2, coRatingCount: 5, rankOrder: 2 },
    { neighborMovieId: 99, similarityScore: 0.9, coRatingCount: 8, rankOrder: 3 }, // unrated by user 1 -> must be skipped, NOT 0
  ]);
  artifacts.userSimilarities.set(1, [
    { neighborUserId: 2, similarityScore: 0.75, coRatingCount: 6, rankOrder: 1 },
    { neighborUserId: 3, similarityScore: 0.25, coRatingCount: 4, rankOrder: 2 }, // did not rate movie 20 -> must be skipped
  ]);
  artifacts.slopeOneDevs.set(20, [
    // dev_{j,i} = mean(r_uj - r_ui): movie 10 is +0.5 higher than movie 20 => predicted r_u,20 = r_u,10 - 0.5 = 4.5
    { neighborMovieId: 10, dev: 0.5, coRatingCount: 6, rankOrder: 1 },
    // movie 11 is -0.3 lower than movie 20 => predicted r_u,20 = r_u,11 - (-0.3) = 3.3
    { neighborMovieId: 11, dev: -0.3, coRatingCount: 4, rankOrder: 2 },
  ]);

  const user = new UserEntity(
    {
      id: 1,
      name: 'Tester',
      avatarUrl: '',
      role: 'user',
      onboardingCompleted: true,
      preferredGenres: [],
      preferredMoods: [],
    },
    [
      { userId: 1, movieId: 10, rating: 5.0, ratedAt: '2025-01-01T00:00:00Z' },
      { userId: 1, movieId: 11, rating: 3.0, ratedAt: '2025-01-02T00:00:00Z' },
    ],
    [],
    []
  );

  const itemRatings = new Map<number, Map<number, number>>([
    [20, new Map([[2, 4.7]])],
  ]);

  const ctx: ScoringContext = {
    user,
    mood: 'all',
    anchorMedia: anchor,
    userPreferenceVector: new Map(),
    likedSeedItems: user.getLikedSeedItems(),
    featureVectors: new Map(),
    itemVectors: new Map(),
    avgMap: new Map(),
    artifacts,
    contextPayload: {
      timeBucket: 'evening',
      clientHour: 19,
      device: 'CABIN DISPLAY 8K',
      mood: 'all',
    },
    userRatingsMap: user.getRatingsMap(),
    userMean: 4.0,
    itemRatings,
    userMeans: new Map([
      [1, 4.0],
      [2, 3.2],
      [3, 3.0],
    ]),
    globalMean: 3.5,
    mediaById: new Map([
      [10, anchor],
      [11, other],
      [20, target],
    ]),
  };
  return { ctx, target, anchor };
}

test('BaselineBiasStrategy computes exact mu + b_u + b_i and Bayesian prior isolated from funk_svd', () => {
  const { ctx, target } = buildContext();
  const base = new BaselineBiasStrategy();
  // mu=3.5, b_u=0.2, b_i=0.4 => 4.1
  assert.ok(Math.abs(base.predictRaw(1, 20, ctx) - 4.1) < 1e-12);
  const res = base.score(target, ctx);
  assert.ok(Math.abs((res.rawPredictedRating ?? 0) - 4.1) < 1e-12);
  assert.ok(Math.abs(res.score - (4.1 - 0.5) / 4.5) < 1e-12);

  // bayesian_avg = (15 * 4.2 + 10 * 3.5) / 25 = 98 / 25 = 3.92
  const prior = base.scoreBayesianPrior(target, ctx);
  assert.ok(Math.abs((prior.rawPredictedRating ?? 0) - 3.92) < 1e-12);
  assert.equal(prior.explanationCode, 'POPULAR_BASELINE');
});

test('ItemKnnAdjustedStrategy, UserKnnStrategy, and SlopeOneStrategy match Python formulas without NaN-to-Zero', () => {
  const { ctx, target } = buildContext();
  const base = new BaselineBiasStrategy();

  // Item-kNN: b_ui=4.1; nbr 10: b_u,10=3.5+0.2+0.3=4.0, diff=5.0-4.0=1.0, sim=0.8
  // nbr 11: b_u,11=3.5+0.2-0.1=3.6, diff=3.0-3.6=-0.6, sim=0.2; nbr 99 skipped
  // pred = 4.1 + (0.8*1.0 + 0.2*(-0.6)) / (0.8 + 0.2) = 4.1 + 0.68 = 4.78
  const iknn = new ItemKnnAdjustedStrategy(base).score(target, ctx);
  assert.ok(Math.abs((iknn.rawPredictedRating ?? 0) - 4.78) < 1e-9);
  assert.equal(iknn.explanationCode, 'BECAUSE_RATED_HIGH');
  assert.equal(iknn.anchorTitle, 'Interstellar');
  assert.equal(iknn.sharedGenre, 'Sci-Fi');

  // User-kNN: userMean=4.0; nbr 2 rated 20 at 4.7, nbrMean=3.2 => 4.0 + (0.75*(4.7-3.2))/0.75 = 5.5 -> clipped 5.0
  const uknn = new UserKnnStrategy(base).score(target, ctx);
  assert.equal(uknn.rawPredictedRating, 5.0);
  assert.equal(uknn.explanationCode, 'PEERS_SIMILAR_TASTE');

  // Slope One: ((5.0 - 0.5)*6 + (3.0 - (-0.3))*4) / (6 + 4) = (27 + 13.2) / 10 = 4.02
  const s1 = new SlopeOneStrategy(base).score(target, ctx);
  assert.ok(Math.abs((s1.rawPredictedRating ?? 0) - 4.02) < 1e-9);
});

test('CF strategies fall back cleanly to BaselineBiasStrategy when neighbors or ratings are missing', () => {
  const { ctx } = buildContext();
  const unseenMovie = makeMovie(999, 'Unseen', ['Drama']);
  const base = new BaselineBiasStrategy();
  const expected = base.score(unseenMovie, ctx).rawPredictedRating;

  assert.equal(new ItemKnnAdjustedStrategy(base).score(unseenMovie, ctx).rawPredictedRating, expected);
  assert.equal(new UserKnnStrategy(base).score(unseenMovie, ctx).rawPredictedRating, expected);
  assert.equal(new SlopeOneStrategy(base).score(unseenMovie, ctx).rawPredictedRating, expected);
});
