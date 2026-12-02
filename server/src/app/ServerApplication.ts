import cors from 'cors';
import express, { Express } from 'express';
import { AppConfig } from '../config/AppConfig';
import { IAppConfig } from '../config/IConfig';
import { BaseController } from '../controllers/BaseController';
import { AuthController } from '../controllers/AuthController';
import { HealthController } from '../controllers/HealthController';
import { InternalController } from '../controllers/InternalController';
import { MovieController } from '../controllers/MovieController';
import { OnboardingController } from '../controllers/OnboardingController';
import { RecommendationController } from '../controllers/RecommendationController';
import { TelemetryController } from '../controllers/TelemetryController';
import { UserController } from '../controllers/UserController';
import { JwtAuthMiddleware } from '../middleware/JwtAuthMiddleware';
import { DatabaseConnection } from '../repositories/DatabaseConnection';
import { DatabaseSeeder } from '../repositories/DatabaseSeeder';
import { DrizzleMediaRepository } from '../repositories/DrizzleMediaRepository';
import { IMediaRepository } from '../repositories/IMediaRepository';
import { InMemoryMediaRepository } from '../repositories/InMemoryMediaRepository';
import {
  IModelArtifactRepository,
  ITelemetryRepository,
} from '../repositories/interfaces/RepositoryInterfaces';
import {
  ModelArtifactRepository,
  NullModelArtifactRepository,
} from '../repositories/ModelArtifactRepository';
import {
  DrizzleTelemetryRepository,
  InMemoryTelemetryRepository,
} from '../repositories/TelemetryRepository';
import { AuthService } from '../services/auth/AuthService';
import { BcryptPasswordHasher } from '../services/auth/BcryptPasswordHasher';
import { JwtTokenProvider } from '../services/auth/JwtTokenProvider';
import { ArtworkResolverService } from '../services/ArtworkResolverService';
import { CatalogService } from '../services/CatalogService';
import { OnboardingService } from '../services/OnboardingService';
import { BaselineBiasStrategy } from '../services/recommendation/BaselineBiasStrategy';
import { ContextAwareStrategy } from '../services/recommendation/ContextAwareStrategy';
import { CritiqueRelaxationService } from '../services/recommendation/CritiqueRelaxationService';
import { FunkSvdStrategy } from '../services/recommendation/FunkSvdStrategy';
import { HybridRecommendationService } from '../services/recommendation/HybridRecommendationService';
import { ItemKnnAdjustedStrategy } from '../services/recommendation/ItemKnnAdjustedStrategy';
import { MatchReasonExplainer } from '../services/recommendation/MatchReasonExplainer';
import { MmrDiversityReranker } from '../services/recommendation/MmrDiversityReranker';
import { ModelArtifactStore } from '../services/recommendation/ModelArtifactStore';
import { RecommendationFeedAssembler } from '../services/recommendation/RecommendationFeedAssembler';
import { RecommendationIndexStore } from '../services/recommendation/RecommendationIndexStore';
import { SlopeOneStrategy } from '../services/recommendation/SlopeOneStrategy';
import { SwitchingHybridOrchestrator } from '../services/recommendation/SwitchingHybridOrchestrator';
import { TeamDraftInterleavingService } from '../services/recommendation/TeamDraftInterleavingService';
import { TfidfContentStrategy } from '../services/recommendation/TfidfContentStrategy';
import { UserKnnStrategy } from '../services/recommendation/UserKnnStrategy';
import { TmdbApiClient } from '../services/TmdbApiClient';
import { UserActivityService } from '../services/UserActivityService';

/**
 * Sole Composition Root wiring concrete implementations into interface-bound services and controllers.
 */
export class ServerApplication {
  private readonly config: IAppConfig;
  private readonly app: Express;

  public constructor(config: IAppConfig = AppConfig.getInstance()) {
    this.config = config;
    this.app = express();
    this.configureMiddleware();
  }

  private configureMiddleware(): void {
    this.app.use(cors());
    this.app.use(express.json());
  }

