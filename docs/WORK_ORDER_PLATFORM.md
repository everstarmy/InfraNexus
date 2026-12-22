# InfraNexus 可插拔多任务设备工单平台架构规范

本文档定义 InfraNexus 新一代**可插拔多任务工单平台（Pluggable Multi-Task Work Order Platform）**的核心架构、数据库模型、领域边界、API 契约与分期边界。本规范取代早期单类型 `mount` 工单实现，作为 Phase 1 核心平台与 Phase 2 流程模板管理演进的权威设计基线。

---

## 线路与设备任务（2026-12-15）

[L03 线路工单](CABLING_WORK_ORDERS.md) 已接入标准单级审批流程。[L04 批量线路作业](CABLING_BATCH.md)支持从工作簿生成多任务工单。

以下是 [开发任务清单](DEVELOPMENT_TODO.md) 中 L03、L04、C02 和 A04 的联合验收要求。任务扩展遵循现有 [TaskHandler](../backend/internal/service/work_order_registry.go) 接口，生命周期与具体任务分开维护。

| 节点 | 线路作业 | 设备与采集联动 |
| --- | --- | --- |
| 预览与审批 | 展开涉及的端面、组成芯及共享资源，检查同单依赖和跨单冲突 | 列出受影响设备、管理入口、现有停采原因与维保关系 |
| 执行 | 逐端登记插拔事实，单侧拔线保留远端占用 | 记录现场时间、变更前后身份和本单维护原因。共享端点其他资产继续采集 |
| 撤销与重试 | 释放未执行的预占，保留已登记的物理事实，复原须另行核实登记。重试复用事实身份 | 只解除本单暂停原因，原来手动停采的目标保持关闭 |
| 验收 | 校验当前版本，原子提交已确认连接、资源变化和归档。失败保留现场记录 | 维修使用换件后的新证据。复核失败不能抹除实际换件，重新复核不得重复扣库 |

## 1. 设计目标与核心问题

早期工单系统（v19/v20）采用单一 `ast_ticket.order_kind` + `items` 扁平清单模型，每张工单只能执行单一作业类型（如仅上架、仅改管理 IP、仅调整维保），导致以下限制：

1. **多步骤变更被迫拆单**：如“主机跨区迁柜 → 更改管理 IP → 安装磁盘配件 → 人工复核放行”必须拆成多张孤立工单手工串行。
2. **扩展成本高**：每新增一种工单类型都需要同步修改工单主表语义、生命周期分支、`if/switch` 预览与前端多分支表单。
3. **缺少局部取消与波次依赖能力**：单任务异常或撤回时无法按任务粒度释放预占并级联下游任务。

新平台通过 **“工单信封（Order Envelope） + 可插拔任务插件（TaskHandler） + 跨任务资源投影（OrderProjection）”** 三层架构解决上述问题。

---

## 2. 三层架构与核心抽象

### 2.1 工单信封与生命周期引擎（`ast_ticket` + WorkOrder Engine）

工单信封负责统一的状态机、幂等性、审批/执行/验收推进、资源预占到期清理及审计追踪，不感知具体业务任务细节：

- **工单状态机**：
  - `draft`（草稿，可自由增删改 `tasks[]`；若预占到期且尚未开始执行，到期扫描器自动释放预占并退回 `draft`）
  - `submitted`（待审批，可撤回、批准或驳回；多级审批模式下 **第 1 步审批通过即锁定资源预占**，`reserved_at` 生效并支持续期）
  - `approved`（全部审批步骤通过且持有有效资源预占；若配置 `auto_execute=true` 则自动立即流转至 `executing` 并解锁 Wave 1）
  - `executing`（现场执行中；按波次 `stage_order` 门控执行登记，支持未启动/已恢复任务的局部取消；验收退回时从 `acceptance_pending` 回到 `executing` 并记录 `returned_reason`）
  - `acceptance_pending`（待验收；所有未取消任务完成必要执行登记后可提交验收；若配置 `auto_accept=true` 则在 `submit-acceptance` 内直接原子完成归档）
  - `completed`（验收归档；原子应用最终资源/资产变更、写入机位/IP 履历及 `ast_lifecycle_outbox`）
  - `rejected`（审批驳回；若已持有第 1 步预占则同步释放） / `canceled`（整单撤销）

### 2.4 可配置审批流、会签路由与自动流转（Phase 2）

工单提交时会把所选流程模板冻结写入 `ast_ticket.workflow_snapshot`，确保模板后续修改不影响在途工单：

