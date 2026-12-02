import { Request, Response } from 'express';
import {
  AuthenticatedRequest,
  IAuthMiddleware,
} from '../middleware/JwtAuthMiddleware';
import { ITelemetryRepository } from '../repositories/interfaces/RepositoryInterfaces';
import { telemetryEventsBodySchema } from '../validation/schemas';
import { BaseController } from './BaseController';

/**
 * Controller accepting silent interaction telemetry events from guest and authenticated VOD sessions.
 */
export class TelemetryController extends BaseController {
  private readonly telemetryRepo: ITelemetryRepository;
  private readonly authMiddleware: IAuthMiddleware;

  public constructor(
    telemetryRepo: ITelemetryRepository,
    authMiddleware: IAuthMiddleware
  ) {
    super();
    this.telemetryRepo = telemetryRepo;
    this.authMiddleware = authMiddleware;
  }

  protected registerRoutes(): void {
    this.router.post(
      '/telemetry/events',
      this.authMiddleware.optionalAuth(),
      this.handleAsync(this.recordEvents.bind(this))
    );
  }

  private async recordEvents(req: Request, res: Response): Promise<void> {
    const { events } = this.validate(telemetryEventsBodySchema, req.body);
    const userId = (req as AuthenticatedRequest).authUser?.userId ?? null;
    const accepted = await this.telemetryRepo.logEvents(userId, events);
    res.json({ ok: true, accepted });
  }
}
