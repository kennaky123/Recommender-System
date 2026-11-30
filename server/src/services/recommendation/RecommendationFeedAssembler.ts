import { MediaEntity } from '../../domain/MediaEntity';
import {
  MoodTag,
  NavCategory,
  RecommendationFeedDTO,
  RecommendedMovieDTO,
} from '../../domain/types';
import { UserEntity } from '../../domain/UserEntity';
import { ModelArtifactSnapshot } from '../../repositories/interfaces/RepositoryInterfaces';
import { IScoringStrategy, VectorMath } from './IScoringStrategy';
import { MatchReasonExplainer } from './MatchReasonExplainer';
import { MmrDiversityReranker, MmrScoredCandidate } from './MmrDiversityReranker';
import { RecommendationIndexSnapshot } from './RecommendationIndexStore';
import { SwitchingHybridOrchestrator } from './SwitchingHybridOrchestrator';

/**
 * Single Responsibility: assembles capped Dashboard rows, hero selection,
 * MMR diversity re-ranking, Hidden Gems, and similarity lists.
 */
export class RecommendationFeedAssembler {
  private readonly mmrReranker: MmrDiversityReranker;
  private readonly explainer: MatchReasonExplainer;

  public constructor(
    mmrReranker: MmrDiversityReranker = new MmrDiversityReranker(),
    explainer: MatchReasonExplainer = new MatchReasonExplainer()
  ) {
    this.mmrReranker = mmrReranker;
    this.explainer = explainer;
  }

  private filterByCategory(
    items: RecommendedMovieDTO[],
    category: NavCategory
  ): RecommendedMovieDTO[] {
    if (category === 'films') return items.filter((m) => m.mediaType === 'movie');
    if (category === 'shows') return items.filter((m) => m.mediaType === 'tv');
    return items;
  }

  private resolveVector(
    movieId: number,
    snapshot: RecommendationIndexSnapshot,
    artifacts?: ModelArtifactSnapshot
  ): Map<string, number> {
    const precomputed = artifacts?.tfidfTerms.get(movieId);
    if (precomputed && precomputed.size > 0) {
      return precomputed;
    }
    return (
      snapshot.featureVectors.get(movieId) ??
      snapshot.mediaById.get(movieId)?.buildFeatureVector() ??
      new Map<string, number>()
    );
  }

  private computeMedianRatingCount(
    snapshot: RecommendationIndexSnapshot
  ): number {
    const counts: number[] = [];
    for (const stats of snapshot.avgMap.values()) {
      if (stats.count > 0) {
        counts.push(stats.count);
      }
    }
    if (counts.length === 0) return 0;
    counts.sort((a, b) => a - b);
    const mid = Math.floor(counts.length / 2);
    return counts.length % 2 === 1
      ? counts[mid]
      : (counts[mid - 1] + counts[mid]) / 2;
  }

  public rankSimilarFromPool(
    target: MediaEntity,
    candidates: RecommendedMovieDTO[],
    snapshot: RecommendationIndexSnapshot,
    limit: number,
    artifacts?: ModelArtifactSnapshot
  ): RecommendedMovieDTO[] {
    const tFeat = this.resolveVector(target.id, snapshot, artifacts);
    const tItem = snapshot.itemVectors.get(target.id);
    const simByNeighbor = new Map<number, number>(
      (artifacts?.itemSimilarities.get(target.id) ?? []).map((nbr) => [
        nbr.neighborMovieId,
        nbr.similarityScore,
      ])
    );

    return candidates
      .filter((c) => c.id !== target.id)
      .map((c) => {
        const cFeat = this.resolveVector(c.id, snapshot, artifacts);
        const contentSim = Math.max(0, VectorMath.cosineSimilarity(tFeat, cFeat));
        const precomputedCf = simByNeighbor.get(c.id);
        const cItem = snapshot.itemVectors.get(c.id);
        const cfSim =
          precomputedCf !== undefined
            ? Math.max(0, precomputedCf)
            : tItem && cItem
            ? Math.max(0, VectorMath.cosineSimilarity(tItem, cItem))
            : 0.3;
        const hybridSim = 0.55 * contentSim + 0.45 * cfSim;
        const sharedGenre =
          c.genres.find((g) =>
            target.genres.some((tg) => tg.toLowerCase() === g.toLowerCase())
          ) ?? target.genres[0];

        return {
          ...c,
          matchScore: Math.round(
            Math.max(74, Math.min(99, 68 + hybridSim * 31))
          ),
          explanationCode: 'BECAUSE_RATED_HIGH' as const,
          matchReason: this.explainer.explainCode('BECAUSE_RATED_HIGH', {
            anchorTitle: target.title,
            sharedGenre,
          }),
        };
      })
      .sort((a, b) => b.matchScore - a.matchScore || a.id - b.id)
      .slice(0, limit);
  }