1. **四种审批模式（`approval_mode`）**：
   - `none`（免审批直通）：`Submit` 时直接校验全量投影并立即锁定资源预占；若 `auto_execute=true` 直接进入 `executing`。
   - `single`（单签）：每个步骤任意 1 名具备 `work-orders:approve`（且匹配步骤角色，或留空不限角色）的审批人签核即完成该步。
   - `any`（或签）：步骤配置角色列表，任意 1 个匹配角色成员通过即完成该步。
   - `all`（会签）：步骤配置的每个角色均需至少 1 名**不同审批人**分别签署通过（通过 `ast_ticket_approval_decision` 追踪 `(step_id, actor_id)` 防重复投票）。
2. **第 1 步急切预占（Step-1 Eager Reservation）与释放语义**：
   - 多级流程下第 1 步通过时即写入 U 位/IP/设备/配件预占并设置 `reserved_at` 与 `reservation_expires_at`，工单继续保持 `submitted` 等待第 2..N 步审批；`Renew` 同时支持 `submitted`（`reserved_at IS NOT NULL`）与 `approved`。
   - 后续第 2..N 步遭遇 `Reject`、发起人 `Withdraw` 或预占超时 `Expire`，引擎均负责原子释放 `ast_ticket` 已锁定的第 1 步资源预占并清空 `reserved_at`。
3. **RBAC 与防自审安全护栏**：
   - **禁止自审**：任何账号（包括超级管理员）均不可批准或驳回自己提交（`submitted_by == actor`）的工单。
   - **管理员兜底覆盖**：超级管理员可在多角色会签中代表 1 个尚未满足的角色推进签核（每次调用至多覆盖 1 个角色，仍受“不可自审”与“不可同步骤重复签核”限制）。
4. **模板白名单与蓝图**：
   - 模板可配置 `task_types` 白名单约束可用任务插件，并配置 `default_tasks` 波次蓝图（新建或切换模板时自动套用 / 确认替换）；内置 `default-standard` 受保护只读，支持 `?clone=:id` 复制创建；已被工单引用的模板禁止删除（`409`），可停用隐藏。

### 2.5 快速派单、角色池认领与防自验（Phase 3）

- **子任务级执行人路由与批量派单**：`ast_ticket_task` 支持 `executor_roles`（角色池）与 `assignee_id`（具体执行人）。可在草稿直接指派、在流程模板 `default_tasks` 预设默认执行角色，也可在 `submitted`/`approved`/`executing` 期间通过 `POST /assign` 一键整单派单或单任务指派/转派/释放回池。
- **全周期灵活认领与免重复操作**：未指派具体人时，匹配 `executor_roles`（或未限定角色）且具备执行权限的成员可并发安全调用 `POST /tasks/:taskID/claim` 抢单认领；也可直接调用 `POST /execution` 登记现场结果，首次登记自动将该任务归属本人。已指派具体人的任务严格锁定仅执行人本人（或管理员）可登记。
- **验收角色路由与防自验**：流程模板支持可选 `acceptor_roles`，且手工验收 `Accept` 禁止参与现场执行（`ast_execution_fact.recorded_by`）或提交验收（`acceptance_submitted_by`）的账号自验（如需单人直通归档，应在模板开启 `auto_accept`）。
- **待办视图（`scope`）**：列表页提供 `全部工单`、`待我审批`、`待我执行`、`待我验收`、`我发起的` 五类实时待办视图。

### 2.6 四角色工作流、可见性隔离、自动/人工任务执行与通知中心一键批准（Phase 4）

- **清晰的四步角色闭环**：`1. 工单创建人 → 2. 允许执行确认人 → 3. 工单执行人 → 4. 验收人`。审批人确认通过（`POST /work-orders/:id/approve`）及免审批直通提交后直接流转至 `executing` 并解锁 Wave 1（保留 `/start` 仅作历史 `approved` 工单兼容并移除自批准互锁限制）。
- **非超管严格可见性隔离**：除超级管理员外，普通用户仅可在列表（`GET /work-orders`）及详情/预览/历史/现场事实接口查看以下两类工单：
  1. 本人创建或历史参与过的工单（发起/审批/启停/提交验收/验收/驳回/撤销/子任务指派/现场事实登记）；
  2. 当前处于本人待办处理窗口的工单（待审批步骤角色、待执行或可认领任务、待验收角色且未参与现场执行）。越权访问未参与工单返回 `403`。
