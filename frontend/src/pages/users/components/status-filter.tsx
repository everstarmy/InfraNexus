import type { FilterGroup } from "@/components/data-table/data-table-query"
import { cn } from "@/lib/utils"

function hasStatus(group: FilterGroup): boolean {
  return group.children.some((item) =>
"field" in item ? item.field === "status": hasStatus(item),
  )
}

/**
 * INDS · D2 decoupled underline status tabs (`全部 / 启用中 / 已停用`).
 * Department scope is displayed separately as a removable chip next to the page title.
 */
export function StatusFilter({
  value,
  onChange,
  filter,
  counts,
  className,
}: {
  value: string
  onChange: (next: string[]) => void
  filter: FilterGroup
  counts?: { total: number; active: number; disabled: number }
  scope?: string
  className?: string
}) {
  if (hasStatus(filter)) {
    return (
      <div className={cn("flex items-center gap-2 py-2 text-xs text-muted-foreground", className)}>
        状态由高级筛选限定
      </div>
    )
  }

  const tabs = [
    { id: "", label: "全部", count: counts?.total },
    { id: "1", label: "启用中", count: counts?.active },
    { id: "2", label: "已停用", count: counts?.disabled },
  ]

  return (
    <div
      role="group"
      aria-label="账号状态筛选"
      className={cn("flex items-center gap-6 overflow-x-auto overflow-y-hidden", className)}
    >
      {tabs.map(({ id, label, count }) => {
        const active = value === id
        return (
          <button
            key={id || "all"}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(id ? [id] : [])}
            className={cn(
"relative inline-flex shrink-0 items-center gap-1.5 py-2.5 text-sm whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-primary",
              active
                ? "font-semibold text-secondary-foreground"
                :"font-normal text-subtle-foreground hover:text-foreground",
            )}
          >
            <span>{label}</span>
            {count != null && (
              <span
                className={cn(
"font-mono text-[13px] tabular-nums",
                  active ? "text-secondary-foreground": "text-muted-foreground",
                )}
              >
                {count.toLocaleString()}
              </span>
            )}
            {active && (
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 h-[2.5px] rounded-t-sm bg-primary"
              />
            )}
          </button>
        )
      })}
    </div>
  )
}
