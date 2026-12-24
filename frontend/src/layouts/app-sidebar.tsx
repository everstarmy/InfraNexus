import * as React from "react"
import { Link, useLocation } from "react-router-dom"
import { Layers, LogOut, Settings } from "lucide-react"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { cn } from "@/lib/utils"
import { useAuth } from "@/stores/auth-context"
import { preloadPage } from "@/routing/pages"
import {
  findActivePageUrl,
  findRailDomainByPath,
  flattenDomainPages,
  railDomains,
} from "./nav-config"
import { useSecondarySidebar } from "./secondary-sidebar-context"
import { UserPreferencesDialog } from "./components/user-preferences-dialog"

interface AppSidebarProps {
  onLogout?: () => void
}

/**
 * Responsive mobile navigation drawer containing both primary domain rail
 * and secondary domain menu. On desktop (`lg+`), `PrimaryRail` and
 * `SecondaryPanel` render directly inside `AdminLayout`.
 */
export function AppSidebar({ onLogout }: AppSidebarProps) {
  const location = useLocation()
  const { user, can } = useAuth()
  const { mobileNavOpen, setMobileNavOpen } = useSecondarySidebar()
  const [prefOpen, setPrefOpen] = React.useState(false)

  const activeDomain = findRailDomainByPath(location.pathname)
  const [selectedDomainId, setSelectedDomainId] = React.useState<string>(
    activeDomain?.id ?? railDomains[0].id,
  )

  React.useEffect(() => {
    if (activeDomain?.id) setSelectedDomainId(activeDomain.id)
  }, [activeDomain?.id])

  const visibleDomains = React.useMemo(() => {
    return railDomains
      .map((domain) => {
        const pages = flattenDomainPages(domain).filter((p) => can(p.permission))
        return pages.length > 0 ? { domain, pages } : null
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
  }, [can])

  const currentEntry =
    visibleDomains.find((d) => d.domain.id === selectedDomainId) ?? visibleDomains[0]
  const activeUrl = currentEntry
    ? findActivePageUrl(currentEntry.domain.items, location.pathname)
    : null

  return (
    <>
      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent
          side="left"
          showCloseButton={false}
          className="w-[310px] max-w-[90vw] gap-0 overflow-hidden bg-card p-0 opacity-100 sm:max-w-[310px]"
        >
          <SheetTitle className="sr-only">站点导航</SheetTitle>
          <div className="flex h-full min-h-0">
            {/* Left tonal domain rail matching desktop PrimaryRail */}
            <div className="flex w-[64px] shrink-0 flex-col items-center border-r border-border bg-background py-3">
              <Link
                to="/"
                onClick={() => setMobileNavOpen(false)}
                className="mb-4 flex size-8 items-center justify-center rounded-lg bg-[var(--logo-bg)] text-[var(--logo-ink)] shadow-[var(--shadow-logo)]"
              >
                <Layers className="size-[17px]"/>
              </Link>
              <div className="inds-scroll flex w-full flex-1 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto px-1.5">
                {visibleDomains.map(({ domain }) => {
                  const Icon = domain.icon
                  const active = currentEntry?.domain.id === domain.id
                  return (
                    <button
                      key={domain.id}
                      type="button"
                      onClick={() => setSelectedDomainId(domain.id)}
                      className={cn(
                        "relative flex w-12 flex-col items-center gap-1 rounded-lg px-1 py-2 text-[10.5px] leading-none font-medium transition-all",
                        active
                          ? "bg-[var(--rail-active-bg)] text-[var(--rail-active-foreground)] shadow-[var(--shadow-rail-active)] before:absolute before:-left-1 before:top-1/2 before:h-4 before:w-[2.5px] before:-translate-y-1/2 before:rounded-full before:bg-primary"
                          : "text-[var(--rail-foreground)] hover:bg-[var(--rail-hover)] hover:text-[var(--rail-foreground-hover)]",
                      )}
                    >
                      <Icon className={cn("size-[17px]", active && "text-primary")}/>
                      <span>{domain.label}</span>
                    </button>
                  )
                })}
              </div>
              <div className="mt-2 flex w-full flex-col items-center gap-1 border-t border-border px-1.5 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false)
                    setPrefOpen(true)
                  }}
                  aria-label="偏好设置"
                  className="flex w-12 flex-col items-center gap-1 rounded-lg px-1 py-2 text-[10.5px] leading-none text-[var(--rail-foreground)] hover:bg-[var(--rail-hover)] hover:text-[var(--rail-foreground-hover)]"
                >
                  <Settings className="size-[17px]"/>
                  <span>设置</span>
                </button>
              </div>
            </div>

            {/* Right secondary menu */}
            <div className="flex min-w-0 flex-1 flex-col bg-card">
              <div className="flex h-14 shrink-0 items-center border-b border-border px-4">
                <div className="min-w-0">
                  <p className="truncate text-[15px] font-semibold text-foreground">
                    {currentEntry?.domain.title ?? "InfraNexus"}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {user?.nickname || user?.username}
                  </p>
                </div>
              </div>
              <nav className="inds-scroll flex-1 space-y-0.5 overflow-x-hidden overflow-y-auto p-3">
                {currentEntry?.pages.map((page) => {
                  const Icon = page.icon
                  const active = page.url === activeUrl
                  return (
                    <Link
                      key={page.url}
                      to={page.url}
                      onClick={() => setMobileNavOpen(false)}
                      onTouchStart={() => preloadPage(page.url)}
                      className={cn(
                        "flex h-10 items-center gap-2.5 rounded-lg px-3 text-sm transition-colors",
                        active
                          ? "bg-accent font-medium text-foreground"
                          : "text-subtle-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      <Icon className={cn("size-4 shrink-0", active ? "text-primary" : "text-muted-foreground")}/>
                      <span className="truncate">{page.title}</span>
                    </Link>
                  )
                })}
              </nav>
              {onLogout && (
                <div className="shrink-0 border-t border-border p-3">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileNavOpen(false)
                      onLogout()
                    }}
                    className="flex h-9 w-full items-center justify-center gap-2 rounded-[10px] border border-destructive/25 bg-destructive/10 text-xs font-medium text-destructive"
                  >
                    <LogOut className="size-3.5"/>
                    退出登录
                  </button>
                </div>
              )}
            </div>
          </div>
        </SheetContent>
      </Sheet>
      <UserPreferencesDialog open={prefOpen} onOpenChange={setPrefOpen} />
    </>
  )
}
