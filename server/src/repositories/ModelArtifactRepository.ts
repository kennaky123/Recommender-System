import { asc, eq, inArray } from 'drizzle-orm';
import {
  globalModelStats,
  GlobalModelStatsRow,
  itemBiasesAndFactors,
  ItemBiasesAndFactorsRow,
  itemSimilarities,
  ItemSimilarityRow,
  modelVersions,
  ModelVersionRow,
  movieTfidfTerms,
  MovieTfidfTermRow,
  userBiasesAndFactors,
  UserBiasesAndFactorsRow,
  userSimilarities,
  UserSimilarityRow,
} from '../db/drizzleSchema';
import { toNumber } from '../db/numeric';
import { DatabaseConnection } from './DatabaseConnection';
import {
  GlobalModelStatsRecord,
  IModelArtifactRepository,
  ItemBiasRecord,
  ItemFactorRecord,
  ItemSimilarityNeighbor,
  MODEL_TYPES,
  ModelArtifactSnapshot,
  ModelType,
  SlopeOneDeviation,
  UserBiasRecord,
  UserFactorRecord,
  UserSimilarityNeighbor,
} from './interfaces/RepositoryInterfaces';

const VALID_MODEL_TYPES: ReadonlySet<string> = new Set(MODEL_TYPES);

export interface DomainBQueryRows {
  versions: Array<Pick<ModelVersionRow, 'id' | 'modelType' | 'versionTag'>>;
  globalStatsRows: Array<
    Pick<
      GlobalModelStatsRow,
      'modelVersionId' | 'globalMean' | 'totalRatings' | 'bayesianM'
    >
  >;
  userFactorRows: Array<
    Pick<
      UserBiasesAndFactorsRow,
      | 'modelVersionId'
      | 'userId'
      | 'userMean'
      | 'userBias'
      | 'latentFactors'
      | 'ratingCount'
    >
  >;
  itemFactorRows: Array<
    Pick<
      ItemBiasesAndFactorsRow,
      | 'modelVersionId'
      | 'movieId'
      | 'itemMean'
      | 'itemBias'
      | 'latentFactors'
      | 'ratingCount'
    >
  >;
  itemSimilarityRows: Array<
    Pick<
      ItemSimilarityRow,
      | 'modelVersionId'
      | 'movieId'
      | 'neighborMovieId'
      | 'similarityScore'
      | 'coRatingCount'
      | 'slopeOneDev'
      | 'rankOrder'
    >
  >;
  userSimilarityRows: Array<
    Pick<
      UserSimilarityRow,
      | 'modelVersionId'
      | 'userId'
      | 'neighborUserId'
      | 'similarityScore'
      | 'coRatingCount'
      | 'rankOrder'
    >
  >;
  tfidfTermRows: Array<
    Pick<MovieTfidfTermRow, 'modelVersionId' | 'movieId' | 'term' | 'tfidfWeight'>
  >;
}

/**
 * Create an unready empty snapshot for cold-start or memory-fallback serving.
 */
export function createEmptyArtifactSnapshot(
  loadedAt = Date.now()
): ModelArtifactSnapshot {
  return {
    loadedAt,
    isReady: false,
    activeVersions: {},
    activeVersionIds: {},
    globalStats: null,
    svdGlobalStats: null,
    baselineUserBiases: new Map<number, UserBiasRecord>(),
    baselineItemBiases: new Map<number, ItemBiasRecord>(),
    userFactors: new Map<number, UserFactorRecord>(),
    itemFactors: new Map<number, ItemFactorRecord>(),
    itemSimilarities: new Map<number, ItemSimilarityNeighbor[]>(),
    slopeOneDevs: new Map<number, SlopeOneDeviation[]>(),
    userSimilarities: new Map<number, UserSimilarityNeighbor[]>(),
    tfidfTerms: new Map<number, Map<string, number>>(),
  };
}

function isModelType(value: string): value is ModelType {
  return VALID_MODEL_TYPES.has(value);
}

function toFloat32Factors(
  raw: number[] | null | undefined
): Float32Array | null {
  if (!Array.isArray(raw) || raw.length === 0) {
    return null;
  }
  const vec = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    const val = toNumber(raw[i], Number.NaN);
    if (!Number.isFinite(val)) {
      return null;
    }
    vec[i] = val;
  }
  return vec;
}

