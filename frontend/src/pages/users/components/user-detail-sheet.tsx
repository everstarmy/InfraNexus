import type React from "react"
import { useEffect } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  ArrowRightLeft,
  ChevronRight,
  KeyRound,
  MoreHorizontal,
  Power,
  Trash2,
  X,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { AuthSourceBadge, BuiltinBadge, StatusDot } from "@/components/common/badges"
import { Can } from "@/components/common/can"
import { departmentPathLabel } from "@/components/common/department-select"
import { QueryErrorState, isForbiddenQueryError } from "@/components/common/query-error-state"
import { UserAvatar } from "@/components/common/user-avatar"
import { formatDateTime, formatRelative } from "@/lib/format"
import type { DepartmentNode } from "@/services/departments"
import type { UserDTO } from "@/services/types"
import { usersService } from "@/services/users"
import { useAuth } from "@/stores/auth-context"
import { cn } from "@/lib/utils"

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 text-[13.5px]">
      <dt className="w-20 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 text-right text-foreground break-words">{children}</dd>
    </div>
  )
}

/**
 * INDS v3 · Air Precision Right Detail Panel.
 * - On `wide:` (>=1520px): docks side-by-side as the 3rd panel (`w-[356px]`).
 * - On `<1520px`: floats as an Inset overlay drawer (`sm:` 10px margin, rounded-xl; mobile full-width).
 * Uses a compact horizontal identity header (no decorative wave banner).
 */
