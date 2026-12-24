import { useState, type FormEvent } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { useConfirm } from "@/components/common/confirm-dialog"
import { getErrorMessage } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { collection, type Credential } from "@/services/collection"

const labels: Record<string, string> = {
  password: "账号密码",
  token: "API 令牌",
  snmp_community: "SNMP v1 / v2c",
  snmp_usm: "SNMP v3 USM",
}
export function CollectionCredentials({ close }: { close: () => void }) {
  const confirm = useConfirm()
  const client = useQueryClient()
  const [draft, setDraft] = useState<Credential>()
  const [kind, setKind] = useState("password")
  const [busy, setBusy] = useState(false)
  const list = useQuery({
    queryKey: ["collection", "credentials"],
    queryFn: async ({ signal }) => (await collection.credentials(signal)).data,
  })
  function edit(row?: Credential) {
    setDraft(row)
    setKind(row?.kind ?? "password")
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const values = new FormData(form)
    if (
      draft &&
      !(await confirm({
        title: "轮换采集凭据？",
        description: `关联的 ${draft.references} 个引用将更新版本。此操作不会修改设备上的账号。`,
        confirmText: "确认轮换",
      }))
    )
      return
    setBusy(true)
    try {
      await collection.saveCredential(
        {
          kind,
          name: String(values.get("label")),
          username: String(values.get("username") ?? ""),
          secret:
            String(values.get("secret")) +
            (kind === "snmp_usm" ? "\n" + String(values.get("privacy")) : ""),
        },
        draft,
      )
      form.reset()
      edit()
      notify.success(draft ? "凭据已轮换" : "凭据已创建")
      await client.invalidateQueries({ queryKey: ["collection"] })
    } catch (e) {
      notify.error(getErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  async function revoke(row: Credential) {
    if (
      !(await confirm({
        title: "撤销「" + row.name + "」？",
        tone: "destructive",
        description: `关联的 ${row.references} 个引用将无法再使用此凭据。设备端账号需单独停用。`,
        confirmText: "撤销凭据",
      }))
    )
      return
    setBusy(true)
    try {
      await collection.revoke(row)
      edit()
      notify.success("凭据已撤销")
      await client.invalidateQueries({ queryKey: ["collection"] })
    } catch (e) {
      notify.error(getErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>采集凭据</DialogTitle>
          <DialogDescription>
            凭据加密保存，提交后无法查看账号和密钥。设备只保存引用。
          </DialogDescription>
        </DialogHeader>
        <form
          key={draft?.id ?? "create"}
          onSubmit={save}
          className="grid grid-cols-12 gap-3 rounded-lg border p-4"
        >
          <div className="col-span-12 text-sm font-medium">
            {draft ? "轮换凭据 · " + draft.name : "新建凭据"}
          </div>
          <label className="col-span-12 space-y-1 text-sm sm:col-span-7">
            凭据名称
            <Input
              required
              maxLength={128}
              name="label"
              readOnly={!!draft}
              defaultValue={draft?.name}
            />
          </label>
          <label className="col-span-12 grid gap-1 text-sm sm:col-span-5">
            认证方式
            <Select
              items={labels}
              value={kind}
              disabled={!!draft}
              onValueChange={(value) => value && setKind(value)}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(labels).map(([value, title]) => (
                  <SelectItem key={value} value={value}>
                    {title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          {(kind === "password" || kind === "snmp_usm") && (
            <label className="col-span-12 space-y-1 text-sm sm:col-span-6">
              账号
              <Input required name="username" autoComplete="off" />
            </label>
          )}
          <label
            className={
              kind === "password"
                ? "col-span-12 space-y-1 text-sm sm:col-span-6"
                : "col-span-12 space-y-1 text-sm"
            }
          >
            {
              (
                {
                  password: "密码",
                  token: "令牌",
                  snmp_community: "团体字",
                  snmp_usm: "认证口令（SHA-256）",
                } as Record<string, string>
              )[kind]
            }
            <Input key={kind} required name="secret" type="password" autoComplete="new-password" />
          </label>
          {kind === "snmp_usm" && (
            <label className="col-span-12 space-y-1 text-sm">
              加密口令（AES-128）
              <Input
                required
                name="privacy"
                type="password"
                minLength={8}
                autoComplete="new-password"
              />
            </label>
          )}
          <div className="col-span-12 flex justify-end gap-2">
            {draft && (
              <Button type="button" variant="outline" disabled={busy} onClick={() => edit()}>
                取消轮换
              </Button>
            )}
            <Button disabled={busy} type="submit">
              {draft ? "保存新凭据" : "创建凭据"}
            </Button>
          </div>
        </form>
        <div className="divide-y">
          {list.isLoading ? (
            "正在读取凭据…"
          ) : list.isError ? (
            <Button variant="outline" onClick={() => void list.refetch()}>
              读取失败，重试
            </Button>
          ) : !list.data?.length ? (
            <p className="text-sm text-muted-foreground">尚无凭据</p>
          ) : (
            list.data.map((row) => (
              <div key={row.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <div className="min-w-0">
                  <div className="truncate">{row.name}</div>
                  <span className="text-xs text-muted-foreground">
                    {labels[row.kind]} · v{row.version} · {row.references} 个引用
                  </span>
                </div>
                {row.revoked ? (
                  "已撤销"
                ) : (
                  <div className="flex gap-1">
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => edit(row)}>
                      轮换
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-destructive"
                      disabled={busy}
                      onClick={() => void revoke(row)}
                    >
                      撤销
                    </Button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
