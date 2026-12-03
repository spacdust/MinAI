interface MinAiLogoProps {
  className?: string;
}

export function MinAiLogo({ className = "h-9 w-9" }: MinAiLogoProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-label="MinAI Logo"
    >
      <defs>
        <linearGradient id="minai-logo-bg" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#22c55e" />
          <stop offset="100%" stopColor="#0f766e" />
        </linearGradient>
      </defs>
      <rect x="4" y="4" width="56" height="56" rx="16" fill="url(#minai-logo-bg)" />
      <path
        d="M32 15C21.5066 15 13 22.3873 13 31.5C13 35.1135 14.3372 38.4557 16.6126 41.1743L14.5 48.5L22.3894 46.1972C25.2746 47.3598 28.5453 48 32 48C42.4934 48 51 40.6127 51 31.5C51 22.3873 42.4934 15 32 15Z"
        fill="white"
        fillOpacity="0.96"
      />
      <path
        d="M32 22.5L34.05 28.45L40 30.5L34.05 32.55L32 38.5L29.95 32.55L24 30.5L29.95 28.45L32 22.5Z"
        fill="#0f766e"
      />
      <circle cx="42.5" cy="24.5" r="2.2" fill="#22c55e" />
    </svg>
  );
}