- **人工执行 vs. 系统自动执行（`execution_mode`）**：
  - 子任务新增 `execution_mode`（`manual | auto`）、`auto_exec_status` 与 `auto_exec_error`，核心支持 `AutoTaskExecutor` 接口。
  - 纯台账变更类任务（`device.warranty`）默认 `auto`，波次解锁时自动完成事实核验并连续解锁下游波次；若自动执行异常则保留失败诊断并降级为 `ready` 允许人工接管。物理操作类任务（上架/迁柜/管理IP/硬件变更/下线/人工检查）强制为 `manual`。
- **详细执行人作业卡与上下文返回**：`GET /work-orders/:id` 新增 `creator_name`、`submitted_by_name`、`approved_by_name`、`completed_by_name`、`rack_context`、`subnet_context`、`part_context`，前端详情页展示设备资产编码/SN/型号/当前位置/在用 IP 及逐任务目标操作明细。
- **持久化站内通知系统与通知中心一键批准（`sys_notification`）**：
  - 新增 `GET /api/v1/notifications`、`PATCH /api/v1/notifications/:id/read`、`POST /api/v1/notifications/read-all` 及通用用户实时流 `GET /api/v1/notifications/stream`（全员已登录账号均可访问，无需 LDAP 权限）。
  - 提交审批生成 `work_order.approval_required`（`action_required=true, action_state='pending'`），审批人可在顶部通知铃铛点击 **「一键批准」** 直接推进工单，系统自动将对应通知标记为 `resolved` 并向发起人与执行人推送后续通知。

### 2.2 任务插件注册表（`TaskRegistry` & `TaskHandler`）

每个工单包含 `1..N` 条任务（`ast_ticket_task`），按波次（`stage_order >= 1`）与波内序号（`sequence >= 1`）排序。每种 `task_type` 在 `DefaultTaskRegistry()` 中注册一个 `TaskHandler`，定义统一生命周期钩子：

1. **Schema & 元数据定义 (`Descriptor`)**：输出任务编码、名称、分类、摘要、是否需要资源预占（`requires_reservation`）、可操作设备生命周期、默认波次建议及表单元信息，通过 `GET /api/v1/work-orders/task-types` 下发前端渲染插件库。
2. **草案与组合校验 (`Validate`)**：在 `OrderProjection` 上校验当前任务自身参数与上游任务投影结果（设备状态、机柜/U 位、IP 规划、配件库存等）。
3. **预览生成 (`Preview`)**：输出逐项冲突、可用性提示、预计机位/IP/维保/配件变更摘要。
4. **预占申请 (`Reserve`)**：审批通过时写入任务级（`task_id` 绑定）机柜 U 位预占、IP 预占、设备独占/变更声明及在库配件预占。
5. **波次执行与登记校验 (`ValidateExecution` / `IsComplete`)**：校验执行事实类型与必填载荷，判定该任务何时全部完成从而解锁下一波次。
6. **任务级释放与恢复检查 (`CheckCancel` / `Release`)**：检查已触碰设备是否已完成 `"restored"` 现场恢复登记，并按 `task_id` 精准释放该任务自身资源。
7. **最终归档落库 (`Apply`)**：验收通过时在单事务内原子提交资产状态、机位/IP 落位、履历记录与生命周期 Outbox 事件。

#### 内置 7 类标准 `TaskHandler`

| `task_type` | 中文名称 | 需要预占 | 目标设备/主体 | 核心职责 |
| --- | --- | --- | --- | --- |
| `device.mount` | 设备上架 | 是 | `in_stock` 服务器 | 分配目标机柜连续 U 位、管理 IP 与可选业务/心跳 IP，落库 `pre_mount -> in_service` |
| `device.relocate` | 调整主机位置 | 是 | `in_service` 服务器 | 迁至新机柜/新 U 位（支持同柜叠槽偏移与跨安全区迁移校验），验收时同事务写入旧位 `released` 与新位 `in_use` 双条位置履历 |
| `device.management_ip` | 修改管理地址 | 是 | `in_service` 或前置上架/迁柜后设备 | 新增/替换/释放管理及扩展网卡 IP，变更安全域分配与 IP 履历 |
| `device.configuration` | 硬件配置变更 | 是（含配件申领） | `in_stock` / `in_service` / 前置上架设备 | 基于在库组件与设备在位组件执行加装/拆卸并留存序列号校验与变更审计 |
| `device.warranty` | 批量更新维保 | 否 | `in_stock` / `in_service` / 前置上架设备 | 批量修改设备关联入库行/维保服务商、起止日期及 SLA |
| `device.offboard` | 设备下线 | 否（锁定独占声明） | `in_service` 服务器 | 将在线设备退网下线并释放全部在用 U 位与 IP 地址；已开始执行后禁止单独撤消 |
| `cabling.change` | 线路变更 | 是 | 插头或业务通道 | 逐端插拔、按通道或芯对预占、验收归档及受控释放 |
| `generic.manual` | 通用人工检查 | 否 | 无设备主体（`device_id = NULL`） | 支持自定义检查项列表（checklist items），通过 `subject_key` 登记现场确认结果并参与波次门控 |

