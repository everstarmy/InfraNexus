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
            {/* Left navy domain rail */}
            <div className="flex w-[68px] shrink-0 flex-col items-center bg-[var(--rail)] py-3">
              <Link
                to="/"
                onClick={() => setMobileNavOpen(false)}
                className="inds-btn-primary mb-4 flex size-9 items-center justify-center rounded-xl text-white"
              >
                <Layers className="size-4.5"/>
              </Link>
              <div className="inds-scroll flex w-full flex-1 flex-col items-center gap-1.5 overflow-x-hidden overflow-y-auto px-1.5">
                {visibleDomains.map(({ domain }) => {
                  const Icon = domain.icon
                  const active = currentEntry?.domain.id === domain.id
                  return (
                    <button
                      key={domain.id}
                      type="button"
                      onClick={() => setSelectedDomainId(domain.id)}
                      className={cn(
"flex w-13 flex-col items-center gap-1 rounded-xl px-1 py-2 text-[11px] leading-none font-medium transition-colors",
                        active
                          ? "bg-primary text-white"
                          :"text-[var(--rail-foreground)] hover:bg-[var(--rail-hover)] hover:text-white",
                      )}
                    >
                      <Icon className="size-4.5"/>
                      <span>{domain.label}</span>
                    </button>
                  )
                })}
              </div>
              <div className="mt-2 flex w-full flex-col items-center gap-1 border-t border-[var(--rail-border)] px-1.5 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false)
                    setPrefOpen(true)
                  }}
                  aria-label="偏好设置"
                  className="flex w-13 flex-col items-center gap-1 rounded-xl px-1 py-2 text-[11px] leading-none text-[var(--rail-foreground)] hover:bg-[var(--rail-hover)] hover:text-white"
                >
                  <Settings className="size-4.5"/>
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
"flex h-10 items-center gap-2.5 rounded-[10px] px-3 text-sm transition-colors",
                        active
                          ? "bg-secondary font-semibold text-secondary-foreground"
                          :"text-subtle-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      <Icon className="size-4 shrink-0"/>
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
