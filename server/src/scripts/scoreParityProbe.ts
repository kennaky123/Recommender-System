import { z } from 'zod';
import { AppConfig } from '../config/AppConfig';
import { MoodTag, PlaybackDevice } from '../domain/types';
import { UserEntity } from '../domain/UserEntity';
import { DatabaseConnection } from '../repositories/DatabaseConnection';
import { DrizzleMediaRepository } from '../repositories/DrizzleMediaRepository';
import {
  ModelArtifactSnapshot,
  ModelType,
} from '../repositories/interfaces/RepositoryInterfaces';
import { ModelArtifactRepository } from '../repositories/ModelArtifactRepository';
import { BaselineBiasStrategy } from '../services/recommendation/BaselineBiasStrategy';
import { ContextAwareStrategy } from '../services/recommendation/ContextAwareStrategy';
import { FunkSvdStrategy } from '../services/recommendation/FunkSvdStrategy';
import {
  clipRating,
  FoldedSvdUserState,
  RATING_MAX,
  RATING_MIN,
  resolveTimeBucket,
  ScoringContext,
  ScoringContextPayload,
} from '../services/recommendation/IScoringStrategy';
import { ItemKnnAdjustedStrategy } from '../services/recommendation/ItemKnnAdjustedStrategy';
import { MatchReasonExplainer } from '../services/recommendation/MatchReasonExplainer';
import { ModelArtifactStore } from '../services/recommendation/ModelArtifactStore';
import {
  RecommendationIndexSnapshot,
  RecommendationIndexStore,
} from '../services/recommendation/RecommendationIndexStore';
import { SlopeOneStrategy } from '../services/recommendation/SlopeOneStrategy';
import {
  HybridTier,
  SwitchingHybridOrchestrator,
} from '../services/recommendation/SwitchingHybridOrchestrator';
import { TfidfContentStrategy } from '../services/recommendation/TfidfContentStrategy';
import { UserKnnStrategy } from '../services/recommendation/UserKnnStrategy';

export const PARITY_COMPONENTS = [
  'baseline_bias',
  'bayesian_prior',
  'funk_svd',
  'item_knn',
  'user_knn',
  'slope_one',
  'tfidf_cb',
  'context_aware',
  'hybrid',
] as const;

export type ParityComponentKey = (typeof PARITY_COMPONENTS)[number];

export interface ProbePairInput {
  userId: number;
  movieId: number;
}

export interface ProbeContextInput {
  clientHour: number;
  device: PlaybackDevice;
  mood: MoodTag;
}

export interface ProbeRequest {
  context: ProbeContextInput;
  pairs: ProbePairInput[];
}

export interface ProbePairResult {
  userId: number;
  movieId: number;
  tier: HybridTier;
  userRatingsCount: number;
  scores: Record<ParityComponentKey, number>;
  rawRatings: Record<Exclude<ParityComponentKey, 'context_aware'>, number>;
}

export interface ProbeResponse {
  activeVersions: Partial<Record<ModelType, string>>;
  context: ScoringContextPayload;
  results: ProbePairResult[];
}

export interface ParityProbeDeps {
  loadIndexSnapshot: () => Promise<RecommendationIndexSnapshot>;
  loadArtifactSnapshot: () => Promise<ModelArtifactSnapshot>;
  loadUserEntity: (userId: number) => Promise<UserEntity>;
}

const DEFAULT_PROBE_CONTEXT: ProbeContextInput = {
  clientHour: 20,
  device: 'CABIN DISPLAY 8K',
  mood: 'all',
};

const probePairSchema = z.object({
  userId: z.number().int().positive(),
  movieId: z.number().int().positive(),
});

const probeContextSchema = z.object({
  clientHour: z
    .number()
    .int()
    .min(0)
    .max(23)
    .default(DEFAULT_PROBE_CONTEXT.clientHour),
  device: z
    .enum(['CABIN DISPLAY 8K', 'CREW TABLET', 'SPACE-X VR HEADSET'])
    .default(DEFAULT_PROBE_CONTEXT.device),
  mood: z
    .enum(['all', 'dramatic', 'intense', 'fun', 'calm', 'mind-bending', 'epic'])
    .default(DEFAULT_PROBE_CONTEXT.mood),
});