### 2.3 跨任务资源投影（`OrderProjection`）

`OrderProjection` 按 `(stage_order ASC, sequence ASC)` 顺序遍历工单内全部有效任务，构建内存确定性状态投影 `DeviceProjection`，用于：

- **同设备跨波次叠加规则判定**；
- **工单内资源防冲突**：拦截同工单不同任务/明细之间的机柜 U 位重叠、IP 重复分配及在库组件超配；
- **波次执行门控（Wave Gating）**：波次 `W` 仅在所有 `stage_order < W` 的活跃任务均完成后才允许登记现场执行结果；
- **验收事务内乐观锁版本连续递推**：当多波次任务在单次 `Accept` 事务内连续修改同一台 `ast_device` 时，更新投影中的 `DeviceVersion` 与 `ConfigurationVersion`，保证后续波次更新不因旧版本号失败；
- **可撤销级联计算**：精准计算撤销某个任务时需要联动撤销的同设备下游依赖任务。

---

## 3. 同设备叠加、波次依赖与局部取消规则

### 3.1 同设备任务兼容性矩阵

在同一张工单内允许对同一台服务器按有序波次叠加多项变更，但受以下强约束保护：

1. **互斥组合（禁止同设备共存）**：
   - `device.mount` 与 `device.offboard` 不可共存。
   - `device.offboard` 与 `device.relocate` / `device.management_ip` 不可共存。
   - 同设备不允许重复出现多个 `device.mount`、`device.relocate` 或 `device.offboard`。
2. **波次严格先后（`stage_order`）约束**：
   - 同设备 `device.management_ip` 若与 `device.mount` 或 `device.relocate` 同单叠加，必须处于更晚波次：`management_ip.stage_order > mount/relocate.stage_order`。
   - **跨安全区迁柜强约束**：若 `device.relocate` 将设备迁入与原机房/安全区不同的机柜：
     - 若设备当前仍保有原安全区的非管理 IP（`business` / `heartbeat`），直接拒绝跨区迁移（需先行清理非管理网段）。
     - 若设备当前持有原安全区的 `management` IP，同工单必须包含一个更晚波次的 `device.management_ip` 任务（`stage_order > relocate.stage_order`），明确替换或释放全部旧区管理 IP，并适配目标安全区。
   - 同设备 `device.configuration` 或 `device.warranty` 若与 `device.mount` 叠加，须满足 `stage_order >= mount.stage_order`；且若工单已预占 `device.mount`（审批后设备处于本工单持有的 `pre_mount`），下游叠加工单校验将识别并放行本工单名下的 `pre_mount` 状态。

### 3.2 波次执行门控（Wave Gating）

- 执行阶段仅允许对满足 `stage_order` 前置波次（`stage_order < current`）**全部已达成终态（completed）** 的任务录入现场执行事实。
- 同一波次内多个独立任务可并行登记。
- 所有活跃（未取消）任务均完成执行登记后，方可提交验收（`submit-acceptance`）。

### 3.3 局部取消（Partial Task Cancellation：`POST /api/v1/work-orders/:id/tasks/:taskID/cancel`）

允许工单在 `approved` 或 `executing` 状态下按任务粒度撤销单个故障/阻塞子任务而不必作废整张工单：

1. **已启动下线不可单拆撤销**：若目标任务为已开始登记/执行的 `device.offboard`，禁止局部取消（防止资产下线半途回退不一致）。
2. **现场恢复前置门禁（Restored Check）**：若目标任务或受波及的级联下游任务已经登记过设备相关现场操作事实，则这些受影响设备项的最新事实必须已标记为 `"restored"`，否则拒绝撤销。
3. **同设备下游自动级联**：对目标任务所涉全部设备，凡处于更高波次（`stage_order > target.StageOrder`）的同设备下游任务（例如撤销 Wave 1 的 `device.relocate` 时联动撤销 Wave 2 的 `device.management_ip`）均须一并检查可恢复性并自动标记为 `canceled`。
4. **任务级资源精确释放**：仅清理被取消任务 `task_id` 持有的 `dc_rack_unit_allocation`、`ipam_allocation`、`ast_ticket_part_claim`；仅当同一设备不再被工单内任何其他活跃任务声明时，才释放对应设备声明（及将由本次上架占用的 `pre_mount` 还原为 `in_stock`）。
5. **整单退化处理**：若全部任务均被取消（剩余活跃任务数为 0），工单信封状态自动流转为 `canceled`。
6. **无预占工单兼容**：若工单仅由 `generic.manual` 或 `device.warranty` 等无预占需求任务构成，或者因撤销部分任务后剩余活跃任务不再包含资源预占需求，`reservation_expires_at` 允许为 `NULL`，到期扫描器自动跳过。

