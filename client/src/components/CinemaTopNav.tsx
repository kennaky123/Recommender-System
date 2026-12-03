import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  Bookmark,
  Check,
  ChevronDown,
  Glasses,
  LogIn,
  LogOut,
  Monitor,
  Search,
  Settings,
  Tablet,
  User,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/context/AuthContext';
import { DEVICE_SHORT_LABELS } from '@/lib/cinemaFormat';
import {
  isEditableTarget,
  isSearchShortcutEvent,
} from '@/lib/keyboardShortcuts';
import { cn } from '@/lib/utils';
import type { NavCategory, PlaybackDevice } from '@/types';
import { SpaceXWordmark } from './SpaceXWordmark';

export interface CinemaTopNavProps {
  activeCategory: NavCategory;
  selectedDevice: PlaybackDevice;
  onSelectCategory: (cat: NavCategory) => void;
  onSelectDevice: (device: PlaybackDevice) => void;
  shortcutsDisabled?: boolean;
}

const DESKTOP_NAV_ITEMS: ReadonlyArray<{ id: NavCategory; label: string }> = [
  { id: 'home', label: 'Trang chủ' },
  { id: 'discover', label: 'Khám phá' },
  { id: 'films', label: 'Phim lẻ' },
  { id: 'shows', label: 'Phim bộ' },
  { id: 'my-list', label: 'Danh sách' },
];

const DEVICE_OPTIONS: ReadonlyArray<{
  value: PlaybackDevice;
  description: string;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
}> = [
  {
    value: 'CABIN DISPLAY 8K',
    description: 'Màn hình lớn 8K',
    Icon: Monitor,
  },
  {
    value: 'CREW TABLET',
    description: 'Gọn nhẹ khi di chuyển',
    Icon: Tablet,
  },
  {
    value: 'SPACE-X VR HEADSET',
    description: 'Không gian rạp VR',
    Icon: Glasses,
  },
];

