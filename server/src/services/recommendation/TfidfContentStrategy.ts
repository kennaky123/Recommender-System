import { MediaEntity } from '../../domain/MediaEntity';
import { ModelArtifactSnapshot } from '../../repositories/interfaces/RepositoryInterfaces';
import {
  clipRating,
  IScoringStrategy,
  RATING_MAX,
  RATING_MIN,
  ScoringContext,
  StrategyScoreResult,
  VectorMath,
} from './IScoringStrategy';

export const ENGLISH_STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'about',
  'above',
  'after',
  'again',
  'against',
  'all',
  'am',
  'an',
  'and',
  'any',
  'are',
  'as',
  'at',
  'be',
  'because',
  'been',
  'before',
  'being',
  'below',
  'between',
  'both',
  'but',
  'by',
  'can',
  'could',
  'did',
  'do',
  'does',
  'doing',
  'down',
  'during',
  'each',
  'few',
  'for',
  'from',
  'further',
  'had',
  'has',
  'have',
  'having',
  'he',
  'her',
  'here',
  'hers',
  'herself',
  'him',
  'himself',
  'his',
  'how',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'itself',
  'just',
  'me',
  'more',
  'most',
  'my',
  'myself',
  'no',
  'nor',
  'not',
  'now',
  'of',
  'off',
  'on',
  'once',
  'only',
  'or',
  'other',
  'our',
  'ours',
  'ourselves',
  'out',
  'over',
  'own',
  'same',
  'she',
  'should',
  'so',
  'some',
  'such',
  'than',
  'that',
  'the',
  'their',
  'theirs',
  'them',
  'themselves',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'to',
  'too',
  'under',
  'until',
  'up',
  'very',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'whom',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
  'yours',
  'yourself',
  'yourselves',
]);

const TOKEN_RE = /[a-z0-9]+(?:-[a-z0-9]+)*/g;

export function tokenizeText(text: string): string[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const matches = text.toLowerCase().match(TOKEN_RE);
  if (!matches) return [];
  return matches.filter(
    (tok) => tok.length >= 2 && !ENGLISH_STOP_WORDS.has(tok)
  );
}

function l2Normalize(vec: Map<string, number>): Map<string, number> {
  let normSq = 0;
  for (const w of vec.values()) normSq += w * w;
  const norm = Math.sqrt(normSq);
  if (norm <= 1e-12) return new Map();

  const out = new Map<string, number>();
  for (const [term, w] of vec.entries()) {
    if (Math.abs(w) > 0) {
      out.set(term, w / norm);
    }
  }
  return out;
}

function addScaledVector(
  target: Map<string, number>,
  source: Map<string, number>,
  scale: number
): void {
  if (Math.abs(scale) <= 1e-12) return;
  for (const [term, weight] of source.entries()) {
    target.set(term, (target.get(term) ?? 0) + scale * weight);
  }
}

