import { useEffect, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import {
  AlertCircle,
  ArrowRight,
  Building2,
  Eye,
  EyeOff,
  Fingerprint,
  Info,
  KeyRound,
  Lock,
  User,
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
    retry: false,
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
  const waitingForDomain = mode === "domain" && domainsQuery.isPending
  // A late domain response must never redirect credentials typed into the local form.
  const keepLocalMode = () => {
    if (!hasDomains && mode === "domain") setMode("local")
  }
  const usernameMissing = touched && !username.trim()
  const passwordMissing = touched && !password

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submittingRef.current || waitingForDomain || (domainMode && !domain)) return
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
        <div className="space-y-4">
          <h2 className="text-[30px] leading-tight font-semibold tracking-[-0.02em] xl:text-[34px]">
            数据中心基础设施
            <br />
            与资产运维工作台
          </h2>
          <p className="max-w-sm text-sm leading-relaxed text-subtle-foreground">
            管理设备与机房资源，追踪网络连接，在同一工作台处理告警和变更工单。
          </p>
        </div>
      }
    >
      <div className="space-y-5">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-[-0.02em] text-foreground">登录工作台</h1>
          <p className="text-xs text-muted-foreground">
            {hasDomains ? "使用本地账号或企业 AD 域账号进入控制台" : "使用本地账号进入控制台"}
          </p>
        </div>

        {domainsQuery.isError && (
          <Alert role="alert">
            <AlertCircle />
            <AlertDescription>
              企业域列表加载失败，可使用本地账号登录。
              <Button type="button" variant="link" disabled={domainsQuery.isFetching}
                onClick={() => void domainsQuery.refetch()}>
                重试加载企业域
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {hasDomains && (
          <Tabs value={mode} onValueChange={(v) => switchMode(v as Mode)}>
            <TabsList className="grid h-8 w-full grid-cols-2">
              <TabsTrigger disabled={submitting} value="local" className="gap-1.5 text-xs">
                <KeyRound />
                本地账号
              </TabsTrigger>
              <TabsTrigger disabled={submitting} value="domain" className="gap-1.5 text-xs">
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
                disabled={submitting || domains.length === 1}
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
                  keepLocalMode()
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
                  keepLocalMode()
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

          <Button type="submit" className="h-9 w-full" disabled={submitting || waitingForDomain || (domainMode && !domain)}>
            {waitingForDomain ? "正在加载企业域…" : submitting ? (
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
