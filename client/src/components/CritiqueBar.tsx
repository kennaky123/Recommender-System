import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MOOD_VI_LABELS } from '@/lib/cinemaFormat';
import {
  countActiveCritiqueFilters,
  formatRelaxedMessage,
  hasActiveCritiqueFilters,
} from '@/lib/critiqueCopy';
import { CritiqueRequest, MoodTag } from '@/types';

const CRITIQUE_GENRES = [
  'Sci-Fi',
  'Action',
  'Drama',
  'Comedy',
  'Thriller',
  'Animation',
] as const;

const CRITIQUE_MOODS: Exclude<MoodTag, 'all'>[] = [
  'mind-bending',
  'epic',
  'intense',
  'dramatic',
  'fun',
  'calm',
];

export interface CritiqueBarProps {
  activeCritique: CritiqueRequest;
  relaxedConstraints: string[];
  isLoading: boolean;
  onApply: (next: CritiqueRequest) => void;
  onReset: () => void;
}

export const CritiqueBar: React.FC<CritiqueBarProps> = ({
  activeCritique,
  relaxedConstraints,
  isLoading,
  onApply,
  onReset,
}) => {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const activeCount = countActiveCritiqueFilters(activeCritique);
  const hasAnyFilter = hasActiveCritiqueFilters(activeCritique);
  const relaxedCopy = useMemo(
    () => formatRelaxedMessage(relaxedConstraints),
    [relaxedConstraints]
  );

  const chipClass = (active: boolean) =>
    `px-3.5 py-1.5 rounded-full border text-[13px] font-medium transition-[background-color,border-color,color] duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA] ${
      active
        ? 'bg-[#F4F1EA] text-[#070709] border-[#F4F1EA]'
        : 'bg-white/[0.04] text-[#A3A6B1] border-white/[0.08] hover:border-white/[0.22] hover:text-[#F4F1EA]'
    }`;

  return (
    <section
      aria-busy={isLoading}
      className="rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-[17px] sm:text-[18px] font-semibold tracking-[-0.015em] text-[#F4F1EA] flex items-center gap-2">
            <SlidersHorizontal size={16} className="text-[#E5C158] shrink-0" />
            <span>Tìm phim đúng ý lúc này</span>
          </h2>
          <p className="text-[13px] text-[#A3A6B1] mt-1">
            Chọn nhanh thời lượng, năm phát hành, thể loại hoặc tâm trạng để lọc lại gợi ý.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-expanded={!isCollapsed}
            aria-controls="critique-dock-groups"
            onClick={() => setIsCollapsed((v) => !v)}
            className="md:hidden"
          >
            <span>
              {isCollapsed ? 'Mở bộ lọc' : 'Thu gọn'}
              {activeCount > 0 ? ` (${activeCount})` : ''}
            </span>
            {isCollapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </Button>

          {hasAnyFilter && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onReset}
            >
              <RotateCcw size={13} />
              <span>Đặt lại</span>
            </Button>
          )}
        </div>
      </div>

      <div
        id="critique-dock-groups"
        className={`${isCollapsed ? 'hidden md:block' : 'block'} space-y-3 pt-1`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#6A6D78] shrink-0 mr-1">
            Thời lượng &amp; Nhịp
          </span>
          <button
            type="button"
            aria-pressed={activeCritique.maxRuntimeMinutes === 95}
            onClick={() =>
              onApply({
                ...activeCritique,
                maxRuntimeMinutes:
                  activeCritique.maxRuntimeMinutes === 95 ? undefined : 95,
              })
            }
            className={chipClass(activeCritique.maxRuntimeMinutes === 95)}
          >
            Dưới 95 phút
          </button>
          <button
            type="button"
            aria-pressed={activeCritique.maxRuntimeMinutes === 120}
            onClick={() =>
              onApply({
                ...activeCritique,
                maxRuntimeMinutes:
                  activeCritique.maxRuntimeMinutes === 120 ? undefined : 120,
              })
            }
            className={chipClass(activeCritique.maxRuntimeMinutes === 120)}
          >
            Dưới 120 phút
          </button>
          <button
            type="button"
            aria-pressed={activeCritique.minYear === 2018}
            onClick={() =>
              onApply({
                ...activeCritique,
                minYear: activeCritique.minYear === 2018 ? undefined : 2018,
              })
            }
            className={chipClass(activeCritique.minYear === 2018)}
          >
            Từ 2018 trở lại
          </button>
          <button
            type="button"
            aria-pressed={activeCritique.minYear === 2010}
            onClick={() =>
              onApply({
                ...activeCritique,
                minYear: activeCritique.minYear === 2010 ? undefined : 2010,
              })
            }
            className={chipClass(activeCritique.minYear === 2010)}
          >
            Từ 2010 trở lại
          </button>
          <button
            type="button"
            aria-pressed={Boolean(activeCritique.preferHiddenGem)}
            onClick={() =>
              onApply({
                ...activeCritique,
                preferHiddenGem: activeCritique.preferHiddenGem
                  ? undefined
                  : true,
              })
            }
            className={chipClass(Boolean(activeCritique.preferHiddenGem))}
          >
            Ít người biết
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#6A6D78] shrink-0 mr-1">
            Thể loại
          </span>
          {CRITIQUE_GENRES.map((genre) => {
            const active = activeCritique.genre === genre;
            return (
              <button
                key={genre}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  onApply({
                    ...activeCritique,
                    genre: active ? undefined : genre,
                  })
                }
                className={chipClass(active)}
              >
                {genre}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#6A6D78] shrink-0 mr-1">
            Tâm trạng
          </span>
          {CRITIQUE_MOODS.map((mood) => {
            const active = activeCritique.mood === mood;
            return (
              <button
                key={mood}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  onApply({
                    ...activeCritique,
                    mood: active ? undefined : mood,
                  })
                }
                className={chipClass(active)}
              >
                {MOOD_VI_LABELS[mood]}
              </button>
            );
          })}
        </div>
      </div>

      {relaxedCopy && (
        <div
          role="status"
          className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-[10px] border border-[#E5C158]/25 bg-[#E5C158]/10 text-[13px] text-[#F4F1EA]"
        >
          <Sparkles size={15} className="text-[#E5C158] shrink-0 mt-0.5" />
          <span>{relaxedCopy}</span>
        </div>
      )}
    </section>
  );
};
