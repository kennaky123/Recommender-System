import type { Episode, RecommendedMovie } from '../types';

export const VIDLINK_ORIGIN = 'https://vidlink.pro' as const;
export const PLAYER_HUD_IDLE_MS = 3000 as const;
export const PLAYER_PROGRESS_SAVED_NOTICE = 'Đã lưu tiến độ xem' as const;

export interface ParsedVidLinkProgress {
  watchedSeconds: number;
  durationSeconds: number;
  season: number;
  episode: number;
}

export interface SimulatedProgressResult {
  nextPercent: number;
  watchedSeconds: number;
  durationSeconds: number;
}

export function sanitizeMatchReason(reason?: string | null): string {
  const trimmed = reason?.trim() ?? '';
  if (!trimmed || /^TMDB\b.*#\d+$/i.test(trimmed)) {
    return '';
  }
  return trimmed;
}

export function mergeDetailMovie(
  cached: RecommendedMovie | undefined,
  fetched: RecommendedMovie | undefined,
  inMyListFromFeed = false
): RecommendedMovie | null {
  if (!cached && !fetched) {
    return null;
  }

  if (!cached || !fetched) {
    const single = (cached ?? fetched)!;
    return {
      ...single,
      matchReason: sanitizeMatchReason(single.matchReason),
      inMyList: Boolean(single.inMyList || inMyListFromFeed),
    };
  }

  const fetchedBackdrop = fetched.backdropUrl?.trim() ?? '';
  const useFetchedBackdrop =
    fetchedBackdrop.length > 0 && !fetchedBackdrop.startsWith('/backdrops/');

  const fetchedEpisodes = fetched.episodes ?? [];
  const cachedEpisodes = cached.episodes ?? [];
  const useFetchedRating = (fetched.ratingCount ?? 0) > 0;
  const useCachedRating = !useFetchedRating && (cached.ratingCount ?? 0) > 0;

  return {
    ...cached,
    ...fetched,
    backdropUrl: useFetchedBackdrop
      ? fetched.backdropUrl
      : cached.backdropUrl || fetched.backdropUrl,
    matchReason:
      sanitizeMatchReason(cached.matchReason) ||
      sanitizeMatchReason(fetched.matchReason),
    inMyList: Boolean(cached.inMyList || inMyListFromFeed || fetched.inMyList),
    userRating: cached.userRating ?? fetched.userRating,
    progressPercent: cached.progressPercent ?? fetched.progressPercent,
    lastSeason: cached.lastSeason ?? fetched.lastSeason,
    lastEpisode: cached.lastEpisode ?? fetched.lastEpisode,
    sessionId: cached.sessionId ?? fetched.sessionId,
    impressionId: cached.impressionId ?? fetched.impressionId,
    communityRating: useFetchedRating
      ? fetched.communityRating
      : useCachedRating
        ? cached.communityRating
        : fetched.communityRating,
    ratingCount: useFetchedRating
      ? fetched.ratingCount
      : useCachedRating
        ? cached.ratingCount
        : fetched.ratingCount,
    episodes:
      fetchedEpisodes.length >= cachedEpisodes.length
        ? fetchedEpisodes
        : cachedEpisodes,
  };
}

export function formatDetailMetaParts(
  movie: Pick<
    RecommendedMovie,
    | 'year'
    | 'runtimeMinutes'
    | 'ageRating'
    | 'resolution'
    | 'communityRating'
    | 'ratingCount'
    | 'mediaType'
    | 'seasonsCount'
  >
): string[] {
  const parts: string[] = [];

  if (Number.isFinite(movie.year) && movie.year > 0) {
    parts.push(String(Math.trunc(movie.year)));
  }

  if (movie.mediaType === 'tv') {
    if (Number.isFinite(movie.seasonsCount) && (movie.seasonsCount ?? 0) > 0) {
      parts.push(`${Math.trunc(movie.seasonsCount!)} mùa`);
    }
    if (Number.isFinite(movie.runtimeMinutes) && movie.runtimeMinutes > 0) {
      parts.push(`${Math.round(movie.runtimeMinutes)} phút/tập`);
    }
  } else if (Number.isFinite(movie.runtimeMinutes) && movie.runtimeMinutes > 0) {
    parts.push(`${Math.round(movie.runtimeMinutes)} phút`);
  }

  const ageRating = movie.ageRating?.trim();
  if (ageRating) {
    parts.push(ageRating);
  }

  const resolution = movie.resolution?.trim();
  if (resolution) {
    parts.push(resolution);
  }

  if (
    Number.isFinite(movie.ratingCount) &&
    movie.ratingCount > 0 &&
    Number.isFinite(movie.communityRating) &&
    movie.communityRating > 0
  ) {
    parts.push(`★ ${movie.communityRating.toFixed(1)}`);
  }

  return parts;
}

export function resolveActiveSeason(
  requestedSeason: number | undefined,
  seasonsCount?: number,
  episodes?: ReadonlyArray<Pick<Episode, 'season'>>
): number {
  const episodeSeasons = (episodes ?? [])
    .map((ep) => (Number.isFinite(ep.season) ? Math.trunc(ep.season) : 0))
    .filter((s) => s > 0);
  const maxEpisodeSeason =
    episodeSeasons.length > 0 ? Math.max(...episodeSeasons) : 1;
  const declaredSeasons =
    Number.isFinite(seasonsCount) && (seasonsCount ?? 0) > 0
      ? Math.trunc(seasonsCount!)
      : 1;
  const maxSeason = Math.max(1, declaredSeasons, maxEpisodeSeason);

  if (!Number.isFinite(requestedSeason)) {
    return 1;
  }
  const normalized = Math.trunc(requestedSeason!);
  return Math.min(maxSeason, Math.max(1, normalized));
}