function pushGroupedItem<T>(
  target: Map<number, T[]>,
  key: number,
  item: T
): void {
  const existing = target.get(key);
  if (existing) {
    existing.push(item);
  } else {
    target.set(key, [item]);
  }
}

function sortByRankOrder<T extends { rankOrder: number }>(
  grouped: Map<number, T[]>
): void {
  for (const list of grouped.values()) {
    list.sort((a, b) => a.rankOrder - b.rankOrder);
  }
}

/**
 * Assemble an immutable Domain B ModelArtifactSnapshot from pre-queried rows,
 * isolating shared-table models (`baseline_bias` vs `funk_svd`, `item_knn` vs `slope_one`).
 */
export function buildArtifactSnapshotFromRows(
  rows: DomainBQueryRows,
  loadedAt = Date.now()
): ModelArtifactSnapshot | null {
  if (rows.versions.length === 0) {
    return null;
  }

  const snapshot = createEmptyArtifactSnapshot(loadedAt);
  const versionTypeById = new Map<number, ModelType>();

  for (const version of rows.versions) {
    if (!isModelType(version.modelType)) {
      continue;
    }
    const versionId = toNumber(version.id, Number.NaN);
    if (!Number.isSafeInteger(versionId) || versionId <= 0) {
      continue;
    }
    versionTypeById.set(versionId, version.modelType);
    snapshot.activeVersions[version.modelType] = version.versionTag;
    snapshot.activeVersionIds[version.modelType] = versionId;
  }

  if (versionTypeById.size === 0) {
    return null;
  }

  let baselineStats: GlobalModelStatsRecord | null = null;
  for (const row of rows.globalStatsRows) {
    const modelType = versionTypeById.get(toNumber(row.modelVersionId, -1));
    if (modelType !== 'baseline_bias' && modelType !== 'funk_svd') {
      continue;
    }
    const globalMean = toNumber(row.globalMean, Number.NaN);
    if (!Number.isFinite(globalMean)) {
      continue;
    }
    const record: GlobalModelStatsRecord = {
      globalMean,
      totalRatings: Math.max(0, Math.trunc(toNumber(row.totalRatings, 0))),
      bayesianM: toNumber(row.bayesianM, 10.0),
    };
    if (modelType === 'baseline_bias') {
      baselineStats = record;
    } else {
      snapshot.svdGlobalStats = record;
    }
  }
  snapshot.globalStats = baselineStats ?? snapshot.svdGlobalStats;

  for (const row of rows.userFactorRows) {
    const modelType = versionTypeById.get(toNumber(row.modelVersionId, -1));
    if (modelType !== 'baseline_bias' && modelType !== 'funk_svd') {
      continue;
    }
    const userId = toNumber(row.userId, Number.NaN);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      continue;
    }
    const baseBias: UserBiasRecord = {
      userMean: toNumber(row.userMean, 0),
      userBias: toNumber(row.userBias, 0),
      ratingCount: Math.max(0, Math.trunc(toNumber(row.ratingCount, 0))),
    };
    if (modelType === 'baseline_bias') {
      snapshot.baselineUserBiases.set(userId, baseBias);
    } else {
      snapshot.userFactors.set(userId, {
        ...baseBias,
        latentFactors: toFloat32Factors(row.latentFactors),
      });
    }
  }

  for (const row of rows.itemFactorRows) {
    const modelType = versionTypeById.get(toNumber(row.modelVersionId, -1));
    if (modelType !== 'baseline_bias' && modelType !== 'funk_svd') {
      continue;
    }
    const movieId = toNumber(row.movieId, Number.NaN);
    if (!Number.isSafeInteger(movieId) || movieId <= 0) {
      continue;
    }
    const baseBias: ItemBiasRecord = {
      itemMean: toNumber(row.itemMean, 0),
      itemBias: toNumber(row.itemBias, 0),
      ratingCount: Math.max(0, Math.trunc(toNumber(row.ratingCount, 0))),
    };
    if (modelType === 'baseline_bias') {
      snapshot.baselineItemBiases.set(movieId, baseBias);
    } else {
      snapshot.itemFactors.set(movieId, {
        ...baseBias,
        latentFactors: toFloat32Factors(row.latentFactors),
      });
    }
  }

  for (const row of rows.itemSimilarityRows) {
    const modelType = versionTypeById.get(toNumber(row.modelVersionId, -1));
    if (modelType !== 'item_knn' && modelType !== 'slope_one') {
      continue;
    }
    const movieId = toNumber(row.movieId, Number.NaN);
    const neighborMovieId = toNumber(row.neighborMovieId, Number.NaN);
    if (
      !Number.isSafeInteger(movieId) ||
      movieId <= 0 ||
      !Number.isSafeInteger(neighborMovieId) ||
      neighborMovieId <= 0
    ) {
      continue;
    }
    const coRatingCount = Math.max(0, Math.trunc(toNumber(row.coRatingCount, 0)));
    const rankOrder = Math.trunc(toNumber(row.rankOrder, 0));

    if (modelType === 'item_knn') {
      const similarityScore = toNumber(row.similarityScore, Number.NaN);
      if (!Number.isFinite(similarityScore)) {
        continue;
      }
      pushGroupedItem(snapshot.itemSimilarities, movieId, {
        neighborMovieId,
        similarityScore,
        coRatingCount,
        rankOrder,
      });
    } else {
      if (row.slopeOneDev === null || row.slopeOneDev === undefined) {
        continue;
      }
      const dev = toNumber(row.slopeOneDev, Number.NaN);
      if (!Number.isFinite(dev)) {
        continue;
      }
      pushGroupedItem(snapshot.slopeOneDevs, movieId, {
        neighborMovieId,
        dev,
        coRatingCount,
        rankOrder,
      });
    }
  }
  sortByRankOrder(snapshot.itemSimilarities);
  sortByRankOrder(snapshot.slopeOneDevs);

  for (const row of rows.userSimilarityRows) {
    const modelType = versionTypeById.get(toNumber(row.modelVersionId, -1));
    if (modelType !== 'user_knn') {
      continue;
    }
    const userId = toNumber(row.userId, Number.NaN);
    const neighborUserId = toNumber(row.neighborUserId, Number.NaN);
    const similarityScore = toNumber(row.similarityScore, Number.NaN);
    if (
      !Number.isSafeInteger(userId) ||
      userId <= 0 ||
      !Number.isSafeInteger(neighborUserId) ||
      neighborUserId <= 0 ||
      !Number.isFinite(similarityScore)
    ) {
      continue;
    }
    pushGroupedItem(snapshot.userSimilarities, userId, {
      neighborUserId,
      similarityScore,
      coRatingCount: Math.max(0, Math.trunc(toNumber(row.coRatingCount, 0))),
      rankOrder: Math.trunc(toNumber(row.rankOrder, 0)),
    });
  }
  sortByRankOrder(snapshot.userSimilarities);

  for (const row of rows.tfidfTermRows) {
    const modelType = versionTypeById.get(toNumber(row.modelVersionId, -1));
    if (modelType !== 'tfidf_cb') {
      continue;
    }
    const movieId = toNumber(row.movieId, Number.NaN);
    const weight = toNumber(row.tfidfWeight, Number.NaN);
    if (
      !Number.isSafeInteger(movieId) ||
      movieId <= 0 ||
      !row.term ||
      !Number.isFinite(weight)
    ) {
      continue;
    }
    let terms = snapshot.tfidfTerms.get(movieId);
    if (!terms) {
      terms = new Map<string, number>();
      snapshot.tfidfTerms.set(movieId, terms);
    }
    terms.set(row.term, weight);
  }

  snapshot.isReady = Object.keys(snapshot.activeVersions).length > 0;
  return snapshot;
}

