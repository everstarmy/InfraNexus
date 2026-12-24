import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { cn } from "@/lib/utils"

export function UserAvatar({
  name,
  seed: _seed,
  size = "default",
  className,
}: {
  name: string
  seed: string
  size?: "sm" | "default" | "lg"
  className?: string
}) {
  void _seed
  const initial = [...(name || "?")][0]?.toUpperCase()
  return (
    <Avatar size={size} className={cn("shrink-0", className)}>
      <AvatarFallback
        className={cn(
"bg-[#E9EFFA] text-xs font-semibold text-[#3C4D72] ring-1 ring-[#D6E0F2] dark:bg-[#1F2A4A] dark:text-[#C5D2EE] dark:ring-white/10",
          size === "lg" && "text-base",
          size === "sm" && "text-[11px]",
        )}
      >
        {initial}
      </AvatarFallback>
    </Avatar>
  )
}