---

## 4. 数据库表结构（v21 + v22 Clean Greenfield Schema）

v21 迁移（`20261124_v21_work_order_platform`）建立核心多任务工单模型，v22 迁移（`20261125_v22_work_order_workflows`）补充流程模板蓝图与会签投票事实能力（所有主键均为 UUIDv4/v7，JSON 字段使用 `jsonb`）：

1. **`ast_workflow_template`**：流程模板定义表（内置 `default-standard` 及自定义流程编码、`task_types` 白名单、`approval_mode` IN `('none','single','any','all')`、`approval_steps`、`default_tasks` 预设蓝图、`auto_execute`、`auto_accept`、`is_builtin`、`is_enabled`、`version`）。
2. **`ast_ticket`**：工单主信封（`number`, `order_kind`, `title`, `notes`, `workflow_template_id`, `workflow_snapshot`, `state`, `reserved_at`, 可空 `reservation_expires_at`, 审批/执行/验收/退回/撤销操作人与原因, `version`；`ix_ast_ticket_expiry` 覆盖 `submitted` 与 `approved`）。
3. **`ast_ticket_task`**：工单任务明细（`id`, `order_id`, `task_type`, `stage_order`, `sequence`, `title`, `payload` jsonb, `state` IN `('pending','ready','executing','completed','canceled')`, 启停/取消元信息）。
4. **`ast_ticket_approval_step` & `ast_ticket_approval_decision`**：多级审批步骤实例表与单步角色签核记录表（按 `(step_id, actor_id)` 唯一约束保证会签独立性与防重复投票）。
5. **`ast_ticket_device_claim` & `ast_ticket_task_device_claim`**：工单级独占设备声明表（`UNIQUE (device_id)` 保障并发批准原子互斥）及任务级设备引用计数表（`UNIQUE (task_id, device_id)` 支持局部取消精确解绑）。
6. **`ast_ticket_part_claim`**：任务级在库配件预占声明表（包含 `order_id`, `task_id`, `device_id`, `part_id`, `operation`）。
7. **`dc_rack_unit_allocation`**：机柜 U 位分配表（`task_id` 关联工单任务，同柜 U 位冲突保护及 `device.relocate` 同柜叠槽先删后升支持）。
8. **`ipam_allocation`**：IP 预占分配表（包含 `order_id`, `task_id`, `address_id`, `device_id`, `role`, `port`）。
9. **`ast_execution_fact`**：现场执行事实表（按 `(task_id, subject_key)` 区分唯一最新事实，支持 `device_id NULL` 以承载 `generic.manual` 等非设备人工项）。
10. **`ast_device_position_history`**：机位履历表（`rack_id`, `rack_path`, `start_unit`, `height_u`, `state`, `field_at`, `effective_at`），唯一键为 `(action_id, task_id, device_id, state)`，支持 `device.relocate` 在同一次验收内同时记录旧位 `"released"` 与新位 `"in_use"`。
11. **`ipam_ip_history`**：IP 地址履历表（`address_id`, `subnet_id`, `device_id`, `address`, `cidr`, `role`, `port`, `from_state`, `to_state`），唯一键为 `(action_id, task_id, address_id, to_state)`。
12. **`ast_lifecycle_outbox`**：异步生命周期领域事件表（`task_id`, 可空 `device_id`, `subject_key`, `event_type`, `payload`）。
13. **`ast_ticket_action` & `dc_rack_zone_mount_guard`**：操作审计流水与安全区跨柜校验守卫。

---

## 5. Canonical `/api/v1/work-orders` API 契约与权限

### 5.1 核心接口列表

- **插件与流程元数据及模板管理**：
  - `GET /api/v1/work-orders/task-types`：返回全部已注册 `TaskHandler` 元数据描述。
  - `GET /api/v1/work-orders/workflows`：返回当前已启用的流程模板列表（工单新建/编辑页下拉使用）。
  - `GET /api/v1/work-orders/workflow-templates`、`GET /api/v1/work-orders/workflow-templates/:id`、`POST /api/v1/work-orders/workflow-templates`、`PUT /api/v1/work-orders/workflow-templates/:id`、`PATCH /api/v1/work-orders/workflow-templates/:id/status`、`DELETE /api/v1/work-orders/workflow-templates/:id`：流程模板分页列表（含 `order_count`）、详情、创建、乐观锁更新、启停切换及安全删除（内置模板与被引用模板均受保护）。
