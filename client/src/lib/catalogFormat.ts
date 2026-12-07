import type { CatalogSort } from '../types';

export interface CatalogGenreOption {
  value: string;
  label: string;
}

export const CATALOG_GENRES: readonly CatalogGenreOption[] = [
  { value: 'ALL', label: 'Tất cả' },
  { value: 'SCI-FI', label: 'Sci-Fi' },
  { value: 'ACTION', label: 'Action' },
  { value: 'DRAMA', label: 'Drama' },
  { value: 'ADVENTURE', label: 'Adventure' },
  { value: 'COMEDY', label: 'Comedy' },
  { value: 'THRILLER', label: 'Thriller' },
  { value: 'ANIMATION', label: 'Animation' },
  { value: 'HORROR', label: 'Horror' },
  { value: 'ROMANCE', label: 'Romance' },
  { value: 'CRIME', label: 'Crime' },
] as const;

export const CATALOG_CATEGORY_TITLES: Record<'all' | 'films' | 'shows', string> = {
  films: 'Phim lẻ',
  shows: 'Phim bộ',
  all: 'Danh mục phim',
};

export const CATALOG_SORT_LABELS: Record<CatalogSort, string> = {
  popular: 'Phổ biến',
  newest: 'Mới nhất',
  title: 'A–Z',
};

export const CATALOG_SOURCE_LABELS: Record<'auto' | 'tmdb', string> = {
  auto: 'Kho tuyển chọn',
  tmdb: 'TMDB',
};

export function normalizeCatalogGenre(raw?: string | null): string {
  const normalized = raw?.trim().toUpperCase() ?? '';
  if (!normalized) return 'ALL';
  const match = CATALOG_GENRES.find((item) => item.value === normalized);
  return match ? match.value : 'ALL';
}

export function getCatalogGenreLabel(raw?: string | null): string {
  const value = normalizeCatalogGenre(raw);
  return CATALOG_GENRES.find((item) => item.value === value)?.label ?? 'Tất cả';
}

export function sanitizeRequestedCatalogPage(rawPage?: number | null): number {
  return typeof rawPage === 'number' && Number.isFinite(rawPage) && rawPage >= 1
    ? Math.trunc(rawPage)
    : 1;
}

export function isOutOfRangeCatalogPage(
  requestedPage: number,
  totalPages: number,
  total: number
): boolean {
  const safeTotalPages =
    Number.isFinite(totalPages) && totalPages >= 1 ? Math.trunc(totalPages) : 1;
  return total > 0 && requestedPage > safeTotalPages;
}

export function clampCatalogPage(page: number, totalPages: number): number {
  const safeTotal =
    Number.isFinite(totalPages) && totalPages >= 1 ? Math.trunc(totalPages) : 1;
  const safePage = Number.isFinite(page) && page >= 1 ? Math.trunc(page) : 1;
  return Math.min(safeTotal, Math.max(1, safePage));
}

export function formatPaginationSummary(page: number, totalPages: number): string {
  const safeTotal =
    Number.isFinite(totalPages) && totalPages >= 1 ? Math.trunc(totalPages) : 1;
  const safePage = clampCatalogPage(page, safeTotal);
  return `Trang ${safePage} / ${safeTotal}`;
}
