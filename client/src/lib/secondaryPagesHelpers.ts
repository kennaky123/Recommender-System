import type { MoodTag, PlaybackDevice, RecommendedMovie } from '../types';

export interface SearchFiltersState {
  q: string;
  genre: string;
  mediaType: 'all' | 'movie' | 'tv';
}

export const SEARCH_MEDIA_TYPE_OPTIONS: ReadonlyArray<{
  value: 'all' | 'movie' | 'tv';
  label: string;
}> = [
  { value: 'all', label: 'Tất cả' },
  { value: 'movie', label: 'Phim lẻ' },
  { value: 'tv', label: 'Phim bộ' },
];

export const SEARCH_GENRE_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  { value: 'ALL', label: 'Tất cả' },
  { value: 'SCI-FI', label: 'Sci-Fi' },
  { value: 'ACTION', label: 'Action' },
  { value: 'DRAMA', label: 'Drama' },
  { value: 'ADVENTURE', label: 'Adventure' },
  { value: 'COMEDY', label: 'Comedy' },
  { value: 'ANIMATION', label: 'Animation' },
  { value: 'THRILLER', label: 'Thriller' },
  { value: 'HORROR', label: 'Horror' },
  { value: 'ROMANCE', label: 'Romance' },
];

export function normalizeSearchFilters(raw: {
  q?: string;
  genre?: string;
  mediaType?: string;
}): SearchFiltersState {
  const mediaType: 'all' | 'movie' | 'tv' =
    raw.mediaType === 'movie' || raw.mediaType === 'tv'
      ? raw.mediaType
      : 'all';
  const genre =
    typeof raw.genre === 'string' && raw.genre.trim().length > 0
      ? raw.genre.trim()
      : 'ALL';
  const q = typeof raw.q === 'string' ? raw.q : '';
  return { q, genre, mediaType };
}

export function shouldSyncExternalSearchQuery(
  incomingUrlQuery: string,
  lastCommittedQuery: string,
  isClearPending = false
): boolean {
  if (isClearPending) return false;
  return incomingUrlQuery !== lastCommittedQuery;
}

export function needsDbEnsure(movie: Pick<RecommendedMovie, 'id'>): boolean {
  return movie.id <= 0;
}

export interface SettingsDeviceOption {
  value: PlaybackDevice;
  title: string;
  description: string;
}

export const SETTINGS_DEVICE_OPTIONS: ReadonlyArray<SettingsDeviceOption> = [
  {
    value: 'CABIN DISPLAY 8K',
    title: 'Màn hình Cabin 8K',
    description: 'Ưu tiên phim độ phân giải cao và khung hình hoành tráng.',
  },
  {
    value: 'CREW TABLET',
    title: 'Máy tính bảng',
    description: 'Tối ưu nhịp gọn, thời lượng vừa vặn khi di chuyển.',
  },
  {
    value: 'SPACE-X VR HEADSET',
    title: 'Kính rạp VR',
    description: 'Trải nghiệm rạp chiếu cá nhân đắm chìm.',
  },
];

export interface ResolvedProfileDisplay {
  displayName: string;
  subtitle: string;
  avatarUrl: string | null;
  preferredGenres: string[];
  preferredMoods: Exclude<MoodTag, 'all'>[];
}

interface ProfileLike {
  name?: string | null;
  email?: string | null;
  avatarUrl?: string | null;
  preferredGenres?: string[];
  preferredMoods?: MoodTag[];
}

