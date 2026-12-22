# 设备端口实例与存量补建

2026-12-14 · P03 · 数据库迁移 v41

## 何时生成

完成验收入库时，系统读取设备和在位组件原来引用的已发布版本，按[端口模板](PORT_TEMPLATES.md)生成物理端口和设备侧通道。没有模板或无法确定安装位置时，跳过受影响的宿主，其他宿主继续生成。数据库写入失败会回滚整笔验收。

升级数据库、发布新模板都不会给存量设备写入端口。未登记端口不代表设备没有插口。模板不能证明实际接线、运行或授权状态。

## 在设备档案中补建

1. 在设备档案或服务器、FC 交换机、存储工作台打开「端口实例」，检查已有端口、通道编号和 Index。
2. 点「补建预览」。逐个检查设备固定口和在位组件。原版本缺少模板时，按实物核对后选择同型号、已发布且启用的模板版本。没有候选时，先到型号管理发布新版本，再重新预览。
3. 核对拟新增的端口和跳过原因。确认补建只处理当前设备中可确定的宿主。系统保留原采购配置、已有端口和通道 UUID。已有端口的宿主固定使用原来的模板来源。
4. 完成后再次预览，未发生其他变更时应新增 0 个。若提示版本冲突，请重新预览并核对变化。

| 预览原因 | 处理方式 |
| --- | --- |
| missing_template、missing_slot、unknown_blade | 补充模板或核对实际安装槽位、机箱和刀片型号。无法确认时保留未知 |
| duplicate_slot、occupied_slot、installation_changed | 核对重复槽位、仍有效的旧端口及当前在位关系。系统不会自动迁移或关闭旧端口 |
| invalid_slot、blade_slot_conflict | 核对机箱槽位范围和刀片类型 |
| port_count_conflict、port_conflict | 核对组件端口数、已建端口来源版本、规格及各通道映射，系统不会覆盖冲突记录 |

例如 SLOT-03、BLADE 3 和 3 视为同一槽位。FC 交换机的可换刀片须能唯一识别机箱和刀片，且符合插槽规则。该检查不影响设备固定口。

## API

基路径为 `/api/v1/assets/devices/:id/ports`。响应使用项目统一包装。角色还需相应 API 权限。

| 方法和路径 | 权限 | data |
| --- | --- | --- |
| GET 基路径 | assets:devices:read | 当前端口数组，每个元素包含 terminations |
| POST /preview | assets:devices:backfill-ports | hosts、create_count、existing_count、unknown_count、conflict_count、preview_hash |
| POST /backfill | assets:devices:backfill-ports | device_id、created、terminations、skipped、port_ids |

首次预览传 `{}`。需要人工指定模板时，在预览请求中传 `{"selections":[{"host_id":"宿主 UUID","revision_id":"候选版本 UUID"}]}`。固定口使用设备 UUID，组件口使用组件实物 UUID。候选来自该宿主的 options。新增和已有数量按物理端口统计，未知、冲突和跳过数量按宿主统计。

执行请求须携带相同选择和最近一次返回的 preview_hash，并设置 Idempotency-Key。相同请求重试沿用原键。服务端在事务内重新核对配置、安装、模板和已有端口。摘要失效返回 409001，重新预览后使用新键。不同设备分别提交。

## 数据与回退

[迁移 20261214_v41_port_instances](../backend/internal/bootstrap/port_instances.sql) 增加两张表。cab_device_port 记录宿主、来源版本、安装关系、协议、连接器、速率和有效期。同一宿主的同名端口忽略大小写，PostgreSQL 排斥约束禁止有效期重叠，允许首尾相接。cab_termination 按设备侧通道保存独立 UUID，channel 从 1 开始。port_index 缺失与显式 0 分开保存。

升级前按[迁移操作](MIGRATION_OPERATIONS.md)备份。回退到 v40 须同时恢复对应数据库和应用，单独保全升级后新增的实例与验收记录。v42 已支持[全局查询和核对记录导入](PORT_LEDGER.md)。v43 已接入[换件与端口历史](PORT_LIFECYCLE.md)。现场线路另行处理。参见[本地验证记录](evidence/p03-20261214.md)。
