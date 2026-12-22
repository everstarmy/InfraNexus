import { useEffect, useRef, useState } from "react"
import { Cable, ChevronRight, Download, Plus, Trash2, Upload, X } from "lucide-react"
import { useConfirm } from "@/components/common/confirm-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { notify } from "@/lib/notify"
import type { PortTemplate } from "@/services/receiving-models"
import { parsePorts, portError } from "./port-templates"

interface Props {
  rows: PortTemplate[]
  editable: boolean
  count?: number | null
  onChange: (rows: PortTemplate[]) => void
}

export function PortTemplateEditor({ rows, editable, count, onChange }: Props) {
  const confirm = useConfirm()
  const file = useRef<HTMLInputElement>(null)
  const importId = useRef(0)
  useEffect(
    () => () => {
      importId.current++
    },
    [],
  )
  const [active, setActive] = useState<number | null>(null)
  const [search, setSearch] = useState("")
  const firstInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (active !== null) firstInput.current?.focus()
  }, [active])
  const error = portError(rows, count)
  const query = search.trim().toLowerCase()
  const visible = rows
    .map((port, i) => ({ port, i }))
    .filter(
      ({ port, i }) =>
        i === active ||
        !query ||
        [port.name, port.protocol, port.connector, ...port.channels.map((c) => c.number)].some(
          (s) => s.toLowerCase().includes(query),
        ),
    )
  function exportPorts() {
    const a = document.createElement("a")
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(rows, null, 2)], { type: "application/json" }),
    )
    a.download = "port-templates.json"
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  async function importPorts(source: File) {
    try {
      if (source.size > 4 * 1024 * 1024) throw new Error("文件不能超过 4 MiB")
      const id = ++importId.current
      const next = parsePorts(await source.text())
      if (importId.current !== id) return
      if (!next.length) throw new Error("导入文件没有端口")
      confirm({
        title: `导入 ${next.length} 个物理端口`,
        description: `将替换草稿中的 ${rows.length} 个端口。请核对通道顺序，保存草稿后生效。`,
        confirmText: "替换模板",
        onConfirm: () => {
          if (importId.current !== id) return
          setSearch("")
          setActive(null)
          onChange(next)
        },
      })
    } catch (e) {
      notify.error(
        e instanceof Error && !(e instanceof SyntaxError)
          ? e.message
          : "无法解析文件，请使用端口模板 JSON 数组",
      )
    }
  }
  return (
    <section aria-label="端口模板" className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">端口模板</h3>
        <Badge variant="secondary" className="font-normal tabular-nums">
          {rows.length} 个物理端口 · {rows.reduce((n, p) => n + p.channels.length, 0)} 个通道
        </Badge>
        <div className="ml-auto flex flex-wrap gap-2">
          {rows.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!!error}
              onClick={exportPorts}
            >
              <Download />
              导出
            </Button>
          )}
          {editable && (
            <>
              <input
                ref={file}
                type="file"
                hidden
                accept=".json,application/json"
                aria-label="导入端口模板"
                onChange={(e) => {
                  const source = e.target.files?.[0]
                  e.target.value = ""
                  if (source) void importPorts(source)
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => file.current?.click()}
              >
                <Upload />
                导入 JSON
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={rows.length >= 1024}
                onClick={() => {
                  setSearch("")
                  setActive(rows.length)
                  onChange([
                    ...rows,
                    {
                      name: "",
                      protocol: "",
                      connector: "",
                      speed_mbps: 0,
                      channels: [{ number: "" }],
                    },
                  ])
                }}
              >
                <Plus />
                添加端口
              </Button>
            </>
          )}
        </div>
      </div>
      {!rows.length ? (
        <div className="flex items-center gap-2 rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
          <Cable className="size-4 shrink-0" />
          {editable
            ? "只登记当前宿主自带的端口。可拆卸板卡的端口在组件版本中维护。"
            : "此版本未配置端口模板"}
        </div>
      ) : (
        <>
          {(rows.length > 8 || search) && (
            <Input
              aria-label="查找端口"
              placeholder="查找端口、协议、连接器或通道编号"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setActive(null)
              }}
            />
          )}
          <div className="max-h-[60svh] divide-y overflow-auto rounded-lg border">
            {!visible.length && <p className="p-3 text-sm text-muted-foreground">没有匹配的端口</p>}
            {visible.map(({ port: p, i }) => {
              const patch = (value: Partial<PortTemplate>) =>
                onChange(rows.map((row, j) => (j === i ? { ...row, ...value } : row)))
              const expanded = active === i && editable
              const summary = (
                <>
                  {editable && (
                    <ChevronRight className={expanded ? "size-4 rotate-90" : "size-4"} />
                  )}
                  <span className="break-all font-mono text-sm font-semibold">
                    {p.name || `端口 ${i + 1}`}
                  </span>
                  <span className="break-all text-muted-foreground">
                    {[p.protocol, p.connector, p.speed_mbps ? `${p.speed_mbps} Mbps / 通道` : ""]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <span className="ml-auto flex flex-wrap gap-1">
                    {p.channels.map((c, j) => (
                      <span
                        key={j}
                        className="break-all rounded-md border bg-muted/40 px-2 py-1 font-mono"
                      >
                        {c.number || "待编号"}{" "}
                        <span className="text-muted-foreground">Index {c.index ?? "—"}</span>
                      </span>
                    ))}
                  </span>
                </>
              )
              const style = "flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-xs"
              return (
                <div key={i}>
                  {editable ? (
                    <button
                      type="button"
                      className={
                        style +
                        " hover:bg-muted/30 focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
                      }
                      aria-expanded={expanded}
                      onClick={() => setActive(expanded ? null : i)}
                    >
                      {summary}
                    </button>
                  ) : (
                    <div className={style}>{summary}</div>
                  )}
                  {expanded && (
                    <div className="space-y-3 bg-muted/20 p-3 text-xs">
                      <div className="grid grid-cols-12 gap-2">
                        {(
                          [
                            ["name", "端口名称", "QSFP0"],
                            ["protocol", "协议", "FC"],
                            ["connector", "连接器", "QSFP"],
                          ] as const
                        ).map(([key, title, hint]) => (
                          <label className="col-span-6 space-y-1 lg:col-span-3" key={key}>
                            {title}
                            <Input
                              maxLength={64}
                              ref={key === "name" ? firstInput : undefined}
                              placeholder={hint}
                              value={p[key]}
                              onChange={(e) => patch({ [key]: e.target.value })}
                            />
                          </label>
                        ))}
                        <label className="col-span-6 space-y-1 lg:col-span-3">
                          通道速率 (Mbps)
                          <Input
                            type="number"
                            min={1}
                            placeholder="32000"
                            value={p.speed_mbps || ""}
                            onChange={(e) => patch({ speed_mbps: Number(e.target.value) })}
                          />
                        </label>
                      </div>
                      <p className="text-muted-foreground">
                        按分路顺序登记通道。Index 未确认时留空，0 表示已确认的编号。
                      </p>
                      <div className="grid grid-cols-12 gap-3">
                        {p.channels.map((c, j) => {
                          const update = (value: Partial<typeof c>) =>
                            patch({
                              channels: p.channels.map((ch, k) =>
                                j === k ? { ...ch, ...value } : ch,
                              ),
                            })
                          return (
                            <div key={j} className="col-span-12 flex items-end gap-2 md:col-span-6">
                              <label className="min-w-0 flex-1 space-y-1">
                                通道 {j + 1} 编号
                                <Input
                                  value={c.number}
                                  maxLength={64}
                                  onChange={(e) => update({ number: e.target.value })}
                                />
                              </label>
                              <label className="min-w-0 flex-1 space-y-1">
                                Index
                                <Input
                                  type="number"
                                  min={0}
                                  placeholder="未知"
                                  value={c.index ?? ""}
                                  onChange={(e) =>
                                    update({
                                      index:
                                        e.target.value === "" ? undefined : Number(e.target.value),
                                    })
                                  }
                                />
                              </label>
                              <Button
                                size="icon"
                                type="button"
                                variant="ghost"
                                disabled={p.channels.length === 1}
                                aria-label={`移除通道 ${j + 1}`}
                                onClick={() =>
                                  confirm({
                                    title: "移除通道",
                                    tone: "destructive",
                                    description: `移除第 ${j + 1} 条通道并按顺序重排？`,
                                    confirmText: "移除",
                                    onConfirm: () =>
                                      patch({ channels: p.channels.filter((_, k) => j !== k) }),
                                  })
                                }
                              >
                                <X />
                              </Button>
                            </div>
                          )
                        })}
                      </div>
                      <div className="flex justify-between">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={p.channels.length >= 64}
                          onClick={() => patch({ channels: [...p.channels, { number: "" }] })}
                        >
                          <Plus />
                          添加通道
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="text-destructive"
                          onClick={() =>
                            confirm({
                              title: "移除物理端口",
                              tone: "destructive",
                              description: `移除 ${p.name || "未命名端口"} 及其全部通道？`,
                              confirmText: "移除",
                              onConfirm: () => {
                                setActive(null)
                                onChange(rows.filter((_, k) => k !== i))
                              },
                            })
                          }
                        >
                          <Trash2 />
                          移除端口
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}
