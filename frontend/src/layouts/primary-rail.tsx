import * as React from "react"
import { Link, useLocation } from "react-router-dom"
import { Layers, Settings } from "lucide-react"
import { cn } from "@/lib/utils"
import { useAuth } from "@/stores/auth-context"
import { preloadPage } from "@/routing/pages"
import {
  findRailDomainByPath,
  flattenDomainPages,
  railDomains,
} from "./nav-config"
import { UserPreferencesDialog } from "./components/user-preferences-dialog"

export function PrimaryRail({ className }: { className?: string }) {
  const location = useLocation()
  const { can } = useAuth()
  const [prefOpen, setPrefOpen] = React.useState(false)

  const activeDomain = findRailDomainByPath(location.pathname)

  const visibleDomains = React.useMemo(() => {
    return railDomains
      .map((domain) => {
        const firstAllowed = flattenDomainPages(domain).find((page) => can(page.permission))
        return firstAllowed ? { domain, targetUrl: firstAllowed.url } : null
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
  }, [can])

  return (
    <>
      <aside
        aria-label="主业务域导航"
        className={cn(
          "hidden h-full w-[56px] shrink-0 flex-col items-center border-r border-[var(--rail-border)] bg-transparent py-2.5 lg:flex",
          className,
        )}
      >
        {/* Minimal Brand Mark (obsidian light / ivory dark) */}
        <Link
          to="/"
          aria-label="InfraNexus 首页"
          title="InfraNexus"
          className="mb-3.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--logo-bg)] text-[var(--logo-ink)] shadow-[var(--shadow-logo)] transition-transform active:scale-95"
        >
          <Layers className="size-[17px]"/>
        </Link>

        {/* Domain tiles with tactile keycap active state */}
        <nav aria-label="业务域" className="inds-scroll flex w-full flex-1 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto px-2">
          {visibleDomains.map(({ domain, targetUrl }) => {
            const Icon = domain.icon
            const isActive = activeDomain?.id === domain.id
            return (
              <Link
                key={domain.id}
                to={targetUrl}
                aria-current={isActive ? "page": undefined}
                title={domain.title}
                onPointerEnter={() => preloadPage(targetUrl)}
                onFocus={() => preloadPage(targetUrl)}
                className={cn(
                  "relative flex w-10 flex-col items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[10px] leading-none font-medium transition-all",
                  isActive
                    ? "bg-[var(--rail-active-bg)] text-[var(--rail-active-foreground)] shadow-[var(--shadow-rail-active)] before:absolute before:-left-1 before:top-1/2 before:h-[18px] before:w-[2.5px] before:-translate-y-1/2 before:rounded-full before:bg-primary"
                    : "text-[var(--rail-foreground)] hover:bg-[var(--rail-hover)] hover:text-[var(--rail-foreground-hover)]",
                )}
              >
                <Icon className={cn("size-[17px] shrink-0", isActive && "text-primary")}/>
                <span>{domain.label}</span>
              </Link>
            )
          })}
        </nav>

        {/* Footer Preferences trigger */}
        <div className="mt-2 flex w-full flex-col items-center border-t border-[var(--rail-border)] px-2 pt-2">
          <button
            type="button"
            onClick={() => setPrefOpen(true)}
            title="偏好与会话设置"
            aria-label="偏好与会话设置"
            className="flex w-10 flex-col items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[10px] leading-none font-medium text-[var(--rail-foreground)] transition-colors hover:bg-[var(--rail-hover)] hover:text-[var(--rail-foreground-hover)]"
          >
            <Settings className="size-[17px] shrink-0"/>
            <span>设置</span>
          </button>
        </div>
      </aside>
      <UserPreferencesDialog open={prefOpen} onOpenChange={setPrefOpen} />
    </>
  )
}
