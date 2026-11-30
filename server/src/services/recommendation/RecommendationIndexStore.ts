import { MediaEntity } from '../../domain/MediaEntity';
import { MoodTag } from '../../domain/types';
import { UserEntity } from '../../domain/UserEntity';
import {
  IMediaCatalogRepository,
  IRatingRepository,
  ModelArtifactSnapshot,
} from '../../repositories/interfaces/RepositoryInterfaces';
import { MediaRatingStats } from './IScoringStrategy';

export interface RecommendationIndexSnapshot {
  builtAt: number;
  mediaList: MediaEntity[];
  mediaById: Map<number, MediaEntity>;
  featureVectors: Map<number, Map<string, number>>;
  itemVectors: Map<number, Map<number, number>>;
  avgMap: Map<number, MediaRatingStats>;
  topPopularIds: number[];
  totalRatings: number;
  globalMean: number;
  itemRatings: Map<number, Map<number, number>>;
  userMeans: Map<number, number>;
  longTailIds: number[];
}

/**
 * Single Responsibility: builds, caches, and pre-filters the sparse feature & rating index.
 */
export class RecommendationIndexStore {
  private readonly catalogRepo: IMediaCatalogRepository;
  private readonly ratingRepo: IRatingRepository;
  private snapshot: RecommendationIndexSnapshot | null = null;
  private static readonly TTL_MS = 5 * 60 * 1000;

  public constructor(
    catalogRepo: IMediaCatalogRepository,
    ratingRepo: IRatingRepository
  ) {
    this.catalogRepo = catalogRepo;
    this.ratingRepo = ratingRepo;
  }

  public invalidate(): void {
    this.snapshot = null;
  }

  public async getSnapshot(): Promise<RecommendationIndexSnapshot> {
    if (
      this.snapshot &&
      Date.now() - this.snapshot.builtAt < RecommendationIndexStore.TTL_MS
    ) {
      return this.snapshot;
    }

    const [mediaList, allRatings] = await Promise.all([
      this.catalogRepo.getAllMedia(),
      this.ratingRepo.getAllRatings(),
    ]);

    const mediaById = new Map<number, MediaEntity>();
    const featureVectors = new Map<number, Map<string, number>>();
    for (const m of mediaList) {
      mediaById.set(m.id, m);
      featureVectors.set(m.id, m.buildFeatureVector());
    }

    const itemVectors = new Map<number, Map<number, number>>();
    const itemRatings = new Map<number, Map<number, number>>();
    const grouped = new Map<number, { sum: number; count: number }>();
    const userGrouped = new Map<number, { sum: number; count: number }>();
    let totalSum = 0;

    for (const r of allRatings) {
      totalSum += r.rating;

      const entry = grouped.get(r.movieId) ?? { sum: 0, count: 0 };
      entry.sum += r.rating;
      entry.count += 1;
      grouped.set(r.movieId, entry);

      const uEntry = userGrouped.get(r.userId) ?? { sum: 0, count: 0 };
      uEntry.sum += r.rating;
      uEntry.count += 1;
      userGrouped.set(r.userId, uEntry);

      let vec = itemVectors.get(r.movieId);
      if (!vec) {
        vec = new Map<number, number>();
        itemVectors.set(r.movieId, vec);
      }
      vec.set(r.userId, r.rating - 3.0);

      let rawVec = itemRatings.get(r.movieId);
      if (!rawVec) {
        rawVec = new Map<number, number>();
        itemRatings.set(r.movieId, rawVec);
      }
      rawVec.set(r.userId, r.rating);
    }

    const userMeans = new Map<number, number>();
    for (const [uid, uEntry] of userGrouped.entries()) {
      userMeans.set(uid, uEntry.sum / uEntry.count);
    }

    const globalMean =
      allRatings.length > 0 ? totalSum / allRatings.length : 3.5;
    const mPrior = 10;
    const avgMap = new Map<number, MediaRatingStats>();

    for (const m of mediaList) {
      const entry = grouped.get(m.id);
      const v = entry?.count ?? 0;
      const R = v > 0 ? entry!.sum / v : globalMean;
      const bayesian =
        (v / (v + mPrior)) * R + (mPrior / (v + mPrior)) * globalMean;
      avgMap.set(m.id, {
        avg: Number(R.toFixed(2)),
        count: v,
        bayesian,
      });
    }

    const topPopularIds = [...mediaList]
      .sort((a, b) => {
        const sa = avgMap.get(a.id)!;
        const sb = avgMap.get(b.id)!;
        const scoreA = sa.bayesian + (sa.count >= 15 ? 0.35 : 0);
        const scoreB = sb.bayesian + (sb.count >= 15 ? 0.35 : 0);
        return scoreB - scoreA || a.id - b.id;
      })
      .slice(0, 260)
      .map((m) => m.id);

    const ratedCounts = Array.from(grouped.values())
      .map((e) => e.count)
      .filter((c) => c > 0)
      .sort((a, b) => a - b);

    let medianRatingCount = 0;
    if (ratedCounts.length > 0) {
      const mid = Math.floor(ratedCounts.length / 2);
      medianRatingCount =
        ratedCounts.length % 2 === 1
          ? ratedCounts[mid]
          : (ratedCounts[mid - 1] + ratedCounts[mid]) / 2;
    }

    const longTailIds = mediaList
      .filter((m) => {
        const st = avgMap.get(m.id);
        return (
          st !== undefined &&
          st.count > 0 &&
          st.count <= medianRatingCount &&
          st.bayesian >= 3.7
        );
      })
      .sort((a, b) => {
        const ba = avgMap.get(a.id)!.bayesian;
        const bb = avgMap.get(b.id)!.bayesian;
        return bb - ba || a.id - b.id;
      })
      .map((m) => m.id);

    this.snapshot = {
      builtAt: Date.now(),
      mediaList,
      mediaById,
      featureVectors,
      itemVectors,
      avgMap,
      topPopularIds,
      totalRatings: allRatings.length,
      globalMean,
      itemRatings,
      userMeans,
      longTailIds,
    };

    return this.snapshot;
  }

