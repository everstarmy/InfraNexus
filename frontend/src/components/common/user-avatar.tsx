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
"bg-primary-soft text-xs font-semibold text-primary ring-1 ring-primary/15 dark:ring-primary/25",
          size === "lg" && "text-base",
          size === "sm" && "text-[11px]",
        )}
      >
        {initial}
      </AvatarFallback>
    </Avatar>
  )
}
