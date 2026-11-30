// server/src/services/recommendation/__tests__/MmrAndCritique.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { MmrDiversityReranker, MmrScoredCandidate } from '../MmrDiversityReranker';

test('MmrDiversityReranker enforces max 2 consecutive items with same primary genre', () => {
  const reranker = new MmrDiversityReranker();
  const pool = Array.from({ length: 6 }, (_, idx) => ({
    movieId: idx + 1,
    primaryGenre: idx < 4 ? 'Action' : 'Drama',
    genres: [idx < 4 ? 'Action' : 'Drama'],
    relevance: 0.95 - idx * 0.02,
    tfidfVector: new Map([[idx < 4 ? 'action' : 'drama', 1]]),
  }));
  const ranked = reranker.rerank(pool, 6, 0.75);
  assert.equal(ranked.length, 6);
  for (let i = 2; i < ranked.length; i++) {
    assert.ok(
      !(
        ranked[i].primaryGenre === ranked[i - 1].primaryGenre &&
        ranked[i - 1].primaryGenre === ranked[i - 2].primaryGenre
      )
    );
  }
});

test('MmrDiversityReranker penalizes near-duplicates with lambdaRel=0.75', () => {
  const reranker = new MmrDiversityReranker();
  const pool: MmrScoredCandidate[] = [
    {
      movieId: 1,
      primaryGenre: 'Sci-Fi',
      genres: ['Sci-Fi'],
      relevance: 0.95,
      tfidfVector: new Map([['wormhole', 1]]),
    },
    {
      movieId: 2,
      primaryGenre: 'Thriller',
      genres: ['Thriller'],
      relevance: 0.9,
      tfidfVector: new Map([['wormhole', 1]]),
    },
    {
      movieId: 3,
      primaryGenre: 'Drama',
      genres: ['Drama'],
      relevance: 0.85,
      tfidfVector: new Map([['orchestra', 1]]),
    },
  ];
  // MMR(2) = 0.75*0.90 - 0.25*1.0 = 0.425 < MMR(3) = 0.75*0.85 - 0.25*0 = 0.6375
  const ranked = reranker.rerank(pool, 3, 0.75);
  assert.deepEqual(
    ranked.map((r) => r.movieId),
    [1, 3, 2]
  );
});

test('MmrDiversityReranker handles homogeneous genres, empty vectors, and duplicate IDs without stalling', () => {
  const reranker = new MmrDiversityReranker();
  const pool: MmrScoredCandidate[] = [
    { movieId: 1, primaryGenre: 'Sci-Fi', genres: ['Sci-Fi'], relevance: 0.9, tfidfVector: new Map() },
    { movieId: 1, primaryGenre: 'Sci-Fi', genres: ['Sci-Fi'], relevance: 0.5, tfidfVector: new Map() },
    { movieId: 2, primaryGenre: 'Sci-Fi', genres: ['Sci-Fi'], relevance: 0.88, tfidfVector: new Map() },
    { movieId: 3, primaryGenre: 'Sci-Fi', genres: ['Sci-Fi'], relevance: 0.85, tfidfVector: new Map() },
    { movieId: 4, primaryGenre: 'Sci-Fi', genres: ['Sci-Fi'], relevance: 0.8, tfidfVector: new Map() },
  ];
  const ranked = reranker.rerank(pool, 5, 0.75);
  assert.deepEqual(
    ranked.map((r) => r.movieId),
    [1, 2, 3, 4]
  );
  assert.equal(ranked[0].relevance, 0.9);
});

test('MmrDiversityReranker.selectHiddenGems filters long-tail quality items and balances 0.70*hybrid + 0.30*novelty', () => {
  const reranker = new MmrDiversityReranker();
  const pool: MmrScoredCandidate[] = [
    { movieId: 1, primaryGenre: 'Action', genres: ['Action'], relevance: 0.99, tfidfVector: new Map([['a', 1]]), bayesianAvg: 4.6, ratingCount: 120 },
    { movieId: 2, primaryGenre: 'Drama', genres: ['Drama'], relevance: 0.95, tfidfVector: new Map([['b', 1]]), bayesianAvg: 4.5, ratingCount: 0 },
    { movieId: 3, primaryGenre: 'Comedy', genres: ['Comedy'], relevance: 0.95, tfidfVector: new Map([['c', 1]]), bayesianAvg: 3.2, ratingCount: 2 },
    { movieId: 10, primaryGenre: 'Sci-Fi', genres: ['Sci-Fi'], relevance: 0.85, tfidfVector: new Map([['d', 1]]), bayesianAvg: 4.0, ratingCount: 2 },
    { movieId: 11, primaryGenre: 'Mystery', genres: ['Mystery'], relevance: 0.85, tfidfVector: new Map([['e', 1]]), bayesianAvg: 4.0, ratingCount: 5 },
    { movieId: 12, primaryGenre: 'History', genres: ['History'], relevance: 0.3, tfidfVector: new Map([['f', 1]]), bayesianAvg: 4.0, ratingCount: 2 },
  ];

  const gems = reranker.selectHiddenGems(pool, 4, {
    totalUsers: 200,
    medianRatingCount: 10,
  });
  const gemIds = gems.map((g) => g.movieId);
  assert.ok(!gemIds.includes(1));
  assert.ok(!gemIds.includes(2));
  assert.ok(!gemIds.includes(3));
  assert.deepEqual(gemIds, [10, 11, 12]);

  // Guard tiny totalUsers without NaN or negative novelty
  const tiny = reranker.selectHiddenGems([pool[3]], 2, { totalUsers: 1, medianRatingCount: 5 });
  assert.equal(tiny.length, 1);
});

