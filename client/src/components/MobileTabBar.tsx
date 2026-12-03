import React from 'react';
import { Bookmark, Compass, Film, Home, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { NavCategory } from '@/types';

export interface MobileTabBarProps {
  activeCategory: NavCategory;
  onSelectCategory: (cat: NavCategory) => void;
}

const MOBILE_TABS: ReadonlyArray<{
  id: NavCategory;
  label: string;
  Icon: React.ComponentType<{ size?: number; className?: string }>;
}> = [
  { id: 'home', label: 'Trang chủ', Icon: Home },
  { id: 'discover', label: 'Khám phá', Icon: Compass },
  { id: 'films', label: 'Phim', Icon: Film },
  { id: 'search', label: 'Tìm kiếm', Icon: Search },
  { id: 'my-list', label: 'Của tôi', Icon: Bookmark },
];

export const MobileTabBar: React.FC<MobileTabBarProps> = ({
  activeCategory,
  onSelectCategory,
}) => {
  return (
    <nav
      aria-label="Điều hướng di động"
      className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#070709]/85 backdrop-blur-[18px] border-t border-white/[0.08] pb-[env(safe-area-inset-bottom)] select-none"
    >
      <div className="grid grid-cols-5 h-[60px]">
        {MOBILE_TABS.map((tab) => {
          const active =
            tab.id === 'films'
              ? activeCategory === 'films' || activeCategory === 'shows'
              : activeCategory === tab.id;
          const Icon = tab.Icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectCategory(tab.id)}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#F4F1EA]',
                active
                  ? 'text-[#F4F1EA]'
                  : 'text-[#6A6D78] hover:text-[#A3A6B1]'
              )}
            >
              <Icon size={19} />
              <span className="text-[10px] font-medium leading-none">
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
