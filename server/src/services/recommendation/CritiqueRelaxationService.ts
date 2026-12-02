import { MoodTag } from '../../domain/types';
import { MmrDiversityReranker, MmrScoredCandidate } from './MmrDiversityReranker';

export interface CritiqueCandidate {
  id: number;
  genres: string[];
  moods: string[];
  runtimeMinutes: number;
  year: number;
  isHiddenGem: boolean;
  score: number;
  primaryGenre?: string;
  tfidfVector?: Map<string, number>;
}

export interface CritiqueConstraints {
  genre?: string;
  mood?: MoodTag;
  maxRuntimeMinutes?: number;
  minYear?: number;
  preferHiddenGem?: boolean;
}

export interface CritiqueFilterResult<T extends CritiqueCandidate> {
  matched: T[];
  relaxedConstraints: string[];
  totalMatchedBeforeRelax: number;
}

export interface CritiqueRelaxationResult<T extends CritiqueCandidate> {
  items: T[];
  relaxedConstraints: string[];
  totalMatchedBeforeRelax: number;
}

/**
 * Single Responsibility: enforces hard critique filters with 4-step Minimal Constraint Relaxation
 * so extreme user constraints never return an empty result set.
 */
export class CritiqueRelaxationService {
  private readonly mmrReranker: MmrDiversityReranker;

  public constructor(mmrReranker: MmrDiversityReranker = new MmrDiversityReranker()) {
    this.mmrReranker = mmrReranker;
  }

  private matches(candidate: CritiqueCandidate, active: CritiqueConstraints): boolean {
    if (active.genre && active.genre.trim() !== '' && active.genre.trim().toUpperCase() !== 'ALL') {
      const targetGenre = active.genre.trim().toLowerCase();
      const hasGenre = candidate.genres.some(
        (g) => g.trim().toLowerCase() === targetGenre
      );
      if (!hasGenre) return false;
    }

    if (active.mood && active.mood !== 'all') {
      if (!candidate.moods.includes(active.mood)) {
        return false;
      }
    }

    if (
      active.maxRuntimeMinutes !== undefined &&
      candidate.runtimeMinutes > active.maxRuntimeMinutes
    ) {
      return false;
    }

    if (active.minYear !== undefined && candidate.year < active.minYear) {
      return false;
    }

    if (active.preferHiddenGem === true && !candidate.isHiddenGem) {
      return false;
    }

    return true;
  }

  public filterWithRelaxation<T extends CritiqueCandidate>(
    candidates: T[],
    critique: CritiqueConstraints,
    minTarget = 4
  ): CritiqueFilterResult<T> {
    const active: CritiqueConstraints = { ...critique };
    let matched = candidates.filter((c) => this.matches(c, active));
    const totalMatchedBeforeRelax = matched.length;

    if (matched.length >= minTarget || candidates.length === 0) {
      return {
        matched,
        relaxedConstraints: [],
        totalMatchedBeforeRelax,
      };
    }

    const relaxedConstraints: string[] = [];

    // Step 1: Drop preferHiddenGem restriction
    if (active.preferHiddenGem === true) {
      active.preferHiddenGem = false;
      relaxedConstraints.push(
        'Đã mở rộng sang cả phim phổ biến ngoài nhóm Khám phá mới'
      );
      matched = candidates.filter((c) => this.matches(c, active));
      if (matched.length >= minTarget) {
        return { matched, relaxedConstraints, totalMatchedBeforeRelax };
      }
    }

    // Step 2: Shift minYear back by 5 years up to 2 times
    if (active.minYear !== undefined) {
      for (let step = 0; step < 2; step += 1) {
        active.minYear -= 5;
        matched = candidates.filter((c) => this.matches(c, active));
        if (matched.length >= minTarget) {
          break;
        }
      }
      relaxedConstraints.push(
        `Đã mở rộng năm phát hành từ ${active.minYear} trở lại đây`
      );
      if (matched.length >= minTarget) {
        return { matched, relaxedConstraints, totalMatchedBeforeRelax };
      }
    }

    // Step 3: Expand maxRuntimeMinutes by +25 minutes
    if (active.maxRuntimeMinutes !== undefined) {
      active.maxRuntimeMinutes += 25;
      relaxedConstraints.push(
        `Đã mở rộng thời lượng lên <= ${active.maxRuntimeMinutes} phút để có thêm lựa chọn phù hợp`
      );
      matched = candidates.filter((c) => this.matches(c, active));
      if (matched.length >= minTarget) {
        return { matched, relaxedConstraints, totalMatchedBeforeRelax };
      }
    }

    // Step 4: Keep primary genre & mood, remove year & runtime bounds
    if (active.minYear !== undefined || active.maxRuntimeMinutes !== undefined) {
      active.minYear = undefined;
      active.maxRuntimeMinutes = undefined;
      relaxedConstraints.push(
        'Đã giữ thể loại/tâm trạng chính và bỏ giới hạn năm phát hành & thời lượng'
      );
      matched = candidates.filter((c) => this.matches(c, active));
      if (matched.length >= minTarget) {
        return { matched, relaxedConstraints, totalMatchedBeforeRelax };
      }
    }

    // Safety fallback: guarantee non-empty results when catalog is non-empty
    if (matched.length === 0) {
      if (active.genre && active.genre.trim() !== '') {
        matched = candidates.filter((c) =>
          this.matches(c, { genre: active.genre })
        );
      }
      if (matched.length === 0 && active.mood && active.mood !== 'all') {
        matched = candidates.filter((c) =>
          this.matches(c, { mood: active.mood })
        );
      }
      if (matched.length === 0) {
        matched = [...candidates];
      }
      relaxedConstraints.push(
        'Đã mở rộng toàn bộ bộ lọc để đảm bảo luôn có gợi ý phù hợp'
      );
    }

    return {
      matched,
      relaxedConstraints,
      totalMatchedBeforeRelax,
    };
  }

  public applyWithRelaxation<T extends CritiqueCandidate>(
    candidates: T[],
    critique: CritiqueConstraints,
    limit = 12
  ): CritiqueRelaxationResult<T> {
    if (limit <= 0 || candidates.length === 0) {
      return {
        items: [],
        relaxedConstraints: [],
        totalMatchedBeforeRelax: 0,
      };
    }

    const minTarget = Math.min(4, Math.max(1, limit));
    const { matched, relaxedConstraints, totalMatchedBeforeRelax } =
      this.filterWithRelaxation(candidates, critique, minTarget);

    const sorted = [...matched].sort((a, b) => b.score - a.score || a.id - b.id);
    const originalById = new Map<number, T>();
    const mmrInput: MmrScoredCandidate[] = [];

    for (const item of sorted) {
      if (!originalById.has(item.id)) {
        originalById.set(item.id, item);
        mmrInput.push({
          movieId: item.id,
          primaryGenre: item.primaryGenre ?? item.genres[0] ?? '',
          genres: item.genres,
          relevance: item.score,
          tfidfVector: item.tfidfVector ?? new Map<string, number>(),
        });
      }
    }

    const reranked = this.mmrReranker.rerank(
      mmrInput,
      limit,
      MmrDiversityReranker.DEFAULT_LAMBDA_REL
    );
    const items = reranked
      .map((entry) => originalById.get(entry.movieId))
      .filter((item): item is T => item !== undefined);

    return {
      items,
      relaxedConstraints,
      totalMatchedBeforeRelax,
    };
  }
}
