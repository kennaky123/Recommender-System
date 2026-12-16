import { useCallback, useEffect } from 'react';
import {
  computeNextDpadFocusIndex,
  shouldIgnoreDpadKeyEvent,
} from '../lib/keyboardShortcuts';
import { NavCategory, RecommendedMovie } from '../types';
import { VodRowConfig } from './useVodFeed';

export type DpadDirection = 'up' | 'down' | 'left' | 'right' | 'ok' | 'back';

interface UseDpadNavigationParams {
  activeCategory: NavCategory;
  activeRows: VodRowConfig[];
  focusedMovie: RecommendedMovie | null;
  isPlayerOpen: boolean;
  isSeriesOpen: boolean;
  onFocusMovie: (movie: RecommendedMovie) => void;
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
      if (!document.querySelector('[data-row-key]')) return;
      const activeEl =
        document.activeElement instanceof Element ? document.activeElement : null;
      const activeRowKey = activeEl
        ?.closest('[data-row-key]')
        ?.getAttribute('data-row-key');
      let rIdx = activeRowKey
        ? activeRows.findIndex((r) => r.key === activeRowKey)
        : -1;
      if (rIdx < 0) {
        rIdx = activeRows.findIndex((r) =>
          r.items.some((i) => i.id === focusedMovie.id)
        );
      }
      if (rIdx < 0) rIdx = 0;

      const activeCardIdAttr = activeEl
        ?.closest('[data-movie-card-id]')
        ?.getAttribute('data-movie-card-id');
      const activeCardId = activeCardIdAttr
        ? Number(activeCardIdAttr)
        : focusedMovie.id;
      let cIdx = activeRows[rIdx].items.findIndex((i) => i.id === activeCardId);
      if (cIdx < 0) {
        cIdx = activeRows[rIdx].items.findIndex((i) => i.id === focusedMovie.id);
      }
      if (cIdx < 0) cIdx = 0;

      const next = computeNextDpadFocusIndex(
        activeRows.map((r) => r.items.length),
        rIdx,
        cIdx,
        dir
      );
      if (next) {
        const targetRow = activeRows[next.row];
        const targetMovie = targetRow?.items[next.col];
        if (targetMovie) {
          onFocusMovie(targetMovie);
          const targetEl = document.querySelector<HTMLElement>(
            `[data-row-key="${targetRow.key}"] [data-movie-card-id="${targetMovie.id}"]`
          );
          if (targetEl && document.activeElement !== targetEl) {
            targetEl.focus({ preventScroll: true });
            targetEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          }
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
      const hasOpenMenu = Boolean(
        document.querySelector('[role="menu"][data-state="open"]')
      );
      const hasOpenDialog = Boolean(
        document.querySelector('[role="dialog"][data-state="open"]')
      );
      const hasHomeGrid = Boolean(document.querySelector('[data-row-key]'));
      if (
        shouldIgnoreDpadKeyEvent({
          key: e.key,
          defaultPrevented: e.defaultPrevented,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          target: e.target,
          activeElement: document.activeElement,
          hasOpenMenu,
          hasOpenDialog,
          isPlayerOpen,
          hasHomeGrid,
        })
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
  }, [handleDpadNavigate, isPlayerOpen]);

  return { handleDpadNavigate };
}
