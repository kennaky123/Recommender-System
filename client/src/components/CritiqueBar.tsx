import React from 'react';
import { RotateCcw, SlidersHorizontal, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CritiqueRequest, MoodTag } from '@/types';

const CRITIQUE_GENRES = [
  'Sci-Fi',
  'Action',
  'Drama',
  'Comedy',
  'Thriller',
  'Animation',
];

const CRITIQUE_MOODS: Array<{ mood: Exclude<MoodTag, 'all'>; label: string }> = [
  { mood: 'mind-bending', label: 'mind-bending' },
  { mood: 'epic', label: 'epic' },
  { mood: 'intense', label: 'intense' },
  { mood: 'dramatic', label: 'dramatic' },
  { mood: 'fun', label: 'fun' },
  { mood: 'calm', label: 'calm' },
];

function formatRelaxedMessage(constraints: string[]): string {
  const labels = constraints.map((c) => {
    if (c.includes('preferHiddenGem')) return 'ưu tiên phim ít phổ biến';
    if (c.includes('minYear')) return 'mốc năm phát hành';
    if (c.includes('maxRuntime')) return 'giới hạn thời lượng';
    if (c.includes('secondary') || c.includes('fallback')) {
      return 'một số tiêu chí phụ';
    }
    return c;
  });
  return `Đã nới lỏng nhẹ ${Array.from(new Set(labels)).join(', ')} để giữ đủ lựa chọn phù hợp cho bạn.`;
}

interface CritiqueBarProps {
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
  const hasAnyFilter = Boolean(
    activeCritique.maxRuntimeMinutes !== undefined ||
      activeCritique.minYear !== undefined ||
      activeCritique.preferHiddenGem ||
      activeCritique.genre ||
      (activeCritique.mood && activeCritique.mood !== 'all')
  );

  const chipClass = (active: boolean) =>
    `px-3 py-1.5 rounded-[3px] border text-[11px] font-bold uppercase tracking-[0.06em] transition-colors cursor-pointer ${
      active
        ? 'border-[#F0EA75] bg-[#F0EA75] text-[#0B1023]'
        : 'border-[#373B47] bg-[#060914] text-[#C8D0E0] hover:border-white hover:text-white'
    }`;

  return (
    <section className="rounded-[6px] border border-[#373B47] bg-[#0B1023]/95 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[13px] font-bold uppercase tracking-[0.08em] text-white flex items-center gap-2">
            <SlidersHorizontal size={15} className="text-[#F0EA75]" />
            <span>TINH CHỈNH NHU CẦU XEM NHANH</span>
          </h2>
          <p className="text-[12px] text-[#87899D] mt-0.5">
            Chọn nhanh thời lượng, năm phát hành, thể loại hoặc tâm trạng để lọc
            lại danh sách gợi ý phù hợp ngay lúc này.
          </p>
        </div>

        {hasAnyFilter && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onReset}
            disabled={isLoading}
          >
            <RotateCcw size={13} />
            <span>Đặt lại</span>
          </Button>
        )}
      </div>

      <div className="space-y-3">
        {/* Runtime, Year & Discovery */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#87899D] mr-1">
            THỜI LƯỢNG & KHÁM PHÁ:
          </span>
          <button
            type="button"
            onClick={() =>
              onApply({
                ...activeCritique,
                maxRuntimeMinutes:
                  activeCritique.maxRuntimeMinutes === 95 ? undefined : 95,
              })
            }
            className={chipClass(activeCritique.maxRuntimeMinutes === 95)}
          >
            ≤ 95 phút
          </button>
          <button
            type="button"
            onClick={() =>
              onApply({
                ...activeCritique,
                maxRuntimeMinutes:
                  activeCritique.maxRuntimeMinutes === 120 ? undefined : 120,
              })
            }
            className={chipClass(activeCritique.maxRuntimeMinutes === 120)}
          >
            ≤ 120 phút
          </button>
          <button
            type="button"
            onClick={() =>
              onApply({
                ...activeCritique,
                minYear: activeCritique.minYear === 2018 ? undefined : 2018,
              })
            }
            className={chipClass(activeCritique.minYear === 2018)}
          >
            ≥ 2018
          </button>
          <button
            type="button"
            onClick={() =>
              onApply({
                ...activeCritique,
                minYear: activeCritique.minYear === 2010 ? undefined : 2010,
              })
            }
            className={chipClass(activeCritique.minYear === 2010)}
          >
            ≥ 2010
          </button>
          <button
            type="button"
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
            Hidden Gem
          </button>
        </div>

        {/* Genres */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#87899D] mr-1">
            THỂ LOẠI:
          </span>
          {CRITIQUE_GENRES.map((genre) => (
            <button
              key={genre}
              type="button"
              onClick={() =>
                onApply({
                  ...activeCritique,
                  genre: activeCritique.genre === genre ? undefined : genre,
                })
              }
              className={chipClass(activeCritique.genre === genre)}
            >
              {genre}
            </button>
          ))}
        </div>

        {/* Moods */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#87899D] mr-1">
            TÂM TRẠNG:
          </span>
          {CRITIQUE_MOODS.map(({ mood, label }) => (
            <button
              key={mood}
              type="button"
              onClick={() =>
                onApply({
                  ...activeCritique,
                  mood: activeCritique.mood === mood ? undefined : mood,
                })
              }
              className={chipClass(activeCritique.mood === mood)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {relaxedConstraints.length > 0 && (
        <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-[4px] border border-[#F0EA75]/40 bg-[#F0EA75]/10 text-[12px] text-[#F0EA75]">
          <Sparkles size={15} className="shrink-0 mt-0.5" />
          <span>{formatRelaxedMessage(relaxedConstraints)}</span>
        </div>
      )}
    </section>
  );
};
