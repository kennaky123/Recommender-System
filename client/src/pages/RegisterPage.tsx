import React, { useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, EyeOff, UserPlus } from 'lucide-react';
import { motion } from 'motion/react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useForm } from 'react-hook-form';
import { SpaceXWordmark } from '@/components/SpaceXWordmark';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/context/AuthContext';
import { CINEMA_FALLBACK_IMAGE } from '@/lib/cinemaFormat';
import { RegisterFormValues, registerSchema } from '@/schemas/authSchemas';

export const RegisterPage: React.FC = () => {
  const navigate = useNavigate();
  const { register: registerAccount } = useAuth();
  const [showPassword, setShowPassword] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<RegisterFormValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      name: '',
      email: '',
      password: '',
      confirmPassword: '',
    },
  });

  const onSubmit = async (values: RegisterFormValues) => {
    setServerError(null);
    try {
      await registerAccount({
        name: values.name,
        email: values.email,
        password: values.password,
      });
      navigate({ to: '/' });
    } catch (err) {
      setServerError(
        err instanceof Error
          ? err.message
          : 'Không thể tạo tài khoản lúc này. Vui lòng thử lại.'
      );
    }
  };

  return (
    <div className="relative min-h-[100dvh] bg-[#070709] flex items-center justify-center px-4 pt-20 pb-12 overflow-hidden">
      <img
        src={CINEMA_FALLBACK_IMAGE}
        alt=""
        aria-hidden="true"
        className="absolute inset-0 w-full h-full object-cover blur-2xl opacity-25 scale-105 pointer-events-none"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none bg-gradient-to-b from-[#070709]/65 via-[#070709]/75 to-[#070709]"
      />

      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2, ease: 'easeOut' }}
        className="relative z-10 w-full max-w-[420px]"
      >
        <Card className="w-full rounded-[12px] border border-white/[0.08] bg-[#0D0E12]/95 backdrop-blur-md p-7 shadow-2xl space-y-6">
          <div className="space-y-3">
            <SpaceXWordmark showCinemaTag />
            <div className="space-y-1">
              <h1 className="font-display text-[24px] font-bold tracking-[-0.02em] text-[#F4F1EA]">
                Tạo tài khoản
              </h1>
              <p className="text-[13px] text-[#A3A6B1] leading-relaxed">
                Lưu phim yêu thích và cá nhân hóa trải nghiệm xem ngay từ đầu.
              </p>
            </div>
          </div>

          <form
            onSubmit={handleSubmit(onSubmit)}
            noValidate
            className="space-y-4"
          >
            {serverError && (
              <div
                role="alert"
                className="px-3.5 py-2.5 rounded-[10px] border border-[#E5484D]/50 bg-[#E5484D]/10 text-[12px] text-[#F4F1EA]"
              >
                {serverError}
              </div>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="reg-name"
                className="block text-[12px] font-medium text-[#A3A6B1]"
              >
                Họ và tên
              </label>
              <Input
                id="reg-name"
                type="text"
                autoComplete="name"
                placeholder="Ví dụ: Minh Anh"
                {...register('name')}
              />
              {errors.name && (
                <p className="text-[12px] text-[#E5484D]">
                  {errors.name.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="reg-email"
                className="block text-[12px] font-medium text-[#A3A6B1]"
              >
                Email
              </label>
              <Input
                id="reg-email"
                type="email"
                autoComplete="email"
                placeholder="ten@example.com"
                {...register('email')}
              />
              {errors.email && (
                <p className="text-[12px] text-[#E5484D]">
                  {errors.email.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="reg-password"
                className="block text-[12px] font-medium text-[#A3A6B1]"
              >
                Mật khẩu
              </label>
              <div className="relative">
                <Input
                  id="reg-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="Tối thiểu 8 ký tự, 1 chữ hoa, 1 chữ số"
                  className="pr-11"
                  {...register('password')}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#A3A6B1] hover:text-[#F4F1EA] transition-colors cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
                >
                  {showPassword ? (
                    <EyeOff size={18} strokeWidth={1.75} />
                  ) : (
                    <Eye size={18} strokeWidth={1.75} />
                  )}
                </button>
              </div>
              {errors.password && (
                <p className="text-[12px] text-[#E5484D]">
                  {errors.password.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="reg-confirm"
                className="block text-[12px] font-medium text-[#A3A6B1]"
              >
                Xác nhận mật khẩu
              </label>
              <Input
                id="reg-confirm"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder="Nhập lại mật khẩu"
                {...register('confirmPassword')}
              />
              {errors.confirmPassword && (
                <p className="text-[12px] text-[#E5484D]">
                  {errors.confirmPassword.message}
                </p>
              )}
            </div>

            <Button
              type="submit"
              variant="default"
              size="lg"
              disabled={isSubmitting}
              className="w-full mt-1"
            >
              <UserPlus size={16} strokeWidth={2} />
              <span>
                {isSubmitting ? 'Đang tạo tài khoản...' : 'Tạo tài khoản'}
              </span>
            </Button>

            <div className="pt-4 border-t border-white/[0.08] flex items-center justify-between text-[13px] text-[#A3A6B1]">
              <span>Đã có tài khoản?</span>
              <Link
                to="/login"
                className="font-medium text-[#F4F1EA] hover:underline rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA]"
              >
                Đăng nhập
              </Link>
            </div>
          </form>
        </Card>
      </motion.div>
    </div>
  );
};
