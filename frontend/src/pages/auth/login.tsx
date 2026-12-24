import { useEffect, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Building2,
  ClipboardCheck,
  Eye,
  EyeOff,
  Fingerprint,
  Info,
  KeyRound,
  Lock,
  Server,
  User,
  Waypoints,
} from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from "@/components/ui/input-group"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { getErrorCode, getErrorMessage, BizCode } from "@/lib/api-error"
import { queryKeys } from "@/lib/query-keys"
import { authService } from "@/services/auth"
import { useAuth } from "@/stores/auth-context"
import { AuthLayout } from "./auth-layout"

type Mode = "local" | "domain"

const MODE_KEY = "infranexus_login_mode"

const capabilities = [
  {
    icon: Server,
    title: "硬件资产与分批验收",
    text: "采购订单、扫码连续收货、组件入库、端口实例与维保台账全周期留痕",
  },
  {
    icon: Waypoints,
    title: "空间拓扑、IPAM 与物理配线",
    text: "机房机柜立面、子网地址池、ODF 配线架与光纤通道逐跳追踪",
  },
  {
    icon: Activity,
    title: "分布式采集与主动/被动告警",
    text: "中心与卫星协同采样、SNMP / Syslog 解析、维护日历与恢复复核",
  },
  {
    icon: ClipboardCheck,
    title: "变更工单与统一身份权限",
    text: "可编排多级签核与自动流转，支持本地与 AD / LDAP 域认证及细粒度 RBAC",
  },
]

