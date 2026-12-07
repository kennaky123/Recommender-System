import React, { useState } from 'react';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  useRouterState,
} from '@tanstack/react-router';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { CinemaTopNav } from './components/CinemaTopNav';
import { MobileTabBar } from './components/MobileTabBar';
import { OnboardingModal } from './components/OnboardingModal';
import { VidLinkPlayerModal } from './components/VidLinkPlayerModal';
import { AuthProvider, useAuth } from './context/AuthContext';
import { useVodShell, VodShellProvider } from './context/VodShellContext';
import { CatalogPage } from './pages/CatalogPage';
import { DiscoverPage } from './pages/DiscoverPage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { MovieDetailPage } from './pages/MovieDetailPage';
import { MyListPage } from './pages/MyListPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { RegisterPage } from './pages/RegisterPage';
import { SearchPage } from './pages/SearchPage';
import { SeriesDetailPage } from './pages/SeriesDetailPage';
import { SettingsPage } from './pages/SettingsPage';
import { CatalogSort, MoodTag } from './types';

const VALID_MOODS: MoodTag[] = [
  'all',
  'dramatic',
  'intense',
  'fun',
  'calm',
  'mind-bending',
  'epic',
];

const VALID_SORTS: CatalogSort[] = ['popular', 'newest', 'title'];

function parseMood(raw: unknown): MoodTag | undefined {
  return VALID_MOODS.includes(raw as MoodTag) ? (raw as MoodTag) : undefined;
}

function validateCatalogSearch(search: Record<string, unknown>) {
  const page = Number(search.page);
  const sort = VALID_SORTS.includes(search.sort as CatalogSort)
    ? (search.sort as CatalogSort)
    : 'popular';
  const mood = parseMood(search.mood) ?? 'all';
  const source: 'auto' | 'tmdb' = search.source === 'tmdb' ? 'tmdb' : 'auto';
  return {
    page: Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1,
    genre: typeof search.genre === 'string' && search.genre ? search.genre : 'ALL',
    sort,
    mood,
    source,
  };
}

const ShellFrame: React.FC = () => {
  const { user, isAuthenticated, isAuthLoading } = useAuth();
  const pathname = useRouterState({
    select: (s) => s.location.pathname,
  });
  const [dismissedForUserId, setDismissedForUserId] = useState<number | null>(
    null
  );

  const {
    activeCategory,
    navigateToCategory,
    feed,
    toast,
    selectedDevice,
    setSelectedDevice,
    playerState,
    closePlayer,
    handleProgressSync,
  } = useVodShell();

  const showOnboarding =
    isAuthenticated &&
    !isAuthLoading &&
    pathname === '/' &&
    dismissedForUserId !== user?.id &&
    (feed?.onboardingRequired === true ||
      (user?.onboardingCompleted === false &&
        (feed?.engineStats.userRatingsCount ?? 0) < 5));

  return (
    <div className="min-h-[100dvh] flex flex-col bg-[#070709] text-[#F4F1EA]">
      <CinemaTopNav
        activeCategory={activeCategory}
        selectedDevice={selectedDevice}
        onSelectCategory={navigateToCategory}
        onSelectDevice={setSelectedDevice}
        shortcutsDisabled={Boolean(playerState) || showOnboarding}
      />

      <main className="flex-1 relative pb-20 md:pb-12">
        <Outlet />
      </main>

      <MobileTabBar
        activeCategory={activeCategory}
        onSelectCategory={navigateToCategory}
      />

      {showOnboarding && (
        <OnboardingModal
          open={showOnboarding}
          onClose={() => setDismissedForUserId(user?.id ?? null)}
        />
      )}

      {playerState && (
        <VidLinkPlayerModal
          movie={playerState.movie}
          mode={playerState.mode}
          season={playerState.season}
          episode={playerState.episode}
          device={selectedDevice}
          onClose={closePlayer}
          onProgressSync={handleProgressSync}
        />
      )}

      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast}
            initial={{ opacity: 0, y: 14, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.96 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            className="fixed bottom-20 md:bottom-6 right-4 md:right-6 z-50 px-4 py-2.5 rounded-[10px] border border-white/15 bg-[#0D0E12]/95 backdrop-blur-md text-[#F4F1EA] text-[13px] font-medium shadow-[0_20px_40px_-12px_rgba(0,0,0,0.85)]"
          >
            {toast}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

const RootLayout: React.FC = () => (
  <MotionConfig reducedMotion="user">
    <AuthProvider>
      <VodShellProvider>
        <ShellFrame />
      </VodShellProvider>
    </AuthProvider>
  </MotionConfig>
);

const rootRoute = createRootRoute({
  component: RootLayout,
  notFoundComponent: NotFoundPage,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: (search: Record<string, unknown>): { mood?: MoodTag } => {
    const mood = parseMood(search.mood);
    return mood ? { mood } : {};
  },
  component: HomePage,
});

const discoverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/discover',
  component: DiscoverPage,
});

const myListRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/my-list',
  component: MyListPage,
});

const movieDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/movie/$movieId',
  component: MovieDetailPage,
});

const filmsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/films',
  validateSearch: validateCatalogSearch,
  component: () => <CatalogPage category="films" />,
});

const showsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/shows',
  validateSearch: validateCatalogSearch,
  component: () => <CatalogPage category="shows" />,
});

const seriesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/series/$movieId',
  validateSearch: (search: Record<string, unknown>): { season?: number } => {
    const season = Number(search.season);
    return Number.isFinite(season) && season >= 1
      ? { season: Math.floor(season) }
      : {};
  },
  component: SeriesDetailPage,
});

const searchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/search',
  validateSearch: (
    search: Record<string, unknown>
  ): { q: string; genre: string; mediaType: 'all' | 'movie' | 'tv' } => {
    const mt =
      search.mediaType === 'movie' || search.mediaType === 'tv'
        ? search.mediaType
        : 'all';
    return {
      q: typeof search.q === 'string' ? search.q : '',
      genre: typeof search.genre === 'string' && search.genre ? search.genre : 'ALL',
      mediaType: mt,
    };
  },
  component: SearchPage,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: SettingsPage,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: LoginPage,
});

const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/register',
  component: RegisterPage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  discoverRoute,
  filmsRoute,
  showsRoute,
  myListRoute,
  movieDetailRoute,
  seriesRoute,
  searchRoute,
  settingsRoute,
  loginRoute,
  registerRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