- **选项辅助检索**：
  - `GET /api/v1/work-orders/options/devices?task_type=...&q=...`：按 `task_type` 自动过滤候选设备池（如 `device.mount` 返回在库设备，`device.relocate` / `device.management_ip` / `device.offboard` 返回包含当前机柜、起始 U 位、高度、安全区的在服设备）。
  - `GET /api/v1/work-orders/options/executors?roles=...&search=...`：按执行权限及可选角色过滤候选执行人。
  - `GET /api/v1/work-orders/options/racks`、`GET /api/v1/work-orders/options/racks/:id/units`、`GET /api/v1/work-orders/options/subnets`、`GET /api/v1/work-orders/options/parts`、`GET /api/v1/work-orders/options/parts/:id`。
- **工单 CRUD 与多任务编排**：
  - `GET /api/v1/work-orders`：分页列表，支持 `state`、`task_type` 与 `scope`（`all|my_approval|my_execution|my_acceptance|my_created|expiring_reservations`）筛选（汇总返回每张工单关联的 `tasks` 概要、执行人与波次数）。
  - `POST /api/v1/work-orders` / `PUT /api/v1/work-orders/:id`：统一接收 `{ title, description, workflow_template_id, tasks: [{ id?, task_type, stage_order, sequence, title, executor_roles?, assignee_id?, payload }] }`。
  - `GET /api/v1/work-orders/:id`：返回信封、Ordered Tasks、Workflow Snapshot、Approval Steps 及资源状态。
  - `GET /api/v1/work-orders/:id/preview`：基于 `OrderProjection` 返回全单及逐任务资源冲突检查报告。
- **生命周期流转与局部控制**：
  - `POST /api/v1/work-orders/:id/submit`、`POST /api/v1/work-orders/:id/withdraw`
  - `POST /api/v1/work-orders/:id/approve`、`POST /api/v1/work-orders/:id/reject`、`POST /api/v1/work-orders/:id/renew`
  - `POST /api/v1/work-orders/:id/assign`（批量派单 / 单任务指派 / 转派 / 释放回池）、`POST /api/v1/work-orders/:id/tasks/:taskID/claim`（角色池原子认领）
  - `POST /api/v1/work-orders/:id/start`
  - `GET /api/v1/work-orders/:id/execution`、`POST /api/v1/work-orders/:id/execution`（按 `task_id` + `subject_key` 登记事实）
  - `POST /api/v1/work-orders/:id/tasks/:taskID/cancel`（任务级局部撤销及级联清理）
  - `POST /api/v1/work-orders/:id/submit-acceptance`、`POST /api/v1/work-orders/:id/return`、`POST /api/v1/work-orders/:id/accept`、`POST /api/v1/work-orders/:id/cancel`
- **履历查询**：
  - `GET /api/v1/work-orders/devices/:id/position-history`、`GET /api/v1/work-orders/devices/:id/ip-history`
- **全量 OpenAPI 双射校验**：所有新增及调整路径同步录入 `backend/internal/bootstrap/openapi.json` 并通过 `TestOpenAPICoversRoutes`。

### 5.2 RBAC 权限种子边界

- Phase 1 & Phase 2 权限集合包括 `work-orders:change`、`work-orders:read`、`work-orders:plan`、`work-orders:submit`、`work-orders:approve`、`work-orders:execute`、`work-orders:accept`、`work-orders:cancel` 以及流程模板管理权限 `work-orders:workflow:read` / `work-orders:workflow:manage`；`task-types` 与 `workflows` 归入 `work-orders:read`，`tasks/:taskID/cancel` 归入 `work-orders:cancel`。

---

## 6. 分期实施边界与交付状态（Phase 1 - Phase 4）