import {
  CritiqueCandidate,
  CritiqueRelaxationService,
} from '../CritiqueRelaxationService';

const JARGON_RE = /(SVD|Funk|kNN|Pearson|Slope One|TF-IDF|Bayesian|Borda|MMR|assigned_team)/i;

test('CritiqueRelaxationService relaxes extreme constraints in 4 steps and never returns empty', () => {
  const service = new CritiqueRelaxationService();
  const pool: CritiqueCandidate[] = [
    { id: 1, genres: ['Sci-Fi'], moods: ['mind-bending'], runtimeMinutes: 140, year: 2014, isHiddenGem: false, score: 0.9 },
    { id: 2, genres: ['Sci-Fi'], moods: ['mind-bending'], runtimeMinutes: 110, year: 2016, isHiddenGem: false, score: 0.85 },
    { id: 3, genres: ['Sci-Fi'], moods: ['intense'], runtimeMinutes: 95, year: 2019, isHiddenGem: false, score: 0.8 },
    { id: 4, genres: ['Drama'], moods: ['mind-bending'], runtimeMinutes: 105, year: 2010, isHiddenGem: false, score: 0.75 },
  ];
  const res = service.applyWithRelaxation(
    pool,
    {
      genre: 'Sci-Fi',
      mood: 'mind-bending',
      maxRuntimeMinutes: 45,
      minYear: 2026,
      preferHiddenGem: true,
    },
    8
  );
  assert.ok(res.items.length >= 1);
  assert.ok(res.relaxedConstraints.length >= 2);
  assert.equal(res.totalMatchedBeforeRelax, 0);
  for (const msg of res.relaxedConstraints) {
    assert.doesNotMatch(msg, JARGON_RE);
  }
});

test('CritiqueRelaxationService stops at minimal relaxation step as soon as >= 4 items match', () => {
  const service = new CritiqueRelaxationService();
  const strictPool: CritiqueCandidate[] = [1, 2, 3, 4].map((id) => ({
    id,
    genres: ['Sci-Fi'],
    moods: ['epic'],
    runtimeMinutes: 90,
    year: 2022,
    isHiddenGem: true,
    score: 0.9 - id * 0.05,
  }));
  const strictRes = service.applyWithRelaxation(
    strictPool,
    { genre: 'Sci-Fi', mood: 'epic', maxRuntimeMinutes: 95, minYear: 2020, preferHiddenGem: true },
    8
  );
  assert.equal(strictRes.items.length, 4);
  assert.equal(strictRes.relaxedConstraints.length, 0);
  assert.equal(strictRes.totalMatchedBeforeRelax, 4);

  // Step 2 double 5-year shift (2026 -> 2021 -> 2016) reaches 4 items without relaxing runtime
  const yearPool: CritiqueCandidate[] = [
    { id: 10, genres: ['Sci-Fi'], moods: ['epic'], runtimeMinutes: 90, year: 2023, isHiddenGem: true, score: 0.9 },
    { id: 11, genres: ['Sci-Fi'], moods: ['epic'], runtimeMinutes: 90, year: 2019, isHiddenGem: true, score: 0.85 },
    { id: 12, genres: ['Sci-Fi'], moods: ['epic'], runtimeMinutes: 90, year: 2017, isHiddenGem: true, score: 0.8 },
    { id: 13, genres: ['Sci-Fi'], moods: ['epic'], runtimeMinutes: 90, year: 2016, isHiddenGem: true, score: 0.75 },
    { id: 14, genres: ['Sci-Fi'], moods: ['epic'], runtimeMinutes: 130, year: 2024, isHiddenGem: true, score: 0.99 },
  ];
  const yearRes = service.applyWithRelaxation(
    yearPool,
    { genre: 'Sci-Fi', mood: 'epic', maxRuntimeMinutes: 95, minYear: 2026, preferHiddenGem: false },
    8
  );
  assert.equal(yearRes.items.length, 4);
  assert.equal(yearRes.relaxedConstraints.length, 1);
  assert.match(yearRes.relaxedConstraints[0], /2016/);
  assert.ok(!yearRes.items.some((m) => m.id === 14));
});

test('CritiqueRelaxationService guarantees >= 1 fallback item when genre+mood has zero catalog matches', () => {
  const service = new CritiqueRelaxationService();
  const pool: CritiqueCandidate[] = [
    { id: 1, genres: ['Drama'], moods: ['dramatic'], runtimeMinutes: 120, year: 2018, isHiddenGem: false, score: 0.92 },
    { id: 2, genres: ['Comedy'], moods: ['fun'], runtimeMinutes: 95, year: 2021, isHiddenGem: false, score: 0.81 },
  ];
  const res = service.applyWithRelaxation(
    pool,
    { genre: 'Western', mood: 'calm', maxRuntimeMinutes: 60, minYear: 2025, preferHiddenGem: true },
    6
  );
  assert.ok(res.items.length >= 1);
  assert.equal(res.totalMatchedBeforeRelax, 0);
  assert.ok(res.relaxedConstraints.length >= 1);
});