/**
 * Drizzle ORM reader for precomputed Domain B model artifacts (`is_active = TRUE`).
 */
export class ModelArtifactRepository implements IModelArtifactRepository {
  private readonly dbConn: DatabaseConnection;

  public constructor(dbConn: DatabaseConnection) {
    this.dbConn = dbConn;
  }

  public async loadActiveSnapshot(): Promise<ModelArtifactSnapshot | null> {
    const db = this.dbConn.db;
    const versions = await db
      .select({
        id: modelVersions.id,
        modelType: modelVersions.modelType,
        versionTag: modelVersions.versionTag,
      })
      .from(modelVersions)
      .where(eq(modelVersions.isActive, true));

    if (versions.length === 0) {
      return null;
    }

    const statsVersionIds: number[] = [];
    const itemSimVersionIds: number[] = [];
    const userKnnVersionIds: number[] = [];
    const tfidfVersionIds: number[] = [];

    for (const version of versions) {
      if (
        version.modelType === 'baseline_bias' ||
        version.modelType === 'funk_svd'
      ) {
        statsVersionIds.push(version.id);
      } else if (
        version.modelType === 'item_knn' ||
        version.modelType === 'slope_one'
      ) {
        itemSimVersionIds.push(version.id);
      } else if (version.modelType === 'user_knn') {
        userKnnVersionIds.push(version.id);
      } else if (version.modelType === 'tfidf_cb') {
        tfidfVersionIds.push(version.id);
      }
    }

    const [
      globalStatsRows,
      userFactorRows,
      itemFactorRows,
      itemSimilarityRows,
      userSimilarityRows,
      tfidfTermRows,
    ] = await Promise.all([
      statsVersionIds.length > 0
        ? db
            .select({
              modelVersionId: globalModelStats.modelVersionId,
              globalMean: globalModelStats.globalMean,
              totalRatings: globalModelStats.totalRatings,
              bayesianM: globalModelStats.bayesianM,
            })
            .from(globalModelStats)
            .where(inArray(globalModelStats.modelVersionId, statsVersionIds))
        : Promise.resolve([]),
      statsVersionIds.length > 0
        ? db
            .select({
              modelVersionId: userBiasesAndFactors.modelVersionId,
              userId: userBiasesAndFactors.userId,
              userMean: userBiasesAndFactors.userMean,
              userBias: userBiasesAndFactors.userBias,
              latentFactors: userBiasesAndFactors.latentFactors,
              ratingCount: userBiasesAndFactors.ratingCount,
            })
            .from(userBiasesAndFactors)
            .where(inArray(userBiasesAndFactors.modelVersionId, statsVersionIds))
        : Promise.resolve([]),
      statsVersionIds.length > 0
        ? db
            .select({
              modelVersionId: itemBiasesAndFactors.modelVersionId,
              movieId: itemBiasesAndFactors.movieId,
              itemMean: itemBiasesAndFactors.itemMean,
              itemBias: itemBiasesAndFactors.itemBias,
              latentFactors: itemBiasesAndFactors.latentFactors,
              ratingCount: itemBiasesAndFactors.ratingCount,
            })
            .from(itemBiasesAndFactors)
            .where(inArray(itemBiasesAndFactors.modelVersionId, statsVersionIds))
        : Promise.resolve([]),
      itemSimVersionIds.length > 0
        ? db
            .select({
              modelVersionId: itemSimilarities.modelVersionId,
              movieId: itemSimilarities.movieId,
              neighborMovieId: itemSimilarities.neighborMovieId,
              similarityScore: itemSimilarities.similarityScore,
              coRatingCount: itemSimilarities.coRatingCount,
              slopeOneDev: itemSimilarities.slopeOneDev,
              rankOrder: itemSimilarities.rankOrder,
            })
            .from(itemSimilarities)
            .where(inArray(itemSimilarities.modelVersionId, itemSimVersionIds))
            .orderBy(asc(itemSimilarities.rankOrder))
        : Promise.resolve([]),
      userKnnVersionIds.length > 0
        ? db
            .select({
              modelVersionId: userSimilarities.modelVersionId,
              userId: userSimilarities.userId,
              neighborUserId: userSimilarities.neighborUserId,
              similarityScore: userSimilarities.similarityScore,
              coRatingCount: userSimilarities.coRatingCount,
              rankOrder: userSimilarities.rankOrder,
            })
            .from(userSimilarities)
            .where(inArray(userSimilarities.modelVersionId, userKnnVersionIds))
            .orderBy(asc(userSimilarities.rankOrder))
        : Promise.resolve([]),
      tfidfVersionIds.length > 0
        ? db
            .select({
              modelVersionId: movieTfidfTerms.modelVersionId,
              movieId: movieTfidfTerms.movieId,
              term: movieTfidfTerms.term,
              tfidfWeight: movieTfidfTerms.tfidfWeight,
            })
            .from(movieTfidfTerms)
            .where(inArray(movieTfidfTerms.modelVersionId, tfidfVersionIds))
        : Promise.resolve([]),
    ]);

    return buildArtifactSnapshotFromRows({
      versions,
      globalStatsRows,
      userFactorRows,
      itemFactorRows,
      itemSimilarityRows,
      userSimilarityRows,
      tfidfTermRows,
    });
  }
}

/**
 * Null-Object artifact repository used when PostgreSQL is offline (`memory-fallback`).
 */
export class NullModelArtifactRepository implements IModelArtifactRepository {
  public async loadActiveSnapshot(): Promise<ModelArtifactSnapshot | null> {
    return null;
  }
}
