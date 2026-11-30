import { ExplanationCode } from '../../domain/types';

export interface ExplanationTemplateParams {
  anchorTitle?: string;
  sharedGenre?: string;
  genre?: string;
  communityRating?: number;
}

export interface ScoredSignalContribution {
  weight: number;
  score: number;
  explanationCode?: ExplanationCode;
  anchorTitle?: string;
  sharedGenre?: string;
  genre?: string;
  communityRating?: number;
  reason?: string;
  boost?: boolean;
}

const CODE_PRIORITY: Record<ExplanationCode, number> = {
  HIDDEN_GEM_DISCOVERY: 0,
  BECAUSE_RATED_HIGH: 1,
  ONBOARDING_MATCH: 2,
  PEERS_SIMILAR_TASTE: 3,
  CONTEXT_LATE_NIGHT: 4,
  CONTEXT_CABIN_8K: 5,
  POPULAR_BASELINE: 6,
};

/**
 * Single Responsibility: maps recommendation signal contributions to natural Vietnamese VOD explanations
 * without exposing algorithm jargon.
 */
export class MatchReasonExplainer {
  public explainCode(
    code: ExplanationCode,
    params: ExplanationTemplateParams = {}
  ): string {
    switch (code) {
      case 'BECAUSE_RATED_HIGH': {
        const title = params.anchorTitle ?? 'tác phẩm bạn yêu thích';
        const genreSuffix = params.sharedGenre ? ` (${params.sharedGenre})` : '';
        return `Vì bạn đánh giá cao ${title}${genreSuffix}`;
      }
      case 'PEERS_SIMILAR_TASTE':
        return 'Khán giả có gu tương đồng cũng yêu thích';
      case 'ONBOARDING_MATCH': {
        const genre = params.genre ?? 'yêu thích';
        return `Phù hợp với gu ${genre} bạn đã chọn`;
      }
      case 'CONTEXT_LATE_NIGHT':
        return 'Lựa chọn gọn nhẹ cho khung giờ tối muộn';
      case 'CONTEXT_CABIN_8K':
        return 'Tối ưu trải nghiệm màn hình lớn Cabin 8K';
      case 'HIDDEN_GEM_DISCOVERY':
        return 'Tác phẩm ít người biết nhưng được đánh giá cao';
      case 'POPULAR_BASELINE': {
        const rating = Number.isFinite(params.communityRating)
          ? Number(params.communityRating).toFixed(1)
          : '4.0';
        return `Được cộng đồng yêu thích (${rating}★)`;
      }
    }
  }

  public explainContribution(
    contributions: ScoredSignalContribution[],
    fallback?: { communityRating?: number }
  ): { code: ExplanationCode; text: string } {
    const hiddenGem = contributions.find(
      (c) => c.explanationCode === 'HIDDEN_GEM_DISCOVERY'
    );
    if (hiddenGem) {
      return {
        code: 'HIDDEN_GEM_DISCOVERY',
        text: this.explainCode('HIDDEN_GEM_DISCOVERY', hiddenGem),
      };
    }

    const candidates = contributions
      .filter(
        (c): c is ScoredSignalContribution & { explanationCode: ExplanationCode } =>
          c.explanationCode !== undefined &&
          Number.isFinite(c.weight * c.score)
      )
      .sort((a, b) => {
        const diff = b.weight * b.score - a.weight * a.score;
        if (Math.abs(diff) > 1e-12) return diff;
        return (
          CODE_PRIORITY[a.explanationCode] - CODE_PRIORITY[b.explanationCode]
        );
      });

    const winner = candidates[0];
    if (winner) {
      return {
        code: winner.explanationCode,
        text: this.explainCode(winner.explanationCode, {
          anchorTitle: winner.anchorTitle,
          sharedGenre: winner.sharedGenre,
          genre: winner.genre,
          communityRating: winner.communityRating ?? fallback?.communityRating,
        }),
      };
    }

    const fallbackRating = fallback?.communityRating ?? 4.0;
    return {
      code: 'POPULAR_BASELINE',
      text: this.explainCode('POPULAR_BASELINE', {
        communityRating: fallbackRating,
      }),
    };
  }

  public explain(
    contributions: ScoredSignalContribution[],
    _userRating?: number,
    communityRating?: number
  ): string {
    return this.explainContribution(contributions, { communityRating }).text;
  }
}