export function UserDetailSheet({
  userId,
  meId,
  departments,
  onOpenChange,
  onEdit,
  onAssignRoles,
  onResetPassword,
  onMove,
  onToggleStatus,
  onDelete,
}: {
  userId: string | null
  meId?: string
  departments: DepartmentNode[]
  onOpenChange: (open: boolean) => void
  onEdit: (user: UserDTO) => void
  onAssignRoles: (user: UserDTO) => void
  onResetPassword: (user: UserDTO) => void
  onMove: (user: UserDTO) => void
  onToggleStatus?: (user: UserDTO, enabled: boolean) => void
  onDelete: (user: UserDTO) => void
}) {
  const { can } = useAuth()
  const open = Boolean(userId)

  const query = useQuery({
    queryKey: ["users", "detail", userId],
    queryFn: async ({ signal }) => (await usersService.get(userId!, signal)).data,
    enabled: open,
  })

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onOpenChange(false)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [open, onOpenChange])

  if (!open) return null

  const forbidden = isForbiddenQueryError(query.error)
  const user = forbidden ? undefined : query.data
  const isSelf = !!user && user.id === meId
  const canToggle = can("users:status")
  const lockReason = !user
    ? ""
    : isSelf
      ? "当前登录账号受保护"
      : user.built_in
        ? "内置管理员账号受保护"
        : !canToggle
          ? "没有启停账号权限"
          :""

  const deptPath = user?.department_id
    ? departmentPathLabel(departments, user.department_id) || user.department?.name
    :"未分配部门"

  return (
    <>
      {/* Overlay backdrop on viewports narrower than `wide:` (1520px) */}
      <div
        aria-hidden
        onClick={() => onOpenChange(false)}
        className="fixed inset-0 z-40 bg-[var(--backdrop-color)] backdrop-blur-[1px] wide:hidden"
      />

      <aside
        role="complementary"
        aria-label="用户详情"
        data-slot="user-detail-panel"
        className={cn(
          // Mobile / tablet / laptop: Inset overlay drawer
          "fixed inset-y-0 right-0 z-50 flex w-full max-w-[380px] flex-col overflow-hidden bg-card shadow-[var(--shadow-drawer)]",
          "sm:inset-y-2.5 sm:right-2.5 sm:w-[360px] sm:rounded-xl sm:border sm:border-border",
          // Wide desktop (>=1520px): Docked 3rd Inset card side-by-side
          "wide:static wide:inset-auto wide:z-auto wide:h-full wide:w-[356px] wide:max-w-none wide:shrink-0 wide:rounded-xl wide:border wide:border-border wide:shadow-[var(--shadow-card)]",
        )}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-2.5">
          <h2 className="text-[15px] font-semibold text-foreground">用户详情</h2>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => onOpenChange(false)}
            aria-label="收起用户详情"
            title="收起详情面板"
          >
            <X className="size-4"/>
          </Button>
        </div>

        {/* Body */}
        <div className="inds-scroll flex-1 space-y-4 overflow-x-hidden overflow-y-auto px-4 py-3.5">
          {query.isError && (
            <QueryErrorState
              error={query.error}
              label="用户详情"
              onRetry={() => void query.refetch()}
              retrying={query.isFetching}
            />
          )}

          {!user && !query.isError ? (
            <div className="space-y-5" role="status" aria-label="正在加载用户详情">
              <div className="flex items-center gap-3.5">
                <Skeleton className="size-12 rounded-full"/>
                <div className="space-y-2">
                  <Skeleton className="h-5 w-28"/>
                  <Skeleton className="h-4 w-40"/>
                </div>
              </div>
              <div className="space-y-3">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} className="h-9 w-full rounded-lg"/>
                ))}
              </div>
            </div>
          ) : user ? (
            <>
              {/* Compact Horizontal Identity Header (Zero decorative wave) */}
              <div>
                <div className="flex items-center gap-3.5">
                  <UserAvatar
                    name={user.nickname || user.username}
                    seed={user.username}
                    size="lg"
                    className="size-12"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[17px] font-semibold text-foreground">
                        {user.nickname || user.username}
                      </span>
                      {isSelf && (
                        <Badge variant="secondary" className="h-4.5 px-1.5 text-[11px]">
                          我
                        </Badge>
                      )}
                      {user.built_in && <BuiltinBadge />}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2.5">
                      <span className="truncate font-mono text-[12.5px] text-muted-foreground">
                        {user.username}
                        {user.domain ? `@${user.domain}` :""}
                      </span>
                      <StatusDot active={user.status === 1} />
                    </div>
                  </div>
                </div>

                {/* Primary & Secondary Actions */}
                <div className="mt-4 flex items-center gap-2">
                  <Can code="users:update">
                    <Button
                      variant="secondary"
                      className="flex-1"
                      onClick={() => onEdit(user)}
                    >
                      编辑资料
                    </Button>
                  </Can>
                  {onToggleStatus && (
                    <Button
                      variant="outline"
                      className="flex-1"
                      disabled={Boolean(lockReason)}
                      title={lockReason || undefined}
                      onClick={() => onToggleStatus(user, user.status !== 1)}
                    >
                      <Power className="size-3.5"/>
                      {user.status === 1 ? "停用账号": "启用账号"}
                    </Button>
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label="更多用户操作"
                          title="更多操作"
                        />
                      }
                    >
                      <MoreHorizontal className="size-4"/>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-40">
                      <Can code="users:move">
                        <DropdownMenuItem onClick={() => onMove(user)}>
                          <ArrowRightLeft />
                          调整部门
                        </DropdownMenuItem>
                      </Can>
                      {user.auth_type === "local" && (
                        <Can code="users:reset-password">
                          <DropdownMenuItem onClick={() => onResetPassword(user)}>
                            <KeyRound />
                            重置密码
                          </DropdownMenuItem>
                        </Can>
                      )}
                      {!isSelf && !user.built_in && (
                        <Can code="users:delete">
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={() => onDelete(user)}
                          >
                            <Trash2 />
                            删除用户
                          </DropdownMenuItem>
                        </Can>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                {lockReason && (
                  <p className="mt-2 text-[11.5px] text-muted-foreground">
                    {lockReason}，不可在此直接停用或删除。
                  </p>
                )}
              </div>

              <div className="border-t border-border"/>

              {/* Section 1: 账号信息 */}
              <section className="space-y-3">
                <h3 className="text-[13px] font-semibold text-foreground">账号信息</h3>
                <dl className="space-y-3">
                  <DetailRow label="电子邮箱">
                    <span className="font-mono text-[13px] break-all">
                      {user.email || <span className="font-sans text-muted-foreground">未填写</span>}
                    </span>
                  </DetailRow>
                  <DetailRow label="所属部门">
                    <div className="space-y-0.5">
                      <p className="font-medium text-foreground">{deptPath}</p>
                      <Can code="users:move">
                        <button
                          type="button"
                          onClick={() => onMove(user)}
                          className="inline-flex items-center gap-0.5 text-xs font-medium text-secondary-foreground hover:underline"
                        >
                          调整部门
                          <ChevronRight className="size-3"/>
                        </button>
                      </Can>
                    </div>
                  </DetailRow>
                  <DetailRow label="账号来源">
                    <AuthSourceBadge authType={user.auth_type} domain={user.domain} />
                  </DetailRow>
                  {user.auth_type !== "local" && (
                    <div className="space-y-1">
                      <dt className="text-xs text-muted-foreground">目录对象标识</dt>
                      <dd className="rounded-lg border border-border bg-muted px-2.5 py-1.5 font-mono text-[11.5px] break-all text-subtle-foreground">
                        {user.external_id || "—"}
                      </dd>
                    </div>
                  )}
                </dl>
              </section>

              <div className="border-t border-border"/>

              {/* Section 2: 访问权限 */}
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-foreground">访问权限</h3>
                  {!user.built_in && (
                    <Can code="users:assign-roles">
                      <button
                        type="button"
                        onClick={() => onAssignRoles(user)}
                        className="inline-flex items-center gap-0.5 text-xs font-medium text-secondary-foreground hover:underline"
                      >
                        分配角色
                        <ChevronRight className="size-3"/>
                      </button>
                    </Can>
                  )}
                </div>
                {user.roles?.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {user.roles.map((r) => (
                      <Badge
                        key={r.id}
                        variant="outline"
                        className="h-6 rounded-lg border-border bg-muted px-2.5 text-xs font-medium text-foreground"
                      >
                        {r.name}
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <p className="text-[13px] text-muted-foreground">暂未分配任何角色</p>
                )}
              </section>

              <div className="border-t border-border"/>

              {/* Section 3: 登录与审计 */}
              <section className="space-y-3">
                <h3 className="text-[13px] font-semibold text-foreground">登录与审计</h3>
                <dl className="space-y-2.5">
                  <DetailRow label="最近登录">
                    <span className="font-mono text-[13px]">
                      {user.last_login_at ? formatRelative(user.last_login_at) :"从未登录"}
                    </span>
                  </DetailRow>
                  {user.last_login_at && (
                    <DetailRow label="精确时间">
                      <span className="font-mono text-xs text-subtle-foreground">
                        {formatDateTime(user.last_login_at)}
                      </span>
                    </DetailRow>
                  )}
                  <DetailRow label="创建时间">
                    <span className="font-mono text-xs text-subtle-foreground">
                      {formatDateTime(user.created_at)}
                    </span>
                  </DetailRow>
                  <DetailRow label="最后更新">
                    <span className="font-mono text-xs text-subtle-foreground">
                      {formatDateTime(user.updated_at)}
                    </span>
                  </DetailRow>
                  <DetailRow label="编辑版本">
                    <span className="font-mono text-xs text-muted-foreground">
                      rev #{user.edit_revision}
                    </span>
                  </DetailRow>
                </dl>
              </section>
            </>
          ) : null}
        </div>

        {/* Quiet Isolated Danger Footer */}
        {user && !isSelf && !user.built_in && (
          <Can code="users:delete">
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-muted px-5 py-3.5">
              <span className="text-xs text-muted-foreground">删除后账号立即失效</span>
              <Button variant="destructive" size="sm" onClick={() => onDelete(user)}>
                <Trash2 className="size-3.5"/>
                删除用户
              </Button>
            </div>
          </Can>
        )}
      </aside>
    </>
  )
}
