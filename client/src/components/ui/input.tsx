import * as React from 'react';
import { cn } from '@/lib/utils';

const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, type, ...props }, ref) => {
  return (
    <input
      type={type}
      className={cn(
        'flex h-11 w-full rounded-[10px] border border-white/[0.08] bg-[#070709] px-3.5 py-2 text-[14px] text-[#F4F1EA] placeholder:text-[#6A6D78] transition-colors focus-visible:outline-none focus-visible:border-[#F4F1EA] disabled:cursor-not-allowed disabled:opacity-40',
        className
      )}
      ref={ref}
      {...props}
    />
  );
});
Input.displayName = 'Input';

export { Input };
