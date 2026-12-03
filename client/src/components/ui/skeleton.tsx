import { cn } from '@/lib/utils';

function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'animate-pulse rounded-[8px] bg-[#14151B] border border-white/[0.05]',
        className
      )}
      {...props}
    />
  );
}

export { Skeleton };
