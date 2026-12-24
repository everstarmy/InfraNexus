import { lazy, Suspense, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import {
  ArrowRight,
  Bell,
  BellOff,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  LogOut,
  Menu,
  Moon,
  PanelLeft,
  ScanLine,
  Settings,
  Sun,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { AuthSourceBadge } from "@/components/common/badges"
import { UserAvatar } from "@/components/common/user-avatar"
import { AppCommandPalette } from "@/components/common/app-command-palette"
import { useAuth } from "@/stores/auth-context"
import { useNotifications, type NotificationTone } from "@/stores/notifications"
import { setTheme } from "@/lib/theme"
import { formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"
import { tracePermissions } from "@/lib/asset-label"
import { findNavByPath, findRailDomainByPath, flattenDomainPages } from "./nav-config"
import { useSecondarySidebar } from "./secondary-sidebar-context"
import { UserPreferencesDialog } from "./components/user-preferences-dialog"

const GlobalScan = lazy(() => import("./components/global-scan"))

function GlobalScanButton() {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button
            aria-label="全局扫码查询"
            title="全局扫码查询"
            variant="ghost"
            size="icon-sm"
            className="size-7 rounded-lg text-subtle-foreground hover:text-foreground"
          />
        }
      >
        <ScanLine className="size-4"/>
      </DialogTrigger>
      <DialogContent
        className="max-h-[92dvh] gap-0 overflow-y-auto p-0 sm:max-w-md"
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("a[href]")) setOpen(false)
        }}
      >
        {open && (
          <Suspense fallback={<DialogTitle className="p-5">正在加载扫码功能…</DialogTitle>}>
            <GlobalScan />
          </Suspense>
        )}
      </DialogContent>
    </Dialog>
  )
}

const toneDot: Record<NotificationTone, string> = {
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  error: "bg-destructive",
}