export default function LoginPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const { isAuthenticated, login } = useAuth()
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) === "domain" ? "domain" : "local"))
  const [domain, setDomain] = useState("")
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [capsLock, setCapsLock] = useState(false)
  const usernameRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const submittingRef = useRef(false)
  const [showPassword, setShowPassword] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (error && !submitting) {
      // Wait for React to commit the input's enabled state before focusing it.
      passwordRef.current?.focus()
      passwordRef.current?.select()
    }
  }, [error, submitting])

  const redirect = new URLSearchParams(location.search).get("redirect") || "/"
  const domainsQuery = useQuery({
    queryKey: queryKeys.loginDomains,
    queryFn: async () => (await authService.domains()).data,
    staleTime: 60 * 1000,
  })
  const domains = domainsQuery.data ?? []

  useEffect(() => {
    if (domainsQuery.isSuccess && !domains.some((item) => item.domain === domain)) {
      setDomain(domains[0]?.domain ?? "")
    }
  }, [domain, domains, domainsQuery.isSuccess])

  useEffect(() => {
    if (isAuthenticated) navigate(redirect, { replace: true })
  }, [isAuthenticated, navigate, redirect])

  const switchMode = (next: Mode) => {
    setMode(next)
    localStorage.setItem(MODE_KEY, next)
    setUsername("")
    setPassword("")
    setError("")
    setTouched(false)
    setCapsLock(false)
    requestAnimationFrame(() => usernameRef.current?.focus())
  }

  const trackCapsLock = (e: React.KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState("CapsLock"))

  const hasDomains = domains.length > 0
  const domainMode = hasDomains && mode === "domain"
  const usernameMissing = touched && !username.trim()
  const passwordMissing = touched && !password

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submittingRef.current) return
    setTouched(true)
    if (!username.trim()) {
      usernameRef.current?.focus()
      return
    }
    if (!password) {
      passwordRef.current?.focus()
      return
    }
    submittingRef.current = true
    setSubmitting(true)
    setError("")
    try {
      const res = await authService.login({
        username: username.trim(),
        password,
        domain: domainMode ? domain : undefined,
      })
      login(res.data.user)
      navigate(redirect, { replace: true })
    } catch (err) {
      const code = getErrorCode(err)
      if (code === BizCode.DirectoryUnavailable) setError("企业目录服务暂时不可用，请稍后重试或改用本地账号登录")
      else setError(getErrorMessage(err, "登录失败，请检查账号和密码"))
      // Keep the account but ask for the password again, like most sign-in forms.
      if (code === BizCode.InvalidCredentials) {
        setPassword("")
        setTouched(false)
      }
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout
      aside={
        <>
          <div className="space-y-3.5">
            <span className="inline-flex w-fit items-center gap-2 rounded-md border border-border bg-card/75 px-2.5 py-1 font-mono text-[11px] text-subtle-foreground shadow-[var(--shadow-card)]">
              DCIM · 硬件资产 · 分布式采集 · 变更工单
            </span>
            <h2 className="text-[30px] leading-[1.2] font-semibold tracking-[-0.03em] text-foreground xl:text-[34px]">
              数据中心基础设施与
              <br />
              资产运维一体化工作台
            </h2>
            <p className="max-w-[460px] text-[13.5px] leading-relaxed text-subtle-foreground">
              覆盖硬件采购与分批验收、机房机柜与物理配线追踪、IPAM 网段规划、分布式采集告警，以及多级审批工单与统一身份权限。
            </p>
          </div>

          <ul className="divide-y divide-border border-y border-border">
            {capabilities.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex items-start gap-3 py-3.5">
                <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-card shadow-[var(--shadow-nav-pill)] dark:bg-white/[0.06]">
                  <Icon className="size-4 text-primary" />
                </div>
                <div className="min-w-0 space-y-0.5">
                  <p className="text-[13px] font-medium text-foreground">{title}</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">{text}</p>
                </div>
              </li>
            ))}
          </ul>
        </>
      }
    >
      <div className="space-y-5">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-[-0.02em] text-foreground">登录工作台</h1>
          <p className="text-xs text-muted-foreground">
            {hasDomains ? "使用本地账号或企业 AD 域账号进入控制台" : "使用本地账号进入控制台"}
          </p>
        </div>

        {hasDomains && (
          <Tabs value={mode} onValueChange={(v) => switchMode(v as Mode)}>
            <TabsList className="grid h-8 w-full grid-cols-2">
              <TabsTrigger value="local" className="gap-1.5 text-xs">
                <KeyRound />
                本地账号
              </TabsTrigger>
              <TabsTrigger value="domain" className="gap-1.5 text-xs">
                <Building2 />
                企业 AD 域账号
              </TabsTrigger>
            </TabsList>
          </Tabs>
        )}

        <form
          onSubmit={handleSubmit}
          onKeyDown={(event) => {
            // Ignore held-Enter auto-repeat without interfering with native form submission or IME commits.
            if (event.key === "Enter" && event.repeat) {
              event.preventDefault()
            }
          }}
          className="space-y-4"
          noValidate
        >
          {error && (
            <Alert id="login-form-error" variant="destructive" role="alert" aria-live="assertive" className="motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1">
              <AlertCircle />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {domainMode && domains.length > 0 && (
            <Field>
              <FieldLabel htmlFor="login-domain">认证域</FieldLabel>
              <Select
                value={domain}
                disabled={domains.length === 1}
                onValueChange={(v) => setDomain(String(v))}
                items={domains.map((d) => ({ value: d.domain, label: `${d.name}（${d.domain}）` }))}
              >
                <SelectTrigger id="login-domain" className="h-9 w-full">
                  <SelectValue placeholder="选择认证域" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {domains.map((d) => (
                      <SelectItem key={d.domain} value={d.domain}>
                        <Building2 className="text-muted-foreground" />
                        {d.name}（{d.domain}）
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          )}

          <Field data-invalid={usernameMissing || undefined}>
            <FieldLabel htmlFor="login-username">{domainMode ? "域账号" : "用户名"}</FieldLabel>
            <InputGroup className="h-9 rounded-lg">
              <InputGroupAddon>
                {domainMode ? <Fingerprint /> : <User />}
              </InputGroupAddon>
              <InputGroupInput
                id="login-username"
                autoComplete="username"
                autoFocus
                ref={usernameRef}
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value)
                  if (error) setError("")
                }}
                placeholder={domainMode ? "工号 / 统一通行证账号，如 zhangsan" : "请输入用户名"}
                aria-invalid={usernameMissing || undefined}
                aria-describedby={usernameMissing ? "login-username-error" : error ? "login-form-error" : undefined}
                disabled={submitting}
              />
              {domainMode && domain && (
                <InputGroupAddon align="inline-end">
                  <InputGroupText className="font-mono text-xs">@{domain}</InputGroupText>
                </InputGroupAddon>
              )}
            </InputGroup>
            {domainMode && <FieldDescription className="text-xs">首次登录自动同步建档，使用企业域密码验证。</FieldDescription>}
            {usernameMissing && <FieldError id="login-username-error">请输入{domainMode ? "域账号" : "用户名"}</FieldError>}
          </Field>

          <Field data-invalid={passwordMissing || undefined}>
            <FieldLabel htmlFor="login-password">{domainMode ? "域密码" : "登录密码"}</FieldLabel>
            <InputGroup className="h-9 rounded-lg">
              <InputGroupAddon>
                <Lock />
              </InputGroupAddon>
              <InputGroupInput
                id="login-password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                ref={passwordRef}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value)
                  if (error) setError("")
                }}
                onKeyDown={trackCapsLock}
                onKeyUp={trackCapsLock}
                onBlur={() => setCapsLock(false)}
                placeholder={domainMode ? "请输入域账号密码" : "请输入登录密码"}
                aria-invalid={passwordMissing || undefined}
                aria-describedby={passwordMissing ? "login-password-error" : error ? "login-form-error" : undefined}
                disabled={submitting}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  size="icon-xs"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                >
                  {showPassword ? <EyeOff /> : <Eye />}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            {passwordMissing && <FieldError id="login-password-error">请输入密码</FieldError>}
            {capsLock && !passwordMissing && (
              <p role="status" className="flex items-center gap-1.5 text-xs text-warning">
                <Info className="size-3.5" />
                大写锁定已开启
              </p>
            )}
          </Field>

          <Button type="submit" className="h-9 w-full" disabled={submitting}>
            {submitting ? (
              <>
                <Spinner />
                正在验证身份…
              </>
            ) : (
              <>
                {domainMode ? "使用域账号登录" : "登录控制台"}
                <ArrowRight />
              </>
            )}
          </Button>
        </form>
      </div>
    </AuthLayout>
  )
}
