import crypto from 'node:crypto';
import { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  ContextPayload,
  drizzleSchema,
  interactionEvents,
  recommendationImpressions,
  recommendationSessions,
} from '../db/drizzleSchema';
import {
  InteractionEventType,
  PersistedSessionResult,
  RecommendationSessionInput,
  TelemetryEventInput,
} from '../domain/types';
import { DatabaseConnection } from './DatabaseConnection';
import { ITelemetryRepository } from './interfaces/RepositoryInterfaces';

export interface StoredMemoryTelemetryEvent {
  id: number;
  userId: number | null;
  movieId: number;
  sessionId: string | null;
  impressionId: number | null;
  eventType: InteractionEventType;
  eventValue: number | null;
  contextPayload: Record<string, unknown>;
  createdAt: string;
}

export interface StoredMemorySession {
  sessionId: string;
  userId: number | null;
  placement: RecommendationSessionInput['placement'];
  activeStrategy: string;
  contextPayload: RecommendationSessionInput['contextPayload'];
  interleavingConfig: RecommendationSessionInput['interleavingConfig'];
  impressions: Array<{
    id: number;
    movieId: number;
    position: number;
    predictedScore: number | null;
    matchScore: number | null;
    assignedTeam: 'A' | 'B' | 'SINGLE';
    sourceAlgorithm: string;
    explanationCode: string | null;
    explanationText: string | null;
  }>;
  createdAt: string;
}

/**
 * In-memory Domain C telemetry repository with a 500-event FIFO ring-buffer.
 */
export class InMemoryTelemetryRepository implements ITelemetryRepository {
  public static readonly MAX_BUFFER_SIZE = 500;
  private static readonly MAX_SESSION_BUFFER_SIZE = 100;

  private readonly logger: { warn(msg: string): void };
  private eventsBuffer: StoredMemoryTelemetryEvent[] = [];
  private sessionsBuffer: StoredMemorySession[] = [];
  private nextEventId = 1;
  private nextImpressionId = 1;
  private warned = false;

  public constructor(logger: { warn(msg: string): void } = console) {
    this.logger = logger;
  }

  private warnOnce(): void {
    if (this.warned) return;
    this.warned = true;
    this.logger.warn('[Telemetry] Running in memory-fallback; logs are ephemeral');
  }

  public getBufferedEventCount(): number {
    return this.eventsBuffer.length;
  }

  public getBufferedEvents(): StoredMemoryTelemetryEvent[] {
    return this.eventsBuffer.map((e) => ({
      ...e,
      contextPayload: { ...e.contextPayload },
    }));
  }

  public getBufferedSessions(): StoredMemorySession[] {
    return this.sessionsBuffer.map((s) => ({
      ...s,
      contextPayload: { ...s.contextPayload },
      impressions: s.impressions.map((imp) => ({ ...imp })),
    }));
  }

  public async recordSessionWithImpressions(
    input: RecommendationSessionInput
  ): Promise<PersistedSessionResult> {
    this.warnOnce();
    const sessionId = crypto.randomUUID();
    const impressionIdsByPosition = new Map<number, number>();
    const storedImpressions: StoredMemorySession['impressions'] = [];

    for (const imp of input.impressions) {
      if (imp.movieId <= 0) continue;
      const id = this.nextImpressionId++;
      impressionIdsByPosition.set(imp.position, id);
      storedImpressions.push({
        id,
        movieId: imp.movieId,
        position: imp.position,
        predictedScore: imp.predictedScore ?? null,
        matchScore: imp.matchScore ?? null,
        assignedTeam: imp.assignedTeam ?? 'SINGLE',
        sourceAlgorithm: imp.sourceAlgorithm,
        explanationCode: imp.explanationCode ?? null,
        explanationText: imp.explanationText ?? null,
      });
    }

    this.sessionsBuffer.push({
      sessionId,
      userId: input.userId,
      placement: input.placement,
      activeStrategy: input.activeStrategy,
      contextPayload: { ...input.contextPayload },
      interleavingConfig: input.interleavingConfig ?? null,
      impressions: storedImpressions,
      createdAt: new Date().toISOString(),
    });
    if (
      this.sessionsBuffer.length >
      InMemoryTelemetryRepository.MAX_SESSION_BUFFER_SIZE
    ) {
      this.sessionsBuffer = this.sessionsBuffer.slice(
        -InMemoryTelemetryRepository.MAX_SESSION_BUFFER_SIZE
      );
    }

    return { sessionId, impressionIdsByPosition };
  }