export function resolveProfileDisplay(
  isAuthenticated: boolean,
  profile?: ProfileLike,
  authUser?: ProfileLike | null
): ResolvedProfileDisplay {
  if (!isAuthenticated) {
    return {
      displayName: 'Khách',
      subtitle: 'Đăng nhập để đồng bộ lịch sử xem và danh sách phim',
      avatarUrl: null,
      preferredGenres: [],
      preferredMoods: [],
    };
  }

  const rawName = (profile?.name?.trim() || authUser?.name?.trim()) ?? '';
  const rawEmail = (profile?.email?.trim() || authUser?.email?.trim()) ?? '';
  const rawAvatar =
    (profile?.avatarUrl?.trim() || authUser?.avatarUrl?.trim()) ?? '';
  const rawGenres = profile?.preferredGenres ?? authUser?.preferredGenres;
  const rawMoods = profile?.preferredMoods ?? authUser?.preferredMoods;
  const preferredGenres = Array.isArray(rawGenres)
    ? rawGenres.filter((g) => typeof g === 'string' && g.trim().length > 0)
    : [];
  const preferredMoods = Array.isArray(rawMoods)
    ? rawMoods.filter(
        (m): m is Exclude<MoodTag, 'all'> =>
          typeof m === 'string' && m !== 'all'
      )
    : [];

  return {
    displayName: rawName.length > 0 ? rawName : 'Người xem',
    subtitle: rawEmail,
    avatarUrl: rawAvatar.length > 0 ? rawAvatar : null,
    preferredGenres,
    preferredMoods,
  };
}

export function formatRatedDateVi(isoDate?: string | null): string {
  if (!isoDate) return '';
  const ms = Date.parse(isoDate);
  if (Number.isNaN(ms)) return '';
  const d = new Date(ms);
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
}

export const ONBOARDING_MIN_GENRES = 2 as const;

export type OnboardingStep = 1 | 2 | 3;

export const ONBOARDING_STEPS: ReadonlyArray<{
  step: OnboardingStep;
  label: string;
  title: string;
  description: string;
}> = [
  {
    step: 1,
    label: 'Thể loại',
    title: 'Bạn thích thể loại phim nào?',
    description:
      'Chọn ít nhất 2 thể loại yêu thích để trang chủ ưu tiên đúng gu ngay từ lần đầu.',
  },
  {
    step: 2,
    label: 'Tâm trạng',
    title: 'Nhịp phim bạn thường chọn',
    description:
      'Chọn một tâm trạng chủ đạo cho hôm nay hoặc bỏ qua bước này nếu muốn xem đa dạng.',
  },
  {
    step: 3,
    label: 'Đánh giá nhanh',
    title: 'Chấm nhanh vài bộ phim quen thuộc',
    description:
      'Chạm vào số sao cho những phim bạn đã xem để tinh chỉnh gợi ý chính xác hơn.',
  },
];

export function canAdvanceOnboardingStep(
  step: OnboardingStep,
  selectedGenresCount: number
): boolean {
  if (step === 1) return selectedGenresCount >= ONBOARDING_MIN_GENRES;
  if (step === 2) return true;
  return false;
}

export function canCompleteOnboarding(
  selectedGenresCount: number,
  isSubmitting: boolean
): boolean {
  return selectedGenresCount >= ONBOARDING_MIN_GENRES && !isSubmitting;
}

export function canSkipOnboarding(isSubmitting: boolean): boolean {
  return !isSubmitting;
}

export function buildOnboardingSubmitPayload(input: {
  skipped: boolean;
  selectedGenres: string[];
  selectedMood: Exclude<MoodTag, 'all'> | null;
  ratingsByMovie: Record<number, number>;
}): {
  skipped: boolean;
  preferredGenres: string[];
  preferredMoods: MoodTag[];
  ratings: Array<{ movieId: number; rating: number }>;
} {
  if (input.skipped) {
    return {
      skipped: true,
      preferredGenres: [],
      preferredMoods: [],
      ratings: [],
    };
  }

  return {
    skipped: false,
    preferredGenres: [...input.selectedGenres],
    preferredMoods: input.selectedMood ? [input.selectedMood] : [],
    ratings: Object.entries(input.ratingsByMovie).map(([id, rating]) => ({
      movieId: Number(id),
      rating,
    })),
  };
}
