import React, { useEffect, useState } from 'react';
import { Check, List, Play, Plus, Sparkles, Star } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Button } from '@/components/ui/button';
import {
  applyImageFallbackOnce,
  DEVICE_SHORT_LABELS,
  formatMovieMetaParts,
  resolveCinemaImage,
} from '@/lib/cinemaFormat';
import type { PlaybackDevice, RecommendedMovie } from '@/types';

export interface HeroPreviewProps {
  movie: RecommendedMovie;
  showActions: boolean;
  selectedDevice?: PlaybackDevice;
  onSelectDevice?: (device: PlaybackDevice) => void;
  onWatch: (movie: RecommendedMovie) => void;
  onTrailer: (movie: RecommendedMovie) => void;
  onToggleMyList: (movieId: number) => void;
  onRate: (movieId: number, rating: number) => void;
  onOpenEpisodes?: (movie: RecommendedMovie) => void;
  episodePrefix?: string;
}

export const HeroPreview: React.FC<HeroPreviewProps> = ({
  movie,
  showActions,
  selectedDevice,
  onSelectDevice,
  onWatch,
  onTrailer,
  onToggleMyList,
  onRate,
  onOpenEpisodes,
  episodePrefix,
}) => {
  void onSelectDevice;

  const [ratingOpen, setRatingOpen] = useState(false);
  const [hoverRating, setHoverRating] = useState<number | null>(null);

  useEffect(() => {
    setRatingOpen(false);
    setHoverRating(null);
  }, [movie.id]);

  const displayedStars = hoverRating ?? movie.userRating ?? 0;
  const metaParts = formatMovieMetaParts(movie);
  const watchLabel =
    movie.mediaType === 'tv' && movie.lastEpisode
      ? `Xem ngay · Tập ${movie.lastEpisode}`
      : 'Xem ngay';

  return (
    <section className="relative w-full min-h-[78vh] max-h-[860px] flex items-end pt-24 pb-10 px-4 sm:px-[clamp(20px,4vw,56px)] overflow-hidden bg-[#070709]">
      {/* Full-Bleed Atmospheric Backdrop + Multi-stop Scrims + Film Grain */}
      <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[#070709]">
        <AnimatePresence mode="wait">
          <motion.img
            key={movie.id}
            src={resolveCinemaImage(movie.backdropUrl)}
            alt={movie.title}
            onError={(e) => applyImageFallbackOnce(e.currentTarget)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.35, ease: 'easeOut' }}
            className="absolute inset-0 h-full w-full object-cover object-[50%_20%]"
          />
        </AnimatePresence>

        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(7,7,9,0.28) 0%, rgba(7,7,9,0.08) 38%, rgba(7,7,9,0.78) 76%, #070709 100%)',
          }}
        />
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(90deg, rgba(7,7,9,0.92) 0%, rgba(7,7,9,0.58) 42%, rgba(7,7,9,0) 78%)',
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.025]"
        >
          <svg className="h-full w-full">
            <filter id="cinema-hero-grain">
              <feTurbulence
                type="fractalNoise"
                baseFrequency="0.8"
                numOctaves="3"
                stitchTiles="stitch"
              />
            </filter>
            <rect width="100%" height="100%" filter="url(#cinema-hero-grain)" />
          </svg>
        </div>
      </div>

      {/* Bottom-Left Anchored Content */}
      <AnimatePresence mode="wait">
        <motion.div
          key={movie.id}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={{ duration: 0.24, ease: 'easeOut' }}
          className="relative z-10 max-w-[600px] min-w-0 flex flex-col gap-3.5"
        >
          {movie.matchReason?.trim() && (
            <div className="inline-flex items-center gap-1.5 w-fit max-w-full rounded-full bg-white/[0.06] border border-white/10 px-3 py-1 text-[12px] text-[#E6E3DA] backdrop-blur-sm">
              <Sparkles size={13} className="text-[#E5C158] shrink-0" />
              <span className="truncate">{movie.matchReason}</span>
            </div>
          )}

          <h1 className="font-display text-[clamp(2rem,4.2vw,3.75rem)] font-extrabold leading-[1.05] tracking-[-0.03em] text-[#F4F1EA] break-words min-w-0">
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

          <p className="text-[15px] leading-[1.6] text-[#A3A6B1] line-clamp-2 max-w-[58ch]">
            {episodePrefix ? `${episodePrefix} ` : ''}
            {movie.synopsis}
          </p>

          {showActions && (
            <div className="flex flex-wrap items-center gap-3 pt-1.5">
              <Button
                type="button"
                variant="default"
                size="lg"
                onClick={() => onWatch(movie)}
                title={
                  selectedDevice
                    ? `Phát trên ${DEVICE_SHORT_LABELS[selectedDevice]}`
                    : undefined
                }
              >
                <Play size={16} fill="currentColor" />
                <span>{watchLabel}</span>
              </Button>

              <Button
                type="button"
                variant="frosted"
                size="lg"
                onClick={() => onTrailer(movie)}
              >
                Trailer
              </Button>

              <Button
                type="button"
                variant={movie.inMyList ? 'outline' : 'frosted'}
                size="lg"
                onClick={() => onToggleMyList(movie.id)}
              >
                {movie.inMyList ? (
                  <Check size={16} strokeWidth={2.2} />
                ) : (
                  <Plus size={16} strokeWidth={2} />
                )}
                <span>{movie.inMyList ? 'Đã lưu' : 'Danh sách'}</span>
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
                  fill={movie.userRating ? 'currentColor' : 'none'}
                  className={movie.userRating ? 'text-[#E5C158]' : ''}
                />
                <span>{movie.userRating ? `${movie.userRating}★` : 'Đánh giá'}</span>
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
                        onRate(movie.id, star);
                        setRatingOpen(false);
                      }}
                      aria-label={`Đánh giá ${star} sao`}
                      className="p-1 cursor-pointer rounded-full transition-transform duration-150 hover:scale-110 motion-reduce:transition-none motion-reduce:hover:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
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

              {movie.mediaType === 'tv' && onOpenEpisodes && (
                <Button
                  type="button"
                  variant="ghost"
                  size="lg"
                  onClick={() => onOpenEpisodes(movie)}
                >
                  <List size={16} strokeWidth={2} />
                  <span>Tập phim</span>
                </Button>
              )}
            </div>
          )}
        </motion.div>
      </AnimatePresence>
    </section>
  );
};
