import type { RecommendationFeed, RecommendedMovie } from '../types';

export type CardVariant = 'poster' | 'backdrop';

export type VodRowKey =
  | 'continue'
  | 'for_you'
  | 'because_watched'
  | 'hidden_gems'
  | 'popular'
  | 'my_list';

export interface VodRowConfig {
  key: VodRowKey;
  title: string;
  subtitle?: string;
  items: RecommendedMovie[];
  cardVariant: CardVariant;
  showProgress?: boolean;
  badgeText?: string;
  allowViewAll?: boolean;
}

const MAX_ROW_ITEMS = 8;

export function buildHomeFeedRows(
  feed: RecommendationFeed | null
): VodRowConfig[] {
  if (!feed) return [];

  const rows: VodRowConfig[] = [];

  if (feed.continueWatching.length > 0) {
    rows.push({
      key: 'continue',
      title: 'Tiếp tục xem',
      items: feed.continueWatching.slice(0, MAX_ROW_ITEMS),
      cardVariant: 'backdrop',
      showProgress: true,
    });
  }

  if (feed.newForYou.length > 0) {
    rows.push({
      key: 'for_you',
      title: 'Dành riêng cho bạn',
      items: feed.newForYou.slice(0, MAX_ROW_ITEMS),
      cardVariant: 'poster',
      allowViewAll: true,
    });
  }

  if (feed.becauseYouWatched && feed.becauseYouWatched.items.length > 0) {
    rows.push({
      key: 'because_watched',
      title: `Vì bạn đã xem ${feed.becauseYouWatched.anchorTitle}`,
      items: feed.becauseYouWatched.items.slice(0, MAX_ROW_ITEMS),
      cardVariant: 'poster',
    });
  }

  if ((feed.hiddenGems?.length ?? 0) > 0) {
    rows.push({
      key: 'hidden_gems',
      title: 'Khám phá mới',
      subtitle: 'Những tác phẩm ít người biết nhưng được đánh giá cao',
      items: (feed.hiddenGems ?? []).slice(0, MAX_ROW_ITEMS),
      cardVariant: 'backdrop',
      badgeText: 'Hidden Gem',
    });
  }

  if (feed.popularSuggestions.length > 0) {
    rows.push({
      key: 'popular',
      title: 'Phổ biến',
      items: feed.popularSuggestions.slice(0, MAX_ROW_ITEMS),
      cardVariant: 'poster',
    });
  }

  if (feed.myList.length > 0) {
    rows.push({
      key: 'my_list',
      title: 'Danh sách của tôi',
      items: feed.myList.slice(0, MAX_ROW_ITEMS),
      cardVariant: 'poster',
    });
  }

  return rows;
}

export function formatSeriesEpisodeBadge(
  movie: Pick<RecommendedMovie, 'mediaType' | 'lastSeason' | 'lastEpisode'>
): string | null {
  if (movie.mediaType !== 'tv') return null;
  if (!Number.isFinite(movie.lastEpisode) || (movie.lastEpisode ?? 0) <= 0) {
    return null;
  }
  const season =
    Number.isFinite(movie.lastSeason) && (movie.lastSeason ?? 0) > 0
      ? Math.trunc(movie.lastSeason!)
      : 1;
  const episode = Math.trunc(movie.lastEpisode!);
  return `Mùa ${season} · Tập ${episode}`;
}

export function clampWatchProgress(percent?: number): number | null {
  if (!Number.isFinite(percent) || (percent ?? 0) <= 0) {
    return null;
  }
  return Math.min(100, Math.max(4, Math.round(percent!)));
}

export function resolvePlaybackTarget(
  movie: Pick<RecommendedMovie, 'lastSeason' | 'lastEpisode'>,
  season?: number,
  episode?: number
): { season: number; episode: number } {
  const resolvedSeason =
    Number.isFinite(season) && (season ?? 0) > 0
      ? Math.trunc(season!)
      : Number.isFinite(movie.lastSeason) && (movie.lastSeason ?? 0) > 0
        ? Math.trunc(movie.lastSeason!)
        : 1;
  const resolvedEpisode =
    Number.isFinite(episode) && (episode ?? 0) > 0
      ? Math.trunc(episode!)
      : Number.isFinite(movie.lastEpisode) && (movie.lastEpisode ?? 0) > 0
        ? Math.trunc(movie.lastEpisode!)
        : 1;
  return { season: resolvedSeason, episode: resolvedEpisode };
}
