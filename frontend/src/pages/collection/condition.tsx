import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
export type Condition = { op?: string; oid?: string; value?: string; children?: Condition[] }
const ops: Record<string, string> = {
  "": "无附加条件",
  all: "全部满足",
  any: "任一满足",
  not: "取反",
  exists: "存在",
  eq: "等于",
  contains: "包含",
  prefix: "前缀",
  regex: "正则",
  bit: "置位",
}
export function ConditionEditor({
  value,
  update,
  depth = 0,
}: {
  value: Condition
  update: (c: Condition) => void
  depth?: number
}) {
  const op = value.op ?? ""
  const children = value.children ?? []
  return (
    <div className="space-y-2 border-l pl-2">
      <Select
        value={op || "__empty__"}
        items={Object.entries(ops)
          .filter(([k]) => !depth || k)
          .map(([k, v]) => ({ value: k || "__empty__", label: v }))}
        onValueChange={(raw) => {
          const next = !raw || raw === "__empty__" ? "" : raw
          update(
            ["any", "all", "not"].includes(next)
              ? { op: next, children: [{ op: "eq" }] }
              : { op: next },
          )
        }}
      >
        <SelectTrigger aria-label="匹配方式" className="min-w-32">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(ops)
            .filter(([k]) => !depth || k)
            .map(([k, v]) => (
              <SelectItem key={k || "__empty__"} value={k || "__empty__"}>
                {v}
              </SelectItem>
            ))}
        </SelectContent>
      </Select>
      {["all", "any", "not"].includes(op) ? (
        <>
          {depth < 8 &&
            children.map((c, i) => (
              <div key={i}>
                <ConditionEditor
                  depth={depth + 1}
                  value={c}
                  update={(next) =>
                    update({ ...value, children: children.map((v, j) => (j === i ? next : v)) })
                  }
                />
                {children.length > 1 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      update({ ...value, children: children.filter((_, j) => i !== j) })
                    }
                  >
                    移除此条件
                  </Button>
                )}
              </div>
            ))}
          {op !== "not" && depth < 8 && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => update({ ...value, children: [...children, { op: "eq" }] })}
            >
              添加条件
            </Button>
          )}
        </>
      ) : (
        op && (
          <>
            <Input
              placeholder="变量 OID 或日志字段"
              value={value.oid ?? ""}
              onChange={(e) => update({ ...value, oid: e.target.value })}
            />
            {op !== "exists" && (
              <Input
                placeholder="条件值"
                value={value.value ?? ""}
                onChange={(e) => update({ ...value, value: e.target.value })}
              />
            )}
          </>
        )
      )}
    </div>
  )
}
