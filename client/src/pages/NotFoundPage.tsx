import React from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';

export const NotFoundPage: React.FC = () => {
  const navigate = useNavigate();

  return (
    <div className="min-h-[80vh] flex items-center justify-center px-4 pt-20">
      <div className="max-w-md w-full rounded-[12px] border border-white/[0.08] bg-[#0D0E12] p-8 text-center space-y-4">
        <h1 className="font-display text-[24px] font-bold tracking-[-0.02em] text-[#F4F1EA]">
          404 — Không tìm thấy nội dung
        </h1>
        <p className="text-[14px] text-[#A3A6B1] leading-relaxed">
          Đường dẫn bạn truy cập không tồn tại hoặc bộ phim đã được chuyển sang
          mục khác.
        </p>
        <div className="pt-2">
          <Button
            type="button"
            variant="default"
            size="lg"
            onClick={() => navigate({ to: '/' })}
          >
            Về trang chủ
          </Button>
        </div>
      </div>
    </div>
  );
};
