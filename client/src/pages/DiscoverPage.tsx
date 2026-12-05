import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRight, Search, Sparkles } from 'lucide-react';
import { critiqueRecommendations } from '@/api';
import { CinemaMovieCard } from '@/components/CinemaMovieCard';
import { CritiqueBar } from '@/components/CritiqueBar';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/context/AuthContext';
import { useVodShell } from '@/context/VodShellContext';
import { useFullCatalogQuery } from '@/hooks/useVodQueries';
import { MOOD_VI_LABELS } from '@/lib/cinemaFormat';
import { hasActiveCritiqueFilters } from '@/lib/critiqueCopy';
import { trackTelemetryEvent } from '@/lib/telemetry';
import {
  CritiqueRequest,
  CritiqueResponse,
  MoodTag,
  RecommendedMovie,
} from '@/types';

const GENRE_TILES = [
  { genre: 'SCI-FI', label: 'Sci-Fi', subtitle: 'Khoa học viễn tưởng & không gian' },
  { genre: 'ACTION', label: 'Action', subtitle: 'Hành động kịch tính' },
  { genre: 'DRAMA', label: 'Drama', subtitle: 'Chính kịch giàu chiều sâu' },
  { genre: 'ADVENTURE', label: 'Adventure', subtitle: 'Phiêu lưu & hành trình' },
  { genre: 'THRILLER', label: 'Thriller', subtitle: 'Giật gân & bí ẩn' },
  { genre: 'ANIMATION', label: 'Animation', subtitle: 'Hoạt hình tuyển chọn' },
  { genre: 'COMEDY', label: 'Comedy', subtitle: 'Hài hước nhẹ nhàng' },
  { genre: 'HORROR', label: 'Horror', subtitle: 'Kinh dị & siêu nhiên' },
] as const;

const DISCOVER_MOODS: Exclude<MoodTag, 'all'>[] = [
  'mind-bending',
  'epic',
  'intense',
  'dramatic',
  'fun',
  'calm',
];

