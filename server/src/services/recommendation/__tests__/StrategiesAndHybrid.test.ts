import test from 'node:test';
import assert from 'node:assert/strict';
import { MovieEntity } from '../../../domain/MovieEntity';
import { UserEntity } from '../../../domain/UserEntity';
import { createEmptyArtifactSnapshot } from '../../../repositories/ModelArtifactRepository';
import { BaselineBiasStrategy } from '../BaselineBiasStrategy';
import { ContextAwareStrategy } from '../ContextAwareStrategy';
import { FunkSvdStrategy } from '../FunkSvdStrategy';
import { ItemKnnAdjustedStrategy } from '../ItemKnnAdjustedStrategy';
import { ScoringContext } from '../IScoringStrategy';
import { MatchReasonExplainer } from '../MatchReasonExplainer';
import { SlopeOneStrategy } from '../SlopeOneStrategy';
import { SwitchingHybridOrchestrator } from '../SwitchingHybridOrchestrator';
import { TfidfContentStrategy } from '../TfidfContentStrategy';
import { UserKnnStrategy } from '../UserKnnStrategy';

const JARGON_RE = /(SVD|Funk|kNN|Pearson|Slope One|TF-IDF|Bayesian|Adjusted Cosine|Borda|MMR|assigned_team)/i;

function makeOrchestrator() {
  const baseline = new BaselineBiasStrategy();
  const explainer = new MatchReasonExplainer();
  return new SwitchingHybridOrchestrator({
    baseline,
    funkSvd: new FunkSvdStrategy(baseline),
    itemKnn: new ItemKnnAdjustedStrategy(baseline),
    userKnn: new UserKnnStrategy(baseline),
    slopeOne: new SlopeOneStrategy(baseline),
    tfidf: new TfidfContentStrategy(),
    context: new ContextAwareStrategy(),
    explainer,
  });
}

function makeMovie(id: number, genre = 'Sci-Fi'): MovieEntity {
  return new MovieEntity({
    id,
    tmdbId: 4000 + id,
    mediaType: 'movie',
    title: `Title ${id}`,
    provider: 'NETFLIX',
    year: 2022,
    runtimeMinutes: 100,
    ageRating: '15',
    resolution: '8K',
    genres: [genre],
    tags: [genre.toLowerCase()],
    moods: ['epic'],
    synopsis: `${genre} story`,
    backdropUrl: '',
  });
}

test('SwitchingHybridOrchestrator switches weights at 8-rating boundary', () => {
  const weightsCold = SwitchingHybridOrchestrator.getWeightsForTier(7);
  const weightsWarm = SwitchingHybridOrchestrator.getWeightsForTier(8);
  assert.deepEqual(weightsCold, { tfidf: 0.65, bayesian: 0.25, context: 0.10 });
  assert.deepEqual(weightsWarm, { funkSvd: 0.35, itemKnn: 0.25, userKnn: 0.15, tfidf: 0.15, context: 0.10 });
});

test('MatchReasonExplainer maps all 7 codes to exact natural VOD copy with zero algorithm jargon', () => {
  const explainer = new MatchReasonExplainer();
  const cases: Array<[Parameters<MatchReasonExplainer['explainCode']>[0], Parameters<MatchReasonExplainer['explainCode']>[1], string]> = [
    ['BECAUSE_RATED_HIGH', { anchorTitle: 'Interstellar', sharedGenre: 'Sci-Fi' }, 'Vì bạn đánh giá cao Interstellar (Sci-Fi)'],
    ['PEERS_SIMILAR_TASTE', {}, 'Khán giả có gu tương đồng cũng yêu thích'],
    ['ONBOARDING_MATCH', { genre: 'Action' }, 'Phù hợp với gu Action bạn đã chọn'],
    ['CONTEXT_LATE_NIGHT', {}, 'Lựa chọn gọn nhẹ cho khung giờ tối muộn'],
    ['CONTEXT_CABIN_8K', {}, 'Tối ưu trải nghiệm màn hình lớn Cabin 8K'],
    ['HIDDEN_GEM_DISCOVERY', {}, 'Tác phẩm ít người biết nhưng được đánh giá cao'],
    ['POPULAR_BASELINE', { communityRating: 4.3 }, 'Được cộng đồng yêu thích (4.3★)'],
  ];
  for (const [code, params, expected] of cases) {
    const text = explainer.explainCode(code, params);
    assert.equal(text, expected);
    assert.doesNotMatch(text, JARGON_RE);
  }
});

test('SwitchingHybridOrchestrator falls back cleanly when Domain B is empty even for >= 8 rating users and ranks Borda M=50', () => {
  const orchestrator = makeOrchestrator();
  const ratings = Array.from({ length: 10 }, (_, idx) => ({
    userId: 1,
    movieId: idx + 100,
    rating: 4.5,
    ratedAt: '2025-01-01T00:00:00Z',
  }));
  const user = new UserEntity(
    { id: 1, name: 'WarmUser', avatarUrl: '', role: 'user', onboardingCompleted: true, preferredGenres: ['Sci-Fi'], preferredMoods: [] },
    ratings,
    [],
    []
  );
  const movies = [makeMovie(1, 'Sci-Fi'), makeMovie(2, 'Drama'), makeMovie(3, 'Comedy')];
  const ctx: ScoringContext = {
    user,
    mood: 'all',
    userPreferenceVector: new Map(),
    likedSeedItems: user.getLikedSeedItems(),
    featureVectors: new Map(movies.map((m) => [m.id, m.buildFeatureVector()])),
    itemVectors: new Map(),
    avgMap: new Map([
      [1, { avg: 4.6, count: 50, bayesian: 4.5 }],
      [2, { avg: 3.5, count: 10, bayesian: 3.5 }],
      [3, { avg: 2.5, count: 10, bayesian: 2.8 }],
    ]),
    artifacts: createEmptyArtifactSnapshot(), // Domain B empty
    contextPayload: { timeBucket: 'evening', clientHour: 20, device: 'CABIN DISPLAY 8K', mood: 'all' },
    userRatingsMap: user.getRatingsMap(),
    userMean: 4.5,
    itemRatings: new Map(),
    userMeans: new Map([[1, 4.5]]),
    globalMean: 3.5,
    svdFoldedUserCache: new Map(),
    tfidfUserProfileCache: new Map(),
  };

  const out = orchestrator.scoreCandidate(movies[0], ctx, 'switching');
  assert.equal(out.tier, 'fallback');
  assert.ok(out.score >= 0 && out.score <= 1);
  assert.doesNotMatch(out.matchReason, JARGON_RE);

  const borda = orchestrator.computeBordaScores(movies, ctx, { m: 50 });
  assert.equal(borda.length, 3);
  assert.equal(borda[0].candidate.id, 1);
  assert.ok(borda[0].score >= borda[1].score && borda[1].score >= borda[2].score);
});

test('MatchReasonExplainer prefers personalized signal over default CABIN 8K context when weighted score is higher', () => {
  const explainer = new MatchReasonExplainer();
  const res = explainer.explainContribution([
    { weight: 0.35, score: 0.85, explanationCode: 'PEERS_SIMILAR_TASTE' },
    { weight: 0.10, score: 0.56, explanationCode: 'CONTEXT_CABIN_8K' },
  ]);
  assert.equal(res.code, 'PEERS_SIMILAR_TASTE');
  assert.equal(res.text, 'Khán giả có gu tương đồng cũng yêu thích');
});