  private async initializeRepository(): Promise<{
    repository: IMediaRepository;
    artifactRepo: IModelArtifactRepository;
    telemetryRepo: ITelemetryRepository;
  }> {
    const db = DatabaseConnection.getInstance(this.config);
    const seeder = new DatabaseSeeder(db);
    try {
      await db.testConnection();
      await seeder.applySchema();
      await seeder.seedDefaultsIfEmpty();
      console.log('[DB] Connected to PostgreSQL via DrizzleMediaRepository (Drizzle ORM).');
      return {
        repository: new DrizzleMediaRepository(db),
        artifactRepo: new ModelArtifactRepository(db),
        telemetryRepo: new DrizzleTelemetryRepository(db),
      };
    } catch (err) {
      console.warn(
        `[DB] PostgreSQL unavailable (${(err as Error).message}). Using InMemoryMediaRepository.`
      );
      return {
        repository: new InMemoryMediaRepository(),
        artifactRepo: new NullModelArtifactRepository(),
        telemetryRepo: new InMemoryTelemetryRepository(),
      };
    }
  }

  private mountControllers(controllers: BaseController[]): void {
    for (const controller of controllers) {
      this.app.use('/api', controller.getRouter());
    }
  }

  public async start(): Promise<void> {
    const { repository, artifactRepo, telemetryRepo } =
      await this.initializeRepository();
    const artifactStore = new ModelArtifactStore(artifactRepo);
    const externalProvider = new TmdbApiClient(this.config);
    const artworkResolver = new ArtworkResolverService(externalProvider);

    const indexStore = new RecommendationIndexStore(repository, repository);
    const explainer = new MatchReasonExplainer();
    const mmrReranker = new MmrDiversityReranker();
    const critiqueService = new CritiqueRelaxationService(mmrReranker);
    const assembler = new RecommendationFeedAssembler(mmrReranker, explainer);

    const baseline = new BaselineBiasStrategy();
    const funkSvd = new FunkSvdStrategy(baseline);
    const itemKnn = new ItemKnnAdjustedStrategy(baseline);
    const userKnn = new UserKnnStrategy(baseline);
    const slopeOne = new SlopeOneStrategy(baseline);
    const tfidf = new TfidfContentStrategy();
    const context = new ContextAwareStrategy();

    const orchestrator = new SwitchingHybridOrchestrator({
      baseline,
      funkSvd,
      itemKnn,
      userKnn,
      slopeOne,
      tfidf,
      context,
      explainer,
    });

    const recommender = new HybridRecommendationService({
      storageStatus: repository,
      ratingRepo: repository,
      watchlistRepo: repository,
      watchHistoryRepo: repository,
      userProfileRepo: repository,
      externalProvider,
      indexStore,
      artifactStore,
      orchestrator,
      explainer,
      assembler,
      mmrReranker,
      critiqueService,
      artworkResolver,
      catalogRepo: repository,
      telemetryRepo,
      interleavingService: new TeamDraftInterleavingService(),
      interleavingConfig: this.config,
    });

    const catalogService = new CatalogService({
      catalogRepo: repository,
      storageStatus: repository,
      externalProvider,
      recommender,
      cacheInvalidator: recommender,
      artworkResolver,
    });

    const userService = new UserActivityService({
      storageStatus: repository,
      catalogRepo: repository,
      ratingRepo: repository,
      watchlistRepo: repository,
      watchHistoryRepo: repository,
      userProfileRepo: repository,
      telemetryRepo,
      recommender,
      cacheInvalidator: recommender,
    });

    const onboardingService = new OnboardingService({
      catalogRepo: repository,
      ratingRepo: repository,
      onboardingRepo: repository,
      telemetryRepo,
      cacheInvalidator: recommender,
      recommender,
      artworkResolver,
    });

    const tokenProvider = new JwtTokenProvider(this.config);
    const authMiddleware = new JwtAuthMiddleware(
      tokenProvider,
      this.config.internalApiToken
    );

    const authService = new AuthService({
      userRepo: repository,
      passwordHasher: new BcryptPasswordHasher(10),
      tokenProvider,
    });

    this.mountControllers([
      new HealthController(catalogService),
      new AuthController(authService),
      new MovieController(catalogService),
      new RecommendationController(recommender, authMiddleware),
      new UserController(userService, authMiddleware),
      new OnboardingController(onboardingService, authMiddleware),
      new TelemetryController(telemetryRepo, authMiddleware),
      new InternalController(artifactStore, recommender, authMiddleware),
    ]);

    this.app.listen(this.config.port, () => {
      console.log(
        `[SPACE-X VOD API - OOP+SOLID] Listening on http://localhost:${this.config.port} (storage: ${repository.getStorageMode()}, tmdb: ${externalProvider.isConfigured()})`
      );
    });
  }
}
