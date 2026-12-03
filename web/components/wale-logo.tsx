import { useId } from "react";
import { cn } from "@/lib/utils";

/**
 * Pastel sky-blue & flamingo-pink pencil mark matching `app/icon.svg`.
 */
export function WaleLogo({ className }: { className?: string }) {
  const id = useId();
  const bgId = `${id}-bg`;
  const tipId = `${id}-tip`;

  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <defs>
        <linearGradient
          id={bgId}
          x1="2"
          y1="2"
          x2="30"
          y2="30"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#D7ECFD" />
          <stop offset="52%" stopColor="#EEF5FD" />
          <stop offset="100%" stopColor="#FCDCE8" />
        </linearGradient>
        <clipPath id={tipId}>
          <path d="M-3.8 5.2H3.8L0.45 11.75C0.26 12.1 0.14 12.2 0 12.2C-0.14 12.2 -0.26 12.1 -0.45 11.75L-3.8 5.2Z" />
        </clipPath>
      </defs>

      <rect
        x="0.5"
        y="0.5"
        width="31"
        height="31"
        rx="7.5"
        fill={`url(#${bgId})`}
        stroke="#C6DDF2"
        strokeWidth="1"
      />

      <g transform="translate(16 16) rotate(45) scale(1.06)">
        <g opacity="0.14" transform="translate(0.7 1)">
          <path
            d="M-3.8 -9.6C-3.8 -10.9 -2.7 -12 -1.4 -12H1.4C2.7 -12 3.8 -10.9 3.8 -9.6V5.2L0 12.2L-3.8 5.2V-9.6Z"
            fill="#1B2838"
          />
        </g>

        <path
          d="M-3.8 -9.5C-3.8 -10.88 -2.68 -12 -1.3 -12H1.3C2.68 -12 3.8 -10.88 3.8 -9.5V-7.6H-3.8V-9.5Z"
          fill="#F07B98"
        />
        <path
          d="M-3.8 -9.5C-3.8 -10.88 -2.68 -12 -1.3 -12H-0.4V-7.6H-3.8V-9.5Z"
          fill="#F7A1B6"
        />

        <rect x="-3.8" y="-7.8" width="7.6" height="2.2" fill="#FFFFFF" />
        <rect x="1.2" y="-7.8" width="2.6" height="2.2" fill="#E3EDF7" />

        <rect x="-3.8" y="-5.6" width="7.6" height="10.8" fill="#73B5E8" />
        <rect x="-3.8" y="-5.6" width="2.6" height="10.8" fill="#9ED0F6" />
        <rect x="1.4" y="-5.6" width="2.4" height="10.8" fill="#549BD6" />

        <g clipPath={`url(#${tipId})`}>
          <rect x="-4" y="5.2" width="8" height="7.5" fill="#FDE7D4" />
          <rect x="0.4" y="5.2" width="4" height="7.5" fill="#F6D0B4" />
          <rect x="-4" y="9.5" width="8" height="3.2" fill="#1B2838" />
        </g>
      </g>
    </svg>
  );
}
