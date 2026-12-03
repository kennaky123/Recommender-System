import React from 'react';
import { cn } from '@/lib/utils';

export interface SpaceXWordmarkProps {
  className?: string;
  showCinemaTag?: boolean;
}

export const SpaceXWordmark: React.FC<SpaceXWordmarkProps> = ({
  className,
  showCinemaTag = false,
}) => {
  return (
    <span className={cn('inline-flex items-baseline gap-2.5 select-none', className)}>
      <svg
        viewBox="0 0 220 28"
        className="h-[11px] sm:h-[13px] md:h-[15px] w-auto text-[#F4F1EA] fill-current shrink-0"
        aria-label="SPACE-X"
      >
        <path d="M5 20.5h15.2c2.5 0 3.9-.9 3.9-2.4 0-1.4-1.2-2.2-3.9-2.4l-9-.6C6.4 14.8 4 12.9 4 9.7 4 6.2 7.2 4.5 12.7 4.5h14.7v3.3H12.9c-2.6 0-3.9.7-3.9 2.1 0 1.2 1.1 1.9 3.8 2.1l9.1.6c5 .4 7.3 2.2 7.3 5.5 0 3.7-3.1 5.7-8.7 5.7H5v-3.3z" />
        <path d="M36.5 4.5h15.2c5.4 0 8.5 2.1 8.5 6.2 0 4.2-3.1 6.3-8.5 6.3H41.4v6.8h-4.9V4.5zm14.7 9.3c2.7 0 4.1-.9 4.1-3s-1.4-3-4.1-3h-9.8v6h9.8z" />
        <path d="M74.4 4.5h5.7l11 19.3h-5.3l-2.3-4.2H71.1l-2.3 4.2h-5.1L74.4 4.5zm7.2 11.9l-4.3-7.9-4.3 7.9h8.6z" />
        <path d="M97 14.2c0-6.2 4.3-10.1 11.6-10.1h10.7v3.4h-10.3c-4.4 0-6.9 2.4-6.9 6.6 0 4.3 2.5 6.6 6.9 6.6h10.3v3.3h-10.7C101.3 24 97 20.2 97 14.2z" />
        <path d="M126.8 4.5h19.6v3.3h-14.7v4.7h12.6v3.2h-12.6v4.8h15.1v3.3h-20V4.5z" />
        <path d="M153.2 4.5h6.1l10.6 8.3-4.2 3.1-12.5-11.4z" />
        <path d="M174.1 15.8l12.2 8h-6.3l-9.9-6.6 4-1.4z" />
        <path d="M153.5 23.8C166.5 13.7 183 6.1 215 1.8c-24.2 4.9-40.9 12.1-54.8 22h-6.7z" />
      </svg>
      {showCinemaTag && (
        <span className="text-[10px] font-semibold uppercase tracking-[0.22em] text-[#A3A6B1]">
          CINEMA
        </span>
      )}
    </span>
  );
};
