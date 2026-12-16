import React from 'react';
import { Play, X } from 'lucide-react';
import {
  applyImageFallbackOnce,
  formatCompactMeta,
  resolveCinemaImage,
} from '@/lib/cinemaFormat';
import {
  type CardVariant,
  clampWatchProgress,
  formatSeriesEpisodeBadge,
} from '@/lib/homeFeedRows';
import { cn } from '@/lib/utils';
import type { RecommendedMovie } from '@/types';

export type CinemaCardVariant = CardVariant;

export interface CinemaMovieCardProps {
  movie: RecommendedMovie;
  variant: CinemaCardVariant;
  isFocused?: boolean;
  showProgress?: boolean;
  badgeText?: string;
  onFocus?: (movie: RecommendedMovie) => void;
  onSelect: (movie: RecommendedMovie) => void;
  onQuickPlay?: (movie: RecommendedMovie) => void;
  onRemove?: (movie: RecommendedMovie) => void;
  className?: string;
}

export const CinemaMovieCard: React.FC<CinemaMovieCardProps> = ({
  movie,
  variant,
  isFocused = false,
  showProgress = false,
  badgeText,
  onFocus,
  onSelect,
  onQuickPlay,
  onRemove,
  className,
}) => {
  const imageSrc = resolveCinemaImage(movie.backdropUrl);
  const compactMeta = formatCompactMeta(movie);
  const episodeBadge = formatSeriesEpisodeBadge(movie);
  const progress = showProgress ? clampWatchProgress(movie.progressPercent) : null;

  return (
    <div className={cn('group relative text-left', className)}>
      <button
        type="button"
        data-movie-card-id={movie.id}
        onMouseEnter={() => onFocus?.(movie)}
        onFocus={() => onFocus?.(movie)}
        onClick={() => onSelect(movie)}
        className="block w-full text-left cursor-pointer scroll-mt-20 focus-visible:outline-none"
      >
        <div
          className={cn(
            'relative w-full rounded-[8px] overflow-hidden bg-[#14151B] border border-white/[0.08] transition-[transform,border-color,box-shadow] duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100 group-hover:border-white/[0.22] group-hover:shadow-[0_20px_40px_-12px_rgba(0,0,0,0.85)] group-focus-within:ring-2 group-focus-within:ring-[#F4F1EA]',
            variant === 'poster' ? 'aspect-[2/3]' : 'aspect-video',
            isFocused && 'ring-2 ring-[#F4F1EA] border-[#F4F1EA]'
          )}
        >
          <img
            src={imageSrc}
            alt={movie.title}
            loading="lazy"
            onError={(e) => applyImageFallbackOnce(e.currentTarget)}
            className="w-full h-full object-cover object-[50%_20%]"
          />

          {badgeText && (
            <span className="absolute top-2.5 left-2.5 pointer-events-none inline-flex items-center rounded-full bg-[#070709]/80 backdrop-blur-md border border-[#E5C158]/40 px-2.5 py-0.5 text-[11px] font-medium text-[#E5C158]">
              {badgeText}
            </span>
          )}

          {variant === 'backdrop' && (
            <>
              <div
                aria-hidden="true"
                className="absolute inset-0 pointer-events-none"
                style={{
                  background:
                    'linear-gradient(180deg, rgba(7,7,9,0.12) 0%, rgba(7,7,9,0) 42%, rgba(7,7,9,0.88) 100%)',
                }}
              />
              <div className="absolute bottom-3 left-3.5 right-12 pointer-events-none">
                <div className="text-[14px] font-semibold text-[#F4F1EA] leading-snug line-clamp-1">
                  {movie.title}
                </div>
                {(episodeBadge || compactMeta) && (
                  <div className="text-[12px] text-[#A3A6B1] tabular-nums line-clamp-1 mt-0.5">
                    {episodeBadge ?? compactMeta}
                  </div>
                )}
              </div>
              {progress !== null && (
                <div className="absolute bottom-0 inset-x-0 h-[3px] bg-white/[0.18]">
                  <div
                    className="h-full bg-[#F4F1EA]"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              )}
            </>
          )}
        </div>

        {variant === 'poster' && (
          <div className="mt-2.5 min-h-[42px] space-y-0.5 px-0.5">
            <div className="text-[14px] font-medium text-[#F4F1EA] leading-snug line-clamp-1 group-hover:text-white transition-colors">
              {movie.title}
            </div>
            {compactMeta && (
              <div className="text-[12px] text-[#A3A6B1] tabular-nums line-clamp-1">
                {compactMeta}
              </div>
            )}
          </div>
        )}
      </button>

      {onRemove && (
        <button
          type="button"
          aria-label={`Xóa ${movie.title} khỏi danh sách`}
          onClick={(e) => {
            e.stopPropagation();
            onRemove(movie);
          }}
          className="absolute top-2.5 right-2.5 z-10 w-8 h-8 rounded-full flex items-center justify-center bg-[#070709]/80 backdrop-blur-md border border-white/15 text-[#F4F1EA] hover:bg-[#E5484D] hover:border-[#E5484D] pointer-events-none group-hover:pointer-events-auto focus-visible:pointer-events-auto opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-[opacity,background-color,border-color] duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
        >
          <X size={14} strokeWidth={2.2} />
        </button>
      )}

      {onQuickPlay && (
        <button
          type="button"
          aria-label={`Phát nhanh ${movie.title}`}
          onFocus={() => onFocus?.(movie)}
          onClick={(e) => {
            e.stopPropagation();
            onQuickPlay(movie);
          }}
          className={cn(
            'absolute z-10 w-9 h-9 rounded-full flex items-center justify-center bg-[#070709]/80 backdrop-blur-md border border-white/20 text-[#F4F1EA] hover:bg-[#F4F1EA] hover:text-[#070709] pointer-events-none group-hover:pointer-events-auto focus-visible:pointer-events-auto opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-[opacity,background-color,color,border-color] duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]',
            variant === 'poster' ? 'bottom-[54px] right-2.5' : 'bottom-3 right-3'
          )}
        >
          <Play size={14} fill="currentColor" className="translate-x-[0.5px]" />
        </button>
      )}
    </div>
  );
};
