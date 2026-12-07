import React, { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { CinemaMovieCard } from '@/components/CinemaMovieCard';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/context/AuthContext';
import { useFullCatalogQuery } from '@/hooks/useVodQueries';
import {
  CATALOG_CATEGORY_TITLES,
  CATALOG_GENRES,
  CATALOG_SORT_LABELS,
  CATALOG_SOURCE_LABELS,
  clampCatalogPage,
  formatPaginationSummary,
  isOutOfRangeCatalogPage,
  normalizeCatalogGenre,
  sanitizeRequestedCatalogPage,
} from '@/lib/catalogFormat';
import { MOOD_VI_LABELS } from '@/lib/cinemaFormat';
import { CatalogSort, MoodTag, RecommendedMovie } from '@/types';

export interface CatalogFilterState {
  genre: string;
  sort: CatalogSort;
  page: number;
  source: 'auto' | 'tmdb';
}

export interface FullCatalogGridProps {
  category: 'all' | 'films' | 'shows';
  activeMood: MoodTag;
  focusedId: number | null;
  tmdbEnabled: boolean;
  genre?: string;
  sort?: CatalogSort;
  page?: number;
  source?: 'auto' | 'tmdb';
  onChangeFilters?: (next: CatalogFilterState) => void;
  onChangeMood?: (mood: MoodTag) => void;
  onResetAllFilters?: () => void;
  onFocusItem: (movie: RecommendedMovie) => void;
  onSelectItem: (movie: RecommendedMovie) => void;
  onQuickPlay?: (movie: RecommendedMovie) => void;
}

const CATALOG_MOODS: MoodTag[] = [
  'all',
  'intense',
  'dramatic',
  'mind-bending',
  'epic',
  'fun',
  'calm',
];

const CATALOG_SORTS: CatalogSort[] = ['popular', 'newest', 'title'];

export const FullCatalogGrid: React.FC<FullCatalogGridProps> = ({
  category,
  activeMood,
  focusedId,
  tmdbEnabled,
  genre: controlledGenre,
  sort: controlledSort,
  page: controlledPage,
  source: controlledSource,
  onChangeFilters,
  onChangeMood,
  onResetAllFilters,
  onFocusItem,
  onSelectItem,
  onQuickPlay,
}) => {
  const [localGenre, setLocalGenre] = useState('ALL');
  const [localSort, setLocalSort] = useState<CatalogSort>('popular');
  const [localSource, setLocalSource] = useState<'auto' | 'tmdb'>('auto');
  const [localPage, setLocalPage] = useState(1);

  const genre = normalizeCatalogGenre(controlledGenre ?? localGenre);
  const sort = controlledSort ?? localSort;
  const source = controlledSource ?? localSource;
  const safeRequestedPage = sanitizeRequestedCatalogPage(
    controlledPage ?? localPage
  );

  const { activeUserId } = useAuth();
  const {
    data,
    isPending,
    isFetching,
    isPlaceholderData,
    isError,
    error,
    refetch,
  } = useFullCatalogQuery({
    userId: activeUserId,
    category,
    genre,
    mood: activeMood,
    sort,
    page: safeRequestedPage,
    source,
  });

  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, data?.totalPages ?? 1);
  const page = clampCatalogPage(safeRequestedPage, totalPages);
  const isPageOutOfRange = isOutOfRangeCatalogPage(
    safeRequestedPage,
    totalPages,
    total
  );

  const updateFilters = useCallback(
    (patch: Partial<CatalogFilterState>) => {
      const next: CatalogFilterState = {
        genre: normalizeCatalogGenre(patch.genre ?? genre),
        sort: patch.sort ?? sort,
        source: patch.source ?? source,
        page: patch.page ?? page,
      };
      if (onChangeFilters) {
        onChangeFilters(next);
      } else {
        setLocalGenre(next.genre);
        setLocalSort(next.sort);
        setLocalSource(next.source);
        setLocalPage(next.page);
      }
    },
    [genre, onChangeFilters, page, sort, source]
  );

  useEffect(() => {
    if (data && !isPlaceholderData && !isFetching && isPageOutOfRange) {
      updateFilters({ page: totalPages });
    }
  }, [data, isFetching, isPageOutOfRange, isPlaceholderData, totalPages, updateFilters]);

  const goToPage = (nextPage: number) => {
    updateFilters({ page: clampCatalogPage(nextPage, totalPages) });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleResetFilters = () => {
    if (onResetAllFilters) {
      onResetAllFilters();
      return;
    }
    updateFilters({ genre: 'ALL', sort: 'popular', source: 'auto', page: 1 });
    onChangeMood?.('all');
  };

  return (
    <section className="relative z-10 pt-24 px-4 sm:px-[clamp(20px,4vw,56px)] pb-14 space-y-6">
      <header>
        <h1 className="font-display text-[26px] sm:text-[32px] font-bold tracking-[-0.025em] text-[#F4F1EA]">
          {CATALOG_CATEGORY_TITLES[category]}
        </h1>
        <p className="text-[13px] text-[#A3A6B1] mt-1 tabular-nums">
          {total.toLocaleString('vi-VN')} phim
          {isFetching && !isPending ? ' · Đang cập nhật...' : ''}
        </p>
      </header>

      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 border-b border-white/[0.08] pb-4">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 min-w-0">
          {CATALOG_GENRES.map((g) => {
            const active = genre === g.value;
            return (
              <button
                key={g.value}
                type="button"
                aria-pressed={active}
                onClick={() => updateFilters({ genre: g.value, page: 1 })}
                className={`rounded-full px-3.5 py-1.5 text-[13px] font-medium border shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA] ${
                  active
                    ? 'bg-[#F4F1EA] text-[#070709] border-[#F4F1EA]'
                    : 'bg-white/[0.04] text-[#A3A6B1] border-white/[0.08] hover:border-white/[0.22] hover:text-[#F4F1EA]'
                }`}
              >
                {g.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
          <select
            value={activeMood}
            onChange={(e) => onChangeMood?.(e.target.value as MoodTag)}
            aria-label="Lọc theo tâm trạng"
            className="bg-[#0D0E12] border border-white/[0.08] rounded-full px-3.5 h-9 text-[13px] text-[#F4F1EA] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA] cursor-pointer"
          >
            {CATALOG_MOODS.map((m) => (
              <option key={m} value={m} className="bg-[#0D0E12] text-[#F4F1EA]">
                Tâm trạng: {MOOD_VI_LABELS[m]}
              </option>
            ))}
          </select>

          <select
            value={sort}
            onChange={(e) =>
              updateFilters({ sort: e.target.value as CatalogSort, page: 1 })
            }
            aria-label="Sắp xếp danh mục"
            className="bg-[#0D0E12] border border-white/[0.08] rounded-full px-3.5 h-9 text-[13px] text-[#F4F1EA] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA] cursor-pointer"
          >
            {CATALOG_SORTS.map((s) => (
              <option key={s} value={s} className="bg-[#0D0E12] text-[#F4F1EA]">
                {CATALOG_SORT_LABELS[s]}
              </option>
            ))}
          </select>

          {tmdbEnabled && (
            <div className="inline-flex items-center p-0.5 rounded-full border border-white/[0.08] bg-[#0D0E12]">
              {(['auto', 'tmdb'] as const).map((srcKey) => {
                const active = source === srcKey;
                return (
                  <button
                    key={srcKey}
                    type="button"
                    aria-pressed={active}
                    onClick={() => updateFilters({ source: srcKey, page: 1 })}
                    className={`px-3 py-1 rounded-full text-[12px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA] ${
                      active
                        ? 'bg-[#F4F1EA] text-[#070709]'
                        : 'text-[#A3A6B1] hover:text-[#F4F1EA]'
                    }`}
                  >
                    {CATALOG_SOURCE_LABELS[srcKey]}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {isPending && !data ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
          {Array.from({ length: 12 }).map((_, idx) => (
            <div key={idx} className="space-y-2">
              <Skeleton className="aspect-[2/3] w-full rounded-[8px]" />
              <Skeleton className="h-3.5 w-3/4 rounded-[6px]" />
              <Skeleton className="h-3 w-1/2 rounded-[6px]" />
            </div>
          ))}
        </div>
      ) : isError && !data ? (
        <div className="rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-6 max-w-lg space-y-3">
          <div>
            <p className="font-display text-[16px] font-semibold text-[#F4F1EA]">
              Không thể tải danh mục lúc này
            </p>
            <p className="text-[13px] text-[#A3A6B1] mt-1">
              {error instanceof Error
                ? error.message
                : 'Đã có sự cố kết nối khi tải danh sách phim.'}
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void refetch()}
          >
            Thử lại
          </Button>
        </div>
      ) : items.length === 0 && total > 0 ? (
        <div className="rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-6 max-w-lg space-y-3">
          <div>
            <p className="font-display text-[16px] font-semibold text-[#F4F1EA]">
              Đang chuyển về trang cuối...
            </p>
            <p className="text-[13px] text-[#A3A6B1] mt-1">
              Số trang yêu cầu vượt quá tổng số trang hiện có.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => goToPage(totalPages)}
          >
            Đến trang cuối
          </Button>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-6 max-w-lg space-y-3">
          <div>
            <p className="font-display text-[16px] font-semibold text-[#F4F1EA]">
              Không tìm thấy phim phù hợp
            </p>
            <p className="text-[13px] text-[#A3A6B1] mt-1">
              Thử bỏ bớt bộ lọc thể loại hoặc chọn lại tâm trạng khác.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleResetFilters}
          >
            Đặt lại bộ lọc
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
          {items.map((movie) => (
            <CinemaMovieCard
              key={`${movie.mediaType}-${movie.tmdbId}-${movie.id}`}
              movie={movie}
              variant="poster"
              isFocused={focusedId === movie.id}
              onFocus={onFocusItem}
              onSelect={onSelectItem}
              onQuickPlay={onQuickPlay}
            />
          ))}
        </div>
      )}

      {totalPages > 1 && (
        <div className="mt-10 pt-6 border-t border-white/[0.08] flex items-center justify-between gap-4">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={page <= 1}
            onClick={() => goToPage(page - 1)}
          >
            <ChevronLeft size={15} />
            <span>Trước</span>
          </Button>

          <div className="text-[13px] font-medium text-[#A3A6B1] tabular-nums">
            {formatPaginationSummary(page, totalPages)}
          </div>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => goToPage(page + 1)}
          >
            <span>Sau</span>
            <ChevronRight size={15} />
          </Button>
        </div>
      )}
    </section>
  );
};
