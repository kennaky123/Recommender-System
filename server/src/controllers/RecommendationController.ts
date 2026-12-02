import { Request, Response } from 'express';
import {
  AuthenticatedRequest,
  IAuthMiddleware,
} from '../middleware/JwtAuthMiddleware';
import { IRecommendationService } from '../services/interfaces/ServiceInterfaces';
import {
  critiqueBodySchema,
  recommendationsQuerySchema,
} from '../validation/schemas';
import { BaseController } from './BaseController';

/**
 * Controller exposing personalized hybrid recommendation feeds and critiquing via IRecommendationService (DIP).
 */
export class RecommendationController extends BaseController {
  private readonly recommender: IRecommendationService;
  private readonly authMiddleware?: IAuthMiddleware;

  public constructor(
    recommender: IRecommendationService,
    authMiddleware?: IAuthMiddleware
  ) {
    super();
    this.recommender = recommender;
    this.authMiddleware = authMiddleware;
  }

  protected registerRoutes(): void {
    const optionalAuth = this.authMiddleware
      ? [this.authMiddleware.optionalAuth()]
      : [];

    this.router.get(
      '/recommendations',
      ...optionalAuth,
      this.handleAsync(this.getRecommendations.bind(this))
    );
    this.router.post(
      '/recommendations/critique',
      ...optionalAuth,
      this.handleAsync(this.critiqueRecommendations.bind(this))
    );
  }

  private async getRecommendations(req: Request, res: Response): Promise<void> {
    const { userId, mood, category, clientHour, device } = this.validate(
      recommendationsQuerySchema,
      req.query
    );
    const authUser = (req as AuthenticatedRequest).authUser;
    const effectiveUserId = authUser?.userId ?? userId;

    const feed = await this.recommender.generateFeed(
      effectiveUserId,
      mood,
      category,
      {
        clientHour,
        device,
        isAuthenticated: Boolean(authUser),
      }
    );
    res.json(feed);
  }

  private async critiqueRecommendations(
    req: Request,
    res: Response
  ): Promise<void> {
    const body = this.validate(critiqueBodySchema, req.body);
    const authUser = (req as AuthenticatedRequest).authUser;
    const effectiveUserId = authUser?.userId ?? body.userId ?? 1;

    const result = await this.recommender.critiqueRecommendations({
      ...body,
      userId: effectiveUserId,
    });
    res.json(result);
  }
}
