# InfraNexus 可插拔多任务设备工单平台架构规范

本文档定义 InfraNexus 新一代**可插拔多任务工单平台（Pluggable Multi-Task Work Order Platform）**的核心架构、数据库模型、领域边界、API 契约与分期边界。本规范取代早期单类型 `mount` 工单实现，作为 Phase 1 核心平台与 Phase 2 流程模板管理演进的权威设计基线。

---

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
  - `submitted`（待审批，可撤回、批准或驳回）
  - `approved`（已批准并完成资源预占；若存在需预占任务则生成 `reservation_expires_at`；可延期、开始执行、局部取消任务或整单撤销）
  - `executing`（现场执行中；按波次 `stage_order` 门控执行登记，支持未启动/已恢复任务的局部取消；验收退回时从 `acceptance_pending` 回到 `executing` 并记录 `returned_reason`）
  - `acceptance_pending`（待验收；所有未取消任务完成必要执行登记后可提交验收，支持验收通过或退回执行）
  - `completed`（验收归档；原子应用最终资源/资产变更、写入机位/IP 履历及 `ast_lifecycle_outbox`）
  - `rejected`（审批驳回） / `canceled`（整单撤销）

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

## 4. 数据库表结构（v21 Clean Greenfield Schema）

v21 迁移（`20261124_v21_work_order_platform`）基于未发布系统规范重置早期 `v19`/`v20` 试验表，建立完整多任务工单模型（所有主键均为 UUIDv4/v7，JSON 字段使用 `jsonb`）：

1. **`ast_workflow_template`**：流程模板定义表（内置默认标准审批流程及扩展模板编码、允许任务类型、审批模式 `single` / `any` / `all`、审批节点 JSONB、自动执行/验收标记，Phase 2 CRUD 复用）。
2. **`ast_ticket`**：工单主信封（`number`, `order_kind`, `title`, `notes`, `workflow_template_id`, `workflow_snapshot`, `state`, 可空 `reservation_expires_at`, 审批/执行/验收/退回/撤销操作人与原因, `version`）。
3. **`ast_ticket_task`**：工单任务明细（`id`, `order_id`, `task_type`, `stage_order`, `sequence`, `title`, `payload` jsonb, `state` IN `('pending','ready','executing','completed','canceled')`, 启停/取消元信息）。
4. **`ast_ticket_approval_step`**：多级审批实例表（Phase 1 创建默认单步审签记录，Phase 2 直接支持 0..N 级会签/或签）。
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

- **插件与流程元数据**：
  - `GET /api/v1/work-orders/task-types`：返回全部已注册 `TaskHandler` 元数据描述。
  - `GET /api/v1/work-orders/workflows`：返回可用流程模板列表。
- **选项辅助检索**：
  - `GET /api/v1/work-orders/options/devices?task_type=...&q=...`：按 `task_type` 自动过滤候选设备池（如 `device.mount` 返回在库设备，`device.relocate` / `device.management_ip` / `device.offboard` 返回包含当前机柜、起始 U 位、高度、安全区的在服设备）。
  - `GET /api/v1/work-orders/options/racks`、`GET /api/v1/work-orders/options/racks/:id/units`、`GET /api/v1/work-orders/options/subnets`、`GET /api/v1/work-orders/options/parts`、`GET /api/v1/work-orders/options/parts/:id`。
- **工单 CRUD 与多任务编排**：
  - `GET /api/v1/work-orders`：分页列表，支持 `state` 与 `task_type` 筛选（汇总返回每张工单关联的 `tasks` 概要与波次数）。
  - `POST /api/v1/work-orders` / `PUT /api/v1/work-orders/:id`：统一接收 `{ title, description, workflow_template_id, tasks: [{ id?, task_type, stage_order, sequence, title, payload }] }`。
  - `GET /api/v1/work-orders/:id`：返回信封、Ordered Tasks、Workflow Snapshot、Approval Steps 及资源状态。
  - `GET /api/v1/work-orders/:id/preview`：基于 `OrderProjection` 返回全单及逐任务资源冲突检查报告。
- **生命周期流转与局部控制**：
  - `POST /api/v1/work-orders/:id/submit`、`POST /api/v1/work-orders/:id/withdraw`
  - `POST /api/v1/work-orders/:id/approve`、`POST /api/v1/work-orders/:id/reject`、`POST /api/v1/work-orders/:id/renew`
  - `POST /api/v1/work-orders/:id/start`
  - `GET /api/v1/work-orders/:id/execution`、`POST /api/v1/work-orders/:id/execution`（按 `task_id` + `subject_key` 登记事实）
  - `POST /api/v1/work-orders/:id/tasks/:taskID/cancel`（任务级局部撤销及级联清理）
  - `POST /api/v1/work-orders/:id/submit-acceptance`、`POST /api/v1/work-orders/:id/return`、`POST /api/v1/work-orders/:id/accept`、`POST /api/v1/work-orders/:id/cancel`
- **履历查询**：
  - `GET /api/v1/work-orders/devices/:id/position-history`、`GET /api/v1/work-orders/devices/:id/ip-history`
- **全量 OpenAPI 双射校验**：所有新增及调整路径同步录入 `backend/internal/bootstrap/openapi.json` 并通过 `TestOpenAPICoversRoutes`。

### 5.2 RBAC 权限种子边界

遵循角色按钮级授权规范：
- Phase 1 保留现有 `work-orders:change`、`work-orders:read`、`work-orders:plan`、`work-orders:submit`、`work-orders:approve`、`work-orders:execute`、`work-orders:accept`、`work-orders:cancel`，并将新端点 `task-types` / `workflows` 归入读取/规划权限，将 `tasks/:taskID/cancel` 归入 `work-orders:cancel`。
- Phase 2 预留流程模板管理权限种子（`work-orders:workflow:read` / `work-orders:workflow:manage`），暂不在 Phase 1 对外开放模板增删改端点。

---

## 6. 分期实施边界（Phase 1 vs. Phase 2）

| 维度 | Phase 1（当前交付） | Phase 2（后续演进） |
| --- | --- | --- |
| **任务模型** | 统一多任务工单模型 + 7 类内置 `TaskHandler` + `OrderProjection` 波次/叠加规则 | 直接扩展新 `TaskHandler` 插件即可，零引擎/表结构改动 |
| **流程模板** | 落库 `ast_workflow_template` 与默认内置审批流快照、`ast_ticket_approval_step` 表结构及只读查询端点 | 流程模板独立 CRUD 管理页、自定义任务范围白名单与模板启停控制 |
| **审批路由** | 默认单步审批签核（兼容后续步骤扩展接口） | 0..N 级自定义审批流（支持 `or` 或签、`all` 会签、跳过审批直接执行、自动验收） |
| **前端工作台** | 插件化多任务工作台 `/work-orders/new` 与详情页 `/work-orders/:id`、设备台账快捷组合入口 | 可视化流程设计器与模板管理界面 |
