import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ensureMovieInDb } from '@/api';
import { CinemaMovieCard } from '@/components/CinemaMovieCard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/context/AuthContext';
import { useVodShell } from '@/context/VodShellContext';
import { useSearchCatalogInfiniteQuery } from '@/hooks/useVodQueries';
import {
  needsDbEnsure,
  normalizeSearchFilters,
  SEARCH_GENRE_OPTIONS,
  SEARCH_MEDIA_TYPE_OPTIONS,
  shouldSyncExternalSearchQuery,
} from '@/lib/secondaryPagesHelpers';
import { cn } from '@/lib/utils';
import type { RecommendedMovie } from '@/types';

export const SearchPage: React.FC = () => {
  const navigate = useNavigate();
  const rawSearch = useSearch({ strict: false }) as {
    q?: string;
    genre?: string;
    mediaType?: string;
  };

  const incomingFilters = useMemo(
    () => normalizeSearchFilters(rawSearch),
    [rawSearch.q, rawSearch.genre, rawSearch.mediaType]
  );

  const [query, setQuery] = useState(incomingFilters.q);
  const [debouncedQuery, setDebouncedQuery] = useState(incomingFilters.q);
  const [genre, setGenre] = useState(incomingFilters.genre);
  const [mediaType, setMediaType] = useState<'all' | 'movie' | 'tv'>(
    incomingFilters.mediaType
  );
  const [actionError, setActionError] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const pendingClearRef = useRef(false);
  const lastCommittedQueryRef = useRef(incomingFilters.q);
  const lastCommittedGenreRef = useRef(incomingFilters.genre);
  const lastCommittedMediaTypeRef = useRef(incomingFilters.mediaType);
  const ensuringKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (pendingClearRef.current && incomingFilters.q === '') {
      pendingClearRef.current = false;
    }

    if (
      shouldSyncExternalSearchQuery(
        incomingFilters.q,
        lastCommittedQueryRef.current,
        pendingClearRef.current
      )
    ) {
      lastCommittedQueryRef.current = incomingFilters.q;
      setQuery(incomingFilters.q);
      setDebouncedQuery(incomingFilters.q);
    }
    if (incomingFilters.genre !== lastCommittedGenreRef.current) {
      lastCommittedGenreRef.current = incomingFilters.genre;
      setGenre(incomingFilters.genre);
    }
    if (incomingFilters.mediaType !== lastCommittedMediaTypeRef.current) {
      lastCommittedMediaTypeRef.current = incomingFilters.mediaType;
      setMediaType(incomingFilters.mediaType);
    }
  }, [incomingFilters]);

  useEffect(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      const changed =
        query !== lastCommittedQueryRef.current ||
        genre !== lastCommittedGenreRef.current ||
        mediaType !== lastCommittedMediaTypeRef.current;

      lastCommittedQueryRef.current = query;
      lastCommittedGenreRef.current = genre;
      lastCommittedMediaTypeRef.current = mediaType;
      setDebouncedQuery(query);

      if (changed) {
        navigate({
          to: '/search',
          replace: true,
          search: { q: query, genre, mediaType },
        });
      }
    }, 180);

    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [query, genre, mediaType, navigate]);

  const { activeUserId } = useAuth();
  const { navigateToMovie, launchPlayer } = useVodShell();

  const {
    data,
    isPending,
    isError,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useSearchCatalogInfiniteQuery({
    userId: activeUserId,
    q: debouncedQuery,
    genre,
    mediaType,
  });

  const results = data?.pages.flatMap((p) => p.movies) ?? [];
  const latestPage = data?.pages[data.pages.length - 1];
  const total = latestPage?.total ?? 0;
  const totalPages = latestPage?.totalPages ?? 1;
  const currentPage = latestPage?.page ?? 1;

  const handleClearQuery = () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingClearRef.current = incomingFilters.q !== '';
    lastCommittedQueryRef.current = '';
    setQuery('');
    setDebouncedQuery('');
    setActionError(null);
    navigate({
      to: '/search',
      replace: true,
      search: { q: '', genre, mediaType },
    });
    inputRef.current?.focus();
  };

  const handleResetFilters = () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingClearRef.current = incomingFilters.q !== '';
    lastCommittedQueryRef.current = '';
    lastCommittedGenreRef.current = 'ALL';
    lastCommittedMediaTypeRef.current = 'all';
    setQuery('');
    setDebouncedQuery('');
    setGenre('ALL');
    setMediaType('all');
    setActionError(null);
    navigate({
      to: '/search',
      replace: true,
      search: { q: '', genre: 'ALL', mediaType: 'all' },
    });
    inputRef.current?.focus();
  };

  const resolveEnsuredMovie = async (
    movie: RecommendedMovie
  ): Promise<RecommendedMovie | null> => {
    const key = `${movie.mediaType}-${movie.tmdbId}-${movie.id}`;
    if (ensuringKeyRef.current === key) {
      return null;
    }

    ensuringKeyRef.current = key;
    setActionError(null);
    try {
      return needsDbEnsure(movie) ? await ensureMovieInDb(movie) : movie;
    } catch {
      setActionError('Không thể mở nội dung này lúc này. Vui lòng thử lại.');
      return null;
    } finally {
      if (ensuringKeyRef.current === key) {
        ensuringKeyRef.current = null;
      }
    }
  };

  const handleOpenMovie = async (movie: RecommendedMovie) => {
    const ensured = await resolveEnsuredMovie(movie);
    if (ensured) {
      await navigateToMovie(ensured);
    }
  };

  const handleQuickPlayMovie = async (movie: RecommendedMovie) => {
    const ensured = await resolveEnsuredMovie(movie);
    if (ensured) {
      await launchPlayer(
        ensured,
        'watch',
        ensured.lastSeason,
        ensured.lastEpisode
      );
    }
  };

  return (
    <div className="pt-24 pb-16 px-[clamp(20px,4vw,56px)] min-h-[100dvh] space-y-8">
      {/* Spotlight Search Header */}
      <header className="max-w-2xl mx-auto text-center space-y-5">
        <div className="space-y-1.5">
          <h1 className="font-display text-[28px] sm:text-[34px] font-bold tracking-[-0.02em] text-[#F4F1EA]">
            Tìm kiếm phim &amp; series
          </h1>
          <p className="text-[13px] text-[#A3A6B1] tabular-nums">
            {isPending
              ? 'Đang tìm kiếm...'
              : isError
                ? 'Không thể tải kết quả tìm kiếm'
                : `${total.toLocaleString()} kết quả phù hợp`}
          </p>
        </div>

        <div className="relative">
          <Search
            size={18}
            strokeWidth={1.8}
            className="absolute left-4 top-1/2 -translate-y-1/2 text-[#A3A6B1] pointer-events-none"
            aria-hidden="true"
          />
          <Input
            ref={inputRef}
            type="text"
            autoFocus
            value={query}
            onChange={(e) => {
              setActionError(null);
              pendingClearRef.current = false;
              setQuery(e.target.value);
            }}
            placeholder="Nhập tên phim, thể loại hoặc từ khóa..."
            className="h-12 pl-11 pr-11 rounded-full bg-[#0D0E12] border-white/[0.12] text-[15px] text-[#F4F1EA] placeholder:text-[#6A6D78] focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
          />
          {query.length > 0 && (
            <button
              type="button"
              onClick={handleClearQuery}
              aria-label="Xóa từ khóa"
              className="absolute right-3 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full flex items-center justify-center text-[#A3A6B1] hover:text-[#F4F1EA] hover:bg-white/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
            >
              <X size={15} strokeWidth={2} />
            </button>
          )}
        </div>

        {/* Media Type & Genre Pills */}
        <div className="flex flex-col items-center gap-3">
          <div className="flex flex-wrap items-center justify-center gap-2">
            {SEARCH_MEDIA_TYPE_OPTIONS.map((opt) => {
              const active = mediaType === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setMediaType(opt.value)}
                  className={cn(
                    'h-8 px-4 rounded-full text-[13px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]',
                    active
                      ? 'bg-[#F4F1EA] text-[#070709]'
                      : 'bg-[#0D0E12] text-[#A3A6B1] border border-white/[0.08] hover:border-white/[0.22] hover:text-[#F4F1EA]'
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-1.5">
            {SEARCH_GENRE_OPTIONS.map((opt) => {
              const active = genre === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setGenre(opt.value)}
                  className={cn(
                    'h-7 px-3 rounded-full text-[12px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]',
                    active
                      ? 'bg-[#F4F1EA] text-[#070709]'
                      : 'bg-[#0D0E12] text-[#A3A6B1] border border-white/[0.08] hover:border-white/[0.22] hover:text-[#F4F1EA]'
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {actionError && (
        <div
          role="alert"
          className="max-w-2xl mx-auto rounded-[10px] border border-[#E5484D]/50 bg-[#E5484D]/10 px-4 py-2.5 text-center text-[13px] text-[#F4F1EA]"
        >
          {actionError}
        </div>
      )}

      {/* Results Grid */}
      {isPending ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="space-y-2">
              <Skeleton className="aspect-[2/3] w-full rounded-[8px] bg-[#14151B]" />
              <Skeleton className="h-4 w-3/4 rounded bg-[#14151B]" />
            </div>
          ))}
        </div>
      ) : isError ? (
        <div className="max-w-md mx-auto rounded-[12px] border border-[#E5484D]/40 bg-[#0D0E12] p-8 text-center space-y-4">
          <div className="space-y-1.5">
            <h2 className="font-display text-[18px] font-semibold text-[#F4F1EA]">
              Không thể tải kết quả tìm kiếm
            </h2>
            <p className="text-[13px] text-[#A3A6B1] leading-relaxed">
              Đã xảy ra sự cố kết nối. Vui lòng thử lại sau giây lát.
            </p>
          </div>
          <Button type="button" variant="default" size="sm" onClick={() => refetch()}>
            Thử lại
          </Button>
        </div>
      ) : results.length === 0 ? (
        <div className="max-w-md mx-auto rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-8 text-center space-y-4">
          <div className="space-y-1.5">
            <h2 className="font-display text-[18px] font-semibold text-[#F4F1EA]">
              Không tìm thấy nội dung phù hợp
            </h2>
            <p className="text-[13px] text-[#A3A6B1] leading-relaxed">
              Thử đổi từ khóa hoặc đặt lại bộ lọc để xem thêm phim và series.
            </p>
          </div>
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={handleResetFilters}
          >
            Xóa bộ lọc
          </Button>
        </div>
      ) : (
        <div className="space-y-8">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
            {results.map((movie) => (
              <CinemaMovieCard
                key={`${movie.mediaType}-${movie.tmdbId}-${movie.id}`}
                movie={movie}
                variant="poster"
                badgeText={movie.source === 'tmdb' ? 'TMDB' : undefined}
                onSelect={handleOpenMovie}
                onQuickPlay={handleQuickPlayMovie}
              />
            ))}
          </div>

          {hasNextPage && (
            <div className="flex justify-center pt-2">
              <Button
                type="button"
                variant="secondary"
                size="lg"
                disabled={isFetchingNextPage}
                onClick={() => fetchNextPage()}
                className="tabular-nums"
              >
                {isFetchingNextPage
                  ? 'Đang tải thêm...'
                  : `Tải thêm kết quả (Trang ${currentPage + 1} / ${totalPages})`}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
