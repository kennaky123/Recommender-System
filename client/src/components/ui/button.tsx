import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-[13px] font-semibold tracking-normal transition-[color,background-color,border-color,transform,opacity] duration-200 motion-reduce:transition-none motion-reduce:active:scale-100 cursor-pointer disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F4F1EA] focus-visible:ring-offset-2 focus-visible:ring-offset-[#070709] active:scale-[0.98]',
  {
    variants: {
      variant: {
        default: 'bg-[#F4F1EA] text-[#070709] hover:bg-white',
        frosted:
          'bg-white/10 border border-white/15 text-[#F4F1EA] backdrop-blur-md hover:bg-white/15 hover:border-white/25',
        outline:
          'border border-white/15 bg-transparent text-[#F4F1EA] hover:border-white/30 hover:bg-white/5',
        secondary:
          'border border-white/[0.08] bg-[#0D0E12] text-[#A3A6B1] hover:border-white/[0.22] hover:text-[#F4F1EA]',
        ghost:
          'border border-transparent bg-transparent text-[#A3A6B1] hover:text-[#F4F1EA] hover:bg-white/5',
        gold: 'border border-[#E5C158]/40 bg-[#E5C158]/10 text-[#E5C158] hover:bg-[#E5C158]/20',
        destructive:
          'border border-[#E5484D]/50 bg-[#E5484D]/15 text-[#F4F1EA] hover:bg-[#E5484D]/25',
      },
      size: {
        default: 'h-10 px-5',
        sm: 'h-8 px-3.5 text-[12px]',
        lg: 'h-11 px-7 text-[14px]',
        icon: 'h-9 w-9 p-0',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  }
);
Button.displayName = 'Button';

export { Button, buttonVariants };