const probeRequestSchema = z.union([
  z.array(probePairSchema).min(1),
  z.object({
    context: probeContextSchema.optional(),
    pairs: z.array(probePairSchema).min(1),
  }),
]);

export function parseProbeRequest(rawJson: string): ProbeRequest {
  const parsedJson = JSON.parse(rawJson) as unknown;
  const validated = probeRequestSchema.parse(parsedJson);

  if (Array.isArray(validated)) {
    return {
      context: { ...DEFAULT_PROBE_CONTEXT },
      pairs: validated,
    };
  }

  const ctx = validated.context ?? DEFAULT_PROBE_CONTEXT;
  return {
    context: {
      clientHour: ctx.clientHour,
      device: ctx.device,
      mood: ctx.mood,
    },
    pairs: validated.pairs,
  };
}

function toRawRating(score: number, explicitRaw?: number): number {
  if (explicitRaw !== undefined && Number.isFinite(explicitRaw)) {
    return explicitRaw;
  }
  return clipRating(RATING_MIN + (RATING_MAX - RATING_MIN) * score);
}

export async function scoreParityPairs(
  request: ProbeRequest,
  deps: ParityProbeDeps
): Promise<ProbeResponse> {
  const [indexSnapshot, artifacts] = await Promise.all([
    deps.loadIndexSnapshot(),
    deps.loadArtifactSnapshot(),
  ]);

  if (!artifacts.isReady) {
    throw new Error(
      'Domain B active model artifacts are not ready (isReady=false); run python -m recsys.train --models all --seed 42 first.'
    );
  }

  const baseline = new BaselineBiasStrategy();
  const funkSvd = new FunkSvdStrategy(baseline);
  const itemKnn = new ItemKnnAdjustedStrategy(baseline);
  const userKnn = new UserKnnStrategy(baseline);
  const slopeOne = new SlopeOneStrategy(baseline);
  const tfidf = new TfidfContentStrategy();
  const contextStrategy = new ContextAwareStrategy();
  const explainer = new MatchReasonExplainer();

  const orchestrator = new SwitchingHybridOrchestrator({
    baseline,
    funkSvd,
    itemKnn,
    userKnn,
    slopeOne,
    tfidf,
    context: contextStrategy,
    explainer,
  });

  const contextPayload: ScoringContextPayload = {
    timeBucket: resolveTimeBucket(request.context.clientHour),
    clientHour: request.context.clientHour,
    device: request.context.device,
    mood: request.context.mood,
  };

  const globalMean =
    artifacts.globalStats?.globalMean ?? indexSnapshot.globalMean;

  const svdFoldedUserCache = new Map<number, FoldedSvdUserState>();
  const tfidfUserProfileCache = new Map<number, Map<string, number>>();
  const userContextCache = new Map<number, ScoringContext>();

  const results: ProbePairResult[] = [];

  for (const pair of request.pairs) {
    const candidate = indexSnapshot.mediaById.get(pair.movieId);
    if (!candidate) {
      throw new Error(
        `Movie ${pair.movieId} not found in RecommendationIndexSnapshot.mediaById`
      );
    }

    let scoringContext = userContextCache.get(pair.userId);
    if (!scoringContext) {
      const user = await deps.loadUserEntity(pair.userId);
      const anchorId = user.getTopLikedAnchorMovieId(4.0);
      const anchorMedia =
        anchorId !== undefined
          ? indexSnapshot.mediaById.get(anchorId)
          : undefined;

      scoringContext = {
        user,
        mood: contextPayload.mood,
        anchorMedia,
        userPreferenceVector: user.buildPreferenceVector(
          indexSnapshot.featureVectors
        ),
        likedSeedItems: user.getLikedSeedItems(),
        featureVectors: indexSnapshot.featureVectors,
        itemVectors: indexSnapshot.itemVectors,
        avgMap: indexSnapshot.avgMap,
        artifacts,
        contextPayload,
        userRatingsMap: user.getRatingsMap(),
        userMean: user.getMeanRating(),
        itemRatings: indexSnapshot.itemRatings,
        userMeans: indexSnapshot.userMeans,
        globalMean,
        mediaById: indexSnapshot.mediaById,
        svdFoldedUserCache,
        tfidfUserProfileCache,
      };
      userContextCache.set(pair.userId, scoringContext);
    }

    const components = orchestrator.scoreComponents(candidate, scoringContext);

    results.push({
      userId: pair.userId,
      movieId: pair.movieId,
      tier: components.hybrid.tier,
      userRatingsCount: scoringContext.userRatingsMap.size,
      scores: {
        baseline_bias: components.baselineBias.score,
        bayesian_prior: components.bayesianPrior.score,
        funk_svd: components.funkSvd.score,
        item_knn: components.itemKnn.score,
        user_knn: components.userKnn.score,
        slope_one: components.slopeOne.score,
        tfidf_cb: components.tfidf.score,
        context_aware: components.context.score,
        hybrid: components.hybrid.score,
      },
      rawRatings: {
        baseline_bias: toRawRating(
          components.baselineBias.score,
          components.baselineBias.rawPredictedRating
        ),
        bayesian_prior: toRawRating(
          components.bayesianPrior.score,
          components.bayesianPrior.rawPredictedRating
        ),
        funk_svd: toRawRating(
          components.funkSvd.score,
          components.funkSvd.rawPredictedRating
        ),
        item_knn: toRawRating(
          components.itemKnn.score,
          components.itemKnn.rawPredictedRating
        ),
        user_knn: toRawRating(
          components.userKnn.score,
          components.userKnn.rawPredictedRating
        ),
        slope_one: toRawRating(
          components.slopeOne.score,
          components.slopeOne.rawPredictedRating
        ),
        tfidf_cb: toRawRating(
          components.tfidf.score,
          components.tfidf.rawPredictedRating
        ),
        hybrid: toRawRating(
          components.hybrid.score,
          components.hybrid.rawPredictedRating
        ),
      },
    });
  }

  return {
    activeVersions: { ...artifacts.activeVersions },
    context: contextPayload,
    results,
  };
}

