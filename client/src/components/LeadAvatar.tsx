import { memo, useEffect, useState } from "react";
import { cn } from "@/lib/utils";

interface LeadAvatarProps {
  name: string;
  avatarUrl?: string | null;
  size?: "sm" | "md";
  className?: string;
}

function isWaAvatarUrlExpired(url: string | null | undefined): boolean {
  if (!url) return false;
  const match = url.match(/[?&]oe=([0-9a-fA-F]+)/);
  if (!match) return false;
  const expSec = Number.parseInt(match[1], 16);
  if (!Number.isFinite(expSec)) return false;
  return expSec * 1000 < Date.now();
}

export const LeadAvatar = memo(function LeadAvatar({
  name,
  avatarUrl,
  size = "md",
  className,
}: LeadAvatarProps) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [avatarUrl]);

  const sizeClass = size === "sm" ? "h-8 w-8 text-xs" : "h-9 w-9 text-xs";
  const initials = name.slice(0, 2).toUpperCase();
  const canRenderImg = Boolean(avatarUrl && !imgError && !isWaAvatarUrlExpired(avatarUrl));

  if (canRenderImg && avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        onError={() => setImgError(true)}
        className={cn("shrink-0 rounded-full object-cover", sizeClass, className)}
      />
    );
  }

  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full bg-primary/15 font-semibold text-primary",
        sizeClass,
        className
      )}
    >
      {initials}
    </div>
  );
});
