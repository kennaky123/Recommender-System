import test from 'node:test';
import assert from 'node:assert/strict';
import { MovieEntity } from '../../../domain/MovieEntity';
import { UserEntity } from '../../../domain/UserEntity';
import { createEmptyArtifactSnapshot } from '../../../repositories/ModelArtifactRepository';
import { ScoringContext } from '../IScoringStrategy';
import { BaselineBiasStrategy } from '../BaselineBiasStrategy';
import { FunkSvdStrategy } from '../FunkSvdStrategy';
import { TfidfContentStrategy, tokenizeText } from '../TfidfContentStrategy';
import { ContextAwareStrategy } from '../ContextAwareStrategy';

function makeMovie(id: number, overrides: Partial<ConstructorParameters<typeof MovieEntity>[0]> = {}): MovieEntity {
  return new MovieEntity({
    id,
    tmdbId: 3000 + id,
    mediaType: 'movie',
    title: `Film ${id}`,
    provider: 'NETFLIX',
    year: 2021,
    runtimeMinutes: 100,
    ageRating: '15',
    resolution: '4K',
    genres: ['Sci-Fi'],
    tags: ['space'],
    moods: ['mind-bending'],
    synopsis: 'Astronauts journey across a cosmic wormhole.',
    backdropUrl: '',
    ...overrides,
  });
}

function makeBaseContext(user: UserEntity, artifacts = createEmptyArtifactSnapshot()): ScoringContext {
  return {
    user,
    mood: 'all',
    userPreferenceVector: new Map(),
    likedSeedItems: user.getLikedSeedItems(),
    featureVectors: new Map(),
    itemVectors: new Map(),
    avgMap: new Map(),
    artifacts,
    contextPayload: {
      timeBucket: 'afternoon',
      clientHour: 15,
      device: 'SPACE-X VR HEADSET',
      mood: 'all',
    },
    userRatingsMap: user.getRatingsMap(),
    userMean: user.getMeanRating(),
    itemRatings: new Map(),
    userMeans: new Map(),
    globalMean: 3.5,
    svdFoldedUserCache: new Map(),
    tfidfUserProfileCache: new Map(),
  };
}

test('FunkSvdStrategy matches exact dot product for stored user and folds in updated/new user without mutating itemFactors', () => {
  const artifacts = createEmptyArtifactSnapshot();
  artifacts.isReady = true;
  artifacts.activeVersions = { funk_svd: 'svd-v1', baseline_bias: 'b-v1' };
  artifacts.svdGlobalStats = { globalMean: 3.4, totalRatings: 100, bayesianM: 10 };
  artifacts.globalStats = { globalMean: 3.5, totalRatings: 100, bayesianM: 10 };
  artifacts.userFactors.set(1, {
    userMean: 4.0,
    userBias: 0.2,
    ratingCount: 1,
    latentFactors: new Float32Array([0.5, -0.5]),
  });
  const q10 = new Float32Array([0.8, 0.2]);
  const q20 = new Float32Array([0.9, 0.1]);
  artifacts.itemFactors.set(10, { itemMean: 4.5, itemBias: 0.3, ratingCount: 10, latentFactors: q10 });
  artifacts.itemFactors.set(20, { itemMean: 4.2, itemBias: 0.1, ratingCount: 8, latentFactors: q20 });

  const storedUser = new UserEntity(
    { id: 1, name: 'Stored', avatarUrl: '', role: 'user', onboardingCompleted: true, preferredGenres: [], preferredMoods: [] },
    [{ userId: 1, movieId: 10, rating: 5.0, ratedAt: '2025-01-01T00:00:00Z' }],
    [],
    []
  );
  const ctxStored = makeBaseContext(storedUser, artifacts);
  const svd = new FunkSvdStrategy(new BaselineBiasStrategy());
  // Stored user (ratingCount matches 1): mu(3.4) + bu(0.2) + bi(0.1) + dot([0.5,-0.5],[0.9,0.1])(0.4) = 4.1
  const storedRes = svd.score(makeMovie(20), ctxStored);
  assert.ok(Math.abs((storedRes.rawPredictedRating ?? 0) - 4.1) < 1e-5);
  assert.equal(ctxStored.svdFoldedUserCache?.get(1)?.folded, false);

  // Brand-new user (id 99) rated movie 10 = 5.0 -> 5-step folding-in runs once and caches
  const newUser = new UserEntity(
    { id: 99, name: 'New', avatarUrl: '', role: 'user', onboardingCompleted: true, preferredGenres: [], preferredMoods: [] },
    [{ userId: 99, movieId: 10, rating: 5.0, ratedAt: '2025-01-01T00:00:00Z' }],
    [],
    []
  );
  const ctxNew = makeBaseContext(newUser, artifacts);
  const foldedRes = svd.score(makeMovie(20), ctxNew);
  assert.equal(ctxNew.svdFoldedUserCache?.get(99)?.folded, true);
  assert.ok((foldedRes.rawPredictedRating ?? 0) > 3.5); // moved upward toward 5.0 on aligned q20
  // Item factor must remain completely frozen
  assert.equal(q10[0], new Float32Array([0.8])[0]);
  assert.equal(q10[1], new Float32Array([0.2])[0]);
});

