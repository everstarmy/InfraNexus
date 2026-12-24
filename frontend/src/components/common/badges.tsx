import { Building2, KeyRound, Network } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import type { AuthType } from "@/services/types"

const authSources: Record<AuthType, { label: string; icon: typeof KeyRound; className: string }> = {
  local: {
    label: "本地",
    icon: KeyRound,
    className: "border-border bg-muted text-subtle-foreground",
  },
  ad: {
    label: "AD 域",
    icon: Building2,
    className: "border-info/25 bg-info/10 text-info dark:text-info",
  },
  ldap: {
    label: "LDAP",
    icon: Network,
    className: "border-primary/20 bg-secondary text-secondary-foreground",
  },
}

export function AuthSourceBadge({ authType, domain }: { authType: AuthType; domain?: string }) {
  const source = authSources[authType] ?? authSources.local
  const Icon = source.icon
  const badge = (
    <Badge variant="outline" className={cn("gap-1 font-medium", source.className)}>
      <Icon />
      {source.label}
    </Badge>
  )
  if (!domain) return badge
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>{badge}</TooltipTrigger>
      <TooltipContent>认证域：{domain}</TooltipContent>
    </Tooltip>
  )
}

export function StatusDot({
  active,
  activeText = "启用",
  inactiveText = "停用",
  className,
}: {
  active: boolean
  activeText?: string
  inactiveText?: string
  className?: string
}) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[13px] font-medium whitespace-nowrap", className)}>
      <span
        aria-hidden="true"
        className={cn(
"size-1.5 shrink-0 rounded-full",
          active ? "bg-success": "bg-muted-foreground/70",
        )}
      />
      <span className={active ? "text-success": "text-muted-foreground"}>
        {active ? activeText : inactiveText}
      </span>
    </span>
  )
}

export function BuiltinBadge() {
  return (
    <Badge
      variant="outline"
      className="h-4.5 rounded-md border-warning/30 bg-warning/10 px-1.5 text-[11px] font-medium text-warning dark:text-warning"
    >
      内置
    </Badge>
  )
}

const methodStyles: Record<string, string> = {
  GET: "border-info/25 bg-info/10 text-info",
  POST: "border-success/25 bg-success/10 text-success",
  PUT: "border-warning/30 bg-warning/10 text-warning",
  PATCH: "border-primary/25 bg-secondary text-secondary-foreground",
  DELETE: "border-destructive/25 bg-destructive/10 text-destructive",
}

export function MethodBadge({ method }: { method?: string }) {
  if (!method) return null
  return (
    <Badge
      variant="outline"
      className={cn("h-4.5 rounded-md px-1.5 font-mono text-[10px] font-semibold", methodStyles[method] ?? "")}
    >
      {method}
    </Badge>
  )
}
