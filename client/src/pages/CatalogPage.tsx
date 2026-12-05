import React, { useCallback } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import {
  CatalogFilterState,
  FullCatalogGrid,
} from '@/components/FullCatalogGrid';
import { useVodShell } from '@/context/VodShellContext';
import { normalizeCatalogGenre } from '@/lib/catalogFormat';
import { trackTelemetryEvent } from '@/lib/telemetry';
import { CatalogSort, MoodTag, RecommendedMovie } from '@/types';

interface CatalogPageProps {
  category: 'films' | 'shows';
}

export const CatalogPage: React.FC<CatalogPageProps> = ({ category }) => {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as {
    page?: number;
    genre?: string;
    sort?: CatalogSort;
    mood?: MoodTag;
    source?: 'auto' | 'tmdb';
  };

  const {
    feed,
    focusedMovie,
    setFocusedMovie,
    activeMood,
    setActiveMood,
    selectedDevice,
    launchPlayer,
    navigateToMovie,
  } = useVodShell();

  const page =
    Number.isFinite(search.page) && (search.page ?? 0) >= 1
      ? Math.floor(search.page!)
      : 1;
  const genre = normalizeCatalogGenre(search.genre);
  const sort: CatalogSort = search.sort ?? 'popular';
  const mood: MoodTag = search.mood ?? activeMood;
  const source: 'auto' | 'tmdb' = search.source ?? 'auto';

  const targetPath = category === 'shows' ? '/shows' : '/films';

  const handleFilterChange = useCallback(
    (next: CatalogFilterState) => {
      navigate({
        to: targetPath,
        search: {
          page: next.page,
          genre: normalizeCatalogGenre(next.genre),
          sort: next.sort,
          mood,
          source: next.source,
        },
      });
    },
    [mood, navigate, targetPath]
  );

  const handleMoodChange = useCallback(
    (nextMood: MoodTag) => {
      setActiveMood(nextMood);
      navigate({
        to: targetPath,
        search: {
          page: 1,
          genre,
          sort,
          mood: nextMood,
          source,
        },
      });
    },
    [genre, navigate, setActiveMood, sort, source, targetPath]
  );

  const handleResetAllFilters = useCallback(() => {
    setActiveMood('all');
    navigate({
      to: targetPath,
      search: {
        page: 1,
        genre: 'ALL',
        sort: 'popular',
        mood: 'all',
        source: 'auto',
      },
    });
  }, [navigate, setActiveMood, targetPath]);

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

  return (
    <FullCatalogGrid
      category={category}
      activeMood={mood}
      focusedId={focusedMovie?.id ?? null}
      tmdbEnabled={feed?.tmdbEnabled ?? false}
      genre={genre}
      sort={sort}
      page={page}
      source={source}
      onChangeFilters={handleFilterChange}
      onChangeMood={handleMoodChange}
      onResetAllFilters={handleResetAllFilters}
      onFocusItem={setFocusedMovie}
      onSelectItem={navigateToMovie}
      onQuickPlay={handleQuickPlayCard}
    />
  );
};
