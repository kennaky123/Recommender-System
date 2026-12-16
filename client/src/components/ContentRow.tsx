import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  type CinemaCardVariant,
  CinemaMovieCard,
} from '@/components/CinemaMovieCard';
import type { RecommendedMovie } from '@/types';

export interface ContentRowProps {
  rowKey?: string;
  title: string;
  subtitle?: string;
  items: RecommendedMovie[];
  focusedId: number | null;
  cardVariant?: CinemaCardVariant;
  showProgress?: boolean;
  badgeText?: string;
  onFocusItem: (movie: RecommendedMovie) => void;
  onSelectItem: (movie: RecommendedMovie) => void;
  onQuickPlay?: (movie: RecommendedMovie) => void;
  onViewAll?: () => void;
  viewAllLabel?: string;
}

export const ContentRow: React.FC<ContentRowProps> = ({
  rowKey,
  title,
  subtitle,
  items,
  focusedId,
  cardVariant = 'poster',
  showProgress = false,
  badgeText,
  onFocusItem,
  onSelectItem,
  onQuickPlay,
  onViewAll,
  viewAllLabel,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollButtons = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    setCanScrollLeft(el.scrollLeft > 4);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    updateScrollButtons();
    const el = scrollContainerRef.current;
    if (!el) return;
    el.addEventListener('scroll', updateScrollButtons, { passive: true });
    window.addEventListener('resize', updateScrollButtons);
    return () => {
      el.removeEventListener('scroll', updateScrollButtons);
      window.removeEventListener('resize', updateScrollButtons);
    };
  }, [items.length, cardVariant, updateScrollButtons]);

  const handleScrollBy = (direction: -1 | 1) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollBy({
      left: direction * Math.max(320, Math.round(el.clientWidth * 0.78)),
      behavior: 'smooth',
    });
  };

  if (items.length === 0) return null;

  const cardWidthClass =
    cardVariant === 'poster'
      ? 'flex-none w-[152px] sm:w-[176px] lg:w-[calc((100%-80px)/6)]'
      : 'flex-none w-[260px] sm:w-[300px] lg:w-[calc((100%-48px)/3.6)]';

  return (
    <section
      data-row-key={rowKey}
      className="group/row relative z-10 px-4 sm:px-[clamp(20px,4vw,56px)] pt-7 pb-4"
    >
      <div className="flex items-end justify-between gap-4 mb-3.5">
        <div className="min-w-0">
          <h2 className="font-display text-[18px] sm:text-[20px] font-semibold tracking-[-0.015em] text-[#F4F1EA] leading-snug">
            {title}
          </h2>
          {subtitle && (
            <p className="text-[13px] text-[#A3A6B1] mt-1">{subtitle}</p>
          )}
        </div>

        {onViewAll && (
          <button
            type="button"
            onClick={onViewAll}
            className="shrink-0 inline-flex items-center gap-1 text-[13px] font-medium text-[#A3A6B1] hover:text-[#F4F1EA] transition-colors cursor-pointer rounded-full px-2 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
          >
            <span>{viewAllLabel ?? 'Xem tất cả'}</span>
            <ChevronRight size={15} strokeWidth={2} />
          </button>
        )}
      </div>

      <div className="relative">
        {canScrollLeft && (
          <button
            type="button"
            aria-label="Cuộn sang trái"
            onClick={() => handleScrollBy(-1)}
            className="hidden md:flex items-center justify-center absolute top-[42%] -translate-y-1/2 left-2 z-20 w-10 h-10 rounded-full bg-[#070709]/85 backdrop-blur-md border border-white/15 text-[#F4F1EA] hover:bg-[#0D0E12] hover:border-white/30 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 transition-[opacity,background-color,border-color] duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
          >
            <ChevronLeft size={18} strokeWidth={2} />
          </button>
        )}

        {canScrollRight && (
          <button
            type="button"
            aria-label="Cuộn sang phải"
            onClick={() => handleScrollBy(1)}
            className="hidden md:flex items-center justify-center absolute top-[42%] -translate-y-1/2 right-2 z-20 w-10 h-10 rounded-full bg-[#070709]/85 backdrop-blur-md border border-white/15 text-[#F4F1EA] hover:bg-[#0D0E12] hover:border-white/30 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 transition-[opacity,background-color,border-color] duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
          >
            <ChevronRight size={18} strokeWidth={2} />
          </button>
        )}

        <div
          ref={scrollContainerRef}
          className="flex items-start gap-4 overflow-x-auto no-scrollbar pb-2 pt-1"
        >
          {items.map((movie) => (
            <CinemaMovieCard
              key={movie.id}
              movie={movie}
              variant={cardVariant}
              isFocused={focusedId === movie.id}
              showProgress={showProgress}
              badgeText={badgeText}
              onFocus={onFocusItem}
              onSelect={onSelectItem}
              onQuickPlay={onQuickPlay}
              className={cardWidthClass}
            />
          ))}
        </div>
      </div>
    </section>
  );
};