  public assemble(params: {
    scoredPool: RecommendedMovieDTO[];
    continueWatching: RecommendedMovieDTO[];
    myList: RecommendedMovieDTO[];
    anchorMedia: MediaEntity | undefined;
    user: UserEntity;
    mood: MoodTag;
    category: NavCategory;
    snapshot: RecommendationIndexSnapshot;
    strategies?: IScoringStrategy[];
    storageMode: 'postgres' | 'memory-fallback';
    tmdbEnabled: boolean;
    relevanceById?: Map<number, number>;
    artifacts?: ModelArtifactSnapshot;
    isAuthenticated?: boolean;
  }): RecommendationFeedDTO {
    const {
      scoredPool,
      continueWatching,
      myList,
      anchorMedia,
      user,
      mood,
      category,
      snapshot,
      storageMode,
      tmdbEnabled,
      relevanceById,
      artifacts,
      isAuthenticated,
    } = params;

    const filteredByMood =
      mood === 'all'
        ? scoredPool
        : scoredPool.filter((m) => m.moods.includes(mood));
    const categoryFiltered = this.filterByCategory(filteredByMood, category);
    const pool =
      categoryFiltered.length > 0
        ? categoryFiltered
        : this.filterByCategory(scoredPool, category);

    const getRelevance = (m: RecommendedMovieDTO): number =>
      relevanceById?.get(m.id) ??
      Math.max(0, Math.min(1, (m.matchScore - 68) / 31));

    const dtoById = new Map<number, RecommendedMovieDTO>();
    const mmrCandidates: MmrScoredCandidate[] = pool.map((m) => {
      dtoById.set(m.id, m);
      return {
        movieId: m.id,
        primaryGenre: m.genres[0] ?? '',
        genres: m.genres,
        relevance: getRelevance(m),
        tfidfVector: this.resolveVector(m.id, snapshot, artifacts),
        bayesianAvg: snapshot.avgMap.get(m.id)?.bayesian ?? m.communityRating,
        ratingCount: m.ratingCount,
      };
    });

    const newForYou = this.mmrReranker
      .rerank(mmrCandidates, 8, MmrDiversityReranker.DEFAULT_LAMBDA_REL)
      .map((candidate) => dtoById.get(candidate.movieId)!)
      .filter((m): m is RecommendedMovieDTO => Boolean(m));

    const medianRatingCount = this.computeMedianRatingCount(snapshot);
    const newForYouIds = new Set(newForYou.map((m) => m.id));
    const eligibleOutsideCount = mmrCandidates.filter(
      (c) =>
        !newForYouIds.has(c.movieId) &&
        (c.ratingCount ?? 0) > 0 &&
        (medianRatingCount <= 0 || (c.ratingCount ?? 0) <= medianRatingCount) &&
        (c.bayesianAvg ?? 0) >= MmrDiversityReranker.DEFAULT_MIN_BAYESIAN_AVG
    ).length;

    const hiddenGemReason = this.explainer.explainCode('HIDDEN_GEM_DISCOVERY');
    const hiddenGems = this.mmrReranker
      .selectHiddenGems(mmrCandidates, 8, {
        totalUsers: snapshot.userMeans.size,
        medianRatingCount: medianRatingCount > 0 ? medianRatingCount : undefined,
        excludeIds: eligibleOutsideCount >= 4 ? newForYouIds : undefined,
      })
      .map((candidate) => ({
        ...dtoById.get(candidate.movieId)!,
        explanationCode: 'HIDDEN_GEM_DISCOVERY' as const,
        matchReason: hiddenGemReason,
      }));

    const popularSuggestions = [...pool]
      .sort((a, b) => {
        const bayesA = snapshot.avgMap.get(a.id)?.bayesian ?? a.communityRating;
        const bayesB = snapshot.avgMap.get(b.id)?.bayesian ?? b.communityRating;
        const popA = bayesA * 10 + getRelevance(a) * 4;
        const popB = bayesB * 10 + getRelevance(b) * 4;
        if (Math.abs(popB - popA) > 1e-12) return popB - popA;
        if (b.ratingCount !== a.ratingCount) return b.ratingCount - a.ratingCount;
        return a.id - b.id;
      })
      .slice(0, 8);

    const becauseItems = anchorMedia
      ? this.rankSimilarFromPool(anchorMedia, pool, snapshot, 8, artifacts)
      : newForYou;

    const heroFeatured =
      newForYou.find((m) => Boolean(m.backdropUrl)) ??
      newForYou[0] ??
      popularSuggestions[0];

    const onboardingRequired =
      Boolean(isAuthenticated) &&
      !user.profile.onboardingCompleted &&
      user.ratingsCount < 5;

    const tierWeights = SwitchingHybridOrchestrator.getWeightsForTier(
      user.ratingsCount
    );
    const weights =
      'funkSvd' in tierWeights
        ? {
            contentBased: tierWeights.tfidf,
            collaborative:
              tierWeights.funkSvd + tierWeights.itemKnn + tierWeights.userKnn,
            popularityPrior: 0,
          }
        : {
            contentBased: tierWeights.tfidf,
            collaborative: 0,
            popularityPrior: tierWeights.bayesian,
          };

    return {
      heroFeatured,
      newForYou,
      popularSuggestions,
      becauseYouWatched: anchorMedia
        ? { anchorTitle: anchorMedia.title, items: becauseItems }
        : null,
      continueWatching,
      myList,
      hiddenGems,
      onboardingRequired,
      storageMode,
      tmdbEnabled,
      engineStats: {
        totalMovies: snapshot.mediaList.length,
        totalRatings: snapshot.totalRatings,
        userRatingsCount: user.ratingsCount,
        weights,
      },
    };
  }
}
