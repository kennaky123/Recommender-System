import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, Star } from 'lucide-react';
import { completeOnboarding } from '@/api';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/context/AuthContext';
import { useOnboardingCandidatesQuery } from '@/hooks/useVodQueries';
import {
  applyImageFallbackOnce,
  MOOD_VI_LABELS,
  resolveCinemaImage,
} from '@/lib/cinemaFormat';
import { vodQueryKeys } from '@/lib/queryClient';
import {
  buildOnboardingSubmitPayload,
  canAdvanceOnboardingStep,
  canCompleteOnboarding,
  canSkipOnboarding,
  ONBOARDING_MIN_GENRES,
  ONBOARDING_STEPS,
  type OnboardingStep,
} from '@/lib/secondaryPagesHelpers';
import { cn } from '@/lib/utils';
import { setAuthUser } from '@/store/redux/authSlice';
import { useAppDispatch } from '@/store/redux/hooks';
import type { MoodTag } from '@/types';

const FALLBACK_GENRES = [
  'Sci-Fi',
  'Action',
  'Drama',
  'Adventure',
  'Thriller',
  'Animation',
  'Comedy',
  'Horror',
];

const FALLBACK_MOODS: MoodTag[] = [
  'mind-bending',
  'epic',
  'intense',
  'dramatic',
  'fun',
  'calm',
];

interface OnboardingModalProps {
  open: boolean;
  onClose: () => void;
}

