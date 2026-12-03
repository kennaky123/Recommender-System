import type { MoodTag, PlaybackDevice, RecommendedMovie } from '../types';

export const CINEMA_FALLBACK_IMAGE = '/backdrops/interstellar.jpg' as const;

export const MOOD_VI_LABELS: Record<MoodTag, string> = {
  all: 'Tất cả',
  intense: 'Căng thẳng',
  dramatic: 'Chiều sâu',
  'mind-bending': 'Xoắn não',
  epic: 'Hoành tráng',
  fun: 'Vui tươi',
  calm: 'Thư giãn',
};

export const DEVICE_SHORT_LABELS: Record<PlaybackDevice, string> = {
  'CABIN DISPLAY 8K': '8K Cabin',
  'CREW TABLET': 'Tablet',
  'SPACE-X VR HEADSET': 'VR',
};

export function resolveCinemaImage(
  url?: string | null,
  fallbackSrc: string = CINEMA_FALLBACK_IMAGE
): string {
  const trimmed = url?.trim();
  return trimmed ? trimmed : fallbackSrc;
}

export function formatMovieMetaParts(
  movie: Pick<
    RecommendedMovie,
    'year' | 'runtimeMinutes' | 'genres' | 'resolution' | 'communityRating' | 'ratingCount'
  >
): string[] {
  const parts: string[] = [];

  if (Number.isFinite(movie.year) && movie.year > 0) {
    parts.push(String(Math.trunc(movie.year)));
  }

  if (Number.isFinite(movie.runtimeMinutes) && movie.runtimeMinutes > 0) {
    parts.push(`${Math.round(movie.runtimeMinutes)} phút`);
  }

  const genres = movie.genres
    .map((genre) => genre.trim())
    .filter(Boolean)
    .slice(0, 2);
  if (genres.length > 0) {
    parts.push(genres.join(', '));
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

export function formatCompactMeta(
  movie: Pick<RecommendedMovie, 'year' | 'runtimeMinutes' | 'genres'>
): string {
  return [
    Number.isFinite(movie.year) && movie.year > 0 ? String(Math.trunc(movie.year)) : '',
    Number.isFinite(movie.runtimeMinutes) && movie.runtimeMinutes > 0
      ? `${Math.round(movie.runtimeMinutes)}m`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function applyImageFallbackOnce(
  img: Pick<HTMLImageElement, 'src' | 'dataset'>,
  fallbackSrc: string = CINEMA_FALLBACK_IMAGE
): void {
  if (img.dataset.fallbackApplied === '1') {
    return;
  }
  img.dataset.fallbackApplied = '1';
  img.src = fallbackSrc;
}
