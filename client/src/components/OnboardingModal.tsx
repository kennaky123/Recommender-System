import React, { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Sparkles, Star } from 'lucide-react';
import { completeOnboarding } from '@/api';
import { Badge } from '@/components/ui/badge';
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
import { vodQueryKeys } from '@/lib/queryClient';
import { setAuthUser } from '@/store/redux/authSlice';
import { useAppDispatch } from '@/store/redux/hooks';
import { MoodTag } from '@/types';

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

const MOOD_LABELS: Record<Exclude<MoodTag, 'all'>, string> = {
  'mind-bending': 'Xoắn não & Bí ẩn',
  epic: 'Hoành tráng',
  intense: 'Kịch tính cao',
  dramatic: 'Chiều sâu cảm xúc',
  fun: 'Vui tươi & Nhẹ nhàng',
  calm: 'Thư giãn',
};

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

  const [selectedGenres, setSelectedGenres] = useState<string[]>([]);
  const [selectedMood, setSelectedMood] = useState<MoodTag | null>(null);
  const [ratingsByMovie, setRatingsByMovie] = useState<Record<number, number>>(
    {}
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const availableGenres = data?.availableGenres ?? FALLBACK_GENRES;
  const availableMoods = (data?.availableMoods ?? FALLBACK_MOODS).filter(
    (m): m is Exclude<MoodTag, 'all'> => m !== 'all'
  );
  const candidates = data?.candidates ?? [];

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

  const handleComplete = () => {
    if (selectedGenres.length < 2) {
      setErrorMessage('Hãy chọn ít nhất 2 thể loại yêu thích để bắt đầu.');
      return;
    }
    const ratings = Object.entries(ratingsByMovie).map(([id, rating]) => ({
      movieId: Number(id),
      rating,
    }));
    completeMutation.mutate({
      skipped: false,
      preferredGenres: selectedGenres,
      preferredMoods: selectedMood ? [selectedMood] : [],
      ratings,
    });
  };

  const handleSkip = () => {
    completeMutation.mutate({
      skipped: true,
      preferredGenres: [],
      preferredMoods: [],
      ratings: [],
    });
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && handleSkip()}>
      <DialogContent className="bg-[#04060D]/85 backdrop-blur-sm items-center justify-center p-4 overflow-y-auto">
        <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-[6px] border border-[#373B47] bg-[#0B1023] p-6 sm:p-8 shadow-2xl space-y-6">
          <DialogHeader>
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-2 text-[#F0EA75] text-[11px] font-bold uppercase tracking-[0.14em]">
                <Sparkles size={14} />
                <span>CHÀO MỪNG LÊN TÀU SPACE-X VOD</span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={completeMutation.isPending}
                onClick={handleSkip}
                className="text-[#87899D] hover:text-white"
              >
                Bỏ qua lúc này
              </Button>
            </div>
            <DialogTitle className="text-[20px] sm:text-[22px] tracking-[0.04em] pt-1">
              Cá nhân hóa kho phim theo gu của bạn
            </DialogTitle>
            <DialogDescription className="text-[13px] text-[#B8C0D4]">
              Chọn ít nhất 2 thể loại yêu thích, tâm trạng ưa thích và chấm nhanh
              3–5 bộ phim quen thuộc để trang chủ gợi ý chuẩn ngay từ lần đầu.
            </DialogDescription>
          </DialogHeader>

          {/* Step 1: Genres */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-[12px] font-bold uppercase tracking-[0.1em] text-white">
                1. Chọn thể loại yêu thích (tối thiểu 2)
              </h3>
              <span className="text-[11px] text-[#F0EA75] font-semibold">
                Đã chọn {selectedGenres.length}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {availableGenres.map((genre) => {
                const active = selectedGenres.includes(genre);
                return (
                  <button
                    key={genre}
                    type="button"
                    onClick={() => toggleGenre(genre)}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[3px] border text-[12px] font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'border-[#F0EA75] bg-[#F0EA75] text-[#0B1023]'
                        : 'border-[#373B47] bg-[#060914] text-[#C8D0E0] hover:border-white hover:text-white'
                    }`}
                  >
                    {active && <Check size={13} strokeWidth={2.5} />}
                    <span>{genre}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Step 2: Mood */}
          <section className="space-y-2.5">
            <h3 className="text-[12px] font-bold uppercase tracking-[0.1em] text-white">
              2. Nhịp phim yêu thích hôm nay (tùy chọn)
            </h3>
            <div className="flex flex-wrap gap-2">
              {availableMoods.map((mood) => {
                const active = selectedMood === mood;
                return (
                  <button
                    key={mood}
                    type="button"
                    onClick={() => setSelectedMood(active ? null : mood)}
                    className={`px-3.5 py-1.5 rounded-[3px] border text-[12px] font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'border-[#F0EA75] bg-[#F0EA75]/15 text-[#F0EA75]'
                        : 'border-[#373B47] bg-[#060914] text-[#C8D0E0] hover:border-white hover:text-white'
                    }`}
                  >
                    {MOOD_LABELS[mood] ?? mood}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Step 3: Quick Rate 3-5 Movies */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[12px] font-bold uppercase tracking-[0.1em] text-white">
                3. Chấm điểm nhanh 3–5 phim bạn đã xem
              </h3>
              <span className="text-[11px] text-[#B8C0D4]">
                Đã chấm {ratedCount} phim
              </span>
            </div>

            {isPending ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-36 rounded-[4px]" />
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {candidates.map((movie) => {
                  const userStars = ratingsByMovie[movie.id] ?? 0;
                  return (
                    <div
                      key={movie.id}
                      className={`rounded-[4px] border overflow-hidden bg-[#060914] transition-colors ${
                        userStars > 0
                          ? 'border-[#F0EA75]'
                          : 'border-[#373B47]/80'
                      }`}
                    >
                      <div className="relative aspect-video bg-[#131A35]">
                        <img
                          src={movie.backdropUrl}
                          alt={movie.title}
                          loading="lazy"
                          onError={(e) => {
                            e.currentTarget.src = '/backdrops/interstellar.jpg';
                          }}
                          className="w-full h-full object-cover"
                        />
                        <div
                          className="absolute inset-0"
                          style={{
                            background:
                              'linear-gradient(180deg, rgba(6,9,20,0.15) 0%, rgba(6,9,20,0.92) 100%)',
                          }}
                        />
                        <div className="absolute bottom-2 left-2.5 right-2.5">
                          <div className="text-[12px] font-bold text-white line-clamp-1">
                            {movie.title}
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] text-[#B8C0D4] mt-0.5">
                            <span>{movie.year}</span>
                            <span>•</span>
                            <span className="truncate">
                              {movie.genres.slice(0, 2).join(' / ')}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="px-2.5 py-2 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          {[1, 2, 3, 4, 5].map((star) => {
                            const filled = star <= userStars;
                            return (
                              <button
                                key={star}
                                type="button"
                                aria-label={`Chấm ${star} sao cho ${movie.title}`}
                                onClick={() => toggleMovieRating(movie.id, star)}
                                className="p-0.5 cursor-pointer transition-transform hover:scale-110"
                              >
                                <Star
                                  size={15}
                                  className={
                                    filled
                                      ? 'text-[#F0EA75]'
                                      : 'text-[#5A6078] hover:text-[#B8C0D4]'
                                  }
                                  fill={filled ? 'currentColor' : 'none'}
                                />
                              </button>
                            );
                          })}
                        </div>
                        {userStars > 0 ? (
                          <Badge variant="gold" className="text-[10px]">
                            {userStars}★
                          </Badge>
                        ) : (
                          <span className="text-[10px] text-[#87899D]">
                            Chạm để chấm
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {errorMessage && (
            <div className="px-3.5 py-2.5 rounded-[3px] border border-red-400/50 bg-red-950/40 text-[12px] text-red-200">
              {errorMessage}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#373B47]">
            <span className="text-[11px] text-[#87899D]">
              Bạn luôn có thể thay đổi đánh giá và gu xem phim trong Cài đặt.
            </span>
            <div className="flex items-center gap-3">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={completeMutation.isPending}
                onClick={handleSkip}
              >
                Bỏ qua lúc này
              </Button>
              <Button
                type="button"
                variant="gold"
                size="sm"
                disabled={
                  selectedGenres.length < 2 || completeMutation.isPending
                }
                onClick={handleComplete}
              >
                {completeMutation.isPending
                  ? 'Đang lưu thiết lập...'
                  : 'Hoàn tất thiết lập'}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