export function resolveInitialSeriesEpisode(
  episodes: ReadonlyArray<Episode> | undefined,
  activeSeason: number,
  lastSeason?: number,
  lastEpisode?: number
): Episode | null {
  const seasonEpisodes = (episodes ?? []).filter(
    (ep) => ep.season === activeSeason
  );
  if (seasonEpisodes.length === 0) {
    return null;
  }

  const targetLastSeason =
    Number.isFinite(lastSeason) && (lastSeason ?? 0) > 0
      ? Math.trunc(lastSeason!)
      : 1;
  if (
    activeSeason === targetLastSeason &&
    Number.isFinite(lastEpisode) &&
    (lastEpisode ?? 0) > 0
  ) {
    const matched = seasonEpisodes.find(
      (ep) => ep.episode === Math.trunc(lastEpisode!)
    );
    if (matched) {
      return matched;
    }
  }

  return seasonEpisodes[0];
}

export function buildVidLinkEmbedUrl(
  movie: Pick<RecommendedMovie, 'mediaType' | 'tmdbId'>,
  season = 1,
  episode = 1
): string {
  const params =
    'primaryColor=F4F1EA&secondaryColor=070709&iconColor=F4F1EA&autoplay=true';
  if (movie.mediaType === 'tv') {
    const safeSeason =
      Number.isFinite(season) && season >= 1 ? Math.trunc(season) : 1;
    const safeEpisode =
      Number.isFinite(episode) && episode >= 1 ? Math.trunc(episode) : 1;
    return `${VIDLINK_ORIGIN}/tv/${movie.tmdbId}/${safeSeason}/${safeEpisode}?${params}`;
  }
  return `${VIDLINK_ORIGIN}/movie/${movie.tmdbId}?${params}`;
}

export function buildTrailerEmbedUrl(
  movie: Pick<RecommendedMovie, 'mediaType' | 'tmdbId' | 'trailerYoutubeId'>,
  season = 1,
  episode = 1
): string {
  const youtubeId = movie.trailerYoutubeId?.trim();
  if (youtubeId) {
    return `https://www.youtube.com/embed/${youtubeId}?autoplay=1&rel=0`;
  }
  return buildVidLinkEmbedUrl(movie, season, episode);
}

export function parseVidLinkProgressMessage(
  origin: string,
  data: unknown,
  fallbackDurationSec: number,
  fallbackSeason: number,
  fallbackEpisode: number
): ParsedVidLinkProgress | null {
  if (origin !== VIDLINK_ORIGIN) {
    return null;
  }
  if (!data || typeof data !== 'object') {
    return null;
  }

  const payload = data as {
    type?: unknown;
    data?: {
      progress?: { watched?: unknown; duration?: unknown };
      last_season_watched?: unknown;
      last_episode_watched?: unknown;
    };
  };

  if (payload.type !== 'MEDIA_DATA') {
    return null;
  }

  const progress = payload.data?.progress;
  if (!progress || typeof progress !== 'object') {
    return null;
  }

  if (
    progress.watched === undefined ||
    progress.watched === null ||
    typeof progress.watched === 'boolean' ||
    (typeof progress.watched === 'string' && progress.watched.trim() === '')
  ) {
    return null;
  }

  const rawWatched = Number(progress.watched);
  if (!Number.isFinite(rawWatched) || rawWatched < 0) {
    return null;
  }
  const watchedSeconds = rawWatched;

  const rawDuration = Number(progress.duration);
  const fallbackDuration =
    Number.isFinite(fallbackDurationSec) && fallbackDurationSec > 0
      ? fallbackDurationSec
      : 0;
  const durationSeconds =
    Number.isFinite(rawDuration) && rawDuration > 0
      ? rawDuration
      : fallbackDuration;

  if (durationSeconds <= 0) {
    return null;
  }

  const rawSeason = Number(payload.data?.last_season_watched);
  const season =
    Number.isFinite(rawSeason) && rawSeason >= 1
      ? Math.trunc(rawSeason)
      : Number.isFinite(fallbackSeason) && fallbackSeason >= 1
        ? Math.trunc(fallbackSeason)
        : 1;

  const rawEpisode = Number(payload.data?.last_episode_watched);
  const episode =
    Number.isFinite(rawEpisode) && rawEpisode >= 1
      ? Math.trunc(rawEpisode)
      : Number.isFinite(fallbackEpisode) && fallbackEpisode >= 1
        ? Math.trunc(fallbackEpisode)
        : 1;

  return {
    watchedSeconds,
    durationSeconds,
    season,
    episode,
  };
}

export function computeSimulatedProgress(
  currentPercent: number | undefined,
  runtimeMinutes: number
): SimulatedProgressResult {
  const basePct =
    Number.isFinite(currentPercent) && (currentPercent ?? 0) >= 0
      ? Math.round(currentPercent!)
      : 15;
  const nextPercent = Math.min(95, basePct + 25);
  const safeMinutes =
    Number.isFinite(runtimeMinutes) && runtimeMinutes > 0
      ? runtimeMinutes
      : 90;
  const durationSeconds = Math.max(1200, Math.round(safeMinutes * 60));
  const watchedSeconds = Math.round((nextPercent / 100) * durationSeconds);

  return {
    nextPercent,
    watchedSeconds,
    durationSeconds,
  };
}
