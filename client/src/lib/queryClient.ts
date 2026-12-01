import { QueryClient } from '@tanstack/react-query';
import { CatalogSort, MoodTag, NavCategory, PlaybackDevice } from '@/types';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 5 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export const vodQueryKeys = {
  all: ['vod'] as const,
  authMe: () => [...vodQueryKeys.all, 'auth', 'me'] as const,
  onboardingCandidates: () =>
    [...vodQueryKeys.all, 'onboarding', 'candidates'] as const,
  recommendations: (
    userId: number,
    mood: MoodTag,
    category: NavCategory,
    device?: PlaybackDevice
  ) =>
    [
      ...vodQueryKeys.all,
      'recommendations',
      { userId, mood, category, device },
    ] as const,
  recommendationsRoot: () => [...vodQueryKeys.all, 'recommendations'] as const,
  catalog: (params: {
    userId: number;
    category: 'all' | 'films' | 'shows';
    genre: string;
    mood: MoodTag;
    sort: CatalogSort;
    page: number;
    source: 'auto' | 'tmdb';
  }) => [...vodQueryKeys.all, 'catalog', params] as const,
  search: (params: {
    userId: number;
    q: string;
    genre: string;
    mediaType: 'all' | 'movie' | 'tv';
  }) => [...vodQueryKeys.all, 'search', params] as const,
  movie: (movieId: number) => [...vodQueryKeys.all, 'movie', movieId] as const,
  similar: (movieId: number, userId: number) =>
    [...vodQueryKeys.all, 'similar', { movieId, userId }] as const,
  userProfileRoot: () => [...vodQueryKeys.all, 'userProfile'] as const,
  userProfile: (userId: number) =>
    [...vodQueryKeys.all, 'userProfile', userId] as const,
};