  public async logEvents(
    userId: number | null,
    events: TelemetryEventInput[]
  ): Promise<number> {
    this.warnOnce();
    let accepted = 0;
    const now = new Date().toISOString();

    for (const ev of events) {
      if (!Number.isFinite(ev.movieId) || ev.movieId <= 0) continue;
      this.eventsBuffer.push({
        id: this.nextEventId++,
        userId,
        movieId: ev.movieId,
        sessionId: ev.sessionId ?? null,
        impressionId: ev.impressionId ?? null,
        eventType: ev.eventType,
        eventValue: ev.eventValue ?? null,
        contextPayload: ev.contextPayload ? { ...ev.contextPayload } : {},
        createdAt: now,
      });
      accepted += 1;
    }

    if (
      this.eventsBuffer.length > InMemoryTelemetryRepository.MAX_BUFFER_SIZE
    ) {
      this.eventsBuffer = this.eventsBuffer.slice(
        -InMemoryTelemetryRepository.MAX_BUFFER_SIZE
      );
    }

    return accepted;
  }
}

function isForeignKeyViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const direct = (err as { code?: unknown }).code;
  if (direct === '23503') return true;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    return (cause as { code?: unknown }).code === '23503';
  }
  return false;
}

/**
 * PostgreSQL Domain C telemetry repository using Drizzle ORM with FK-safe attribution fallback.
 */
export class DrizzleTelemetryRepository implements ITelemetryRepository {
  private readonly db: NodePgDatabase<typeof drizzleSchema>;
  private readonly logger: { warn(msg: string): void };

  public constructor(
    dbConn: DatabaseConnection,
    logger: { warn(msg: string): void } = console
  ) {
    this.db = dbConn.db;
    this.logger = logger;
  }

  public async recordSessionWithImpressions(
    input: RecommendationSessionInput
  ): Promise<PersistedSessionResult> {
    const [session] = await this.db
      .insert(recommendationSessions)
      .values({
        userId: input.userId,
        placement: input.placement,
        activeStrategy: input.activeStrategy,
        contextPayload: input.contextPayload as ContextPayload,
        interleavingConfig: input.interleavingConfig ?? null,
      })
      .returning({ id: recommendationSessions.id });

    const impressionIdsByPosition = new Map<number, number>();
    const validImpressions = input.impressions.filter((imp) => imp.movieId > 0);
    if (validImpressions.length > 0) {
      const insertedImpressions = await this.db
        .insert(recommendationImpressions)
        .values(
          validImpressions.map((imp) => ({
            sessionId: session.id,
            movieId: imp.movieId,
            position: imp.position,
            predictedScore: imp.predictedScore ?? null,
            matchScore: imp.matchScore ?? null,
            assignedTeam: imp.assignedTeam ?? 'SINGLE',
            sourceAlgorithm: imp.sourceAlgorithm,
            explanationCode: imp.explanationCode ?? null,
            explanationText: imp.explanationText ?? null,
          }))
        )
        .returning({
          id: recommendationImpressions.id,
          position: recommendationImpressions.position,
        });

      for (const row of insertedImpressions) {
        impressionIdsByPosition.set(row.position, row.id);
      }
    }

    return {
      sessionId: session.id,
      impressionIdsByPosition,
    };
  }

  public async logEvents(
    userId: number | null,
    events: TelemetryEventInput[]
  ): Promise<number> {
    const validEvents = events.filter(
      (ev) => Number.isFinite(ev.movieId) && ev.movieId > 0
    );
    if (validEvents.length === 0) return 0;

    const rows = validEvents.map((ev) => ({
      userId,
      movieId: ev.movieId,
      sessionId: ev.sessionId ?? null,
      impressionId: ev.impressionId ?? null,
      eventType: ev.eventType,
      eventValue: ev.eventValue ?? null,
      contextPayload: (ev.contextPayload ?? {}) as ContextPayload,
    }));

    try {
      await this.db.insert(interactionEvents).values(rows);
      return rows.length;
    } catch (err) {
      if (!isForeignKeyViolation(err)) {
        throw err;
      }

      let accepted = 0;
      for (const row of rows) {
        try {
          await this.db.insert(interactionEvents).values(row);
          accepted += 1;
        } catch (singleErr) {
          if (!isForeignKeyViolation(singleErr)) {
            throw singleErr;
          }
          try {
            await this.db.insert(interactionEvents).values({
              ...row,
              sessionId: null,
              impressionId: null,
            });
            accepted += 1;
          } catch (fallbackErr) {
            this.logger.warn(
              `[Telemetry] Dropped telemetry event for movieId=${row.movieId}: ${(fallbackErr as Error).message}`
            );
          }
        }
      }
      return accepted;
    }
  }
}
