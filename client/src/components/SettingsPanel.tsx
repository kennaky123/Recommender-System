import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Glasses,
  LogIn,
  LogOut,
  Monitor,
  Star,
  Tablet,
  User,
} from 'lucide-react';
import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/context/AuthContext';
import { useUserProfileQuery } from '@/hooks/useVodQueries';
import { MOOD_VI_LABELS } from '@/lib/cinemaFormat';
import {
  formatRatedDateVi,
  resolveProfileDisplay,
  SETTINGS_DEVICE_OPTIONS,
} from '@/lib/secondaryPagesHelpers';
import { cn } from '@/lib/utils';
import type { PlaybackDevice, RecommendationFeed } from '@/types';

interface SettingsPanelProps {
  feed: RecommendationFeed;
  selectedDevice: PlaybackDevice;
  onSelectDevice: (device: PlaybackDevice) => void;
  onClose: () => void;
}

const DEVICE_ICONS: Record<
  PlaybackDevice,
  React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>
> = {
  'CABIN DISPLAY 8K': Monitor,
  'CREW TABLET': Tablet,
  'SPACE-X VR HEADSET': Glasses,
};

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  feed: _feed,
  selectedDevice,
  onSelectDevice,
  onClose,
}) => {
  const { user, activeUserId, isAuthenticated, logout } = useAuth();
  const { data: rawProfileData } = useUserProfileQuery(activeUserId, isAuthenticated);
  const profileData = isAuthenticated ? rawProfileData : undefined;

  const profileDisplay = resolveProfileDisplay(
    isAuthenticated,
    profileData?.profile,
    user
  );

  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    setAvatarFailed(false);
  }, [profileDisplay.avatarUrl]);

  const ratings = profileData?.ratings ?? [];
  const avatarInitial = profileDisplay.displayName.trim().charAt(0).toUpperCase();

  return (
    <div className="pt-24 pb-16 px-[clamp(20px,4vw,56px)] max-w-5xl mx-auto space-y-8 min-h-[100dvh]">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div className="space-y-1">
          <h1 className="font-display text-[26px] sm:text-[32px] font-bold tracking-[-0.02em] text-[#F4F1EA]">
            Cài đặt &amp; Hồ sơ
          </h1>
          <p className="text-[13px] text-[#A3A6B1]">
            Tùy chỉnh thiết bị phát, thông tin tài khoản và lịch sử đánh giá của
            bạn.
          </p>
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>
          <ArrowLeft size={14} strokeWidth={2} />
          <span>Quay lại trang chủ</span>
        </Button>
      </header>

      {/* Block 1: Default Playback Device */}
      <section className="space-y-3.5">
        <h2 className="font-display text-[18px] font-semibold tracking-[-0.015em] text-[#F4F1EA]">
          Thiết bị phát mặc định
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {SETTINGS_DEVICE_OPTIONS.map((opt) => {
            const active = selectedDevice === opt.value;
            const Icon = DEVICE_ICONS[opt.value];
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectDevice(opt.value)}
                className={cn(
                  'relative text-left rounded-[12px] border p-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]',
                  active
                    ? 'border-[#F4F1EA] bg-[#14151B]'
                    : 'border-white/[0.08] bg-[#0D0E12] hover:border-white/[0.22]'
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="w-10 h-10 rounded-[10px] bg-[#070709] border border-white/[0.08] flex items-center justify-center text-[#F4F1EA]">
                    <Icon size={18} strokeWidth={1.8} />
                  </div>
                  {active && (
                    <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[#E5C158]/15 border border-[#E5C158]/40 text-[#E5C158]">
                      <Check size={13} strokeWidth={2.4} />
                    </span>
                  )}
                </div>
                <div className="mt-4 space-y-1">
                  <div className="font-display text-[15px] font-semibold text-[#F4F1EA]">
                    {opt.title}
                  </div>
                  <p className="text-[13px] text-[#A3A6B1] leading-relaxed">
                    {opt.description}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Block 2: Viewer Profile */}
      <section className="space-y-3.5">
        <h2 className="font-display text-[18px] font-semibold tracking-[-0.015em] text-[#F4F1EA]">
          Hồ sơ người xem
        </h2>
        <Card className="rounded-[12px] border border-white/[0.08] bg-[#0D0E12]">
          <CardContent className="p-6 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-14 h-14 rounded-full overflow-hidden border border-white/[0.15] bg-[#14151B] shrink-0 flex items-center justify-center">
                  {profileDisplay.avatarUrl && !avatarFailed ? (
                    <img
                      src={profileDisplay.avatarUrl}
                      alt={profileDisplay.displayName}
                      onError={() => setAvatarFailed(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : isAuthenticated && avatarInitial ? (
                    <span className="font-display text-[18px] font-bold text-[#F4F1EA]">
                      {avatarInitial}
                    </span>
                  ) : (
                    <User
                      size={22}
                      strokeWidth={1.8}
                      className="text-[#A3A6B1]"
                      aria-hidden="true"
                    />
                  )}
                </div>

                <div className="min-w-0 space-y-0.5">
                  <div className="font-display text-[18px] font-semibold text-[#F4F1EA] truncate">
                    {profileDisplay.displayName}
                  </div>
                  {profileDisplay.subtitle && (
                    <div className="text-[13px] text-[#A3A6B1] truncate">
                      {profileDisplay.subtitle}
                    </div>
                  )}
                </div>
              </div>

              {isAuthenticated ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={logout}
                >
                  <LogOut size={14} strokeWidth={2} />
                  <span>Đăng xuất</span>
                </Button>
              ) : (
                <Button type="button" variant="default" size="sm" asChild>
                  <Link to="/login">
                    <LogIn size={14} strokeWidth={2} />
                    <span>Đăng nhập / Tạo tài khoản</span>
                  </Link>
                </Button>
              )}
            </div>

            <div className="grid grid-cols-3 gap-4 pt-5 border-t border-white/[0.08] text-center">
              <div>
                <div className="text-[20px] font-semibold text-[#F4F1EA] tabular-nums">
                  {isAuthenticated ? (profileData?.ratings.length ?? 0) : '—'}
                </div>
                <div className="text-[12px] text-[#A3A6B1] mt-0.5">
                  Đánh giá
                </div>
              </div>
              <div>
                <div className="text-[20px] font-semibold text-[#F4F1EA] tabular-nums">
                  {isAuthenticated ? (profileData?.watchlistCount ?? 0) : '—'}
                </div>
                <div className="text-[12px] text-[#A3A6B1] mt-0.5">
                  Danh sách
                </div>
              </div>
              <div>
                <div className="text-[20px] font-semibold text-[#F4F1EA] tabular-nums">
                  {isAuthenticated
                    ? (profileData?.watchHistoryCount ?? 0)
                    : '—'}
                </div>
                <div className="text-[12px] text-[#A3A6B1] mt-0.5">Đã xem</div>
              </div>
            </div>

            {(profileDisplay.preferredGenres.length > 0 ||
              profileDisplay.preferredMoods.length > 0) && (
              <div className="pt-5 border-t border-white/[0.08] space-y-2.5">
                <div className="text-[12px] font-medium text-[#A3A6B1]">
                  Sở thích đã chọn
                </div>
                <div className="flex flex-wrap gap-2">
                  {profileDisplay.preferredGenres.map((genre) => (
                    <span
                      key={`genre-${genre}`}
                      className="inline-flex items-center rounded-full border border-white/[0.1] bg-[#14151B] px-3 py-1 text-[12px] text-[#F4F1EA]"
                    >
                      {genre}
                    </span>
                  ))}
                  {profileDisplay.preferredMoods.map((mood) => (
                    <span
                      key={`mood-${mood}`}
                      className="inline-flex items-center rounded-full border border-[#E5C158]/30 bg-[#E5C158]/10 px-3 py-1 text-[12px] text-[#E5C158]"
                    >
                      {MOOD_VI_LABELS[mood] ?? mood}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </section>

      {/* Block 3: Personal Rating History */}
      <section className="space-y-3.5">
        <h2 className="font-display text-[18px] font-semibold tracking-[-0.015em] text-[#F4F1EA]">
          Lịch sử đánh giá cá nhân
        </h2>
        <Card className="rounded-[12px] border border-white/[0.08] bg-[#0D0E12]">
          <CardHeader className="pb-2">
            <CardTitle className="text-[14px] font-medium text-[#A3A6B1]">
              {isAuthenticated
                ? `Các bộ phim bạn đã chấm điểm (${ratings.length})`
                : 'Đăng nhập để xem lịch sử đánh giá'}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {!isAuthenticated ? (
              <div className="flex flex-wrap items-center justify-between gap-4 py-2">
                <p className="text-[13px] text-[#A3A6B1]">
                  Điểm sao bạn chấm cho từng bộ phim sẽ được lưu và hiển thị tại
                  đây sau khi đăng nhập.
                </p>
                <Button type="button" variant="secondary" size="sm" asChild>
                  <Link to="/login">Đăng nhập ngay</Link>
                </Button>
              </div>
            ) : ratings.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-4 py-2">
                <p className="text-[13px] text-[#A3A6B1]">
                  Bạn chưa chấm điểm bộ phim nào. Hãy khám phá và đánh giá phim
                  bạn yêu thích.
                </p>
                <Button type="button" variant="secondary" size="sm" asChild>
                  <Link to="/discover">Khám phá phim</Link>
                </Button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                {ratings.map((r) => {
                  const formattedDate = formatRatedDateVi(r.ratedAt);
                  return (
                    <Link
                      key={r.movieId}
                      to="/movie/$movieId"
                      params={{ movieId: String(r.movieId) }}
                      className="flex items-center justify-between gap-3 rounded-[10px] border border-white/[0.08] bg-[#070709] px-4 py-3 hover:border-white/[0.22] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
                    >
                      <div className="min-w-0">
                        <div className="text-[14px] font-medium text-[#F4F1EA] truncate">
                          {r.movieTitle}
                        </div>
                        {formattedDate && (
                          <div className="text-[12px] text-[#6A6D78] tabular-nums mt-0.5">
                            {formattedDate}
                          </div>
                        )}
                      </div>
                      <span className="inline-flex items-center gap-1 text-[13px] font-semibold text-[#F4F1EA] tabular-nums shrink-0">
                        <Star
                          size={14}
                          fill="currentColor"
                          className="text-[#E5C158]"
                        />
                        {r.rating}
                      </span>
                    </Link>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </section>
    </div>
  );
};