| 维度 | Phase 1（已交付） | Phase 2（已交付） | Phase 3（已交付） | Phase 4（当前交付） |
| --- | --- | --- | --- | --- |
| **任务模型** | 统一多任务工单模型 + 7 类内置 `TaskHandler` + `OrderProjection` | 复用并受流程模板 `task_types` 白名单与 `default_tasks` 波次蓝图约束 | 子任务支持 `executor_roles` 角色池与 `assignee_id` 派单锁定 | 子任务 `manual`/`auto` 执行模式与 `AutoTaskExecutor` 自动波次推进，空 UUID 载荷清洗 |
| **流程模板** | `ast_workflow_template` 与默认内置审批流快照 | 完整 CRUD、乐观锁、`order_count` 保护、复制新建与启停 (`/work-orders/workflows`) | 预设蓝图默认执行角色 + 模板可选验收角色 `acceptor_roles` | 四步直通确认执行（批准即进入 `executing`），内置模板默认 `auto_execute=true` |
| **审批与执行路由** | 默认单步审批签核 | `none`/`single`/`any`/`all` 会签/或签、第 1 步急切预占、`auto_execute`/`auto_accept` | 批量快捷派单、并发安全认领、执行锁定与未指派自动归属、防执行人自验 | 非超管严格可见性隔离 + `sys_notification` 持久化通知 + 通知中心一键批准 |
| **前端工作台** | `/work-orders/new` 与 `/work-orders/:id` | 可视化流程设计器、实时拓扑预览与会签进度视图 | 列表「我的待办」5 视图、快捷派单弹窗、认领/转派与锁定提示 | 四步进度条、丰富设备/目标执行作业卡、顶部通知铃铛实时推送与一键批准 |

### 维修换件与厂商补库

v43 起，组件安装与拆除在验收事务内同步更新[端口和光模块有效期](PORT_LIFECYCLE.md)。厂商直换和库存垫件使用同一规则。

从设备详情点击「发起维修换件」，或在硬件配置变更任务的配件窗口选择「维修换件」。每条设备明细登记一个故障件、故障现象、维保厂商和故障件去向。同一型号版本的替换件沿用原槽位；故障件可交厂商或在指定库位隔离留存。配置调整中的普通拆除仍可拆回可用库存。

| 供件方式 | 工单验收时 | 后续处理 |
| --- | --- | --- |
| 厂商直接带件 | 按新件 SN 建立组件实物、安装记录及维修来源 | 维修记录可查，无补库义务 |
| 库房先垫件 | 安装指定库存实物，登记厂商和原领料库位 | 在组件资产台账「待厂商补件」或设备详情扫描补件 SN，登记独立实物并入原库位 |

补件入库权限为 `assets:components:receive-warranty`。同一垫件只可补库一次。维修历史保留故障件、装机件、补库件和工单之间的关联。

### 库房硬盘盘点与差异纠正

从「组件资产台账 → 硬盘盘点」选择库房或库位。只选库房时覆盖该库房及其下属库位。开始时冻结可用硬盘、隔离硬盘及维保待补记录，待补记录单列。现场可扫 SN 或内部编码；相同 SN 对应不同厂家时，使用内部编码区分。

结束扫码时保存期间的出入库流水、截止时待补件和差异明细。已领出且有离库流水的硬盘无需在库再扫；期间入库的硬盘应在入库后核实。复核人可返回扫码，或确认当前版本。已复核且存在差异的盘点可生成一张人工纠正工单，两张单可互相跳转。扫描及复核均不直接改动库存。

盘点查询沿用 `assets:components:read`，开单和扫码需要 `assets:components:count`，复核需要 `assets:components:count-review`。生成纠正工单还需要现有的工单计划权限。

库位盘点发现错位的在库或隔离硬盘时，系统保存扫码当时的账面位置、位置版本和实盘范围。执行人在纠正工单内逐盘复扫并填写现场说明，可选择将实物归还账面库位，或确认将账面调拨到实盘库位。整库盘点没有具体目标库位，仅支持实物归位。旧盘点及账面已装机、送厂或未登记的硬盘保留人工核实流程。

验收时再次核对位置版本、实物身份和工单占用。实物归位保留审计记录，调拨另记一条关联工单的库位变动流水，两种处理均保留硬盘原有的可用或隔离状态。执行后已领用、移库或被其他工单占用的硬盘须重新核实。

### 库房待补件提醒

有组件台账读取权限的用户打开工作台时，可看到待厂商补回的备件总数，以及等待最久的一笔垫用记录。点击「查看待补件」进入组件资产台账，按垫用登记时间从早到晚查看厂商、维修工单号、垫用件和等待天数。等待天数从维修验收入账起按完整的 24 小时计算。

厂商直接带件更换不会进入待补队列。库房先行垫件的记录在补件成功入原领料库位后自动移出；入库失败时保留提醒。当前页面成功收货后立即刷新，其他打开的工作台在前台每分钟刷新一次。

### 硬盘安全库存

在组件资产台账打开「硬盘安全库存」，选择启用的硬盘料号及具体库位，设置最低可用数量。同一料号在不同库位可设置不同阈值，同一料号的型号版本合并计算。只有账面位于该库位、品质可用且没有在途工单预占的在库盘计入可用数量。厂商未补回的垫件按原领料库位单列。可用数量低于阈值时，工作台显示缺口；等于或高于阈值时解除。工作台在前台每分钟刷新，设为零停用该项提醒。

