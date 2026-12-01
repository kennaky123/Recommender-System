import { postTelemetryEvents } from '@/api';
import { TelemetryEventPayload } from '@/types';

const BATCH_DELAY_MS = 400;
const HOVER_DEDUPE_MS = 10_000;
const PLAY_START_DEDUPE_MS = 2_000;

const queue: TelemetryEventPayload[] = [];
const hoverLastSent = new Map<string, number>();
const playStartLastSent = new Map<string, number>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function pruneDedupeMap(map: Map<string, number>, ttlMs: number, now: number): void {
  if (map.size < 200) return;
  for (const [key, ts] of map.entries()) {
    if (now - ts > ttlMs) {
      map.delete(key);
    }
  }
}

export async function flushTelemetryEvents(): Promise<void> {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (queue.length === 0) return;

  const batch = queue.splice(0, queue.length);
  try {
    await postTelemetryEvents(batch);
  } catch {
    // Silent telemetry: never interrupt VOD playback or browsing on network errors
  }
}

export function trackTelemetryEvent(event: TelemetryEventPayload): void {
  if (!Number.isFinite(event.movieId) || event.movieId <= 0) return;

  const now = Date.now();
  if (event.eventType === 'hover_focus') {
    const key = `${event.movieId}:${event.sessionId ?? ''}`;
    const last = hoverLastSent.get(key) ?? 0;
    if (now - last < HOVER_DEDUPE_MS) return;
    hoverLastSent.set(key, now);
    pruneDedupeMap(hoverLastSent, HOVER_DEDUPE_MS, now);
  }

  if (event.eventType === 'play_start') {
    const key = `${event.movieId}`;
    const last = playStartLastSent.get(key) ?? 0;
    if (now - last < PLAY_START_DEDUPE_MS) return;
    playStartLastSent.set(key, now);
    pruneDedupeMap(playStartLastSent, PLAY_START_DEDUPE_MS, now);
  }

  queue.push(event);

  if (event.eventType === 'click' || event.eventType === 'play_start') {
    void flushTelemetryEvents();
    return;
  }

  if (flushTimer === null) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushTelemetryEvents();
    }, BATCH_DELAY_MS);
  }
}