  public selectCandidateMedia(
    snapshot: RecommendationIndexSnapshot,
    user: UserEntity,
    mood: MoodTag,
    artifacts?: ModelArtifactSnapshot,
    maxCandidates = 1000
  ): MediaEntity[] {
    const candidateIds = new Set<number>();
    const addId = (id: number): boolean => {
      if (candidateIds.size >= maxCandidates) return false;
      if (!snapshot.mediaById.has(id)) return true;
      candidateIds.add(id);
      return candidateIds.size < maxCandidates;
    };

    const userRatings = user.getRatingsMap();

    // (a) User watchlist, watch history, and explicit ratings
    for (const id of user.watchlistIds) {
      if (!addId(id)) break;
    }
    for (const h of user.historyRecords) {
      if (!addId(h.movieId)) break;
    }
    for (const movieId of userRatings.keys()) {
      if (!addId(movieId)) break;
    }

    const budget = Math.max(0, maxCandidates - candidateIds.size);
    const nbrCap = Math.floor(budget * 0.35);
    const prefCap = Math.floor(budget * 0.2);
    const popCap = Math.floor(budget * 0.2);
    const ltCap = Math.min(250, Math.floor(budget * 0.15));
    const tvCap = Math.floor(budget * 0.05);

    // (b) Precomputed item_similarities neighbors of liked items (rating >= 3.5), highest rated first
    if (artifacts?.itemSimilarities && nbrCap > 0 && candidateIds.size < maxCandidates) {
      const likedEntries = Array.from(userRatings.entries())
        .filter(([, rating]) => rating >= 3.5)
        .sort((a, b) => b[1] - a[1] || a[0] - b[0]);

      let nbrAdded = 0;
      for (const [movieId] of likedEntries) {
        if (nbrAdded >= nbrCap || candidateIds.size >= maxCandidates) break;
        const nbrs = artifacts.itemSimilarities.get(movieId);
        if (!nbrs) continue;
        for (const nbr of nbrs) {
          if (nbrAdded >= nbrCap || candidateIds.size >= maxCandidates) break;
          if (!candidateIds.has(nbr.neighborMovieId) && snapshot.mediaById.has(nbr.neighborMovieId)) {
            addId(nbr.neighborMovieId);
            nbrAdded += 1;
          }
        }
      }
    }

    const catalogByBayesian = [...snapshot.mediaList].sort((a, b) => {
      const ba = snapshot.avgMap.get(a.id)?.bayesian ?? 0;
      const bb = snapshot.avgMap.get(b.id)?.bayesian ?? 0;
      return bb - ba || a.id - b.id;
    });

    // (c) Preference/mood matches ordered by Bayesian prior so quality/long-tail items aren't starved
    const prefGenres = new Set(
      user.profile.preferredGenres.map((g) => g.toLowerCase())
    );
    const prefMoods = new Set(
      user.profile.preferredMoods.map((m) => m.toLowerCase())
    );
    let prefAdded = 0;
    for (const m of catalogByBayesian) {
      if (candidateIds.size >= maxCandidates || prefAdded >= prefCap) break;
      const matchesMood = mood !== 'all' && m.matchesMood(mood);
      const matchesPrefGenre = m.genres.some((g) =>
        prefGenres.has(g.toLowerCase())
      );
      const matchesPrefMood = m.moods.some((md) =>
        prefMoods.has(md.toLowerCase())
      );
      if (matchesMood || matchesPrefGenre || matchesPrefMood) {
        if (!candidateIds.has(m.id)) {
          addId(m.id);
          prefAdded += 1;
        }
      }
    }

    // (d) Top popular items
    let popAdded = 0;
    for (const id of snapshot.topPopularIds) {
      if (popAdded >= popCap || candidateIds.size >= maxCandidates) break;
      if (!candidateIds.has(id) && snapshot.mediaById.has(id)) {
        addId(id);
        popAdded += 1;
      }
    }

    // (e) Long-tail quality items
    let longTailAdded = 0;
    for (const id of snapshot.longTailIds) {
      if (longTailAdded >= ltCap || candidateIds.size >= maxCandidates) break;
      if (!candidateIds.has(id) && snapshot.mediaById.has(id)) {
        addId(id);
        longTailAdded += 1;
      }
    }

    // (f) TV series
    let tvAdded = 0;
    for (const m of catalogByBayesian) {
      if (tvAdded >= tvCap || candidateIds.size >= maxCandidates) break;
      if (m.mediaType === 'tv' && !candidateIds.has(m.id)) {
        addId(m.id);
        tvAdded += 1;
      }
    }

    // (g) Remaining popular, long-tail, and catalog items sorted by bayesian DESC, id ASC
    for (const id of snapshot.topPopularIds) {
      if (!addId(id)) break;
    }
    for (const id of snapshot.longTailIds) {
      if (!addId(id)) break;
    }
    for (const m of catalogByBayesian) {
      if (!addId(m.id)) break;
    }

    return Array.from(candidateIds)
      .map((id) => snapshot.mediaById.get(id))
      .filter((m): m is MediaEntity => Boolean(m));
  }
}
