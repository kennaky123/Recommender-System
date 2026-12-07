import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from '@tanstack/react-router';
import { ArrowLeft, Check, List, Play, Plus, Sparkles, Star } from 'lucide-react';
import { ContentRow } from '@/components/ContentRow';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/context/AuthContext';
import { useVodShell } from '@/context/VodShellContext';
import { useMovieDetailQuery, useSimilarMoviesQuery } from '@/hooks/useVodQueries';
import {
  applyImageFallbackOnce,
  DEVICE_SHORT_LABELS,
  MOOD_VI_LABELS,
  resolveCinemaImage,
} from '@/lib/cinemaFormat';
import { formatDetailMetaParts, mergeDetailMovie } from '@/lib/detailPlayerFormat';
import { trackTelemetryEvent } from '@/lib/telemetry';
import type { RecommendedMovie } from '@/types';

export const MovieDetailPage: React.FC = () => {
  const router = useRouter();
  const { movieId } = useParams({ strict: false }) as { movieId: string };
  const { activeUserId, isAuthenticated } = useAuth();
  const {
    feed,
    focusedMovie,
    setFocusedMovie,
    selectedDevice,
    handleToggleMyList,
    handleRate,
    launchPlayer,
    navigateToMovie,
    navigateToSeries,
    navigateToCategory,
  } = useVodShell();

  const numericId = Number(movieId);
  const isValidId = Number.isFinite(numericId) && numericId > 0;
  const [hoverRating, setHoverRating] = useState<number | null>(null);

  useEffect(() => {
    setHoverRating(null);
  }, [numericId]);

  const cachedFromFeed = useMemo(() => {
    if (!isValidId) return undefined;
    if (focusedMovie?.id === numericId) return focusedMovie;
    const pool = [
      feed?.heroFeatured,
      ...(feed?.continueWatching ?? []),
      ...(feed?.newForYou ?? []),
      ...(feed?.becauseYouWatched?.items ?? []),
      ...(feed?.hiddenGems ?? []),
      ...(feed?.popularSuggestions ?? []),
      ...(feed?.myList ?? []),
    ];
    return pool.find((m) => m?.id === numericId);
  }, [feed, focusedMovie, isValidId, numericId]);

  const inMyListFromFeed = useMemo(
    () => (isValidId ? (feed?.myList.some((m) => m.id === numericId) ?? false) : false),
    [feed?.myList, isValidId, numericId]
  );

  const { data: fetchedMovie, isLoading } = useMovieDetailQuery(numericId, true);
  const { data: similarMovies = [] } = useSimilarMoviesQuery(
    numericId,
    activeUserId
  );

  const movie: RecommendedMovie | null = useMemo(
    () => mergeDetailMovie(cachedFromFeed, fetchedMovie, inMyListFromFeed),
    [cachedFromFeed, fetchedMovie, inMyListFromFeed]
  );

  useEffect(() => {
    if (movie && focusedMovie?.id !== movie.id) {
      setFocusedMovie(movie);
    }
  }, [movie, focusedMovie?.id, setFocusedMovie]);

  const handleBack = useCallback(() => {
    if (window.history.length > 1) {
      router.history.back();
    } else {
      navigateToCategory('home');
    }
  }, [navigateToCategory, router.history]);

  const handleFocusSimilar = useCallback(
    (item: RecommendedMovie) => {
      setFocusedMovie(item);
      if (item.id > 0) {
        trackTelemetryEvent({
          movieId: item.id,
          sessionId: item.sessionId,
          impressionId: item.impressionId,
          eventType: 'hover_focus',
          contextPayload: { device: selectedDevice, source: 'detail_similar' },
        });
      }
    },
    [selectedDevice, setFocusedMovie]
  );

  const handleQuickPlaySimilar = useCallback(
    (item: RecommendedMovie) => {
      if (item.id > 0) {
        trackTelemetryEvent({
          movieId: item.id,
          sessionId: item.sessionId,
          impressionId: item.impressionId,
          eventType: 'click',
          contextPayload: {
            device: selectedDevice,
            source: 'detail_similar_quick_play',
          },
        });
      }
      void launchPlayer(item, 'watch', item.lastSeason, item.lastEpisode);
    },
    [launchPlayer, selectedDevice]
  );

  if (isValidId && isLoading && !movie) {
    return (
      <div className="pt-24 px-4 sm:px-[clamp(20px,4vw,56px)] pb-14 space-y-8">
        <Skeleton className="h-[52vh] w-full rounded-[12px]" />
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <Skeleton key={idx} className="aspect-[2/3] w-full rounded-[8px]" />
          ))}
        </div>
      </div>
    );
  }

  if (!movie) {
    return (
      <div className="pt-28 px-4 sm:px-[clamp(20px,4vw,56px)] pb-14">
        <div className="max-w-lg rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-7 space-y-3">
          <h1 className="font-display text-[20px] font-semibold text-[#F4F1EA]">
            Không tìm thấy bộ phim này
          </h1>
          <p className="text-[14px] leading-relaxed text-[#A3A6B1]">
            Tác phẩm bạn tìm không tồn tại hoặc đã bị gỡ khỏi danh mục.
          </p>
          <div className="pt-2">
            <Button
              type="button"
              variant="default"
              size="default"
              onClick={() => navigateToCategory('home')}
            >
              <ArrowLeft size={15} strokeWidth={2} />
              <span>Về trang chủ</span>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const metaParts = formatDetailMetaParts(movie);
  const displayedStars = hoverRating ?? movie.userRating ?? 0;

  return (
    <div className="pb-12">
      {/* 62vh Cinema Backdrop Header */}
      <section className="relative w-full min-h-[62vh] flex flex-col justify-between pt-20 sm:pt-24 pb-10 px-4 sm:px-[clamp(20px,4vw,56px)] overflow-hidden bg-[#070709]">
        <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[#070709]">
          <img
            src={resolveCinemaImage(movie.backdropUrl)}
            alt={movie.title}
            onError={(e) => applyImageFallbackOnce(e.currentTarget)}
            className="absolute inset-0 h-full w-full object-cover object-[50%_20%]"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(180deg, rgba(7,7,9,0.28) 0%, rgba(7,7,9,0.12) 38%, rgba(7,7,9,0.82) 76%, #070709 100%)',
            }}
          />
          <div
            aria-hidden="true"
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(90deg, rgba(7,7,9,0.92) 0%, rgba(7,7,9,0.58) 44%, rgba(7,7,9,0.12) 82%)',
            }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-[0.025]"
          >
            <svg className="h-full w-full">
              <filter id="cinema-detail-grain">
                <feTurbulence
                  type="fractalNoise"
                  baseFrequency="0.8"
                  numOctaves="3"
                  stitchTiles="stitch"
                />
              </filter>
              <rect
                width="100%"
                height="100%"
                filter="url(#cinema-detail-grain)"
              />
            </svg>
          </div>
        </div>

        <div className="relative z-10">
          <Button
            type="button"
            variant="frosted"
            size="sm"
            onClick={handleBack}
            className="w-fit"
          >
            <ArrowLeft size={14} strokeWidth={2} />
            <span>Quay lại</span>
          </Button>
        </div>

        <div className="relative z-10 flex flex-col md:flex-row md:items-end gap-6 lg:gap-8 mt-10 max-w-6xl">
          <div className="hidden md:block w-[200px] lg:w-[230px] shrink-0">
            <div className="aspect-[2/3] rounded-[8px] border border-white/[0.12] overflow-hidden bg-[#14151B] shadow-[0_24px_48px_-12px_rgba(0,0,0,0.85)]">
              <img
                src={resolveCinemaImage(movie.backdropUrl)}
                alt={movie.title}
                onError={(e) => applyImageFallbackOnce(e.currentTarget)}
                className="w-full h-full object-cover object-[50%_20%]"
              />
            </div>
          </div>

          <div className="flex-1 min-w-0 space-y-3.5">
            {movie.matchReason && (
              <div className="inline-flex items-center gap-1.5 w-fit max-w-full rounded-full bg-white/[0.06] border border-white/10 px-3 py-1 text-[12px] text-[#E6E3DA] backdrop-blur-sm">
                <Sparkles size={13} className="text-[#E5C158] shrink-0" />
                <span className="truncate">{movie.matchReason}</span>
              </div>
            )}

            <h1 className="font-display text-[clamp(1.85rem,3.8vw,3.25rem)] font-extrabold leading-[1.06] tracking-[-0.03em] text-[#F4F1EA] break-words">
              {movie.title}
            </h1>

            {metaParts.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium text-[#A3A6B1] tabular-nums">
                {metaParts.map((part, idx) => (
                  <React.Fragment key={`${part}-${idx}`}>
                    {idx > 0 && (
                      <span aria-hidden="true" className="text-[#6A6D78]">
                        ·
                      </span>
                    )}
                    {part === '8K' || part === '4K' || part === 'HDR' ? (
                      <span className="inline-flex items-center rounded-[4px] border border-[#E5C158]/40 bg-[#E5C158]/10 px-1.5 py-0.5 text-[11px] font-semibold text-[#E5C158]">
                        {part}
                      </span>
                    ) : part.startsWith('★') ? (
                      <span className="font-semibold text-[#E5C158]">{part}</span>
                    ) : (
                      <span>{part}</span>
                    )}
                  </React.Fragment>
                ))}
              </div>
            )}

            {(movie.genres.length > 0 || movie.moods.length > 0) && (
              <div className="flex flex-wrap items-center gap-2">
                {movie.genres.slice(0, 4).map((genre) => (
                  <span
                    key={genre}
                    className="rounded-full bg-white/[0.05] border border-white/[0.08] px-3 py-1 text-[12px] text-[#A3A6B1]"
                  >
                    {genre}
                  </span>
                ))}
                {movie.moods.slice(0, 3).map((mood) => (
                  <span
                    key={mood}
                    className="rounded-full bg-white/[0.05] border border-white/[0.08] px-3 py-1 text-[12px] text-[#A3A6B1]"
                  >
                    {MOOD_VI_LABELS[mood] ?? mood}
                  </span>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1.5">
              <Button
                type="button"
                variant="default"
                size="lg"
                onClick={() =>
                  void launchPlayer(
                    movie,
                    'watch',
                    movie.lastSeason,
                    movie.lastEpisode
                  )
                }
              >
                <Play size={16} fill="currentColor" />
                <span>Xem trên {DEVICE_SHORT_LABELS[selectedDevice]}</span>
              </Button>

              <Button
                type="button"
                variant="frosted"
                size="lg"
                onClick={() => void launchPlayer(movie, 'trailer', 1, 1)}
              >
                Trailer
              </Button>

              <Button
                type="button"
                variant={movie.inMyList ? 'outline' : 'frosted'}
                size="lg"
                onClick={() => void handleToggleMyList(movie.id)}
              >
                {movie.inMyList ? (
                  <Check size={16} strokeWidth={2.2} />
                ) : (
                  <Plus size={16} strokeWidth={2} />
                )}
                <span>{movie.inMyList ? 'Đã lưu' : 'Danh sách'}</span>
              </Button>

              {movie.mediaType === 'tv' && (
                <Button
                  type="button"
                  variant="ghost"
                  size="lg"
                  onClick={() => navigateToSeries(movie)}
                >
                  <List size={16} strokeWidth={2} />
                  <span>Tập phim</span>
                </Button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 65% / 35% Synopsis & Personal Rating Card */}
      <section className="relative z-10 px-4 sm:px-[clamp(20px,4vw,56px)] pt-8 pb-6">
        <div className="grid grid-cols-1 lg:grid-cols-[1.85fr_1fr] gap-8 max-w-6xl">
          <div className="space-y-5">
            <h2 className="font-display text-[18px] sm:text-[20px] font-semibold tracking-[-0.015em] text-[#F4F1EA]">
              Nội dung phim
            </h2>
            <p className="text-[15px] sm:text-[16px] leading-relaxed text-[#A3A6B1] max-w-[65ch]">
              {movie.synopsis || 'Chưa có tóm tắt cho tác phẩm này.'}
            </p>

            {movie.tags.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-2">
                {movie.tags.slice(0, 10).map((tag) => (
                  <span
                    key={tag}
                    className="rounded-full bg-white/[0.04] border border-white/[0.08] px-3 py-1 text-[12px] text-[#A3A6B1]"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            )}
          </div>

          <aside className="rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-5 sm:p-6 space-y-5 h-fit">
            <div className="space-y-1.5">
              <h2 className="font-display text-[17px] font-semibold tracking-[-0.01em] text-[#F4F1EA]">
                Đánh giá của bạn
              </h2>
              <p className="text-[13px] text-[#A3A6B1]">
                {movie.userRating
                  ? `Bạn đã chấm ${movie.userRating}★`
                  : isAuthenticated
                    ? 'Chấm điểm để gợi ý phù hợp hơn với gu của bạn'
                    : 'Đăng nhập để lưu đánh giá cá nhân'}
              </p>
            </div>

            <div
              role="group"
              aria-label="Đánh giá từ 1 đến 5 sao"
              className="flex items-center gap-2"
            >
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  aria-label={`Đánh giá ${star} sao`}
                  aria-pressed={movie.userRating === star}
                  onMouseEnter={() => setHoverRating(star)}
                  onMouseLeave={() => setHoverRating(null)}
                  onClick={() => void handleRate(movie.id, star)}
                  className="p-1.5 rounded-full transition-transform duration-150 hover:scale-110 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
                >
                  <Star
                    size={22}
                    strokeWidth={1.75}
                    fill={star <= displayedStars ? 'currentColor' : 'none'}
                    className={
                      star <= displayedStars
                        ? 'text-[#E5C158]'
                        : 'text-[#6A6D78]'
                    }
                  />
                </button>
              ))}
            </div>

            <div className="border-t border-white/[0.08] pt-4 space-y-2.5 text-[13px]">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[#6A6D78]">Điểm cộng đồng</span>
                <span className="font-medium text-[#F4F1EA] tabular-nums">
                  {movie.ratingCount > 0 && movie.communityRating > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <span className="text-[#E5C158]">
                        ★ {movie.communityRating.toFixed(1)}
                      </span>
                      <span className="text-[#A3A6B1]">
                        · {movie.ratingCount} lượt đánh giá
                      </span>
                    </span>
                  ) : (
                    <span className="text-[#A3A6B1]">Chưa có đánh giá</span>
                  )}
                </span>
              </div>

              {movie.year > 0 && (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#6A6D78]">Năm phát hành</span>
                  <span className="font-medium text-[#F4F1EA] tabular-nums">
                    {movie.year}
                  </span>
                </div>
              )}

              {movie.runtimeMinutes > 0 && (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#6A6D78]">Thời lượng</span>
                  <span className="font-medium text-[#F4F1EA] tabular-nums">
                    {movie.runtimeMinutes} phút
                  </span>
                </div>
              )}

              {movie.resolution && (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#6A6D78]">Định dạng</span>
                  <span className="font-medium text-[#E5C158] tabular-nums">
                    {movie.resolution}
                  </span>
                </div>
              )}
            </div>
          </aside>
        </div>
      </section>

      {similarMovies.length > 0 && (
        <ContentRow
          title="Phim tương tự"
          items={similarMovies}
          focusedId={focusedMovie?.id ?? null}
          cardVariant="poster"
          onFocusItem={handleFocusSimilar}
          onSelectItem={navigateToMovie}
          onQuickPlay={handleQuickPlaySimilar}
        />
      )}
    </div>
  );
};
