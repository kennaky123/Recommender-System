import React from 'react';
import { ArrowLeft, Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { applyImageFallbackOnce, resolveCinemaImage } from '@/lib/cinemaFormat';
import { clampWatchProgress } from '@/lib/homeFeedRows';
import type { Episode, RecommendedMovie } from '@/types';

export interface SeriesEpisodesPanelProps {
  movie: RecommendedMovie;
  activeSeason: number;
  focusedEpisode: Episode | null;
  onSelectSeason: (season: number) => void;
  onFocusEpisode: (ep: Episode) => void;
  onPlayEpisode: (ep: Episode) => void;
  onPlayFallbackEpisode?: (season: number, episode: number) => void;
  onBack: () => void;
}

export const SeriesEpisodesPanel: React.FC<SeriesEpisodesPanelProps> = ({
  movie,
  activeSeason,
  focusedEpisode,
  onSelectSeason,
  onFocusEpisode,
  onPlayEpisode,
  onPlayFallbackEpisode,
  onBack,
}) => {
  const maxSeason = Math.max(
    1,
    movie.seasonsCount ?? 1,
    ...(movie.episodes ?? []).map((e) => e.season)
  );
  const seasons = Array.from({ length: maxSeason }, (_, i) => i + 1);
  const episodes = (movie.episodes ?? []).filter(
    (ep) => ep.season === activeSeason
  );

  return (
    <section className="relative z-10 px-4 sm:px-[clamp(20px,4vw,56px)] pt-6 pb-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-4 mb-6">
        <div className="flex flex-wrap items-center gap-4 min-w-0">
          <Tabs
            value={String(activeSeason)}
            onValueChange={(val) => onSelectSeason(Number(val))}
          >
            <TabsList>
              {seasons.map((s) => (
                <TabsTrigger key={s} value={String(s)}>
                  Mùa {s}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          {episodes.length > 0 && (
            <span className="text-[13px] text-[#A3A6B1] tabular-nums">
              {episodes.length} tập
            </span>
          )}
        </div>

        <Button type="button" variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft size={14} strokeWidth={2} />
          <span>Quay lại</span>
        </Button>
      </div>

      {episodes.length === 0 ? (
        <div className="rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-6 max-w-xl space-y-3">
          <p className="text-[14px] text-[#A3A6B1]">
            Chưa có danh sách tập chi tiết cho Mùa {activeSeason}.
          </p>
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={() => onPlayFallbackEpisode?.(activeSeason, 1)}
          >
            <Play size={14} fill="currentColor" />
            <span>Phát Mùa {activeSeason} · Tập 1</span>
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {episodes.map((ep) => {
            const isFocused =
              focusedEpisode?.season === ep.season &&
              focusedEpisode?.episode === ep.episode;
            const isResumeEpisode =
              (movie.lastSeason ?? 1) === ep.season &&
              movie.lastEpisode === ep.episode;
            const episodeProgress = isResumeEpisode
              ? clampWatchProgress(movie.progressPercent)
              : null;

            return (
              <button
                key={`${ep.season}-${ep.episode}`}
                type="button"
                onMouseEnter={() => onFocusEpisode(ep)}
                onFocus={() => onFocusEpisode(ep)}
                onClick={() => onPlayEpisode(ep)}
                className={`group flex flex-col sm:flex-row items-stretch gap-4 p-3 rounded-[12px] border bg-[#0D0E12] text-left transition-[border-color,background-color] duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA] ${
                  isFocused
                    ? 'border-white/[0.22] bg-[#14151B]/90'
                    : 'border-white/[0.08] hover:border-white/[0.22] hover:bg-[#14151B]/70'
                }`}
              >
                <div className="relative w-full sm:w-[210px] md:w-[228px] shrink-0 aspect-video rounded-[8px] overflow-hidden bg-[#14151B]">
                  <img
                    src={resolveCinemaImage(ep.backdropUrl || movie.backdropUrl)}
                    alt={ep.title}
                    onError={(e) => applyImageFallbackOnce(e.currentTarget)}
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 bg-gradient-to-t from-[#070709]/65 via-transparent to-transparent"
                  />
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-200">
                    <span className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-[#070709]/80 border border-white/20 text-[#F4F1EA] backdrop-blur-sm">
                      <Play size={16} fill="currentColor" className="ml-0.5" />
                    </span>
                  </div>
                  {episodeProgress !== null && (
                    <div
                      aria-hidden="true"
                      className="absolute bottom-0 inset-x-0 h-[3px] bg-white/[0.18]"
                    >
                      <div
                        className="h-full bg-[#F4F1EA]"
                        style={{ width: `${episodeProgress}%` }}
                      />
                    </div>
                  )}
                </div>

                <div className="flex-1 min-w-0 flex flex-col justify-center gap-1.5 py-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-[11px] font-semibold uppercase tracking-[0.12em] tabular-nums ${
                        isResumeEpisode ? 'text-[#E5C158]' : 'text-[#A3A6B1]'
                      }`}
                    >
                      Mùa {ep.season} · Tập {ep.episode}
                    </span>
                    {ep.runtimeMinutes > 0 && (
                      <span className="text-[12px] text-[#6A6D78] tabular-nums shrink-0">
                        {ep.runtimeMinutes} phút
                      </span>
                    )}
                  </div>

                  <div className="font-display text-[15px] font-semibold text-[#F4F1EA] leading-snug line-clamp-1">
                    {ep.title}
                  </div>

                  {ep.synopsis && (
                    <p className="text-[13px] leading-relaxed text-[#A3A6B1] line-clamp-2">
                      {ep.synopsis}
                    </p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
};