export function Header({ onLogout }: { onLogout: () => void }) {
  const location = useLocation()
  const navigate = useNavigate()
  const { user, can } = useAuth()
  const { open: secondaryOpen, toggle: toggleSecondary, hasSlotContent, setMobileNavOpen } = useSecondarySidebar()
  const [prefOpen, setPrefOpen] = useState(false)
  const {
    items,
    unread,
    status,
    approvingId,
    markRead,
    markAllRead,
    approveFromNotification,
    clear,
    desktopPermission,
    requestDesktopNotifications,
    soundEnabled,
    soundReady,
    toggleNotificationSound,
    retry,
  } = useNotifications()

  const canApproveWorkOrder = can("work-orders:approve")
  const [isDark, setIsDark] = useState(() =>
    document.documentElement.classList.contains("dark"),
  )
  const current = findNavByPath(location.pathname)
  const currentDomain = findRailDomainByPath(location.pathname)
  const hasSecondary = hasSlotContent || (currentDomain &&
    flattenDomainPages(currentDomain).filter(page => can(page.permission)).length > 1)

  const toggleTheme = () => {
    const nextDark = !isDark
    setIsDark(nextDark)
    setTheme(nextDark ? "dark": "light")
  }

  const displayName = user?.nickname || user?.username || "用户"

  return (
    <>
      <header className="z-30 flex h-11 w-full shrink-0 items-center justify-between gap-2.5 bg-transparent px-3 lg:px-3.5">
        {/* Left: Controls, Brand, Current Location, Abnormal Live Channel Pill */}
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-7 rounded-md text-subtle-foreground lg:hidden"
            onClick={() => setMobileNavOpen(true)}
            aria-label="打开导航菜单"
          >
            <Menu className="size-4"/>
          </Button>
          {hasSecondary && (
            <Button
              variant="ghost"
              size="icon-sm"
              className="hidden size-7 rounded-md text-subtle-foreground lg:inline-flex"
              onClick={toggleSecondary}
              aria-label={secondaryOpen ? "收起二级导航": "展开二级导航"}
              aria-expanded={secondaryOpen}
              aria-controls="secondary-navigation"
              title={secondaryOpen ? "收起二级导航": "展开二级导航"}
            >
              <PanelLeft className="size-4"/>
            </Button>
          )}
          <span className="shrink-0 text-[14px] font-semibold tracking-[-0.02em] text-foreground">
            InfraNexus
          </span>
          {current?.item.title && (
            <>
              {currentDomain?.label && (
                <>
                  <span aria-hidden className="hidden text-[13px] text-border-strong sm:inline">
                    /
                  </span>
                  <span className="hidden shrink-0 text-[13px] text-muted-foreground sm:inline">
                    {currentDomain.label}
                  </span>
                </>
              )}
              <span aria-hidden className="hidden text-[13px] text-border-strong sm:inline">
                /
              </span>
              <span className="hidden truncate text-[13px] font-medium text-foreground sm:inline">
                {current.item.title}
              </span>
            </>
          )}
          {status !== "online" && (
            <span
              className={cn(
"hidden shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium md:inline-flex",
                status === "connecting"
                  ? "bg-warning-soft text-warning"
                  :"bg-muted text-muted-foreground",
              )}
              title={status === "connecting" ? "正在连接实时通道": "实时通道未连接"}
            >
              <span
                aria-hidden
                className={cn(
"size-1.5 rounded-full",
                  status === "connecting" ? "bg-warning": "bg-muted-foreground",
                )}
              />
              {status === "connecting" ? "重连中": "离线"}
            </span>
          )}
        </div>

        {/* Right: Search Palette, Scan, Notifications, Theme, User */}
        <div className="flex shrink-0 items-center gap-1">
          {Object.values(tracePermissions).some((code) => can(code)) && (
            <GlobalScanButton key={location.pathname} />
          )}
          <AppCommandPalette
            onLogout={onLogout}
            isDark={isDark}
            onToggleTheme={toggleTheme}
          />

          <Popover>
            <PopoverTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="relative size-7 rounded-lg text-subtle-foreground hover:text-foreground"
                  aria-label={`${unread > 0 ? `通知中心，${unread} 条未读` :"通知中心"}，${status === "online" ? "实时通道已连接": status === "connecting" ? "实时通道正在连接": "实时通道未连接"}`}
                />
              }
            >
              <Bell className="size-4"/>
              {unread > 0 ? (
                <span className="absolute top-0.5 right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] leading-none font-semibold text-white ring-2 ring-background">
                  {unread > 9 ? "9+ ": unread}
                </span>
              ) : (
                <span
                  aria-hidden
                  className={cn(
"absolute top-1.5 right-1.5 size-1.5 rounded-full ring-2 ring-background",
                    status === "online"
                      ? "bg-success"
                      : status === "connecting"
                        ? "bg-warning"
                        :"bg-muted-foreground",
                  )}
                />
              )}
            </PopoverTrigger>
            <span className="sr-only" role="status" aria-live="polite">
              {status === "online"
                ? "实时推送已连接"
                : status === "connecting"
                  ? "正在连接或重连实时通道"
                  :"实时通道未连接"}
            </span>
            <PopoverContent align="end" className="w-96 max-w-[calc(100vw-2rem)] p-0">
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <div>
                  <h4 className="text-sm font-semibold text-foreground">通知中心</h4>
                  <p
                    role="status"
                    aria-live="polite"
                    className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground"
                  >
                    <span
                      aria-hidden
                      className={cn(
"size-1.5 rounded-full",
                        status === "online"
                          ? "bg-success"
                          : status === "connecting"
                            ? "bg-warning"
                            :"bg-muted-foreground",
                      )}
                    />
                    {status === "online"
                      ? "实时推送已连接"
                      : status === "connecting"
                        ? "正在连接或重连实时通道…"
                        :"实时通道未连接"}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  {status === "offline" && (
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={retry}
                      aria-label="重新连接实时通知"
                    >
                      重新连接
                    </Button>
                  )}
                  {unread > 0 && (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={markAllRead}
                      className="text-muted-foreground"
                    >
                      <CheckCheck />
                      全部已读
                    </Button>
                  )}
                  {items.length > 0 && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      onClick={clear}
                      className="text-muted-foreground"
                      aria-label="清空通知"
                    >
                      <Trash2 />
                    </Button>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => void requestDesktopNotifications()}
                  disabled={desktopPermission !== "default"}
                  aria-label={
                    desktopPermission === "granted"
                      ? "桌面通知已授权"
                      : desktopPermission === "denied"
                        ? "桌面通知被浏览器阻止"
                        :"开启桌面通知"
                  }
                >
                  <Bell />
                  {desktopPermission === "granted"
                    ? "桌面通知已开启"
                    : desktopPermission === "denied"
                      ? "浏览器已阻止通知"
                      : desktopPermission === "unsupported"
                        ? "不支持桌面通知"
                        :"开启桌面通知"}
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => void toggleNotificationSound()}
                  aria-pressed={soundEnabled && soundReady}
                  aria-label={
                    soundEnabled && soundReady ? "关闭通知声音": "开启通知声音"
                  }
                >
                  {soundEnabled && soundReady ? <VolumeX /> : <Volume2 />}
                  {soundEnabled && soundReady ? "关闭声音": "开启声音"}
                </Button>
                <span className="sr-only">
                  桌面通知只会在你主动点击授权后启用，通知声音也可以随时关闭。
                </span>
              </div>
              <div className="inds-scroll max-h-80 overflow-x-hidden overflow-y-auto p-2">
                {items.length === 0 ? (
                  <div className="flex flex-col items-center gap-1.5 py-8 text-center text-xs text-muted-foreground">
                    <BellOff className="size-4"/>
                    暂无通知
                  </div>
                ) : (
                  <ul className="space-y-1">
                    {items.map((n) => (
                      <li
                        key={n.id}
                        className={cn(
"flex gap-3 rounded-xl px-2.5 py-2",
                          !n.read && "bg-secondary/45",
                        )}
                      >
                        <span
                          className={cn(
"mt-1.5 size-2 shrink-0 rounded-full",
                            toneDot[n.tone],
                          )}
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="text-sm font-medium text-foreground">{n.title}</p>
                            {n.actionRequired && n.actionState === "pending" && (
                              <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                                待处理
                              </Badge>
                            )}
                            {n.actionRequired && n.actionState === "resolved" && (
                              <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                                已处理
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">{n.description}</p>
                          {(n.actionUrl ||
                            (n.eventType === "work_order.approval_required" &&
                              n.actionRequired &&
                              n.actionState !== "resolved" &&
                              canApproveWorkOrder)) && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-1">
                              {n.eventType === "work_order.approval_required" &&
                                n.actionRequired &&
                                n.actionState !== "resolved" &&
                                canApproveWorkOrder && (
                                  <Button
                                    type="button"
                                    size="xs"
                                    disabled={approvingId === n.id}
                                    onClick={() => void approveFromNotification(n)}
                                  >
                                    <CheckCircle2 className="size-3"/>
                                    {approvingId === n.id ? "批准中…": "一键批准"}
                                  </Button>
                                )}
                              {n.actionUrl && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  onClick={() => {
                                    if (!n.read) markRead(n.id)
                                    navigate(n.actionUrl!)
                                  }}
                                >
                                  {n.actionRequired && n.actionState !== "resolved"
                                    ? "前往处理"
                                    :"查看工单"}
                                  <ArrowRight className="size-3"/>
                                </Button>
                              )}
                            </div>
                          )}
                          {n.taskId && n.progress !== undefined && (
                            <div
                              role="progressbar"
                              aria-label="目录同步进度"
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={n.progress}
                              aria-valuetext={`同步进度 ${n.progress}%`}
                              aria-live="off"
                              className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
                            >
                              <div
                                className="h-full rounded-full bg-primary transition-[width] duration-300"
                                style={{ width: `${n.progress}%` }}
                              />
                            </div>
                          )}
                          {n.taskId && n.progress === undefined && (
                            <div
                              role="progressbar"
                              aria-label="正在读取目录并生成同步计划"
                              aria-valuetext="同步计划生成中"
                              aria-live="off"
                              className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
                            >
                              <div className="h-full w-1/3 animate-progress-indeterminate rounded-full bg-primary motion-reduce:animate-none"/>
                            </div>
                          )}
                          <p className="mt-0.5 text-[10px] text-muted-foreground">
                            {formatRelative(new Date(n.time).toISOString())}
                          </p>
                        </div>
                        {!n.read && (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="shrink-0"
                            onClick={() => markRead(n.id)}
                            aria-label={`标记「${n.title}」为已读`}
                          >
                            <CheckCheck />
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </PopoverContent>
          </Popover>

          <Button
            variant="ghost"
            size="icon-sm"
            onClick={toggleTheme}
            className="size-7 rounded-lg text-subtle-foreground hover:text-foreground"
            aria-label={isDark ? "切换至浅色模式": "切换至深色模式"}
          >
            {isDark ? <Sun className="size-4 text-warning"/> : <Moon className="size-4"/>}
          </Button>

          {user && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    aria-label={`当前用户 ${displayName}`}
                    className="ml-0.5 inline-flex items-center gap-1 rounded-full p-0.5 pr-1 transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-primary"
                  />
                }
              >
                <UserAvatar name={displayName} seed={user.username} />
                <ChevronDown className="hidden size-3.5 text-muted-foreground sm:inline"/>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={8} className="w-60">
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="p-0 font-normal">
                    <div className="flex items-center gap-2.5 px-2.5 py-2 text-left text-sm">
                      <UserAvatar name={displayName} seed={user.username} />
                      <div className="grid min-w-0 flex-1 leading-tight">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate font-semibold text-foreground">{displayName}</span>
                          <AuthSourceBadge authType={user.auth_type} />
                        </div>
                        <span className="truncate font-mono text-xs text-muted-foreground">
                          {user.username}
                          {user.domain ? `@${user.domain}` :""}
                        </span>
                      </div>
                    </div>
                  </DropdownMenuLabel>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => setPrefOpen(true)}>
                  <Settings className="size-4"/>
                  偏好与会话设置
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={onLogout}>
                  <LogOut className="size-4 text-destructive"/>
                  <span className="text-destructive">退出登录</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </header>
      <UserPreferencesDialog open={prefOpen} onOpenChange={setPrefOpen} />
    </>
  )
}