读取使用组件台账读取权限及安全库存查询 API；配置使用 `assets:components:stock-policy` 和对应的创建、更新 API。配置人员还需能读取组件模型和库房、货架、库位，以便从选择器建立策略。

### 待补件跟进及硬盘维修月报

库管在「组件资产台账 → 待厂商补件」登记本次联系记录，可填写厂商承诺到货日。提交人即本次跟进人，时间由服务器记录。下一班可看到最近联系内容、跟进人、时间及承诺状态。按北京时间自然日判定逾期，到货日当天仍在承诺期内。编辑要求最新版本；补件结清后，设备维修记录继续保留最后一次联系信息。登记使用 `assets:components:follow-warranty` 及对应 API 权限。

「组件资产台账 → 硬盘维修月报」按北京时间的维修验收月、故障盘型号、领料库房和维保厂商分组。每条已入账的硬盘维修算一次故障。厂商带件单列在「厂商直供」，库房垫件计一次消耗。已补回数和平均补回小时随实际收货更新，即便跨月也归入原维修月份。平均值仅包含有入库时间的已补回垫件；没有样本显示「—」。历史入库时间按原补件流水回填。点击「查看明细」可核对故障盘和工单号，具备工单读取权限时可打开原单。

### 维保、返厂与报废

上传采购原件、补充合同或办理「批量更新维保」时登记设备维保周期。设备入库后自动关联采购合同；维保工单验收后关联所选设备，以最近一次验收的维保合同为准，即使该合同已到期。未办理维保合同的设备采用已签采购合同或其后补充的周期，按月条款从各设备验收日起算。设备详情显示全部关联合同并标出当前依据；旧采购文件缺少独立周期时沿用已签订单行条款。一个维保任务可选择同一合同覆盖的多台设备，在服务器台账按完整维保合同号可查覆盖清单。维修换件表单带入服务商；首次保存该设备和故障件时，服务端按北京时间的报修日核对起止日期，保留合同条款和当日在保状态。缺少日期时标记待核实，旧维修记录保留原始信息。

在设备详情的维修记录登记返厂受理单号和交接信息。返回时核对实际 SN、选择隔离库位；原件修回沿用原组件身份，实际换件登记新组件。库房垫件继续在待补列表中，确认补库时可扫已返回隔离件的 SN，入原领料库位。

隔离件可申请报废，另一名具备审批权限的用户可批准或退回。获批后经办人登记交接双方、处置方式并上传交接及介质处置 PDF（最多 10 MiB）；设备维修记录可下载原始凭证。返厂、申请、审批、报废交接分别使用组件权限 rma、disposal-request、disposal-approve、disposal-complete。

设备台账可跨页勾选最多 64 台设备，进入「批量操作 → 关联已有合同」，以合同号、采购单号或工单号检索。关联已签采购合同时保留原入库来源，同时纳入该合同的补充文件；存在多份采购合同时按最近的有效采购文件确定周期。已确认的维保合同优先，关联旧合同不会覆盖较新的维保合同。重复关联计为已有，任何设备不存在时整批回滚。操作权限为 `assets:devices:link-contract`。

### 设备续保提醒

具有设备读取权限的用户可以从首页查看 30 天内到期、已过保和期限待核实的设备。按上海自然日计算，到期当天和距到期 30 天的设备均计入「30 天内到期」。清单按当前合同和服务商汇总，点击设备数可以查看每台设备的到期日。具有对应办理权限的用户可以勾选设备关联已有维保合同，或发起续保工单。工单验收后按实际更新的设备重新计算提醒，其他设备继续保留在原清单。

续保合同汇总中的「待办理」和「办理中」可分别进入对应设备清单。保存维保工单草稿后即计入办理中，清单显示当前环节；具有原工单查看权限的人可以打开工单。取消工单、驳回或取消对应任务后释放设备；验收通过后按新的维保期限统计。历史工单重叠时按设备去重，全部退出办理后才回到待办理。并发保存、修改草稿或提交审批时，服务端会返回已在其他续保工单中的设备；编辑器支持移除这些设备，保留续保条款后再次保存。

「期限待核实」清单可逐行展开当前和历史合同，区分尚未关联合同、当前合同缺少到期日，以及合同有期限而设备记录仍需核对的情况。可勾选同一批设备关联已登记的采购或维保合同。采购条款的补充和维保合同登记沿用原办理入口。