function countTokens(values: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const val of values) {
    for (const tok of tokenizeText(val)) {
      counts.set(tok, (counts.get(tok) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Content-Based TF-IDF recommender matching `recsys/recsys/models/tfidf_cb.py`
 * with 4-signal user profile and runtime fallback for empty Domain B / new TMDB movies.
 */
export class TfidfContentStrategy implements IScoringStrategy {
  public readonly name = 'tfidf_cb';
  public readonly weight: number;

  private readonly idfCache = new WeakMap<
    ModelArtifactSnapshot,
    Map<string, number>
  >();

  public constructor(weight = 0.15) {
    this.weight = weight;
  }

  private getIdfMap(artifacts: ModelArtifactSnapshot): Map<string, number> {
    const cached = this.idfCache.get(artifacts);
    if (cached) return cached;

    const idfMap = new Map<string, number>();
    const nMovies = artifacts.tfidfTerms.size;
    if (nMovies === 0) {
      this.idfCache.set(artifacts, idfMap);
      return idfMap;
    }

    const docFreq = new Map<string, number>();
    for (const movieTerms of artifacts.tfidfTerms.values()) {
      for (const term of movieTerms.keys()) {
        docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
      }
    }

    if (nMovies === 1) {
      for (const term of docFreq.keys()) {
        idfMap.set(term, 1.0);
      }
    } else {
      for (const [term, df] of docFreq.entries()) {
        const idf =
          df >= nMovies ? 0.0 : Math.log((nMovies + 1.0) / (1.0 + df));
        idfMap.set(term, idf);
      }
    }

    this.idfCache.set(artifacts, idfMap);
    return idfMap;
  }

  private buildRuntimeMovieVector(
    movie: MediaEntity,
    idfMap: Map<string, number>
  ): Map<string, number> {
    const cGenre = countTokens(movie.genres);
    const cTag = countTokens(movie.tags);
    const cTitle = countTokens([movie.title]);
    const cSynopsis = countTokens([movie.synopsis]);

    const allTerms = new Set<string>([
      ...cGenre.keys(),
      ...cTag.keys(),
      ...cTitle.keys(),
      ...cSynopsis.keys(),
    ]);

    const raw = new Map<string, number>();
    for (const term of allTerms) {
      const tfWeighted =
        (cGenre.get(term) ?? 0) * 2.5 +
        (cTag.get(term) ?? 0) * 2.0 +
        (cTitle.get(term) ?? 0) * 2.0 +
        (cSynopsis.get(term) ?? 0) * 1.0;
      if (tfWeighted <= 0) continue;
      const idf = idfMap.get(term) ?? 1.0;
      if (idf <= 0) continue;
      raw.set(term, (1.0 + Math.log(tfWeighted)) * idf);
    }

    const fullNormVec = l2Normalize(raw);
    if (fullNormVec.size <= 40) return fullNormVec;

    const top40 = Array.from(fullNormVec.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 40);
    return l2Normalize(new Map(top40));
  }

  private getMovieVector(
    movieId: number,
    movie: MediaEntity | undefined,
    context: ScoringContext,
    idfMap: Map<string, number>
  ): Map<string, number> {
    const hasPrecomputed =
      context.artifacts.isReady && context.artifacts.tfidfTerms.size > 0;

    if (hasPrecomputed) {
      const precomputed = context.artifacts.tfidfTerms.get(movieId);
      if (precomputed && precomputed.size > 0) return precomputed;
      if (movie) return this.buildRuntimeMovieVector(movie, idfMap);
      return new Map();
    }

    if (movie) {
      return this.buildRuntimeMovieVector(movie, idfMap);
    }
    const fallbackVec = context.featureVectors.get(movieId);
    return fallbackVec ? l2Normalize(fallbackVec) : new Map();
  }

  private resolveUserProfile(
    context: ScoringContext,
    idfMap: Map<string, number>
  ): Map<string, number> {
    const userId = context.user.id;
    const cached = context.tfidfUserProfileCache?.get(userId);
    if (cached) return cached;

    const rawProfile = new Map<string, number>();

    // 1. Explicit ratings: w = r_ui - 3.0 (negative feedback for r < 3.0)
    for (const [movieId, rating] of context.userRatingsMap.entries()) {
      const weight = rating - 3.0;
      if (Math.abs(weight) <= 1e-12) continue;
      const movieVec = this.getMovieVector(
        movieId,
        context.mediaById?.get(movieId),
        context,
        idfMap
      );
      if (movieVec.size > 0) {
        addScaledVector(rawProfile, movieVec, weight);
      }
    }

    // 2. Implicit watch history: completed || progressPercent >= 50 -> +1.2
    for (const h of context.user.historyRecords) {
      const isPositive =
        h.completed === true ||
        (Number.isFinite(h.progressPercent) && h.progressPercent >= 50);
      if (!isPositive) continue;
      const movieVec = this.getMovieVector(
        h.movieId,
        context.mediaById?.get(h.movieId),
        context,
        idfMap
      );
      if (movieVec.size > 0) {
        addScaledVector(rawProfile, movieVec, 1.2);
      }
    }

    // 3. Watchlist: +1.0
    for (const movieId of context.user.watchlistIds) {
      const movieVec = this.getMovieVector(
        movieId,
        context.mediaById?.get(movieId),
        context,
        idfMap
      );
      if (movieVec.size > 0) {
        addScaledVector(rawProfile, movieVec, 1.0);
      }
    }

    // 4. Cold-start onboarding preferences: only when explicit ratings < 5
    if (context.userRatingsMap.size < 5) {
      const tokens = [
        ...context.user.profile.preferredGenres.flatMap(tokenizeText),
        ...context.user.profile.preferredMoods.flatMap(tokenizeText),
      ];
      for (const term of tokens) {
        const idf = idfMap.get(term) ?? 1.0;
        if (idf > 0) {
          rawProfile.set(term, (rawProfile.get(term) ?? 0) + 1.5 * idf);
        }
      }
    }

    const normalized = l2Normalize(rawProfile);
    context.tfidfUserProfileCache?.set(userId, normalized);
    return normalized;
  }

  public score(
    candidate: MediaEntity,
    context: ScoringContext
  ): StrategyScoreResult {
    const idfMap = this.getIdfMap(context.artifacts);
    const userProfile = this.resolveUserProfile(context, idfMap);
    const movieVec = this.getMovieVector(
      candidate.id,
      candidate,
      context,
      idfMap
    );

    let score = 0.5;
    if (userProfile.size > 0 && movieVec.size > 0) {
      const cos = Math.max(
        -1.0,
        Math.min(1.0, VectorMath.cosineSimilarity(userProfile, movieVec))
      );
      score = Math.max(0.0, Math.min(1.0, (cos + 1.0) / 2.0));
    }

    const rawPredictedRating = clipRating(
      RATING_MIN + (RATING_MAX - RATING_MIN) * score
    );

    if (context.userRatingsMap.size < 8 && score > 0.55) {
      const matchedGenre = candidate.genres.find((cg) =>
        context.user.profile.preferredGenres.some(
          (pg) => pg.toLowerCase() === cg.toLowerCase()
        )
      );
      if (matchedGenre) {
        return {
          score,
          rawPredictedRating,
          explanationCode: 'ONBOARDING_MATCH',
          genre: matchedGenre,
        };
      }
    }

    if (
      context.anchorMedia &&
      (context.userRatingsMap.get(context.anchorMedia.id) ?? 0) >= 4.0 &&
      score > 0.55
    ) {
      const sharedGenre =
        candidate.genres.find((g) => context.anchorMedia!.genres.includes(g)) ??
        candidate.genres[0] ??
        context.anchorMedia.genres[0];
      return {
        score,
        rawPredictedRating,
        explanationCode: 'BECAUSE_RATED_HIGH',
        anchorTitle: context.anchorMedia.title,
        sharedGenre,
      };
    }

    return {
      score,
      rawPredictedRating,
    };
  }
}
