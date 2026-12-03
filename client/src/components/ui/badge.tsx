import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-[4px] border px-2 py-0.5 text-[11px] font-medium transition-colors',
  {
    variants: {
      variant: {
        default: 'border-[#F4F1EA] bg-[#F4F1EA] text-[#070709] font-semibold',
        outline: 'border-white/15 bg-transparent text-[#F4F1EA]',
        gold: 'border-[#E5C158]/40 bg-[#E5C158]/15 text-[#E5C158] font-semibold',
        secondary: 'border-white/[0.08] bg-[#14151B] text-[#A3A6B1]',
        pill: 'rounded-full border-white/10 bg-white/[0.06] px-3 py-1 text-[12px] text-[#E6E3DA]',
      },
    },
    defaultVariants: {
      variant: 'outline',
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export { Badge, badgeVariants };
