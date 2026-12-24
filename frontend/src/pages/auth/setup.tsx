import { useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useStore } from "@tanstack/react-form"
import { AlertCircle, ArrowRight, Building2, Server, ShieldCheck } from "lucide-react"
import { z } from "zod"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { FormField, useAppForm } from "@/components/form"
import { getErrorMessage, getErrorStatus } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { meetsPolicy } from "@/lib/password"
import { authService } from "@/services/auth"
import { useAuth } from "@/stores/auth-context"
import { AuthLayout } from "./auth-layout"

const setupNotes = [
  {
    icon: ShieldCheck,
    title: "内置管理员 admin",
    text: "拥有初始平台管理权限，初始化完成后请妥善保管凭证",
  },
  {
    icon: Building2,
    title: "后续可接入 AD / LDAP 企业域",
    text: "在「组织 · 身份源集成」中配置域认证与部门树自动同步",
  },
  {
    icon: Server,
    title: "启用全栈基础设施模块",
    text: "配置机房机柜、硬件型号、分布式采集节点与多级审批工单",
  },
]

const setupSchema = z
  .object({
    password: z
      .string()
      .min(1, "请输入初始密码")
      .refine((v) => new TextEncoder().encode(v).length <= 72, "密码不能超过 72 字节")
      .refine(meetsPolicy, "至少 8 位，包含大写字母、小写字母、数字、符号中的 3 类"),
    confirmation: z.string().min(1, "请再次输入确认密码"),
  })
  .refine((data) => data.password === data.confirmation, {
    message: "两次输入的密码不一致",
    path: ["confirmation"],
  })

export default function SetupPage() {
  const navigate = useNavigate()
  const { checkSetup } = useAuth()
  const [checking, setChecking] = useState(true)
  const [setupError, setSetupError] = useState("")

  const defaultValues = useMemo(() => ({ password: "", confirmation: "" }), [])

  const { form, formRef, submit, formError } = useAppForm({
    open: !checking,
    resetKey: "setup",
    defaultValues,
    schema: setupSchema,
    serverFieldNames: { password: "password" },
    fallbackErrorMessage: "初始化失败，请稍后重试",
    onSubmit: async (values) => {
      setSetupError("")
      await authService.initialize(values.password)
      form.reset(defaultValues)
      notify.success("管理员初始化成功", "请使用 admin 和刚设置的密码登录")
      // Synchronize the global gate before leaving setup. On a read failure it
      // shows the retry screen instead of allowing another initialization.
      if ((await checkSetup()) === true) navigate("/login", { replace: true })
    },
    onError: async (err) => {
      if (getErrorStatus(err) === 403) {
        if ((await checkSetup()) === false) {
          setSetupError(getErrorMessage(err, "初始化请求被拒绝"))
        }
      }
    },
  })

  const isSubmitting = useStore(form.store, (state) => state.isSubmitting)

  useEffect(() => {
    let active = true
    // Recheck when this page mounts, independently of the initial app probe.
    void checkSetup().then((initialized) => {
      if (active && initialized === false) setChecking(false)
    })
    return () => {
      active = false
    }
  }, [checkSetup])

  const visibleError = setupError || formError

  return (
    <AuthLayout
      aside={
        <>
          <div className="space-y-3.5">
            <span className="inline-flex w-fit items-center gap-2 rounded-md border border-border bg-card/75 px-2.5 py-1 font-mono text-[11px] text-subtle-foreground shadow-[var(--shadow-card)]">
              首次部署 · 系统初始化
            </span>
            <h2 className="text-[30px] leading-[1.2] font-semibold tracking-[-0.03em] text-foreground xl:text-[34px]">
              初始化平台管理员，
              <br />
              启用基础设施工作台
            </h2>
            <p className="max-w-[460px] text-[13.5px] leading-relaxed text-subtle-foreground">
              设置内置 admin 账号初始密码后，即可进入 InfraNexus 配置机房机柜、硬件型号、AD / LDAP 身份源与分布式采集节点。
            </p>
          </div>

          <ul className="divide-y divide-border border-y border-border">
            {setupNotes.map(({ icon: Icon, title, text }) => (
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
          <h1 className="text-xl font-semibold tracking-[-0.02em] text-foreground">初始化管理员</h1>
          <p className="text-xs text-muted-foreground">首次使用，请为管理员账号设置登录密码。</p>
        </div>
        {checking ? (
          <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner />
            正在检查初始化状态…
          </div>
        ) : (
          <form
            ref={formRef}
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              event.stopPropagation()
              void submit()
            }}
          >
            <FieldGroup>
              {visibleError && (
                <Alert variant="destructive" role="alert">
                  <AlertCircle />
                  <AlertDescription>{visibleError}</AlertDescription>
                </Alert>
              )}
              <Field>
                <FieldLabel htmlFor="setup-username">管理员账号</FieldLabel>
                <Input id="setup-username" value="admin" readOnly autoComplete="username" className="h-9 font-mono" />
                <FieldDescription className="text-xs">内置管理员账号，用于管理系统和分配权限。</FieldDescription>
              </Field>
              <form.Field name="password">
                {(field) => (
                  <FormField
                    field={field}
                    label="初始密码"
                    idPrefix="setup"
                    required
                    description="至少 8 位，包含大写字母、小写字母、数字、符号中的 3 类。"
                  >
                    {(inputProps) => (
                      <Input
                        {...inputProps}
                        type="password"
                        autoComplete="new-password"
                        autoFocus
                        className="h-9"
                        value={field.state.value}
                        onChange={(e) => {
                          if (setupError) setSetupError("")
                          field.handleChange(e.target.value)
                        }}
                        onBlur={field.handleBlur}
                        disabled={isSubmitting}
                      />
                    )}
                  </FormField>
                )}
              </form.Field>
              <form.Field name="confirmation">
                {(field) => (
                  <FormField
                    field={field}
                    label="确认密码"
                    idPrefix="setup"
                    required
                  >
                    {(inputProps) => (
                      <Input
                        {...inputProps}
                        type="password"
                        autoComplete="new-password"
                        className="h-9"
                        value={field.state.value}
                        onChange={(e) => {
                          if (setupError) setSetupError("")
                          field.handleChange(e.target.value)
                        }}
                        onBlur={field.handleBlur}
                        disabled={isSubmitting}
                      />
                    )}
                  </FormField>
                )}
              </form.Field>
              <Button type="submit" className="h-9 w-full" disabled={isSubmitting}>
                {isSubmitting ? <Spinner /> : <ArrowRight data-icon="inline-start" />}
                {isSubmitting ? "正在初始化…" : "创建管理员"}
              </Button>
            </FieldGroup>
          </form>
        )}
      </div>
    </AuthLayout>
  )
}
