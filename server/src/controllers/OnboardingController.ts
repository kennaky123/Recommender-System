import { Request, Response } from 'express';
import {
  AuthenticatedRequest,
  IAuthMiddleware,
} from '../middleware/JwtAuthMiddleware';
import { IOnboardingService } from '../services/interfaces/ServiceInterfaces';
import { onboardingCompleteBodySchema } from '../validation/schemas';
import { BaseController } from './BaseController';

/**
 * Controller exposing JWT-protected cold-start onboarding candidate pool and completion endpoints.
 */
export class OnboardingController extends BaseController {
  private readonly onboardingService: IOnboardingService;
  private readonly authMiddleware: IAuthMiddleware;

  public constructor(
    onboardingService: IOnboardingService,
    authMiddleware: IAuthMiddleware
  ) {
    super();
    this.onboardingService = onboardingService;
    this.authMiddleware = authMiddleware;
  }

  protected registerRoutes(): void {
    const requireAuth = this.authMiddleware.requireAuth();

    this.router.get(
      '/onboarding/candidates',
      requireAuth,
      this.handleAsync(this.getCandidates.bind(this))
    );
    this.router.post(
      '/onboarding/complete',
      requireAuth,
      this.handleAsync(this.completeOnboarding.bind(this))
    );
  }

  private async getCandidates(_req: Request, res: Response): Promise<void> {
    const result = await this.onboardingService.getCandidates();
    res.json(result);
  }

  private async completeOnboarding(req: Request, res: Response): Promise<void> {
    const userId = (req as AuthenticatedRequest).authUser!.userId;
    const body = this.validate(onboardingCompleteBodySchema, req.body);
    const result = await this.onboardingService.completeOnboarding(userId, body);
    res.json(result);
  }
}