export const OnboardingModal: React.FC<OnboardingModalProps> = ({
  open,
  onClose,
}) => {
  const dispatch = useAppDispatch();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { data, isPending } = useOnboardingCandidatesQuery(open);

  const [step, setStep] = useState<OnboardingStep>(1);
  const [selectedGenres, setSelectedGenres] = useState<string[]>([]);
  const [selectedMood, setSelectedMood] = useState<Exclude<
    MoodTag,
    'all'
  > | null>(null);
  const [ratingsByMovie, setRatingsByMovie] = useState<Record<number, number>>(
    {}
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setStep(1);
      setErrorMessage(null);
    }
  }, [open]);

  const availableGenres = data?.availableGenres ?? FALLBACK_GENRES;
  const availableMoods = (data?.availableMoods ?? FALLBACK_MOODS).filter(
    (m): m is Exclude<MoodTag, 'all'> => m !== 'all'
  );
  const candidates = data?.candidates ?? [];

  const currentStepConfig =
    ONBOARDING_STEPS.find((s) => s.step === step) ?? ONBOARDING_STEPS[0];

  const ratedCount = useMemo(
    () => Object.keys(ratingsByMovie).length,
    [ratingsByMovie]
  );

  const completeMutation = useMutation({
    mutationFn: completeOnboarding,
    onSuccess: (res) => {
      dispatch(
        setAuthUser({
          ...(user ?? { email: '' }),
          ...res.profile,
          email: res.profile.email || user?.email || '',
        })
      );
      queryClient.invalidateQueries({
        queryKey: vodQueryKeys.recommendationsRoot(),
      });
      queryClient.invalidateQueries({
        queryKey: vodQueryKeys.userProfileRoot(),
      });
      queryClient.invalidateQueries({ queryKey: vodQueryKeys.authMe() });
      onClose();
    },
    onError: (err) => {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Không thể lưu thiết lập lúc này. Vui lòng thử lại.'
      );
    },
  });

  const toggleGenre = (genre: string) => {
    setErrorMessage(null);
    setSelectedGenres((prev) =>
      prev.includes(genre) ? prev.filter((g) => g !== genre) : [...prev, genre]
    );
  };

  const toggleMovieRating = (movieId: number, stars: number) => {
    setErrorMessage(null);
    setRatingsByMovie((prev) => {
      if (prev[movieId] === stars) {
        const next = { ...prev };
        delete next[movieId];
        return next;
      }
      return { ...prev, [movieId]: stars };
    });
  };

  const handleSkip = () => {
    if (!canSkipOnboarding(completeMutation.isPending)) return;
    setErrorMessage(null);
    completeMutation.mutate(
      buildOnboardingSubmitPayload({
        skipped: true,
        selectedGenres: [],
        selectedMood: null,
        ratingsByMovie: {},
      })
    );
  };

  const handleNext = () => {
    if (
      step === 1 &&
      !canAdvanceOnboardingStep(1, selectedGenres.length)
    ) {
      setErrorMessage(
        `Hãy chọn ít nhất ${ONBOARDING_MIN_GENRES} thể loại yêu thích để tiếp tục.`
      );
      return;
    }
    setErrorMessage(null);
    if (step === 1) setStep(2);
    else if (step === 2) setStep(3);
  };

  const handleBack = () => {
    setErrorMessage(null);
    if (step === 3) setStep(2);
    else if (step === 2) setStep(1);
  };

  const handleComplete = () => {
    if (selectedGenres.length < ONBOARDING_MIN_GENRES) {
      setErrorMessage(
        `Hãy chọn ít nhất ${ONBOARDING_MIN_GENRES} thể loại yêu thích để bắt đầu.`
      );
      setStep(1);
      return;
    }
    if (!canCompleteOnboarding(selectedGenres.length, completeMutation.isPending)) {
      return;
    }
    setErrorMessage(null);
    completeMutation.mutate(
      buildOnboardingSubmitPayload({
        skipped: false,
        selectedGenres,
        selectedMood,
        ratingsByMovie,
      })
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen && canSkipOnboarding(completeMutation.isPending)) {
          handleSkip();
        }
      }}
    >
      <DialogContent className="bg-[#070709]/85 backdrop-blur-sm items-center justify-center p-4 overflow-y-auto">
        <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-6 sm:p-8 shadow-2xl space-y-6">
          <DialogHeader className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* 3-step Progress Dots */}
              <div
                aria-label="Tiến trình thiết lập"
                className="flex items-center gap-2"
              >
                {ONBOARDING_STEPS.map((item, idx) => {
                  const isCurrent = item.step === step;
                  const isPast = item.step < step;
                  return (
                    <React.Fragment key={item.step}>
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            'w-6 h-6 rounded-full border text-[12px] font-semibold tabular-nums inline-flex items-center justify-center transition-colors',
                            isCurrent
                              ? 'bg-[#F4F1EA] text-[#070709] border-[#F4F1EA]'
                              : isPast
                                ? 'bg-[#E5C158]/20 text-[#E5C158] border-[#E5C158]/50'
                                : 'bg-[#070709] text-[#A3A6B1] border-white/20'
                          )}
                        >
                          {isPast ? <Check size={12} strokeWidth={2.5} /> : item.step}
                        </span>
                        <span
                          className={cn(
                            'text-[12px] font-medium hidden sm:inline',
                            isCurrent
                              ? 'text-[#F4F1EA]'
                              : isPast
                                ? 'text-[#E5C158]'
                                : 'text-[#6A6D78]'
                          )}
                        >
                          {item.label}
                        </span>
                      </div>
                      {idx < ONBOARDING_STEPS.length - 1 && (
                        <span
                          aria-hidden="true"
                          className={cn(
                            'w-5 h-[1px]',
                            isPast ? 'bg-[#E5C158]/50' : 'bg-white/20'
                          )}
                        />
                      )}
                    </React.Fragment>
                  );
                })}
              </div>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!canSkipOnboarding(completeMutation.isPending)}
                onClick={handleSkip}
                className="text-[#A3A6B1] hover:text-[#F4F1EA]"
              >
                Bỏ qua lúc này
              </Button>
            </div>

            <div className="space-y-1.5">
              <DialogTitle className="font-display text-[22px] sm:text-[26px] font-bold tracking-[-0.02em] text-[#F4F1EA]">
                {currentStepConfig.title}
              </DialogTitle>
              <DialogDescription className="text-[14px] text-[#A3A6B1] leading-relaxed">
                {currentStepConfig.description}
              </DialogDescription>
            </div>
          </DialogHeader>

          {/* Step 1: Genres */}
          {step === 1 && (
            <section className="space-y-4">
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-[#A3A6B1]">
                  Chọn các thể loại bạn thích xem nhất
                </span>
                <span
                  className={cn(
                    'tabular-nums font-medium',
                    selectedGenres.length >= ONBOARDING_MIN_GENRES
                      ? 'text-[#E5C158]'
                      : 'text-[#A3A6B1]'
                  )}
                >
                  Đã chọn {selectedGenres.length} (tối thiểu {ONBOARDING_MIN_GENRES})
                </span>
              </div>
              <div className="flex flex-wrap gap-2.5">
                {availableGenres.map((genre) => {
                  const active = selectedGenres.includes(genre);
                  return (
                    <button
                      key={genre}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleGenre(genre)}
                      className={cn(
                        'inline-flex items-center gap-1.5 px-4 py-2 rounded-full border text-[13px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]',
                        active
                          ? 'border-[#F4F1EA] bg-[#F4F1EA] text-[#070709]'
                          : 'border-white/[0.08] bg-[#070709] text-[#A3A6B1] hover:border-white/[0.22] hover:text-[#F4F1EA]'
                      )}
                    >
                      {active && <Check size={14} strokeWidth={2.5} />}
                      <span>{genre}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Step 2: Mood */}
          {step === 2 && (
            <section className="space-y-4">
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-[#A3A6B1]">
                  Tâm trạng xem phim ưa thích (tùy chọn)
                </span>
                {selectedMood && (
                  <span className="text-[#E5C158] font-medium">
                    {MOOD_VI_LABELS[selectedMood]}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-2.5">
                {availableMoods.map((mood) => {
                  const active = selectedMood === mood;
                  return (
                    <button
                      key={mood}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSelectedMood(active ? null : mood)}
                      className={cn(
                        'px-4 py-2 rounded-full border text-[13px] font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]',
                        active
                          ? 'border-[#F4F1EA] bg-[#F4F1EA] text-[#070709]'
                          : 'border-white/[0.08] bg-[#070709] text-[#A3A6B1] hover:border-white/[0.22] hover:text-[#F4F1EA]'
                      )}
                    >
                      {MOOD_VI_LABELS[mood] ?? mood}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Step 3: Quick Rate 3-5 Movies with 2:3 Posters */}
          {step === 3 && (
            <section className="space-y-4">
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-[#A3A6B1]">
                  Chạm sao để chấm nhanh (không bắt buộc)
                </span>
                <span className="text-[#F4F1EA] font-medium tabular-nums">
                  Đã chấm {ratedCount} phim
                </span>
              </div>

              {isPending ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="space-y-2">
                      <Skeleton className="aspect-[2/3] w-full rounded-[8px] bg-[#14151B]" />
                      <Skeleton className="h-4 w-3/4 rounded bg-[#14151B]" />
                    </div>
                  ))}
                </div>
              ) : candidates.length === 0 ? (
                <div className="rounded-[10px] border border-white/[0.08] bg-[#070709] p-5 text-center text-[13px] text-[#A3A6B1]">
                  Hiện chưa có gợi ý phim để chấm nhanh. Bạn vẫn có thể bấm
                  Hoàn tất &amp; Bắt đầu xem ngay.
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5">
                  {candidates.map((movie) => {
                    const userStars = ratingsByMovie[movie.id] ?? 0;
                    const posterSrc = resolveCinemaImage(movie.backdropUrl);
                    return (
                      <div key={movie.id} className="space-y-2">
                        <div
                          className={cn(
                            'aspect-[2/3] rounded-[8px] overflow-hidden bg-[#14151B] border transition-colors',
                            userStars > 0
                              ? 'border-[#E5C158]'
                              : 'border-white/[0.08]'
                          )}
                        >
                          <img
                            src={posterSrc}
                            alt={movie.title}
                            loading="lazy"
                            onError={(e) =>
                              applyImageFallbackOnce(e.currentTarget)
                            }
                            className="w-full h-full object-cover object-[50%_20%]"
                          />
                        </div>

                        <div className="space-y-1">
                          <div className="text-[13px] font-medium text-[#F4F1EA] line-clamp-1">
                            {movie.title}
                          </div>
                          {movie.year > 0 && (
                            <div className="text-[11px] text-[#6A6D78] tabular-nums">
                              {movie.year}
                            </div>
                          )}
                          <div className="flex items-center justify-between pt-0.5">
                            <div className="flex items-center gap-0.5">
                              {[1, 2, 3, 4, 5].map((star) => {
                                const filled = star <= userStars;
                                return (
                                  <button
                                    key={star}
                                    type="button"
                                    aria-label={`Chấm ${star} sao cho ${movie.title}`}
                                    onClick={() =>
                                      toggleMovieRating(movie.id, star)
                                    }
                                    className="p-0.5 cursor-pointer transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA] rounded"
                                  >
                                    <Star
                                      size={14}
                                      className={
                                        filled
                                          ? 'text-[#E5C158]'
                                          : 'text-[#6A6D78] hover:text-[#A3A6B1]'
                                      }
                                      fill={filled ? 'currentColor' : 'none'}
                                    />
                                  </button>
                                );
                              })}
                            </div>
                            {userStars > 0 && (
                              <span className="text-[11px] font-semibold text-[#E5C158] tabular-nums">
                                {userStars}★
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-[10px] border border-[#E5484D]/50 bg-[#E5484D]/10 text-[12px] text-[#F4F1EA]"
            >
              {errorMessage}
            </div>
          )}

          <footer className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-white/[0.08]">
            <div>
              {step > 1 ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={completeMutation.isPending}
                  onClick={handleBack}
                >
                  <ArrowLeft size={14} strokeWidth={2} />
                  <span>Quay lại</span>
                </Button>
              ) : (
                <span className="text-[12px] text-[#6A6D78]">
                  Bạn có thể thay đổi sở thích bất cứ lúc nào trong Cài đặt.
                </span>
              )}
            </div>

            <div className="flex items-center gap-2.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!canSkipOnboarding(completeMutation.isPending)}
                onClick={handleSkip}
              >
                Bỏ qua lúc này
              </Button>

              {step < 3 ? (
                <Button
                  type="button"
                  variant="default"
                  size="default"
                  disabled={
                    step === 1 &&
                    !canAdvanceOnboardingStep(1, selectedGenres.length)
                  }
                  onClick={handleNext}
                >
                  <span>Tiếp tục</span>
                  <ArrowRight size={15} strokeWidth={2} />
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="default"
                  size="default"
                  disabled={
                    !canCompleteOnboarding(
                      selectedGenres.length,
                      completeMutation.isPending
                    )
                  }
                  onClick={handleComplete}
                >
                  {completeMutation.isPending
                    ? 'Đang lưu thiết lập...'
                    : 'Hoàn tất & Bắt đầu xem'}
                </Button>
              )}
            </div>
          </footer>
        </div>
      </DialogContent>
    </Dialog>
  );
};
