import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, FastForward, MonitorPlay } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { DEVICE_SHORT_LABELS } from '@/lib/cinemaFormat';
import {
  buildTrailerEmbedUrl,
  buildVidLinkEmbedUrl,
  computeSimulatedProgress,
  parseVidLinkProgressMessage,
  PLAYER_HUD_IDLE_MS,
  PLAYER_PROGRESS_SAVED_NOTICE,
} from '@/lib/detailPlayerFormat';
import { trackTelemetryEvent } from '@/lib/telemetry';
import type { PlaybackDevice, RecommendedMovie } from '@/types';

export interface VidLinkPlayerModalProps {
  movie: RecommendedMovie;
  mode: 'watch' | 'trailer';
  season?: number;
  episode?: number;
  device: PlaybackDevice;
  onClose: () => void;
  onProgressSync: (
    movieId: number,
    progressSeconds: number,
    durationSeconds: number,
    season: number,
    episode: number
  ) => void;
}

export const VidLinkPlayerModal: React.FC<VidLinkPlayerModalProps> = ({
  movie,
  mode,
  season = 1,
  episode = 1,
  device,
  onClose,
  onProgressSync,
}) => {
  const [simulatedPct, setSimulatedPct] = useState(
    Math.round(movie.progressPercent ?? 15)
  );
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [hudVisible, setHudVisible] = useState(true);

  const hideTimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const hudPinnedRef = useRef(false);

  const embedUrl =
    mode === 'trailer'
      ? buildTrailerEmbedUrl(movie, season, episode)
      : buildVidLinkEmbedUrl(movie, season, episode);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHudHide = useCallback(() => {
    clearHideTimer();
    if (hudPinnedRef.current) {
      return;
    }
    hideTimerRef.current = window.setTimeout(() => {
      setHudVisible(false);
      hideTimerRef.current = null;
    }, PLAYER_HUD_IDLE_MS);
  }, [clearHideTimer]);

  const revealHud = useCallback(() => {
    setHudVisible(true);
    scheduleHudHide();
  }, [scheduleHudHide]);

  const showSavedNotice = useCallback(() => {
    setSavedNotice(PLAYER_PROGRESS_SAVED_NOTICE);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setSavedNotice(null);
      noticeTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    revealHud();
    return () => {
      clearHideTimer();
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, [clearHideTimer, revealHud]);

  useEffect(() => {
    if (mode === 'watch' && movie.id > 0) {
      trackTelemetryEvent({
        movieId: movie.id,
        sessionId: movie.sessionId,
        impressionId: movie.impressionId,
        eventType: 'play_start',
        contextPayload: { device },
      });
    }
  }, [device, mode, movie.id, movie.impressionId, movie.sessionId]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const parsed = parseVidLinkProgressMessage(
        event.origin,
        event.data,
        movie.runtimeMinutes * 60,
        season,
        episode
      );
      if (!parsed) return;

      onProgressSync(
        movie.id,
        parsed.watchedSeconds,
        parsed.durationSeconds,
        parsed.season,
        parsed.episode
      );
      showSavedNotice();
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [
    episode,
    movie.id,
    movie.runtimeMinutes,
    onProgressSync,
    season,
    showSavedNotice,
  ]);

  const handleSimulateProgress = () => {
    const res = computeSimulatedProgress(simulatedPct, movie.runtimeMinutes);
    setSimulatedPct(res.nextPercent);
    onProgressSync(movie.id, res.watchedSeconds, res.durationSeconds, season, episode);
    showSavedNotice();
    revealHud();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="bg-black text-[#F4F1EA] overflow-hidden p-0 border-0"
        onMouseMove={revealHud}
        onPointerDown={revealHud}
        onKeyDown={revealHud}
      >
        <div className="relative w-full h-full bg-black">
          <iframe
            src={embedUrl}
            title={movie.title}
            allowFullScreen
            allow="autoplay; encrypted-media; picture-in-picture"
            className="w-full h-full border-0 bg-black"
          />

          {!hudVisible && (
            <div
              aria-hidden="true"
              onMouseEnter={revealHud}
              onTouchStart={revealHud}
              className="absolute top-0 inset-x-0 z-20 h-6"
            />
          )}

          <div
            onMouseEnter={() => {
              hudPinnedRef.current = true;
              clearHideTimer();
              setHudVisible(true);
            }}
            onMouseLeave={() => {
              hudPinnedRef.current = false;
              scheduleHudHide();
            }}
            onFocusCapture={() => {
              hudPinnedRef.current = true;
              clearHideTimer();
              setHudVisible(true);
            }}
            onBlurCapture={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                hudPinnedRef.current = false;
                scheduleHudHide();
              }
            }}
            className={`absolute top-0 inset-x-0 z-30 flex items-center justify-between gap-3 px-4 sm:px-6 py-3.5 bg-gradient-to-b from-black/90 via-black/55 to-transparent transition-opacity duration-300 ${
              hudVisible
                ? 'opacity-100 pointer-events-auto'
                : 'opacity-0 pointer-events-none'
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <Button
                type="button"
                variant="frosted"
                size="sm"
                onClick={onClose}
                aria-label="Quay lại"
                className="shrink-0"
              >
                <ArrowLeft size={15} strokeWidth={2} />
                <span>Quay lại</span>
              </Button>

              <div className="min-w-0">
                <DialogTitle className="truncate text-[15px] sm:text-[17px]">
                  {movie.title}
                </DialogTitle>
                {movie.mediaType === 'tv' && mode === 'watch' && (
                  <span className="block text-[12px] text-[#A3A6B1] tabular-nums">
                    Mùa {season} · Tập {episode}
                  </span>
                )}
                {mode === 'trailer' && (
                  <span className="block text-[12px] text-[#A3A6B1]">
                    Trailer
                  </span>
                )}
                <DialogDescription className="sr-only">
                  Trình phát phim toàn màn hình cho {movie.title}
                </DialogDescription>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.08] px-3 py-1 text-[12px] font-medium text-[#F4F1EA]">
                <MonitorPlay size={13} className="text-[#A3A6B1]" />
                <span>{DEVICE_SHORT_LABELS[device]}</span>
              </span>

              {mode === 'watch' && (
                <Button
                  type="button"
                  variant="frosted"
                  size="sm"
                  onClick={handleSimulateProgress}
                  title="Lưu thủ công tiến độ xem (+25%)"
                >
                  <FastForward size={13} strokeWidth={2} />
                  <span>Đồng bộ +25%</span>
                </Button>
              )}
            </div>
          </div>

          {savedNotice && (
            <div
              role="status"
              className="pointer-events-none absolute bottom-6 left-1/2 -translate-x-1/2 z-30 inline-flex items-center gap-2 rounded-[10px] border border-white/15 bg-[#0D0E12]/90 backdrop-blur-md px-4 py-2 text-[13px] font-medium text-[#F4F1EA] shadow-[0_20px_40px_-12px_rgba(0,0,0,0.85)]"
            >
              <Check size={14} className="text-[#E5C158]" />
              <span>{savedNotice}</span>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};