export async function runProbeFromDb(rawJson: string): Promise<ProbeResponse> {
  const request = parseProbeRequest(rawJson);
  const config = AppConfig.getInstance();
  const db = DatabaseConnection.getInstance(config);

  try {
    await db.testConnection();
    const mediaRepo = new DrizzleMediaRepository(db);
    const artifactRepo = new ModelArtifactRepository(db);
    const artifactStore = new ModelArtifactStore(artifactRepo, {
      logger: { warn: (msg: string) => console.error(msg) },
    });
    const indexStore = new RecommendationIndexStore(mediaRepo, mediaRepo);

    return await scoreParityPairs(request, {
      loadIndexSnapshot: () => indexStore.getSnapshot(),
      loadArtifactSnapshot: () => artifactStore.getSnapshot(),
      loadUserEntity: async (userId: number) => {
        const [profile, ratings, watchlistIds, watchHistory] =
          await Promise.all([
            mediaRepo.getUserProfile(userId),
            mediaRepo.getUserRatings(userId),
            mediaRepo.getWatchlist(userId),
            mediaRepo.getWatchHistory(userId),
          ]);
        return new UserEntity(profile, ratings, watchlistIds, watchHistory);
      },
    });
  } finally {
    await db.close();
  }
}

async function readStdinUtf8(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

if (require.main === module) {
  readStdinUtf8()
    .then((stdinText) => runProbeFromDb(stdinText))
    .then((response) => {
      process.stdout.write(`${JSON.stringify(response)}\n`);
    })
    .catch((err: unknown) => {
      const message =
        err instanceof Error ? err.stack || err.message : String(err);
      process.stderr.write(`${message}\n`);
      process.exitCode = 1;
    });
}
