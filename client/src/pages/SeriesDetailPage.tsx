import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  useNavigate,
  useParams,
  useRouter,
  useSearch,
} from '@tanstack/react-router';
import { ArrowLeft, Check, Play, Plus, Sparkles, Star } from 'lucide-react';
import { ContentRow } from '@/components/ContentRow';
import { SeriesEpisodesPanel } from '@/components/SeriesEpisodesPanel';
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
import {
  formatDetailMetaParts,
  mergeDetailMovie,
  resolveActiveSeason,
  resolveInitialSeriesEpisode,
} from '@/lib/detailPlayerFormat';
import { trackTelemetryEvent } from '@/lib/telemetry';
import type { Episode, RecommendedMovie } from '@/types';

export const SeriesDetailPage: React.FC = () => {
  const navigate = useNavigate();
  const router = useRouter();
  const { movieId } = useParams({ strict: false }) as { movieId: string };
  const search = useSearch({ strict: false }) as { season?: number };
  const { activeUserId } = useAuth();
  const {
    feed,
    focusedMovie,
    setFocusedMovie,
    selectedDevice,
    handleToggleMyList,
    handleRate,
    launchPlayer,
    navigateToMovie,
    navigateToCategory,
  } = useVodShell();

  const numericId = Number(movieId);
  const isValidId = Number.isFinite(numericId) && numericId > 0;

  const [focusedEpisode, setFocusedEpisode] = useState<Episode | null>(null);
  const [ratingOpen, setRatingOpen] = useState(false);
  const [hoverRating, setHoverRating] = useState<number | null>(null);

  useEffect(() => {
    setRatingOpen(false);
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

  const { data: fetchedSeries, isLoading } = useMovieDetailQuery(numericId, true);
  const { data: similarMovies = [] } = useSimilarMoviesQuery(
    numericId,
    activeUserId
  );

  const seriesMovie: RecommendedMovie | null = useMemo(
    () => mergeDetailMovie(cachedFromFeed, fetchedSeries, inMyListFromFeed),
    [cachedFromFeed, fetchedSeries, inMyListFromFeed]
  );

  useEffect(() => {
    if (seriesMovie && focusedMovie?.id !== seriesMovie.id) {
      setFocusedMovie(seriesMovie);
    }
  }, [seriesMovie, focusedMovie?.id, setFocusedMovie]);

  const activeSeason = useMemo(
    () =>
      resolveActiveSeason(
        search.season ?? seriesMovie?.lastSeason,
        seriesMovie?.seasonsCount,
        seriesMovie?.episodes
      ),
    [
      search.season,
      seriesMovie?.lastSeason,
      seriesMovie?.seasonsCount,
      seriesMovie?.episodes,
    ]
  );

  useEffect(() => {
    if (!seriesMovie) {
      setFocusedEpisode(null);
      return;
    }
    setFocusedEpisode(
      resolveInitialSeriesEpisode(
        seriesMovie.episodes,
        activeSeason,
        seriesMovie.lastSeason,
        seriesMovie.lastEpisode
      )
    );
  }, [seriesMovie, activeSeason]);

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

  if (isValidId && isLoading && !seriesMovie) {
    return (
      <div className="pt-24 px-4 sm:px-[clamp(20px,4vw,56px)] pb-14 space-y-8">
        <Skeleton className="h-[52vh] w-full rounded-[12px]" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <Skeleton key={idx} className="h-32 w-full rounded-[12px]" />
          ))}
        </div>
      </div>
    );
  }

  if (!seriesMovie) {
    return (
      <div className="pt-28 px-4 sm:px-[clamp(20px,4vw,56px)] pb-14">
        <div className="max-w-lg rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-7 space-y-3">
          <h1 className="font-display text-[20px] font-semibold text-[#F4F1EA]">
            Không tìm thấy phim bộ này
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

  const metaParts = formatDetailMetaParts(seriesMovie);
  const displayedStars = hoverRating ?? seriesMovie.userRating ?? 0;
  const targetSeason = focusedEpisode?.season ?? activeSeason;
  const targetEpisode =
    focusedEpisode?.episode ??
    (activeSeason === (seriesMovie.lastSeason ?? 1)
      ? (seriesMovie.lastEpisode ?? 1)
      : 1);

  return (
    <div className="pb-12">
      {/* 62vh Cinema Backdrop Header */}
      <section className="relative w-full min-h-[62vh] flex flex-col justify-between pt-20 sm:pt-24 pb-10 px-4 sm:px-[clamp(20px,4vw,56px)] overflow-hidden bg-[#070709]">
        <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[#070709]">
          <img
            src={resolveCinemaImage(
              focusedEpisode?.backdropUrl || seriesMovie.backdropUrl
            )}
            alt={seriesMovie.title}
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
              <filter id="cinema-series-grain">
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
                filter="url(#cinema-series-grain)"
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
                src={resolveCinemaImage(seriesMovie.backdropUrl)}
                alt={seriesMovie.title}
                onError={(e) => applyImageFallbackOnce(e.currentTarget)}
                className="w-full h-full object-cover object-[50%_20%]"
              />
            </div>
          </div>

          <div className="flex-1 min-w-0 space-y-3.5">
            {seriesMovie.matchReason && (
              <div className="inline-flex items-center gap-1.5 w-fit max-w-full rounded-full bg-white/[0.06] border border-white/10 px-3 py-1 text-[12px] text-[#E6E3DA] backdrop-blur-sm">
                <Sparkles size={13} className="text-[#E5C158] shrink-0" />
                <span className="truncate">{seriesMovie.matchReason}</span>
              </div>
            )}

            <h1 className="font-display text-[clamp(1.85rem,3.8vw,3.25rem)] font-extrabold leading-[1.06] tracking-[-0.03em] text-[#F4F1EA] break-words">
              {seriesMovie.title}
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

            {(seriesMovie.genres.length > 0 || seriesMovie.moods.length > 0) && (
              <div className="flex flex-wrap items-center gap-2">
                {seriesMovie.genres.slice(0, 4).map((genre) => (
                  <span
                    key={genre}
                    className="rounded-full bg-white/[0.05] border border-white/[0.08] px-3 py-1 text-[12px] text-[#A3A6B1]"
                  >
                    {genre}
                  </span>
                ))}
                {seriesMovie.moods.slice(0, 3).map((mood) => (
                  <span
                    key={mood}
                    className="rounded-full bg-white/[0.05] border border-white/[0.08] px-3 py-1 text-[12px] text-[#A3A6B1]"
                  >
                    {MOOD_VI_LABELS[mood] ?? mood}
                  </span>
                ))}
              </div>
            )}

            <p className="text-[15px] leading-relaxed text-[#A3A6B1] line-clamp-3 max-w-[60ch]">
              {focusedEpisode?.synopsis ||
                seriesMovie.synopsis ||
                'Chưa có tóm tắt cho bộ phim này.'}
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1.5">
              <Button
                type="button"
                variant="default"
                size="lg"
                title={`Phát trên ${DEVICE_SHORT_LABELS[selectedDevice]}`}
                onClick={() =>
                  void launchPlayer(
                    seriesMovie,
                    'watch',
                    targetSeason,
                    targetEpisode
                  )
                }
              >
                <Play size={16} fill="currentColor" />
                <span>
                  Phát Mùa {targetSeason} · Tập {targetEpisode}
                </span>
              </Button>

              <Button
                type="button"
                variant="frosted"
                size="lg"
                onClick={() => void launchPlayer(seriesMovie, 'trailer', 1, 1)}
              >
                Trailer
              </Button>

              <Button
                type="button"
                variant={seriesMovie.inMyList ? 'outline' : 'frosted'}
                size="lg"
                onClick={() => void handleToggleMyList(seriesMovie.id)}
              >
                {seriesMovie.inMyList ? (
                  <Check size={16} strokeWidth={2.2} />
                ) : (
                  <Plus size={16} strokeWidth={2} />
                )}
                <span>{seriesMovie.inMyList ? 'Đã lưu' : 'Danh sách'}</span>
              </Button>

              <Button
                type="button"
                variant="frosted"
                size="lg"
                aria-expanded={ratingOpen}
                onClick={() => setRatingOpen((prev) => !prev)}
              >
                <Star
                  size={15}
                  strokeWidth={1.85}
                  fill={seriesMovie.userRating ? 'currentColor' : 'none'}
                  className={seriesMovie.userRating ? 'text-[#E5C158]' : ''}
                />
                <span>
                  {seriesMovie.userRating
                    ? `${seriesMovie.userRating}★`
                    : 'Đánh giá'}
                </span>
              </Button>

              {ratingOpen && (
                <div
                  role="group"
                  aria-label="Chọn số sao đánh giá"
                  className="flex items-center gap-1 h-11 px-3 rounded-full border border-white/15 bg-[#0D0E12]/90 backdrop-blur-md"
                >
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onMouseEnter={() => setHoverRating(star)}
                      onMouseLeave={() => setHoverRating(null)}
                      onClick={() => {
                        void handleRate(seriesMovie.id, star);
                        setRatingOpen(false);
                      }}
                      aria-label={`Đánh giá ${star} sao`}
                      className="p-1 cursor-pointer rounded-full transition-transform duration-150 hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
                    >
                      <Star
                        size={16}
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
              )}
            </div>
          </div>
        </div>
      </section>

      <SeriesEpisodesPanel
        movie={seriesMovie}
        activeSeason={activeSeason}
        focusedEpisode={focusedEpisode}
        onSelectSeason={(s) =>
          void navigate({
            to: '/series/$movieId',
            params: { movieId: String(seriesMovie.id) },
            search: { season: s },
          })
        }
        onFocusEpisode={setFocusedEpisode}
        onPlayEpisode={(ep) =>
          void launchPlayer(seriesMovie, 'watch', ep.season, ep.episode)
        }
        onPlayFallbackEpisode={(s, e) =>
          void launchPlayer(seriesMovie, 'watch', s, e)
        }
        onBack={() => navigateToCategory('home')}
      />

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
