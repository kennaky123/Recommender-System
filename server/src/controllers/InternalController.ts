import { IAuthMiddleware } from '../middleware/JwtAuthMiddleware';
import { IRecommendationCacheInvalidator } from '../services/interfaces/ServiceInterfaces';
import { IModelArtifactStore } from '../services/recommendation/ModelArtifactStore';
import { BaseController } from './BaseController';

/**
 * Protected internal operations controller (triggered by offline `recsys.train`).
 */
export class InternalController extends BaseController {
  private readonly artifactStore: IModelArtifactStore;
  private readonly cacheInvalidator: IRecommendationCacheInvalidator;
  private readonly authMiddleware: IAuthMiddleware;

  public constructor(
    artifactStore: IModelArtifactStore,
    cacheInvalidator: IRecommendationCacheInvalidator,
    authMiddleware: IAuthMiddleware
  ) {
    super();
    this.artifactStore = artifactStore;
    this.cacheInvalidator = cacheInvalidator;
    this.authMiddleware = authMiddleware;
  }

  protected registerRoutes(): void {
    this.router.post(
      '/internal/cache/invalidate',
      this.authMiddleware.requireInternalToken(),
      this.handleAsync(async (_req, res) => {
        const activeVersions = await this.artifactStore.reload();
        this.cacheInvalidator.invalidateCache();
        res.json({
          ok: true,
          activeVersions,
          reloadedAt: new Date().toISOString(),
        });
      })
    );
  }
}
