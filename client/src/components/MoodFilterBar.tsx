import React from 'react';
import { MOOD_VI_LABELS } from '@/lib/cinemaFormat';
import type { MoodTag } from '@/types';

interface MoodFilterBarProps {
  activeMood: MoodTag;
  onSelectMood: (mood: MoodTag) => void;
}

const MOOD_ORDER: MoodTag[] = [
  'all',
  'intense',
  'dramatic',
  'mind-bending',
  'epic',
  'fun',
  'calm',
];

export const MoodFilterBar: React.FC<MoodFilterBarProps> = ({
  activeMood,
  onSelectMood,
}) => {
  return (
    <div
      role="region"
      aria-label="Lọc theo tâm trạng"
      className="relative z-10 px-4 sm:px-[clamp(20px,4vw,56px)] py-4 flex items-center gap-2 overflow-x-auto no-scrollbar"
    >
      {MOOD_ORDER.map((moodId) => {
        const active = activeMood === moodId;
        return (
          <button
            key={moodId}
            type="button"
            aria-pressed={active}
            onClick={() => onSelectMood(moodId)}
            className={`rounded-full px-4 py-1.5 text-[13px] font-medium border transition-colors duration-200 cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA] ${
              active
                ? 'bg-[#F4F1EA] text-[#070709] border-[#F4F1EA]'
                : 'bg-white/[0.04] text-[#A3A6B1] border-white/[0.08] hover:border-white/[0.22] hover:text-[#F4F1EA]'
            }`}
          >
            {MOOD_VI_LABELS[moodId]}
          </button>
        );
      })}
    </div>
  );
};