test('TfidfContentStrategy applies 4-signal profile (negative feedback, onboarding <5 cutoff) and falls back on empty Domain B', () => {
  assert.deepEqual(tokenizeText('The Sci-Fi & Deep-Space Adventure!'), ['sci-fi', 'deep-space', 'adventure']);

  const artifacts = createEmptyArtifactSnapshot();
  artifacts.isReady = true;
  artifacts.activeVersions = { tfidf_cb: 'tf-v1' };
  artifacts.tfidfTerms.set(1, new Map([['sci-fi', 0.8], ['space', 0.6]]));
  artifacts.tfidfTerms.set(2, new Map([['sci-fi', 0.8], ['space', 0.6]]));
  artifacts.tfidfTerms.set(3, new Map([['comedy', 1.0]]));

  // User rated movie 1 = 5.0 (+2.0) and movie 3 = 1.0 (-2.0 negative feedback)
  const user = new UserEntity(
    { id: 1, name: 'SciFiFan', avatarUrl: '', role: 'user', onboardingCompleted: true, preferredGenres: ['Comedy'], preferredMoods: [] },
    [
      { userId: 1, movieId: 1, rating: 5.0, ratedAt: '2025-01-01T00:00:00Z' },
      { userId: 1, movieId: 3, rating: 1.0, ratedAt: '2025-01-02T00:00:00Z' },
      { userId: 1, movieId: 4, rating: 4.0, ratedAt: '2025-01-03T00:00:00Z' },
      { userId: 1, movieId: 5, rating: 4.0, ratedAt: '2025-01-04T00:00:00Z' },
      { userId: 1, movieId: 6, rating: 4.0, ratedAt: '2025-01-05T00:00:00Z' },
    ],
    [],
    []
  );
  const ctx = makeBaseContext(user, artifacts);
  const tfidf = new TfidfContentStrategy();
  // >= 5 ratings => onboarding ['Comedy'] ignored; negative feedback on movie 3 pushes comedy below 0.5
  // Exact TF-IDF unit vector: vu = (1.6 sci-fi + 1.2 space - 2.0 comedy) / sqrt(8) => cos = +-1/sqrt(2)
  const sSciFi = tfidf.score(makeMovie(2), ctx).score;
  const sComedy = tfidf.score(makeMovie(3, { genres: ['Comedy'] }), ctx).score;
  assert.ok(Math.abs(sSciFi - (1 / Math.SQRT2 + 1) / 2) < 1e-6);
  assert.ok(Math.abs(sComedy - (-1 / Math.SQRT2 + 1) / 2) < 1e-6);
  assert.ok(sSciFi > 0.85);
  assert.ok(sComedy < 0.15);

  // Cold onboarding user (0 ratings, preferredGenres=['Sci-Fi']) -> boosts movie 2 + ONBOARDING_MATCH
  const coldUser = new UserEntity(
    { id: 2, name: 'Cold', avatarUrl: '', role: 'user', onboardingCompleted: true, preferredGenres: ['Sci-Fi'], preferredMoods: [] },
    [],
    [],
    []
  );
  const ctxCold = makeBaseContext(coldUser, artifacts);
  const coldRes = tfidf.score(makeMovie(2), ctxCold);
  assert.ok(coldRes.score > 0.7);
  assert.equal(coldRes.explanationCode, 'ONBOARDING_MATCH');

  // Empty Domain B fallback (isReady=false) still scores validly without NaN
  const ctxEmpty = makeBaseContext(coldUser, createEmptyArtifactSnapshot());
  const fbRes = tfidf.score(makeMovie(2), ctxEmpty);
  assert.ok(Number.isFinite(fbRes.score) && fbRes.score >= 0 && fbRes.score <= 1);
});

test('ContextAwareStrategy applies exact TDD §3.9 deltas around neutral 0.5 without double-counting', () => {
  const user = new UserEntity(
    { id: 1, name: 'U', avatarUrl: '', role: 'user', onboardingCompleted: true, preferredGenres: [], preferredMoods: [] },
    [],
    [],
    []
  );
  const strat = new ContextAwareStrategy();

  // Neutral baseline: afternoon + VR headset + mood='all' => 0.5
  const ctxNeutral = makeBaseContext(user);
  assert.ok(Math.abs(strat.score(makeMovie(1, { runtimeMinutes: 120, resolution: '4K' }), ctxNeutral).score - 0.5) < 1e-12);

  // late_night + CREW TABLET + runtime <= 115 => single +0.08 (0.58), NOT +0.16
  const ctxLate = makeBaseContext(user);
  ctxLate.contextPayload = { timeBucket: 'late_night', clientHour: 23, device: 'CREW TABLET', mood: 'all' };
  const lateShort = strat.score(makeMovie(2, { runtimeMinutes: 95 }), ctxLate);
  assert.ok(Math.abs(lateShort.score - 0.58) < 1e-12);
  assert.equal(lateShort.explanationCode, 'CONTEXT_LATE_NIGHT');

  // late_night + runtime > 150 => -0.05 (0.45)
  const lateLong = strat.score(makeMovie(3, { runtimeMinutes: 165 }), ctxLate);
  assert.ok(Math.abs(lateLong.score - 0.45) < 1e-12);

  // CABIN DISPLAY 8K + 8K resolution + matching mood='epic' => 0.5 + 0.06 + 0.12 = 0.68
  const ctxCabin = makeBaseContext(user);
  ctxCabin.mood = 'epic';
  ctxCabin.contextPayload = { timeBucket: 'evening', clientHour: 20, device: 'CABIN DISPLAY 8K', mood: 'epic' };
  const cabinEpic = strat.score(makeMovie(4, { resolution: '8K', moods: ['epic'] }), ctxCabin);
  assert.ok(Math.abs(cabinEpic.score - 0.68) < 1e-12);
  assert.equal(cabinEpic.explanationCode, 'CONTEXT_CABIN_8K');
});
