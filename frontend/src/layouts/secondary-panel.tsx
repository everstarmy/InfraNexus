import * as React from "react"
import { Link, useLocation } from "react-router-dom"
import { ChevronDown } from "lucide-react"
import { cn } from "@/lib/utils"
import { useAuth } from "@/stores/auth-context"
import { preloadPage } from "@/routing/pages"
import {
  findActivePageUrl,
  findRailDomainByPath,
  flattenDomainPages,
} from "./nav-config"
import { useSecondarySidebar } from "./secondary-sidebar-context"

/**
 * INDS v3 · Air Precision Frameless Secondary Context Panel.
 * Sits seamlessly on the unified shell canvas (mineral gray / obsidian graphite),
 * keeping visual hierarchy to two crisp layers: Shell Chrome -> Elevated Workspace Paper.
 */
export function SecondaryPanel() {
  const location = useLocation()
  const { can } = useAuth()
  const { open, setSlotNode, hasSlotContent } = useSecondarySidebar()
  const [menuExpanded, setMenuExpanded] = React.useState(true)

  const domain = findRailDomainByPath(location.pathname)
  const allowedPages = React.useMemo(
    () => (domain ? flattenDomainPages(domain).filter((p) => can(p.permission)) : []),
    [domain, can],
  )
  const activeUrl = domain ? findActivePageUrl(domain.items, location.pathname) : null

  // Single-page domains without a contextual resource tree (e.g. Dashboard)
  // hide the secondary panel so the main workspace sits cleanly full-width.
  const shouldRender = allowedPages.length > 1 || hasSlotContent
  const isCollapsed = !open || !shouldRender

  return (
    <aside
      id="secondary-navigation"
      aria-label={domain?.title ?? "上下文导航"}
      inert={isCollapsed}
      aria-hidden={isCollapsed || undefined}
      className={cn(
        "hidden min-h-0 shrink-0 flex-col overflow-hidden transition-[width,margin,opacity] duration-200 ease-out lg:flex",
        isCollapsed
          ? "pointer-events-none -mr-2.5 w-0 opacity-0"
          : "w-[208px] opacity-100",
      )}
    >
      {/* Top: Fixed Domain Sub-Navigation (collapsible for large resource trees) */}
      {allowedPages.length > 1 && (
        <div className={cn("shrink-0 px-2 pt-1.5 pb-2", !hasSlotContent && "inds-scroll flex-1 overflow-x-hidden overflow-y-auto")}>
          <button
            type="button"
            disabled={!hasSlotContent}
            onClick={() => setMenuExpanded((v) => !v)}
            aria-expanded={hasSlotContent ? menuExpanded : undefined}
            className="mb-1.5 flex w-full items-center justify-between rounded-lg px-2 py-1 text-left transition-colors hover:bg-accent"
          >
            <span className="truncate text-[12px] font-semibold tracking-[-0.01em] text-foreground">
              {domain?.title}
            </span>
            {hasSlotContent && (
              <ChevronDown
                className={cn(
                  "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                  !menuExpanded && "-rotate-90",
                )}
              />
            )}
          </button>

          {(menuExpanded || !hasSlotContent) && (
            <nav aria-label="域内页面" className="space-y-0.5">
              {allowedPages.map((page) => {
                const Icon = page.icon
                const active = page.url === activeUrl
                return (
                  <Link
                    key={page.url}
                    to={page.url}
                    aria-current={active ? "page": undefined}
                    onPointerEnter={() => preloadPage(page.url)}
                    onFocus={() => preloadPage(page.url)}
                    className={cn(
                      "flex h-8 items-center gap-2 rounded-lg px-2 text-[13px] transition-all",
                      active
                        ? "bg-card font-medium text-foreground shadow-[var(--shadow-nav-pill)] dark:bg-white/[0.075]"
                        : "font-normal text-subtle-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    <Icon
                      className={cn(
                        "size-4 shrink-0",
                        active ? "text-primary" : "text-muted-foreground",
                      )}
                    />
                    <span className="truncate">{page.title}</span>
                  </Link>
                )
              })}
            </nav>
          )}
        </div>
      )}

      {/* Divider between fixed domain menu and contextual resource tree */}
      {allowedPages.length > 1 && hasSlotContent && (
        <div className="mx-2.5 shrink-0 border-t border-border"/>
      )}

      {/* Bottom: Independent-scrolling portal target injected by pages */}
      <div
        ref={setSlotNode}
        className={cn(
          "flex min-h-0 flex-1 flex-col overflow-hidden",
          !hasSlotContent && "hidden",
        )}
      />
    </aside>
  )
}
