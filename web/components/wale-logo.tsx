import { useId } from "react";
import { cn } from "@/lib/utils";

const WHALE_BODY_PATH =
  "M3.8 20.0C3.8 14.6 7.7 11.6 13.0 11.6C17.4 11.6 19.8 14.2 20.5 18.1C20.9 20.1 22.1 20.6 23.0 19.7C23.8 19.0 24.1 17.6 24.0 16.0C22.5 15.5 21.8 14.4 22.2 13.4C22.6 12.5 23.9 12.3 25.0 13.3C25.5 13.7 25.8 14.3 26.0 14.8C26.7 14.2 27.8 14.1 28.4 14.8C29.0 15.5 28.7 16.6 27.8 17.2C27.1 17.7 26.2 17.8 25.6 17.6C25.3 21.6 22.3 25.8 14.5 25.8C8.1 25.8 3.8 23.9 3.8 20.0Z";

/**
 * Pastel sky-blue & flamingo-pink whale mark matching `app/icon.svg`.
 */
export function WaleLogo({ className }: { className?: string }) {
  const id = useId();
  const bgId = `${id}-bg`;
  const bodyId = `${id}-body`;
  const spoutId = `${id}-spout`;
  const finId = `${id}-fin`;
  const clipId = `${id}-clip`;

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
        <linearGradient
          id={bodyId}
          x1="5"
          y1="11"
          x2="25"
          y2="26"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#96CCF6" />
          <stop offset="52%" stopColor="#73B5E8" />
          <stop offset="100%" stopColor="#4F96D3" />
        </linearGradient>
        <linearGradient
          id={spoutId}
          x1="8"
          y1="6"
          x2="18"
          y2="11"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#EE7292" />
          <stop offset="50%" stopColor="#F2829E" />
          <stop offset="100%" stopColor="#F7A1B6" />
        </linearGradient>
        <linearGradient
          id={finId}
          x1="15"
          y1="20.4"
          x2="16.5"
          y2="24.4"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#69AEE5" />
          <stop offset="100%" stopColor="#4B90CE" />
        </linearGradient>
        <clipPath id={clipId}>
          <path d={WHALE_BODY_PATH} />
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

      <g opacity="0.14" transform="translate(0.6 1)">
        <path d={WHALE_BODY_PATH} fill="#1B2838" />
      </g>

      <path
        d="M12.7 12.2V9.1C12.7 7.3 11.5 6.2 9.9 6.3C8.9 6.4 8.3 7.1 8.5 7.9M12.7 9.1C12.7 7.3 13.9 6.2 15.5 6.3C16.5 6.4 17.1 7.1 16.9 7.9"
        stroke={`url(#${spoutId})`}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      <path d={WHALE_BODY_PATH} fill={`url(#${bodyId})`} />

      <g clipPath={`url(#${clipId})`}>
        <path
          d="M5.0 16.6C6.6 12.9 9.9 11.7 13.4 12.1C16.1 12.4 18.0 13.8 19.0 15.7C17.0 14.2 14.5 13.3 11.9 13.5C8.8 13.7 6.4 15.1 5.0 16.6Z"
          fill="#BFE2FC"
          opacity="0.72"
        />
        <path
          d="M3.4 20.9C6.6 21.7 9.8 21.5 12.6 22.7C14.7 23.6 16.2 25.0 16.6 26.6H3.4V20.9Z"
          fill="#FFFFFF"
        />
        <path
          d="M3.4 23.5C6.8 23.9 10.4 24.1 13.9 26.2H3.4V23.5Z"
          fill="#FCE2EC"
        />
      </g>

      <path
        d="M13.9 21.3C14.3 23.2 15.7 24.5 17.3 24.3C17.8 24.2 18.0 23.7 17.7 23.2C16.9 22.0 16.4 21.1 15.9 20.4Z"
        fill={`url(#${finId})`}
      />

      <ellipse
        cx="10.7"
        cy="19.9"
        rx="1.42"
        ry="0.92"
        fill="#F48CA7"
        opacity="0.85"
      />

      <circle cx="8.6" cy="18.0" r="1.28" fill="#1B2838" />
      <circle cx="8.18" cy="17.58" r="0.38" fill="#FFFFFF" />
    </svg>
  );
}
