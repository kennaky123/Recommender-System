import React, { useCallback, useEffect } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ContentRow } from '@/components/ContentRow';
import { HeroPreview } from '@/components/HeroPreview';
import { MoodFilterBar } from '@/components/MoodFilterBar';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useVodShell } from '@/context/VodShellContext';
import { trackTelemetryEvent } from '@/lib/telemetry';
import type { MoodTag, RecommendedMovie } from '@/types';

export const HomePage: React.FC = () => {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { mood?: MoodTag };

  const {
    feed,
    loading,
    error,
    focusedMovie,
    setFocusedMovie,
    actionsVisible,
    activeRows,
    activeMood,
    setActiveMood,
    selectedDevice,
    setSelectedDevice,
    handleToggleMyList,
    handleRate,
    launchPlayer,
    navigateToCategory,
    navigateToMovie,
    navigateToSeries,
  } = useVodShell();

  useEffect(() => {
    if (search.mood && search.mood !== activeMood) {
      setActiveMood(search.mood);
    }
  }, [search.mood, activeMood, setActiveMood]);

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
      void launchPlayer(
        movie,
        'watch',
        movie.lastSeason ?? 1,
        movie.lastEpisode ?? 1
      );
    },
    [launchPlayer, selectedDevice]
  );

  if (loading && !feed) {
    return (
      <div className="space-y-6">
        <div className="min-h-[78vh] bg-[#0D0E12] flex items-end pt-24 pb-10 px-4 sm:px-[clamp(20px,4vw,56px)]">
          <div className="max-w-[600px] w-full space-y-3.5">
            <Skeleton className="h-6 w-56 rounded-full" />
            <Skeleton className="h-12 w-3/4 rounded-[8px]" />
            <Skeleton className="h-4 w-64 rounded-[8px]" />
            <Skeleton className="h-10 w-full rounded-[8px]" />
            <div className="flex items-center gap-3 pt-1">
              <Skeleton className="h-11 w-36 rounded-full" />
              <Skeleton className="h-11 w-28 rounded-full" />
            </div>
          </div>
        </div>
        <div className="px-4 sm:px-[clamp(20px,4vw,56px)] pt-6 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="aspect-[2/3] w-full rounded-[8px]" />
          ))}
        </div>
      </div>
    );
  }

  if (error && !feed) {
    return (
      <div className="pt-28 px-4 sm:px-[clamp(20px,4vw,56px)]">
        <div className="rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-6 max-w-lg space-y-3">
          <h2 className="font-display text-[18px] font-semibold text-[#F4F1EA]">
            Không thể tải danh sách phim lúc này
          </h2>
          <p className="text-[13px] text-[#A3A6B1]">{error}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => window.location.reload()}
          >
            Thử lại
          </Button>
        </div>
      </div>
    );
  }

  const currentHero = feed?.heroFeatured ?? focusedMovie;

  return (
    <>
      {currentHero && (
        <HeroPreview
          movie={currentHero}
          showActions={actionsVisible}
          selectedDevice={selectedDevice}
          onSelectDevice={setSelectedDevice}
          onTrailer={(m) => launchPlayer(m, 'trailer', 1, 1)}
          onWatch={(m) => launchPlayer(m, 'watch', m.lastSeason, m.lastEpisode)}
          onToggleMyList={handleToggleMyList}
          onRate={handleRate}
          onOpenEpisodes={
            currentHero.mediaType === 'tv'
              ? (m) => navigateToSeries(m)
              : undefined
          }
        />
      )}

      <MoodFilterBar
        activeMood={activeMood}
        onSelectMood={(mood) => {
          setActiveMood(mood);
          navigate({
            to: '/',
            search: mood !== 'all' ? { mood } : {},
          });
        }}
      />

      {activeRows.map((row) => (
        <ContentRow
          key={row.key}
          rowKey={row.key}
          title={row.title}
          subtitle={row.subtitle}
          items={row.items}
          focusedId={focusedMovie?.id ?? null}
          cardVariant={row.cardVariant}
          showProgress={row.showProgress}
          badgeText={row.badgeText}
          onFocusItem={handleFocusCard}
          onSelectItem={navigateToMovie}
          onQuickPlay={handleQuickPlayCard}
          onViewAll={
            row.allowViewAll ? () => navigateToCategory('films') : undefined
          }
          viewAllLabel={row.allowViewAll ? 'Xem tất cả' : undefined}
        />
      ))}
    </>
  );
};
