import { useCallback, useEffect, useMemo } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ensureMovieInDb,
  saveWatchProgress,
  submitRating,
  toggleMyList,
} from '@/api';
import { useRecommendationsQuery } from '@/hooks/useVodQueries';
import {
  buildHomeFeedRows,
  type CardVariant,
  type VodRowConfig,
  type VodRowKey,
} from '@/lib/homeFeedRows';
import { vodQueryKeys } from '@/lib/queryClient';
import { useCabinUiStore } from '@/store/zustand/useCabinUiStore';
import {
  MoodTag,
  NavCategory,
  PlaybackDevice,
  RecommendationFeed,
  RecommendedMovie,
} from '@/types';

export type { CardVariant, VodRowConfig, VodRowKey };

/**
 * Single Responsibility hook combining TanStack Query server state with Zustand Cabin UI store.
 */
export function useVodFeed(
  userId: number,
  activeMood: MoodTag,
  activeCategory: NavCategory,
  selectedDevice: PlaybackDevice = 'CABIN DISPLAY 8K',
  isAuthenticated = true,
  onRequireAuth?: () => void
) {
  const queryClient = useQueryClient();
  const {
    data: feed = null,
    isLoading,
    error: queryError,
  } = useRecommendationsQuery(userId, activeMood, activeCategory, selectedDevice);

  const focusedMovie = useCabinUiStore((s) => s.focusedMovie);
  const setFocusedMovie = useCabinUiStore((s) => s.setFocusedMovie);
  const actionsVisible = useCabinUiStore((s) => s.actionsVisible);
  const setActionsVisible = useCabinUiStore((s) => s.setActionsVisible);
  const toast = useCabinUiStore((s) => s.toast);
  const showToast = useCabinUiStore((s) => s.showToast);

  useEffect(() => {
    if (!feed) return;
    setFocusedMovie((prev) => {
      if (prev) {
        const updated =
          feed.newForYou.find((m) => m.id === prev.id) ??
          feed.becauseYouWatched?.items.find((m) => m.id === prev.id) ??
          feed.popularSuggestions.find((m) => m.id === prev.id) ??
          feed.hiddenGems?.find((m) => m.id === prev.id) ??
          feed.continueWatching.find((m) => m.id === prev.id) ??
          feed.myList.find((m) => m.id === prev.id);
        if (updated) return updated;
        if (prev.id > 0) return prev;
      }
      return feed.heroFeatured;
    });
  }, [feed, setFocusedMovie]);

  const syncFeedCache = useCallback(
    (nextFeed: RecommendationFeed) => {
      queryClient.setQueryData(
        vodQueryKeys.recommendations(
          userId,
          activeMood,
          activeCategory,
          selectedDevice
        ),
        nextFeed
      );
      queryClient.invalidateQueries({
        queryKey: vodQueryKeys.recommendationsRoot(),
      });
      queryClient.invalidateQueries({
        queryKey: vodQueryKeys.userProfile(userId),
      });
    },
    [activeCategory, activeMood, queryClient, selectedDevice, userId]
  );

  const findMovieAttribution = useCallback(
    (movieId: number): { sessionId?: string; impressionId?: number } => {
      if (focusedMovie?.id === movieId && focusedMovie.sessionId) {
        return {
          sessionId: focusedMovie.sessionId,
          impressionId: focusedMovie.impressionId,
        };
      }
      if (!feed) return {};
      const pool = [
        feed.heroFeatured,
        ...feed.newForYou,
        ...(feed.becauseYouWatched?.items ?? []),
        ...(feed.hiddenGems ?? []),
        ...feed.popularSuggestions,
        ...feed.continueWatching,
        ...feed.myList,
      ];
      const match = pool.find((m) => m?.id === movieId && m.sessionId);
      return match
        ? { sessionId: match.sessionId, impressionId: match.impressionId }
        : {};
    },
    [feed, focusedMovie]
  );

  const watchlistMutation = useMutation({
    mutationFn: async (movieId: number) => {
      let targetId = movieId;
      if (targetId < 0 && focusedMovie) {
        const ensured = await ensureMovieInDb(focusedMovie);
        setFocusedMovie(ensured);
        targetId = ensured.id;
      }
      const res = await toggleMyList(userId, targetId);
      return { targetId, ...res };
    },
    onSuccess: ({ targetId, inMyList, feed: nextFeed }) => {
      syncFeedCache(nextFeed);
      setFocusedMovie((prev) =>
        prev && prev.id === targetId ? { ...prev, inMyList } : prev
      );
      showToast(inMyList ? 'Đã thêm vào Danh sách' : 'Đã xóa khỏi Danh sách');
    },
    onError: () => {
      showToast('Không thể cập nhật Danh sách');
    },
  });

  const ratingMutation = useMutation({
    mutationFn: async ({
      movieId,
      rating,
    }: {
      movieId: number;
      rating: number;
    }) => {
      let targetId = movieId;
      if (targetId < 0 && focusedMovie) {
        const ensured = await ensureMovieInDb(focusedMovie);
        setFocusedMovie(ensured);
        targetId = ensured.id;
      }
      const attribution = findMovieAttribution(targetId);
      const res = await submitRating(userId, targetId, rating, attribution);
      return { targetId, rating, feed: res.feed };
    },
    onSuccess: ({ targetId, rating, feed: nextFeed }) => {
      syncFeedCache(nextFeed);
      setFocusedMovie((prev) =>
        prev && prev.id === targetId ? { ...prev, userRating: rating } : prev
      );
      showToast(`Đã lưu đánh giá ${rating}★`);
    },
    onError: () => {
      showToast('Không thể lưu đánh giá lúc này');
    },
  });

  const progressMutation = useMutation({
    mutationFn: async (vars: {
      movieId: number;
      progressSeconds: number;
      durationSeconds: number;
      season: number;
      episode: number;
    }) => {
      if (vars.movieId < 0) return null;
      const attribution = findMovieAttribution(vars.movieId);
      return saveWatchProgress(
        userId,
        vars.movieId,
        vars.progressSeconds,
        vars.durationSeconds,
        vars.season,
        vars.episode,
        {
          device: selectedDevice,
          clientHour: new Date().getHours(),
          sessionId: attribution.sessionId,
          impressionId: attribution.impressionId,
        }
      );
    },
    onSuccess: (res) => {
      if (res?.feed) {
        syncFeedCache(res.feed);
      }
    },
  });

  const activeRows = useMemo<VodRowConfig[]>(() => buildHomeFeedRows(feed), [feed]);

  const handleSelectMovie = useCallback(
    async (movie: RecommendedMovie) => {
      const ensured = movie.id < 0 ? await ensureMovieInDb(movie) : movie;
      setFocusedMovie(ensured);
      setActionsVisible(true);
    },
    [setActionsVisible, setFocusedMovie]
  );

  const handleToggleMyList = useCallback(
    async (movieId: number) => {
      if (!isAuthenticated) {
        showToast('Vui lòng đăng nhập để lưu vào Danh sách');
        onRequireAuth?.();
        return;
      }
      await watchlistMutation.mutateAsync(movieId).catch(() => null);
    },
    [isAuthenticated, onRequireAuth, showToast, watchlistMutation]
  );

  const handleRate = useCallback(
    async (movieId: number, rating: number) => {
      if (!isAuthenticated) {
        showToast('Vui lòng đăng nhập để đánh giá phim');
        onRequireAuth?.();
        return;
      }
      await ratingMutation.mutateAsync({ movieId, rating }).catch(() => null);
    },
    [isAuthenticated, onRequireAuth, ratingMutation, showToast]
  );

  const handleProgressSync = useCallback(
    async (
      movieId: number,
      progressSeconds: number,
      durationSeconds: number,
      season: number,
      episode: number
    ) => {
      await progressMutation
        .mutateAsync({
          movieId,
          progressSeconds,
          durationSeconds,
          season,
          episode,
        })
        .catch(() => null);
    },
    [progressMutation]
  );

  return {
    feed,
    loading: isLoading && !feed,
    error: queryError instanceof Error ? queryError.message : null,
    focusedMovie,
    setFocusedMovie,
    actionsVisible,
    setActionsVisible,
    activeRows,
    toast,
    handleSelectMovie,
    handleToggleMyList,
    handleRate,
    handleProgressSync,
  };
}
