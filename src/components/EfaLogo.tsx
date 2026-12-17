import React from 'react';
import { cn } from '@/lib/utils';

export function EfaMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={cn('size-7 shrink-0', className)}
      aria-hidden="true"
    >
      <rect width="64" height="64" rx="15" fill="#132A52" />
      {/* Beyaz geometrik E: sol gövde + üst kısa kol + orta kol + alt tam kol */}
      <path
        d="M17 15H37V23H26V28H42V36H26V41H48V49H17V15Z"
        fill="#FFFFFF"
      />
      {/* Sağ üst kobalt mavi kare vurgu */}
      <rect x="40" y="15" width="8" height="8" fill="#005BFF" />
    </svg>
  );
}

export function EfaLogo({
  className,
  markClassName,
  showText = true,
}: {
  className?: string;
  markClassName?: string;
  showText?: boolean;
}) {
  return (
    <span className={cn('inline-flex items-center gap-2 select-none', className)}>
      <EfaMark className={markClassName} />
      {showText && (
        <span className="text-[16px] font-bold tracking-[0.04em] text-[#0F172A] leading-none">
          EFA
        </span>
      )}
    </span>
  );
}