export const CinemaTopNav: React.FC<CinemaTopNavProps> = ({
  activeCategory,
  selectedDevice,
  onSelectCategory,
  onSelectDevice,
  shortcutsDisabled = false,
}) => {
  const { user, isAuthenticated, logout } = useAuth();
  const navigate = useNavigate();
  const [scrolled, setScrolled] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user?.avatarUrl]);

  useEffect(() => {
    const updateScrollState = () => {
      setScrolled(window.scrollY >= 24);
    };
    updateScrollState();
    window.addEventListener('scroll', updateScrollState, { passive: true });
    return () => window.removeEventListener('scroll', updateScrollState);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (shortcutsDisabled || isEditableTarget(document.activeElement)) {
        return;
      }
      if (isSearchShortcutEvent(e)) {
        e.preventDefault();
        onSelectCategory('search');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onSelectCategory, shortcutsDisabled]);

  const activeDeviceOption =
    DEVICE_OPTIONS.find((option) => option.value === selectedDevice) ??
    DEVICE_OPTIONS[0];
  const ActiveDeviceIcon = activeDeviceOption.Icon;

  const userInitial = user?.name?.trim().charAt(0).toUpperCase() ?? '';

  return (
    <header
      className={cn(
        'fixed top-0 inset-x-0 z-40 h-14 md:h-16 transition-colors duration-200 select-none',
        scrolled
          ? 'bg-[#070709]/78 backdrop-blur-[18px] border-b border-white/[0.08]'
          : 'bg-gradient-to-b from-[#070709]/80 to-transparent border-b border-transparent'
      )}
    >
      <div className="h-full w-full px-4 sm:px-[clamp(20px,4vw,56px)] flex items-center justify-between gap-2 sm:gap-4">
        <div className="flex items-center min-w-0">
          <Link
            to="/"
            aria-label="Space-X VOD Trang chủ"
            className="inline-flex items-center shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA] rounded-md py-1"
          >
            <SpaceXWordmark />
          </Link>

          <nav
            className="hidden md:flex items-center gap-6 lg:gap-7 ml-4 lg:ml-6"
            aria-label="Điều hướng chính"
          >
            {DESKTOP_NAV_ITEMS.map((item) => {
              const isActive = activeCategory === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectCategory(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={cn(
                    'relative py-2 text-[14px] font-medium transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA] rounded-sm',
                    isActive
                      ? 'text-[#F4F1EA]'
                      : 'text-[#A3A6B1] hover:text-[#F4F1EA]'
                  )}
                >
                  {item.label}
                  {isActive && (
                    <span className="absolute bottom-0 left-1/2 -translate-x-1/2 w-4 h-[2px] rounded-full bg-[#F4F1EA]" />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2.5 md:gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onSelectCategory('search')}
            aria-label="Tìm phim"
            className="hidden md:inline-flex rounded-full border border-white/[0.08] bg-white/[0.04] hover:border-white/[0.22] hover:bg-white/[0.08] h-9 px-3.5 items-center gap-2.5 text-[13px] text-[#A3A6B1] hover:text-[#F4F1EA] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
          >
            <Search size={14} className="shrink-0" />
            <span>Tìm phim...</span>
            <kbd className="text-[11px] font-medium text-[#6A6D78] border border-white/[0.1] rounded px-1.5 py-0.5 leading-none">
              ⌘K
            </kbd>
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Chọn thiết bị phát"
                className="inline-flex items-center gap-1.5 h-8 md:h-9 rounded-full border border-white/[0.08] bg-white/[0.04] hover:border-white/[0.22] hover:bg-white/[0.08] px-2.5 sm:px-3 text-[11px] sm:text-[12px] font-medium text-[#F4F1EA] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
              >
                <ActiveDeviceIcon size={14} className="text-[#A3A6B1] shrink-0" />
                <span className="whitespace-nowrap">
                  {DEVICE_SHORT_LABELS[selectedDevice]}
                </span>
                <ChevronDown size={13} className="hidden sm:inline text-[#6A6D78] shrink-0" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuLabel>Thiết bị phát</DropdownMenuLabel>
              {DEVICE_OPTIONS.map((option) => {
                const OptionIcon = option.Icon;
                const isSelected = selectedDevice === option.value;
                return (
                  <DropdownMenuItem
                    key={option.value}
                    onSelect={() => onSelectDevice(option.value)}
                  >
                    <OptionIcon size={15} className="text-[#A3A6B1] shrink-0" />
                    <div className="flex flex-col min-w-0">
                      <span className="text-[13px] font-medium text-[#F4F1EA] leading-tight">
                        {DEVICE_SHORT_LABELS[option.value]}
                      </span>
                      <span className="text-[11px] text-[#6A6D78] leading-tight">
                        {option.description}
                      </span>
                    </div>
                    {isSelected && (
                      <Check size={14} className="text-[#E5C158] ml-auto shrink-0" />
                    )}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>

          {isAuthenticated && user ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Menu tài khoản"
                  className="inline-flex items-center gap-2 rounded-full p-0.5 pr-1 md:pr-2 hover:bg-white/[0.06] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
                >
                  <span className="w-7 h-7 md:w-8 md:h-8 rounded-full bg-[#14151B] border border-white/15 overflow-hidden inline-flex items-center justify-center text-[12px] font-semibold text-[#F4F1EA] shrink-0">
                    {user.avatarUrl && !avatarFailed ? (
                      <img
                        src={user.avatarUrl}
                        alt={user.name}
                        className="w-full h-full object-cover"
                        onError={() => setAvatarFailed(true)}
                      />
                    ) : userInitial ? (
                      <span>{userInitial}</span>
                    ) : (
                      <User size={14} />
                    )}
                  </span>
                  <span className="hidden lg:inline max-w-[120px] truncate text-[13px] font-medium text-[#F4F1EA]">
                    {user.name}
                  </span>
                  <ChevronDown size={13} className="hidden md:inline text-[#6A6D78] shrink-0" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel className="truncate normal-case tracking-normal text-[11px] text-[#A3A6B1]">
                  {user.email || user.name}
                </DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => onSelectCategory('settings')}>
                  <Settings size={14} className="shrink-0" />
                  <span>Cài đặt phát & Hồ sơ</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onSelectCategory('my-list')}>
                  <Bookmark size={14} className="shrink-0" />
                  <span>Danh sách của tôi</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={logout}
                  className="text-[#E5484D] focus:text-[#E5484D]"
                >
                  <LogOut size={14} className="shrink-0" />
                  <span>Đăng xuất</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <div className="flex items-center gap-1.5 sm:gap-2">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Tài khoản khách"
                    className="w-8 h-8 md:w-9 md:h-9 rounded-full bg-[#14151B] border border-white/15 hover:border-white/30 inline-flex items-center justify-center text-[#A3A6B1] hover:text-[#F4F1EA] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
                  >
                    <User size={14} />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuLabel>Khách</DropdownMenuLabel>
                  <DropdownMenuItem onSelect={() => onSelectCategory('settings')}>
                    <Settings size={14} className="shrink-0" />
                    <span>Cài đặt phát</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => navigate({ to: '/login' })}>
                    <LogIn size={14} className="shrink-0" />
                    <span>Đăng nhập</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              <Link
                to="/login"
                className="inline-flex items-center h-8 md:h-9 px-3 sm:px-3.5 md:px-4 rounded-full bg-[#F4F1EA] text-[#070709] hover:bg-white text-[12px] md:text-[13px] font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
              >
                Đăng nhập
              </Link>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