export const DiscoverPage: React.FC = () => {
  const { activeUserId } = useAuth();
  const {
    focusedMovie,
    setFocusedMovie,
    navigateToMovie,
    launchPlayer,
    selectedDevice,
  } = useVodShell();

  const [activeCritique, setActiveCritique] = useState<CritiqueRequest>({});
  const [critiqueResult, setCritiqueResult] = useState<CritiqueResponse | null>(null);
  const [critiqueError, setCritiqueError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const hasActiveCritique = useMemo(
    () => hasActiveCritiqueFilters(activeCritique),
    [activeCritique]
  );

  const critiqueMutation = useMutation({
    mutationFn: (payload: CritiqueRequest) => critiqueRecommendations(payload),
  });

  const handleApplyCritique = useCallback(
    (next: CritiqueRequest) => {
      const seq = ++requestSeqRef.current;
      setActiveCritique(next);
      setCritiqueError(null);

      if (!hasActiveCritiqueFilters(next)) {
        setCritiqueResult(null);
        critiqueMutation.reset();
        return;
      }

      critiqueMutation.mutate(
        {
          ...next,
          userId: activeUserId,
          clientHour: new Date().getHours(),
          device: selectedDevice,
          limit: 12,
        },
        {
          onSuccess: (res) => {
            if (seq === requestSeqRef.current) {
              setCritiqueResult(res);
            }
          },
          onError: (err) => {
            if (seq === requestSeqRef.current) {
              setCritiqueError(
                err instanceof Error
                  ? err.message
                  : 'Không thể lọc gợi ý lúc này'
              );
            }
          },
        }
      );
    },
    [activeUserId, critiqueMutation, selectedDevice]
  );

  const handleResetCritique = useCallback(() => {
    requestSeqRef.current += 1;
    setActiveCritique({});
    setCritiqueResult(null);
    setCritiqueError(null);
    critiqueMutation.reset();
  }, [critiqueMutation]);

  const handleFocusCard = useCallback(
    (movie: RecommendedMovie) => {
      setFocusedMovie(movie);
      if (movie.id > 0) {
        trackTelemetryEvent({
          movieId: movie.id,
          sessionId: movie.sessionId,
          impressionId: movie.impressionId,
          eventType: 'hover_focus',
          contextPayload: { device: selectedDevice },
        });
      }
    },
    [selectedDevice, setFocusedMovie]
  );

  const handleQuickPlayCard = useCallback(
    (movie: RecommendedMovie) => {
      if (movie.id > 0) {
        trackTelemetryEvent({
          movieId: movie.id,
          sessionId: movie.sessionId,
          impressionId: movie.impressionId,
          eventType: 'click',
          contextPayload: { device: selectedDevice, source: 'quick_play' },
        });
      }
      void launchPlayer(movie, 'watch', movie.lastSeason, movie.lastEpisode);
    },
    [launchPlayer, selectedDevice]
  );

  const { data, isPending } = useFullCatalogQuery({
    userId: activeUserId,
    category: 'all',
    genre: 'ALL',
    mood: 'all',
    sort: 'popular',
    page: 1,
    source: 'auto',
  });

  const topItems = (data?.items ?? []).slice(0, 12);
  const critiqueItems = critiqueResult?.items ?? [];

  return (
    <div className="relative z-10 pt-24 px-4 sm:px-[clamp(20px,4vw,56px)] pb-14 space-y-10 min-h-[calc(100dvh-64px)]">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[26px] sm:text-[32px] font-bold tracking-[-0.025em] text-[#F4F1EA]">
            Khám phá
          </h1>
          <p className="text-[14px] text-[#A3A6B1] mt-1">
            Tìm nhanh bộ phim đúng tâm trạng hoặc duyệt theo thể loại yêu thích
          </p>
        </div>

        <Link
          to="/search"
          search={{ q: '', genre: 'ALL', mediaType: 'all' }}
          className="inline-flex items-center gap-2 rounded-full border border-white/[0.12] bg-white/[0.04] px-4 py-2 text-[13px] font-medium text-[#F4F1EA] transition-colors hover:border-white/[0.25] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
        >
          <Search size={14} className="text-[#A3A6B1]" />
          <span>Tìm kiếm nâng cao</span>
        </Link>
      </header>

      <CritiqueBar
        activeCritique={activeCritique}
        relaxedConstraints={critiqueResult?.relaxedConstraints ?? []}
        isLoading={critiqueMutation.isPending}
        onApply={handleApplyCritique}
        onReset={handleResetCritique}
      />

      {hasActiveCritique && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-display text-[18px] sm:text-[20px] font-semibold tracking-[-0.015em] text-[#F4F1EA]">
              Gợi ý dành cho bạn{' '}
              <span className="text-[#A3A6B1] font-medium tabular-nums">
                ({critiqueItems.length})
              </span>
            </h2>
            {critiqueResult && (
              <span className="text-[13px] text-[#A3A6B1] tabular-nums">
                Khớp trực tiếp: {critiqueResult.totalMatchedBeforeRelax} phim
              </span>
            )}
          </div>

          {critiqueMutation.isPending && critiqueItems.length === 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="space-y-2">
                  <Skeleton className="aspect-[2/3] w-full rounded-[8px]" />
                  <Skeleton className="h-3.5 w-3/4 rounded-[6px]" />
                </div>
              ))}
            </div>
          ) : critiqueError && critiqueItems.length === 0 ? (
            <div className="rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-5 flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-[14px] font-semibold text-[#F4F1EA]">
                  Không thể lọc gợi ý lúc này
                </p>
                <p className="text-[13px] text-[#A3A6B1] mt-0.5">
                  {critiqueError}
                </p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => handleApplyCritique(activeCritique)}
              >
                Thử lại
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
              {critiqueItems.map((movie) => (
                <div
                  key={`${movie.mediaType}-${movie.tmdbId}-${movie.id}`}
                  className="space-y-1"
                >
                  <CinemaMovieCard
                    movie={movie}
                    variant="poster"
                    isFocused={focusedMovie?.id === movie.id}
                    onFocus={handleFocusCard}
                    onSelect={navigateToMovie}
                    onQuickPlay={handleQuickPlayCard}
                  />
                  {movie.matchReason?.trim() && (
                    <p className="text-[11px] text-[#A3A6B1] line-clamp-1 px-0.5">
                      {movie.matchReason}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="space-y-4">
        <h2 className="font-display text-[18px] sm:text-[20px] font-semibold tracking-[-0.015em] text-[#F4F1EA]">
          Khám phá theo thể loại
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
          {GENRE_TILES.map((item) => (
            <Link
              key={item.genre}
              to="/films"
              search={{
                page: 1,
                genre: item.genre,
                sort: 'popular',
                mood: 'all',
                source: 'auto',
              }}
              className="group p-4 rounded-[12px] border border-white/[0.08] bg-[#0D0E12] transition-[border-color,background-color] duration-200 hover:border-white/[0.22] hover:bg-[#14151B] flex flex-col justify-between gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-display text-[15px] font-semibold text-[#F4F1EA]">
                  {item.label}
                </span>
                <ArrowRight
                  size={14}
                  className="text-[#6A6D78] group-hover:text-[#F4F1EA] group-hover:translate-x-0.5 transition-transform duration-200 shrink-0"
                />
              </div>
              <span className="text-[12px] text-[#A3A6B1] line-clamp-1">
                {item.subtitle}
              </span>
            </Link>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-display text-[18px] sm:text-[20px] font-semibold tracking-[-0.015em] text-[#F4F1EA] flex items-center gap-2">
          <Sparkles size={15} className="text-[#E5C158] shrink-0" />
          <span>Chọn nhanh theo tâm trạng</span>
        </h2>
        <div className="flex flex-wrap gap-2.5">
          {DISCOVER_MOODS.map((mood) => (
            <Link
              key={mood}
              to="/"
              search={{ mood }}
              className="px-4 py-2 rounded-full border border-white/[0.08] bg-white/[0.04] text-[13px] font-medium text-[#A3A6B1] transition-colors hover:border-white/[0.22] hover:text-[#F4F1EA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
            >
              {MOOD_VI_LABELS[mood]}
            </Link>
          ))}
        </div>
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-[18px] sm:text-[20px] font-semibold tracking-[-0.015em] text-[#F4F1EA]">
            Được yêu thích nhất
          </h2>
          <Link
            to="/films"
            search={{
              page: 1,
              genre: 'ALL',
              sort: 'popular',
              mood: 'all',
              source: 'auto',
            }}
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#A3A6B1] transition-colors hover:text-[#F4F1EA] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA] rounded-full px-2 py-1"
          >
            <span>Xem toàn bộ danh mục</span>
            <ArrowRight size={13} />
          </Link>
        </div>

        {isPending && topItems.length === 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="space-y-2">
                <Skeleton className="aspect-[2/3] w-full rounded-[8px]" />
                <Skeleton className="h-3.5 w-3/4 rounded-[6px]" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
            {topItems.map((movie) => (
              <CinemaMovieCard
                key={`${movie.mediaType}-${movie.tmdbId}-${movie.id}`}
                movie={movie}
                variant="poster"
                isFocused={focusedMovie?.id === movie.id}
                onFocus={handleFocusCard}
                onSelect={navigateToMovie}
                onQuickPlay={handleQuickPlayCard}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
