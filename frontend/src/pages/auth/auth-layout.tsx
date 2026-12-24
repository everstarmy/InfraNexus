import { useState, type ReactNode } from "react"
import { Layers, Moon, Sun } from "lucide-react"
import { Button } from "@/components/ui/button"
import { setTheme } from "@/lib/theme"

interface AuthLayoutProps {
  aside: ReactNode
  children: ReactNode
}

export function AuthLayout({ aside, children }: AuthLayoutProps) {
  const [isDark, setIsDark] = useState(() =>
    typeof document !== "undefined" && document.documentElement.classList.contains("dark"),
  )

  const toggleTheme = () => {
    const nextDark = !isDark
    setIsDark(nextDark)
    setTheme(nextDark ? "dark" : "light")
  }

  return (
    <div className="inds-shell-canvas relative flex min-h-svh w-full flex-col overflow-x-clip text-foreground">
      {/* Subtle architectural hairline grid backdrop */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,var(--border)_1px,transparent_1px),linear-gradient(to_bottom,var(--border)_1px,transparent_1px)] bg-[size:48px_48px] opacity-55 [mask-image:radial-gradient(ellipse_68%_58%_at_24%_36%,black_20%,transparent_78%)]"
      />

      {/* Chromeless single-polarity top bar */}
      <header className="relative z-10 mx-auto flex h-14 w-full max-w-[1040px] shrink-0 items-center justify-between px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--logo-bg)] text-[var(--logo-ink)] shadow-[var(--shadow-logo)]">
            <Layers className="size-[17px]" />
          </div>
          <span className="shrink-0 text-[15px] font-semibold tracking-[-0.02em] text-foreground">
            InfraNexus
          </span>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={toggleTheme}
          className="size-8 rounded-lg text-subtle-foreground hover:text-foreground"
          aria-label={isDark ? "切换至浅色模式" : "切换至深色模式"}
          title={isDark ? "切换至浅色模式" : "切换至深色模式"}
        >
          {isDark ? <Sun className="size-4 text-warning" /> : <Moon className="size-4" />}
        </Button>
      </header>

      {/* Main centered workspace stage */}
      <main className="relative z-10 mx-auto flex w-full max-w-[1040px] flex-1 items-center justify-center px-6 py-6 sm:py-10">
        <div className="grid w-full max-w-[980px] items-center gap-10 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,396px)] lg:gap-14">
          <aside className="hidden min-w-0 lg:flex lg:flex-col lg:gap-6">
            {aside}
          </aside>

          <section className="mx-auto w-full max-w-[396px] rounded-xl border border-border bg-card p-6 shadow-[var(--shadow-card)] sm:p-7">
            {children}
          </section>
        </div>
      </main>

      {/* Quiet bottom metadata strip */}
      <footer className="relative z-10 mx-auto flex w-full max-w-[1040px] shrink-0 flex-wrap items-center justify-between gap-2 px-6 pb-5 text-[11px] text-muted-foreground">
        <span>© {new Date().getFullYear()} InfraNexus</span>
        <span className="font-mono">HttpOnly Cookie 会话保护</span>
      </footer>
    </div>
  )
}
