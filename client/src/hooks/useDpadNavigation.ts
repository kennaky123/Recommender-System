import { useCallback, useEffect } from 'react';
import {
  computeNextDpadFocusIndex,
  isEditableTarget,
} from '../lib/keyboardShortcuts';
import { NavCategory, RecommendedMovie } from '../types';
import { VodRowConfig } from './useVodFeed';

export type DpadDirection = 'up' | 'down' | 'left' | 'right' | 'ok' | 'back';

interface UseDpadNavigationParams {
  activeCategory: NavCategory;
  activeRows: VodRowConfig[];
  focusedMovie: RecommendedMovie | null;
  sidebarExpanded?: boolean;
  isPlayerOpen: boolean;
  isSeriesOpen: boolean;
  onFocusMovie: (movie: RecommendedMovie) => void;
  onExpandSidebar?: (expanded: boolean) => void;
  onClosePlayer: () => void;
  onCloseSeries: () => void;
  onResetToHome: () => void;
  onLaunchWatch: (movie: RecommendedMovie) => void;
}

/**
 * Single Responsibility hook: manages keyboard arrow / Escape and Remote D-pad navigation.
 */
export function useDpadNavigation({
  activeCategory,
  activeRows,
  focusedMovie,
  isPlayerOpen,
  isSeriesOpen,
  onFocusMovie,
  onClosePlayer,
  onCloseSeries,
  onResetToHome,
  onLaunchWatch,
}: UseDpadNavigationParams) {
  const handleDpadNavigate = useCallback(
    (dir: DpadDirection) => {
      if (dir === 'back') {
        if (isPlayerOpen) {
          onClosePlayer();
        } else if (isSeriesOpen) {
          onCloseSeries();
        } else if (activeCategory !== 'home') {
          onResetToHome();
        }
        return;
      }

      if (dir === 'ok') {
        if (focusedMovie) {
          onLaunchWatch(focusedMovie);
        }
        return;
      }

      if (activeRows.length === 0 || !focusedMovie) return;
      let rIdx = activeRows.findIndex((r) =>
        r.items.some((i) => i.id === focusedMovie.id)
      );
      if (rIdx < 0) rIdx = 0;
      let cIdx = activeRows[rIdx].items.findIndex((i) => i.id === focusedMovie.id);
      if (cIdx < 0) cIdx = 0;

      const next = computeNextDpadFocusIndex(
        activeRows.map((r) => r.items.length),
        rIdx,
        cIdx,
        dir
      );
      if (next) {
        const targetMovie = activeRows[next.row]?.items[next.col];
        if (targetMovie) {
          onFocusMovie(targetMovie);
        }
      }
    },
    [
      activeCategory,
      activeRows,
      focusedMovie,
      isPlayerOpen,
      isSeriesOpen,
      onClosePlayer,
      onCloseSeries,
      onFocusMovie,
      onLaunchWatch,
      onResetToHome,
    ]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        isEditableTarget(e.target) ||
        isEditableTarget(document.activeElement)
      ) {
        return;
      }
      if (
        (e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight' ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown') &&
        (e.metaKey || e.ctrlKey || e.altKey)
      ) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleDpadNavigate('left');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleDpadNavigate('right');
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        handleDpadNavigate('up');
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        handleDpadNavigate('down');
      } else if (e.key === 'Escape') {
        handleDpadNavigate('back');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleDpadNavigate]);

  return { handleDpadNavigate };
}
