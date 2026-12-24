import { Circle, CircleCheck, CircleX, LoaderCircle, TriangleAlert } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import type { SyncStatus } from "@/services/ldap"

const meta: Record<SyncStatus, { label: string; icon: typeof Circle; className: string }> = {
  idle: { label: "未同步", icon: Circle, className: "border-border text-muted-foreground" },
  running: { label: "同步中", icon: LoaderCircle, className: "border-info/30 bg-info/10 text-info"},
  success: { label: "成功", icon: CircleCheck, className: "border-success/30 bg-success/10 text-success"},
  partial: { label: "部分失败", icon: TriangleAlert, className: "border-warning/30 bg-warning/10 text-warning"},
  failed: { label: "失败", icon: CircleX, className: "border-destructive/30 bg-destructive/10 text-destructive"},
}

export function SyncStatusBadge({ status }: { status: SyncStatus }) {
  const m = meta[status] ?? meta.idle
  const Icon = m.icon
  return (
    <Badge variant="outline" className={cn("gap-1", m.className)}>
      <Icon className={cn(status === "running" && "animate-spin")} />
      {m.label}
    </Badge>
  )
}
