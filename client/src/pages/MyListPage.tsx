import React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Bookmark } from 'lucide-react';
import { Link } from '@tanstack/react-router';
import { CinemaMovieCard } from '@/components/CinemaMovieCard';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/context/AuthContext';
import { useVodShell } from '@/context/VodShellContext';
import { vodQueryKeys } from '@/lib/queryClient';

export const MyListPage: React.FC = () => {
  const queryClient = useQueryClient();
  const { isAuthenticated, isAuthLoading } = useAuth();
  const { feed, loading, error, navigateToMovie, launchPlayer, handleToggleMyList } =
    useVodShell();

  if (isAuthLoading || (isAuthenticated && loading && !feed)) {
    return (
      <div className="pt-24 pb-16 px-[clamp(20px,4vw,56px)] min-h-[100dvh] space-y-8">
        <div className="space-y-2 border-b border-white/[0.08] pb-5">
          <Skeleton className="h-9 w-56 rounded-[8px] bg-[#14151B]" />
          <Skeleton className="h-4 w-44 rounded bg-[#14151B]" />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="space-y-2">
              <Skeleton className="aspect-[2/3] w-full rounded-[8px] bg-[#14151B]" />
              <Skeleton className="h-4 w-3/4 rounded bg-[#14151B]" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (isAuthenticated && error && !feed) {
    return (
      <div className="pt-24 pb-16 px-[clamp(20px,4vw,56px)] min-h-[100dvh] flex items-center justify-center">
        <div className="w-full max-w-md mx-auto rounded-[12px] border border-[#E5484D]/40 bg-[#0D0E12] p-8 text-center space-y-4">
          <h1 className="font-display text-[20px] font-semibold text-[#F4F1EA]">
            Không thể tải danh sách của bạn
          </h1>
          <p className="text-[13px] text-[#A3A6B1] leading-relaxed">
            Đã xảy ra sự cố kết nối khi tải danh sách phim đã lưu. Vui lòng thử
            lại.
          </p>
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={() =>
              queryClient.invalidateQueries({
                queryKey: vodQueryKeys.recommendationsRoot(),
              })
            }
          >
            Thử lại
          </Button>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="pt-24 pb-16 px-[clamp(20px,4vw,56px)] min-h-[100dvh] flex items-center justify-center">
        <div className="w-full max-w-lg mx-auto rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-[#14151B] border border-white/[0.08] mx-auto flex items-center justify-center text-[#E5C158]">
            <Bookmark size={22} strokeWidth={1.8} />
          </div>
          <div className="space-y-2">
            <h1 className="font-display text-[24px] font-bold tracking-[-0.02em] text-[#F4F1EA]">
              Lưu những bộ phim bạn yêu thích
            </h1>
            <p className="text-[14px] text-[#A3A6B1] leading-relaxed max-w-md mx-auto">
              Đăng nhập để lưu danh sách phim riêng và tiếp tục xem liền mạch trên
              mọi thiết bị.
            </p>
          </div>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <Button type="button" variant="default" size="lg" asChild>
              <Link to="/login">Đăng nhập để đồng bộ danh sách</Link>
            </Button>
            <Button type="button" variant="secondary" size="lg" asChild>
              <Link to="/discover">Khám phá phim</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const myList = feed?.myList ?? [];
  const continueWatching = feed?.continueWatching ?? [];

  return (
    <div className="pt-24 pb-16 px-[clamp(20px,4vw,56px)] min-h-[100dvh] space-y-10">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div className="space-y-1">
          <h1 className="font-display text-[26px] sm:text-[32px] font-bold tracking-[-0.02em] text-[#F4F1EA]">
            Danh sách của tôi
          </h1>
          <p className="text-[13px] text-[#A3A6B1] tabular-nums">
            {myList.length} phim đã lưu · {continueWatching.length} đang xem dở
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button type="button" variant="secondary" size="sm" asChild>
            <Link to="/discover">Khám phá phim</Link>
          </Button>
          <Button type="button" variant="default" size="sm" asChild>
            <Link
              to="/films"
              search={{
                page: 1,
                genre: 'ALL',
                sort: 'popular',
                mood: 'all',
                source: 'auto',
              }}
            >
              Phim lẻ
            </Link>
          </Button>
        </div>
      </header>

      {/* Saved Watchlist (2:3 Poster Grid) */}
      <section className="space-y-4">
        <h2 className="font-display text-[18px] font-semibold tracking-[-0.015em] text-[#F4F1EA] tabular-nums">
          Phim đã lưu ({myList.length})
        </h2>

        {myList.length === 0 ? (
          <div className="max-w-lg rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-7 space-y-3">
            <h3 className="font-display text-[17px] font-semibold text-[#F4F1EA]">
              Danh sách của bạn đang trống
            </h3>
            <p className="text-[13px] text-[#A3A6B1] leading-relaxed">
              Mở bất kỳ bộ phim hoặc series nào và chọn Thêm vào danh sách để
              lưu lại xem sau.
            </p>
            <div className="pt-1 flex flex-wrap gap-2.5">
              <Button type="button" variant="default" size="sm" asChild>
                <Link to="/discover">Khám phá ngay</Link>
              </Button>
              <Button type="button" variant="secondary" size="sm" asChild>
                <Link
                  to="/films"
                  search={{
                    page: 1,
                    genre: 'ALL',
                    sort: 'popular',
                    mood: 'all',
                    source: 'auto',
                  }}
                >
                  Xem kho phim lẻ
                </Link>
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
            {myList.map((movie) => (
              <CinemaMovieCard
                key={movie.id}
                movie={movie}
                variant="poster"
                onSelect={navigateToMovie}
                onQuickPlay={(m) =>
                  launchPlayer(m, 'watch', m.lastSeason, m.lastEpisode)
                }
                onRemove={(m) => handleToggleMyList(m.id)}
              />
            ))}
          </div>
        )}
      </section>

      {/* Continue Watching (16:9 Backdrop Grid) */}
      {continueWatching.length > 0 && (
        <section className="space-y-4">
          <h2 className="font-display text-[18px] font-semibold tracking-[-0.015em] text-[#F4F1EA] tabular-nums">
            Tiếp tục xem ({continueWatching.length})
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-5">
            {continueWatching.map((movie) => (
              <CinemaMovieCard
                key={`cw-${movie.id}`}
                movie={movie}
                variant="backdrop"
                showProgress
                onSelect={navigateToMovie}
                onQuickPlay={(m) =>
                  launchPlayer(m, 'watch', m.lastSeason, m.lastEpisode)
                }
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
