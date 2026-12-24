import { importMIB } from "./mib"
import { ConditionEditor, type Condition } from "./condition"
import { useState } from "react"
import { useLocation } from "react-router-dom"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { DataTable, DataTableCard, type ColumnDef } from "@/components/data-table"
import { PageHeader } from "@/components/common/page-header"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useConfirm } from "@/components/common/confirm-dialog"
import { useAuth } from "@/stores/auth-context"
import { collection } from "@/services/collection"
import { CollectionCredentials } from "@/pages/assets/collection-credentials"
import {
  passive,
  type Policy,
  type Protocol,
  type Analysis,
  type RecordRow,
  type Catalog,
  type Module,
} from "@/services/passive"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import { getErrorMessage } from "@/lib/api-error"
const status: Record<string, string> = {
  matched: "已匹配",
  ignored: "已忽略",
  unknown: "未知来源",
  ambiguous: "来源歧义",
  no_mib: "缺少 MIB",
  no_rule: "缺少规则",
  unmatched: "条件未命中",
}
const json = (v: unknown) => JSON.stringify(v, null, 2)
function Result({ data }: { data: Analysis }) {
  return (
    <div className="space-y-2 wrap-anywhere">
      <p>
        {status[data.status]} · {data.steps?.join(" → ") || "没有执行规则"}
      </p>
      {data.events?.map((v, i) => (
        <div key={i} className="rounded-md border p-2">
          <strong>
            {v.recovery ? "恢复" : v.level} · {v.key}
          </strong>{" "}
          {v.resource}
          <p>{v.text}</p>
        </div>
      ))}
      <ol className="max-h-72 divide-y overflow-auto">
        {data.variables?.map((v, i) => (
          <li key={i} className="py-2">
            <div>
              {v.label || v.oid} · {v.type}
            </div>
            <code className="text-muted-foreground">
              {v.label && v.oid + " · "}
              {v.value} {v.hex && " · 0x" + v.hex}
            </code>
            {v.display !== v.value && <div>{v.display}</div>}
          </li>
        ))}
      </ol>
    </div>
  )
}
function Browser({ modules }: { modules: Module[] }) {
  const [query, setQuery] = useState("")
  const entries = modules
    .flatMap((m) => m.entries.map((e) => ({ ...e, module: m.name })))
    .filter((e) => [e.module, e.name, e.oid].join(" ").toLowerCase().includes(query.toLowerCase()))
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer font-medium">MIB 与 OID 浏览 · {entries.length}</summary>
      <Input
        className="my-2"
        aria-label="搜索 MIB"
        placeholder="模块、名称或 OID"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <ul className="max-h-60 overflow-y-auto">
        {entries.slice(0, 200).map((e) => (
          <li className="py-1 wrap-anywhere" key={e.oid}>
            {e.module} · {e.name} <code>{e.oid}</code>
          </li>
        ))}
      </ul>
    </details>
  )
}
function Editor({
  protocol,
  node,
  catalog,
  selected,
}: {
  protocol: Protocol
  node: string
  catalog: Catalog
  selected?: RecordRow
}) {
  const { can } = useAuth()
  const client = useQueryClient()
  const confirm = useConfirm()
  const snmp = protocol === "snmp"
  const current = catalog.revisions.find((v) => v.node === node)
  const initial: Policy = current?.policy ?? {
    node,
    protocol,
    enabled: false,
    port: snmp ? 162 : 514,
    transports: snmp ? undefined : ["udp"],
    tls_port: snmp ? undefined : 6514,
    space: "default",
    networks: [],
    sources: [],
    modules: [],
    rules: [],
  }
  const [networkText, setNetworkText] = useState(initial.networks?.join(",") ?? "")
  const [condition, setCondition] = useState<Condition>({})
  const [draft, setDraft] = useState<Policy>(initial)
  const [text, setText] = useState(
    json({
      sources: initial.sources ?? [],
      modules: initial.modules ?? [],
      rules: initial.rules ?? [],
    }),
  )
  const [trial, setTrial] = useState<{ id: string; data: Analysis }>()
  const [busy, setBusy] = useState(false)
  const [credentials, setCredentials] = useState(false)
  const list = useQuery({
    queryKey: ["collection", "credentials"],
    enabled: snmp && can("collection:credentials"),
    queryFn: async ({ signal }) => (await collection.credentials(signal)).data,
  })
  const versions = useQuery({
    queryKey: ["passive", protocol, node, "versions"],
    queryFn: async ({ signal }) =>
      (await passive.catalog(protocol, node, -1, signal)).data.revisions,
  })
  function parse() {
    const input = JSON.parse(text)
    if (
      !["sources", "rules", "modules"].every((k) => Array.isArray(input?.[k])) ||
      Object.keys(input).some((k) => !["sources", "rules", "modules"].includes(k))
    )
      throw new Error("规则包需要 sources、modules、rules 三个数组")
    return { ...draft, rules: input.rules, modules: input.modules, sources: input.sources }
  }
  function load(policy: Policy) {
    setDraft(policy)
    setNetworkText(policy.networks?.join(",") ?? "")
    setText(
      json({
        sources: policy.sources ?? [],
        modules: policy.modules ?? [],
        rules: policy.rules ?? [],
      }),
    )
    setTrial(undefined)
  }
  async function run(publish: boolean) {
    try {
      const policy = parse()
      if (!snmp && policy.enabled && !policy.transports?.length)
        return notify.error("请选择接收协议")
      if (
        publish &&
        !(await confirm({
          title: policy.enabled ? "发布并启用接收策略？" : "发布并停止接收？",
          description: "策略生效后节点将按新版本接收，历史解析不会改变。",
          confirmText: "确认发布",
        }))
      )
        return
      setBusy(true)
      if (publish) {
        await passive.publish(policy, current?.version ?? 0)
        notify.success("已发布，等待节点同步")
        await client.invalidateQueries({ queryKey: ["passive", protocol] })
      } else if (selected)
        setTrial({ id: selected.id, data: (await passive.trial(policy, selected.id)).data })
    } catch (e) {
      notify.error(e instanceof SyntaxError ? "规则包 JSON 格式错误" : getErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  function seed(ignore: boolean) {
    if (!selected) return
    try {
      const p = parse()
      p.rules.unshift({
        id: "rule_" + Date.now(),
        priority: 100,
        prefix: selected.sample.oid,
        when: condition,
        ignore,
        outputs: ignore ? [] : [{ key: "device-event", level: "warning", text: "设备事件 ${oid}" }],
      })
      load(p)
    } catch {
      notify.error("请先修正规则包格式")
    }
  }
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 text-sm">
      <h2 className="font-semibold">接收与解析 · {current ? "V" + current.version : "尚未发布"}</h2>
      <div className="grid grid-cols-12 gap-3">
        <label className="col-span-6">
          地址空间
          <Input
            value={draft.space}
            onChange={(e) => setDraft({ ...draft, space: e.target.value })}
          />
        </label>
        <label className="col-span-6">
          接收端口
          <Input
            type="number"
            min={1}
            max={65535}
            value={draft.port}
            onChange={(e) => setDraft({ ...draft, port: Number(e.target.value) })}
          />
        </label>
        <label className="col-span-12">
          允许来源网段
          <Input
            placeholder="用逗号分隔 CIDR"
            value={networkText}
            onChange={(e) => {
              setNetworkText(e.target.value)
              setDraft({
                ...draft,
                networks: e.target.value
                  .split(",")
                  .map((v) => v.trim())
                  .filter(Boolean),
              })
            }}
          />
        </label>
      </div>
      {!snmp && (
        <fieldset className="space-y-2">
          <legend>接收协议</legend>
          <div className="flex flex-wrap gap-3">
            {["udp", "tcp", "tls"].map((mode) => (
              <label key={mode} className="flex gap-1">
                <input
                  type="checkbox"
                  checked={draft.transports?.includes(mode) ?? false}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      transports: e.target.checked
                        ? [...(draft.transports ?? []), mode]
                        : draft.transports?.filter((v) => v !== mode),
                    })
                  }
                />
                {mode.toUpperCase()}
              </label>
            ))}
          </div>
          {draft.transports?.includes("tls") && (
            <label className="block">
              TLS 端口
              <Input
                type="number"
                min={1}
                max={65535}
                value={draft.tls_port ?? 6514}
                onChange={(e) => setDraft({ ...draft, tls_port: Number(e.target.value) })}
              />
              <span className="text-muted-foreground">需要在接收节点单独配置证书和私钥。</span>
            </label>
          )}
        </fieldset>
      )}
      {snmp && (
        <div className="flex flex-wrap items-center gap-2">
          {can("collection:credentials") ? (
            <>
              <Select
                value={draft.credential || "__empty__"}
                items={[
                  { value: "__empty__", label: "选择 SNMP 凭据" },
                  ...(list.data
                    ?.filter((c) => !c.revoked && c.kind.startsWith("snmp_"))
                    .map((c) => ({ value: c.id, label: c.name })) ?? []),
                ]}
                onValueChange={(next) =>
                  setDraft({ ...draft, credential: !next || next === "__empty__" ? undefined : next })
                }
              >
                <SelectTrigger aria-label="SNMP 凭据" className="min-w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__empty__">选择 SNMP 凭据</SelectItem>
                  {list.data
                    ?.filter((c) => !c.revoked && c.kind.startsWith("snmp_"))
                    .map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              <Button variant="outline" onClick={() => setCredentials(true)}>
                管理凭据
              </Button>
            </>
          ) : (
            <Input
              aria-label="凭据引用"
              placeholder="SNMP 凭据 UUID"
              value={draft.credential ?? ""}
              onChange={(e) => setDraft({ ...draft, credential: e.target.value || undefined })}
            />
          )}
          {credentials && <CollectionCredentials close={() => setCredentials(false)} />}
        </div>
      )}
      <label className="flex gap-2">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
        />
        启用此节点接收
      </label>
      {snmp && <Browser modules={[...catalog.builtins, ...(current?.policy.modules ?? [])]} />}
      <Select
        value="__empty__"
        items={[
          { value: "__empty__", label: "载入历史版本为草稿" },
          ...(versions.data?.map((v) => ({
            value: v.id,
            label: `V${v.version} · ${formatDateTime(v.created_at)}`,
          })) ?? []),
        ]}
        onValueChange={(next) => {
          if (!next || next === "__empty__") return
          const v = versions.data?.find((x) => x.id === next)
          if (v) load(v.policy)
        }}
      >
        <SelectTrigger aria-label="回载历史策略" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__empty__">载入历史版本为草稿</SelectItem>
          {versions.data?.map((v) => (
            <SelectItem key={v.version} value={v.id}>
              V{v.version} · {formatDateTime(v.created_at)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-muted-foreground">
        来源绑定填写 ip、device（设备 UUID），可限定引擎与有效时间。未绑定或存在歧义时只隔离保存。
      </p>
      {snmp && (
        <label className="block cursor-pointer text-primary">
          批量导入 MIB 到草稿
          <input
            type="file"
            multiple
            className="sr-only"
            onChange={async (e) => {
              const files = Array.from(e.target.files ?? [])
              e.target.value = ""
              if (files.length > 64 || files.reduce((n, f) => n + f.size, 0) > 1048576)
                return notify.error("最多 64 个文件，共 1 MiB")
              try {
                const p = parse()
                const mods = importMIB(await Promise.all(files.map((f) => f.text())), [
                  ...catalog.builtins,
                  ...p.modules,
                ])
                load({ ...p, modules: [...p.modules, ...mods] })
                notify.success("已导入草稿，发布时校验依赖和冲突")
              } catch {
                notify.error("无法导入，请检查 SMI 声明、依赖和符号冲突")
              }
            }}
          />
        </label>
      )}
      {selected && (
        <details>
          <summary>预填规则的匹配条件</summary>
          <ConditionEditor value={condition} update={setCondition} />
        </details>
      )}
      <p className="text-sm text-muted-foreground">
        仅记录事件时可省略 resource。生成告警时请填写稳定的资源标识，设备级填
        device。跨来源配对须使用相同的 resource、key 和 rule，恢复输出设置 recovery 为 true。
      </p>
      <textarea
        aria-label="规则包"
        className="min-h-52 w-full rounded-md border bg-background p-3 font-mono text-xs"
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setTrial(undefined)
        }}
      />
      <div className="flex flex-wrap gap-2">
        <label className="cursor-pointer rounded-md border px-3 py-2">
          导入 JSON
          <input
            type="file"
            className="sr-only"
            accept=".json"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              if (!f) return
              if (f.size > 1048576) return notify.error("规则包超过 1 MiB")
              setText(await f.text())
              setTrial(undefined)
            }}
          />
        </label>
        <Button
          variant="outline"
          onClick={() => {
            const a = document.createElement("a")
            a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }))
            a.download = protocol + "-rules.json"
            a.click()
            setTimeout(() => URL.revokeObjectURL(a.href), 1000)
          }}
        >
          导出规则包
        </Button>
        <Button variant="outline" disabled={!selected} onClick={() => seed(false)}>
          预填规则
        </Button>
        <Button variant="outline" disabled={!selected} onClick={() => seed(true)}>
          预填忽略
        </Button>
        <Button variant="secondary" disabled={!selected || busy} onClick={() => run(false)}>
          历史试算
        </Button>
        {can("collection:" + protocol + ":publish") && (
          <Button disabled={!catalog.enabled || busy} onClick={() => run(true)}>
            发布策略
          </Button>
        )}
      </div>
      {trial && trial.id === selected?.id && (
        <>
          <h3 className="font-semibold">试算结果 · 不写入事件</h3>
          <Result data={trial.data} />
        </>
      )}
    </section>
  )
}
function Console({ protocol }: { protocol: Protocol }) {
  const [choice, setChoice] = useState("")
  const { can } = useAuth()
  const [source, setSource] = useState(""),
    [oid, setOID] = useState(""),
    [state, setState] = useState(""),
    [before, setBefore] = useState<RecordRow>()
  const [selected, setSelected] = useState<RecordRow>()
  const catalog = useQuery({
    queryKey: ["passive", protocol, "catalog"],
    queryFn: async ({ signal }) => (await passive.catalog(protocol, undefined, 0, signal)).data,
  })
  const nodes = useQuery({
    queryKey: ["collection", "passive-nodes"],
    enabled: can("collection:configure"),
    queryFn: async ({ signal }) => (await collection.catalog(signal)).data.nodes,
  })
  const node = choice || catalog.data?.center || ""
  const [search, setSearch] = useState("")
  const params = {
    node,
    source,
    oid,
    status: state,
    before: before?.received ?? "",
    before_id: before?.id ?? "",
    search,
  }
  const rows = useQuery({
    queryKey: ["passive", protocol, "records", params],
    queryFn: async ({ signal }) => (await passive.list(protocol, params, signal)).data,
    enabled: !!node && !!catalog.data?.enabled,
    refetchInterval: before ? false : 5000,
  })
  const columns: ColumnDef<RecordRow>[] = [
    {
      accessorKey: "received",
      header: "接收时间",
      cell: ({ row }) => formatDateTime(row.original.received),
    },
    { accessorKey: "source", header: "来源" },
    ...(protocol === "syslog"
      ? [
          {
            id: "message",
            header: "消息",
            cell: ({ row }) => (
              <span className="line-clamp-2 wrap-anywhere">
                {row.original.analysis.variables?.find((v) => v.oid === "message")?.value}
              </span>
            ),
          } satisfies ColumnDef<RecordRow>,
        ]
      : []),
    {
      id: "kind",
      header: "类型",
      cell: ({ row }) => row.original.sample.version + " · " + row.original.sample.kind,
    },
    {
      id: "oid",
      header: protocol === "snmp" ? "通知 OID" : "分类",
      cell: ({ row }) => (
        <button type="button" className="text-primary underline" onClick={() => setSelected(row.original)}>
          {row.original.sample.oid}
        </button>
      ),
    },
    { accessorKey: "status", header: "解析状态", cell: ({ row }) => status[row.original.status] },
  ]
  if (!catalog.data) return <p>{catalog.isError ? "接收配置读取失败" : "正在读取接收配置…"}</p>
  const options = new Map([[catalog.data.center, "中心"]])
  catalog.data.revisions.forEach((v) => {
    if (!options.has(v.node)) options.set(v.node, v.node)
  })
  nodes.data?.forEach((n) => options.set(n.id, n.name))
  return (
    <div className="grid min-w-0 grid-cols-12 gap-3">
      <div className="col-span-12 rounded-xl border border-border bg-card px-4 py-3 shadow-[var(--shadow-card)]">
        <PageHeader
          variant="card"
          title={protocol === "snmp" ? "SNMP 接收": "Syslog 日志"}
          meta={
            !catalog.data.enabled ? (
              <span className="text-xs text-warning">时序库未启用，接收已关闭</span>
            ) : undefined
          }
          actions={
            <Select
              value={node}
              items={[...options].map(([id, name]) => ({ value: id, label: name }))}
              onValueChange={(next) => {
                if (!next) return
                setChoice(next)
                setSelected(undefined)
                setBefore(undefined)
              }}
            >
              <SelectTrigger aria-label="接收节点" className="min-w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[...options].map(([id, name]) => (
                  <SelectItem key={id} value={id}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </div>
      <div className="col-span-12 min-w-0 space-y-3 xl:col-span-8">
        <DataTableCard
          label="接收报文"
          error={rows.error}
          hasData={Boolean(rows.data)}
          onRetry={() => void rows.refetch()}
          retrying={rows.isFetching}
          actions={
            rows.data?.length === 50 ? (
              <Button size="sm" variant="outline" onClick={() => setBefore(rows.data!.at(-1))}>
                更早记录
              </Button>
            ) : undefined
          }
        >
          <DataTable
            columns={columns}
            data={rows.data ?? []}
            loading={rows.isLoading}
            onRefresh={() => void rows.refetch()}
            hideSearch
            searchTrailing={
              <>
                <Input
                  className="h-8 max-w-44 text-xs"
                  placeholder="搜索脱敏内容"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value)
                    setBefore(undefined)
                  }}
                />
                <Input
                  className="h-8 max-w-36 text-xs"
                  placeholder="来源 IP"
                  value={source}
                  onChange={(e) => {
                    setSource(e.target.value)
                    setBefore(undefined)
                  }}
                />
                <Input
                  className="h-8 max-w-44 text-xs"
                  placeholder={protocol === "snmp" ? "通知 OID": "日志分类"}
                  value={oid}
                  onChange={(e) => {
                    setOID(e.target.value)
                    setBefore(undefined)
                  }}
                />
                <Select
                  value={state || "__all__"}
                  items={[
                    { value: "__all__", label: "全部状态" },
                    ...Object.entries(status).map(([k, v]) => ({ value: k, label: v })),
                  ]}
                  onValueChange={(next) => {
                    setState(!next || next === "__all__" ? "" : next)
                    setBefore(undefined)
                  }}
                >
                  <SelectTrigger aria-label="解析状态" className="min-w-28">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">全部状态</SelectItem>
                    {Object.entries(status).map(([k, v]) => (
                      <SelectItem key={k} value={k}>
                        {v}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {before && (
                  <Button size="sm" variant="outline" onClick={() => setBefore(undefined)}>
                    回到实时
                  </Button>
                )}
              </>
            }
            emptyTitle="暂无接收报文"
          />
        </DataTableCard>
        {selected && (
          <section className="space-y-3 rounded-xl border border-border bg-card p-4 text-sm shadow-[var(--shadow-card)] wrap-anywhere">
            <h2 className="font-semibold">
              解析详情 · {selected.source} · {formatDateTime(selected.received)}
            </h2>
            <p>
              {selected.space} · {selected.device ?? "来源隔离"} · 重复 {selected.duplicates ?? 0}{" "}
              次 · 策略 V{selected.version} · {selected.revision}
            </p>
            <Result data={selected.analysis} />
            <details>
              <summary>脱敏 JSON</summary>
              <pre className="max-h-80 overflow-auto text-xs">{json(selected)}</pre>
            </details>
          </section>
        )}
      </div>
      <div className="col-span-12 min-w-0 xl:col-span-4">
        <Editor
          key={node + ":" + catalog.data.revisions.find((v) => v.node === node)?.version}
          node={node}
          selected={selected}
          protocol={protocol}
          catalog={catalog.data}
        />
      </div>
    </div>
  )
}
export default function PassivePage() {
  const protocol = useLocation().pathname.endsWith("syslog") ? "syslog" : "snmp"
  return <Console key={protocol} protocol={protocol} />
}
