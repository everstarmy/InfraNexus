# 到货验收、模型与实物资产 API 契约

日期：2026-11-14。状态：已实现后端接口，截至 2026-12-13 已有型号、到货、验收及设备页面，验收范围见 [任务清单](DEVELOPMENT_TODO.md)。领域与事务依据 [领域设计](ASSET_RECEIVING_DOMAIN.md)。本文定义前端交互契约；运行中 OpenAPI 已同步，路由和权限由同一注册表生成。使用 `python3 scripts/generate-receiving-openapi.py` 更新接口结构。接口上线需部署新版本并执行迁移，工作区代码不代表已部署。

配线登记与查询见 [L01 配线资源](CABLING.md)，双向追踪与历史回查见 [L02 线路追踪](CABLING_TRACE.md)。配线资源批量导入、接线预检与可用路径查询见 [L04 接口](CABLING_BATCH.md#接口)。

## 1. 公共约定

- 全部业务路径前缀 `/api/v1`，Cookie/Bearer 认证沿用 [现有 API](API.md)。Cookie 写请求验证 Origin/Referer。权限只采用现有角色→菜单/按钮/API，不增加数据中心授权。
- 所有 JSON 成功响应 HTTP 200、code=200000；分页 `data={items,total,page,page_size}`，空集合为 `[]`。所有响应带 message、request_id、timestamp。图片内容下载例外：成功返回校验后的图片二进制，失败仍返回统一 JSON。
- ID 是 UUID；下文 `<...>` 仅是示例占位符。时间 RFC3339 UTC，未知字段显式 null；数值规格当前限定在 JavaScript 安全整数范围内，超出范围拒绝；未来支持更大容量时另行增加字符串表示，不能静默丢精度。
- 查询 page 默认 1、page_size 默认 20、最大 100；search 最大 128 字符；默认 created_at DESC,id DESC，事件 history 使用 recorded_at DESC,id DESC，操作审计使用 created_at DESC,id DESC。不承诺 offset 分页跨并发写入的快照一致性。
- 所有新增及业务命令 POST、序列号补录 PATCH、图片上传要求 `Idempotency-Key`（1～128 个可打印 ASCII 字符）。同一次用户动作重试复用键，不同动作换键。GET/preview 不要求。PUT/DELETE 通过 expected_version 防覆盖，响应不明时先 GET 核实结果，不盲目重放旧版本。
- 普通编辑采用 `{expected_version,data:{...}}`；业务命令采用 `{expected_version,...}`；DELETE 的 expected_version 在查询参数。未知输入字段拒绝，状态、审计人、资产 ID、累计数量、完成时间不得由客户端任意写入。
- receipt 的任何子资源写入均传父聚合 expected_version，响应返回 receipt_version；不另用子项版本。模型版本子资源同样由所属 revision.version 控制。两个人编辑不同子项也可能冲突，前端须保留草稿并重读合并。
- 编辑字段 PUT 为完整替换；PATCH 的可编辑字段在各接口明确列出。服务端输出的只读字段不能原样作为保存请求。

统一成功外壳：

```json
{
  "code": 200000,
  "message": "success",
  "data": {"id": "<uuid>", "version": 1},
  "request_id": "<request-id>",
  "timestamp": 1794614400
}
```

## 2. 元数据与选择器

| 方法与路径 | 用途 |
| --- | --- |
| GET `/asset-management/metadata` | 返回设备/组件类别、规格 schema、状态枚举、文件/批量限额、SN 规则说明、支持的能力 |
| GET `/vendor-management/companies?type=1&status=1` | 已有制造商选择器（包含双身份） |
| GET `/vendor-management/companies?type=2&status=1` | 已有供应商选择器 |
| GET `/locations/warehouses?status=1` | 已有库房选择器 |
| GET `/locations/shelves?parent_id=:warehouseID&status=1` | 已有货架选择器 |
| GET `/locations/bins?parent_id=:shelfID&status=1` | 已有库位选择器 |

metadata 的 data：`spec_schemas` 按组件 kind 或统一 device 键返回 schema_version 与 fields（字段名、JSON 类型、required、nullable、enum、单位与范围）；`limits` 包含 max_receipt_devices=50、max_receipt_components=4096、max_component_expand=512、max_photo_bytes=10485760、max_photos_per_item=20；`capabilities.component_movement=false`、`baseline_correction=false`。这些是初始设计值，前端读取元数据，不硬编码为永久值。

规格 schema v1 首批可编辑字段：

| 组件类型 | 字段（? 可空；未标可空者必填） |
| --- | --- |
| memory | capacity_bytes、memory_generation（DDR3/DDR4/DDR5）、speed_mt_s、ecc? |
| disk | capacity_bytes、interface（SATA/SAS/NVMe）、media_type（HDD/SSD）、form_factor? |
| cpu | socket?、cores?、threads?、base_frequency_mhz? |
| nic/hba | protocol?、port_count?、speed_mbps?、interface? |
| power_supply | rated_power_w?、input_type? |
| fan | form_factor?、rated_power_w? |
| controller | interface?、cache_bytes?、has_nonvolatile_cache? |
| optical_module | protocol?、connector?、speed_mbps?、wavelength_nm? |
| other | description?（最多 1024），不接受任意字段 |

所有已知数值 >0（cache_bytes 可为 0），布尔为 true/false/null；threads>=cores（均已知时）。接口/尺寸等未列枚举的字段为长度 ≤64 的受校验字符串。设备额外 spec v1：width_mm?、depth_mm?、weight_kg?、description?，非空数值 >0。通用 spec 都包含 schema_version=1，schema_version 与版本表字段必须一致。

## 3. 模型 API

资源集合 `C` 为 `/model-management/component-models` 或 `/model-management/device-models`。

| 方法与路径 | 请求/返回 |
| --- | --- |
| GET `C` | 支持 manufacturer_id、kind/category、status、search；分页模型摘要，含 latest_published_revision |
| POST `C` | 组件：manufacturer_id、part_no、name、kind、description?；设备：manufacturer_id、model_name、name、category、description?、brocade_model?；返回身份档案，不自动发布版本 |
| GET `C/:id` | 档案、version、latest_published_revision、引用计数 |
| PUT `C/:id` | expected_version + data{name,description,brocade_model?}；不允许改制造商/料号/类型 |
| PATCH `C/:id/status` | expected_version、status=1/2 |
| DELETE `C/:id` | 只允许无发布版本及业务引用的误建档案；草稿须先删除 |
| GET `C/:id/references` | 返回资源种类与数量 |
| GET `C/:id/history` | 分页审计，独立 history 权限 |
| GET `C/:id/revisions` | 分页版本，支持 state=draft/published |
| POST `C/:id/revisions` | from_revision_id?；有值复制该模型版本为新草稿，无值创建空草稿；返回 revision_id/revision_no/version |
| GET `C/:id/revisions/:revisionID` | 完整版本。设备配置版本含标配明细，上限 4096 项 |
| PUT `C/:id/revisions/:revisionID` | expected_version + 完整 data，原子替换草稿配置；保留已有子项 ID，新增子项不传 ID |
| POST `C/:id/revisions/:revisionID/publish` | expected_version；整体校验并冻结，返回已发布版本 |
| DELETE `C/:id/revisions/:revisionID` | expected_version；只删未引用草稿，不回收已分配 revision_no |

组件版本 data：`{tracking_mode:"individual",unit:"piece",spec:{schema_version:1,...},port_templates?}`。

设备配置草稿 data：`{name,description,standard_components,port_templates?}`。标配明细引用组件型号版本，必须已在设备型号的兼容清单中。复制配置保留说明、标配和端口模板。两类版本均支持 [端口模板](PORT_TEMPLATES.md)，草稿更新时省略 port_templates 则保留，传空数组则清空。验收完成时按模板生成物理端口与通道。存量设备见[端口查询、预览与补建 API](PORT_INSTANCES.md#api)。跨设备查询和通道核对见[端口台账 API](PORT_LEDGER.md#接口与权限)。退役端口、光模块和工单来源查询见[端口历史 API](PORT_LIFECYCLE.md#查询历史)。

设备型号共享 API（前缀 `/model-management/device-models/:id`）：

| 方法与路径 | 请求/返回 |
| --- | --- |
| GET 型号详情 | 返回 `physical_spec`，未设置时省略。 |
| PUT `/physical-spec` | `expected_version` + `data{mounting_type,height_u,rated_power_w,spec}`。首个配置发布前可保存，发布后返回 409。 |
| GET `/compatibilities` | 分页读取型号级已确认兼容记录，含组件版本、验证依据及确认人/时间。 |
| POST `/compatibilities` | `{part_model_revision_id,evidence_note}`，携带 Idempotency-Key。须引用已发布且可用的组件版本，验证依据必填。确认人和时间由服务端记录。重复添加返回 409。 |

新追加的兼容记录立即供该型号下各配置选用，既有标配及到货单的计划明细保持原样。编辑规格和追加兼容项沿用设备型号操作权限。此版按空库重建，不提供旧结构数据迁移。

## 4. 采购订单 API（沿用 arrival-orders 路径）

| 方法与路径 | 请求/返回 |
| --- | --- |
| GET `/arrival-orders` | state、supplier_id、search、created_from/to；分页订单、计划/已验收/剩余数量 |
| POST `/arrival-orders` | name、supplier_id、external_order_no?、expected_arrival_date?、description?；服务端生成 number，返回 draft/version=1 |
| GET `/arrival-orders/:id` | 主信息、汇总、version、allowed_actions；行项目另分页 |
| PUT `/arrival-orders/:id` | expected_version + data，更新草稿主信息 |
| GET `/arrival-orders/:id/lines` | 分页行项目，含 device_model_revision、planned/accepted/remaining_quantity 和 expected_components |
| POST `/arrival-orders/:id/lines` | expected_version、device_model_revision_id、planned_quantity、configuration_source="model"、note?；复制标准组件为计划配置 |
| PUT `/arrival-orders/:id/lines/:lineID` | 父订单 expected_version + data{planned_quantity,note,expected_components}；型号不可改，草稿可删行重建 |
| DELETE `/arrival-orders/:id/lines/:lineID` | 父订单 expected_version；仅 draft |
| POST `/arrival-orders/:id/submit` | expected_version、prices；一次提交全部订单行价格并开放收货 |
| POST `/arrival-orders/:id/open` | 兼容路径，与 submit 的输入、鉴权及冻结规则相同 |
| POST `/arrival-orders/:id/close` | expected_version、reason；结束未交付余量，保留已收资产 |
| POST `/arrival-orders/:id/cancel` | expected_version、reason；无成功验收资产且无活动草稿 |
| GET `/arrival-orders/:id/history` | 分页操作审计 |

expected_components 每项为 `{id?,part_model_revision_id,quantity,required}`；完整替换，空数组合法。对已有项以 ID 匹配，不按数组序号匹配。行写入返回 `{line,order_version}`；命令和主信息写入返回订单详情。订单不提供通用 DELETE，误建使用 cancel 留痕。

供应商、型号停用或计划配置不兼容时 open 拒绝。planned_quantity 为 1～10000；单张订单最大 1000 行，超限另建单。订单量不受单次验收 50 台限制。

### 4.1 合同、价格与正式提交

一个供应商的同一合同编号只对应一张采购订单。首次上传时确定合同编号及签约供应商，此后两者均锁定。每次上传产生不可修改的新文件版本。以下路径均位于 `/api/v1`，写命令携带 `Idempotency-Key`。合同原件与验收照片分别存储、分别鉴权。

| 方法和路径 | 输入或响应 |
|---|---|
| POST `/arrival-orders/:id/contracts` | multipart：`expected_version`、`contract_no`、`warranty`（JSON 字符串，指定月数或固定起止日期）、`file`。PDF，最大 10 MiB。返回 `{contract,order_version}`。草稿上传 original；正式提交后仅可追加 supplement，已取消单不可追加。 |
| GET `/arrival-orders/:id/contracts` | 分页合同版本列表，包含文件 ID、revision、kind、filename、uploaded_by 与时间。 |
| GET `/arrival-orders/:id/contracts/:childID/content` | 校验订单与文件归属后下载 PDF，attachment、private/no-store。 |
| POST `/arrival-orders/:id/submit` | 含明细的草稿、已上传合同；完整覆盖本订单所有行。返回普通订单 DTO，含 `submitted_by`、`opened_at` 和冻结的 `submitted_contract_id`。 |
| GET `/arrival-orders/:id/pricing` | `currency=CNY`，lines 按行号排序，含 quantity、unit_price_cents、amount_cents。total_cents 为全单完整金额。草稿、旧单缺价返回 null，unpriced_lines 标示缺价行数。 |
| GET `/assets/devices/:id/acquisition-cost` | `{currency:"CNY", acquisition_cents:整数或null}`；仅验收通过生成实物时记录该台设备采购价，缺价不按零元处理。 |
| GET `/reports/supplier-procurement` | 按供应商分页，可用 supplier_id、created_from/to（RFC3339，按订单 opened_at 闭区间筛选）。order_count、unpriced_lines 及 ordered_cents、accepted_cents、pending_cents、closed_cents。汇总金额均为**十进制整数字符串，单位为分**，避免跨订单合计超出前端安全整数范围。 |

正式提交示例：

```json
{"expected_version":4,"prices":[{"line_id":"018f2a51-55b2-7f19-9000-000000000001","unit_price_cents":128050}]}
```

金额统一为人民币含税价，单价为 0 至 900000000 分的整数，必须显式提供。漏行、重复行、其他订单行、负数或小数返回 400。提交同时校验供货关系、型号、兼容明细和合同。失败整体回滚，版本冲突返回 409。成功提交后冻结已选合同原件、价格、订购数量及配置；开放、关闭、取消或重试均不能重定价。同一路径、用户、幂等键及相同输入重放返回原结果。

只有系统管理员（admin）、订单管理员（order-admin）且具有对应 API 权限才能读取价格、统计和合同文件；正式提交和合同上传分别使用独立权限。普通订单、验收、资产和操作历史响应不返回金额或合同内容。订单管理员角色自动初始化，不自动给既有用户授予角色。旧单保留编号、状态及历史数据；已开放旧单可继续收货，金额保持未知。

供应商统计排除草稿和取消单。每个已提交订单的计划数量乘成交单价计入订购额，已通过验收数量计入已验收额。未交付差额仅在 open 时计入待交付，在 closed 时计入关闭未交付。所有指标采用**同一订单群**的当前履约情况。已验收额不是期间收款额；已含价整机的 BOM 不重复计价。缺价行计入数量，金额列仅汇总已知价格。

### 4.2 维保条款

订单行创建、编辑的 data（创建时为顶层对象）支持可选 `warranty`。编辑省略该字段保留原值；传空对象清除草稿条款。两种起算方式如下。

- `{"months":36,"provider":"原厂服务"}`：每台设备在验收完成时按 UTC 日历日期起算；到期日为加 36 个自然月的对应日期，目标月份没有对应日时取月末。
- `{"start_date":"2027-01-01","end_date":"2029-12-31","provider":"合同指定服务商"}`：固定日期必须成对、起日不晚于止日，不能同时设置非零月份。验收批次不改变固定期限。

期限为 0～600 个自然月。无条款的历史数据对应月份 0、空日期和空服务商。普通设备详情中的 warranty 可供运维查看。资产采购价、维保快照和资产生成在同一验收事务完成。

## 5. 验收草稿 API

| 方法与路径 | 请求/返回 |
| --- | --- |
| GET `/receipts` | purchase_batch_id、state、search、created_from/to；分页摘要 |
| POST `/receipts` | purchase_batch_id、note?；订单必须 open，创建空 draft |
| GET `/receipts/:id` | 主信息、version、设备/组件/判定数量、limits、allowed_actions、完成结果摘要（若有） |
| PUT `/receipts/:id` | expected_version + data{note} |
| GET `/receipts/:id/items` | 分页设备草稿，包含已保存的 location 和 receipt_version；未选择保管位置时 location 为 null |
| POST `/receipts/:id/items` | expected_version、purchase_line_id、serial_number?、configuration_source="order"；创建一台草稿并展开每台计划组件，返回 item/receipt_version |
| PUT `/receipts/:id/items` | expected_version、item_ids（1–50 个不重复的本单待验项）、location?、inspector_name?、inspection_note?。只补空白，至少提供一项共同信息。事务内校验全部目标，返回变更的 items（ID 列表）及 receipt_version。有变更才递增一次整单版本，不更改判定、核验时间、配置、照片或 SN |
| GET `/receipts/:id/items/:itemID` | 逐台详情及 receipt_version，含 location、inspection_result、configuration_confirmed、图片摘要和差异汇总 |
| PUT `/receipts/:id/items/:itemID` | expected_version + data{serial_number,location,inspector_name?,inspection_note?,inspection_result,inspected_at,difference_reason,reject_reason,configuration_confirmed}。现场验收人和验收备注省略保留、空串清除，分别最多 128、1024 字节。现场验收人仅供记录，操作审计仍使用登录身份 |
| DELETE `/receipts/:id/items/:itemID` | expected_version；只删草稿项及其草稿组件，解除草稿附件关联；不删除已冻结证据 |
| GET `/receipts/:id/items/:itemID/components` | 分页组件草稿，支持 kind、serial_status=known/missing、placement_kind |
| POST `/receipts/:id/items/:itemID/components` | 批量按数量添加组件草稿，见下方示例 |
| PATCH `/receipts/:id/items/:itemID/components/:componentID` | expected_version + data，可改 serial_number、initial_placement、location、slot_key（装机可选，省略保留，空串清除，同台忽略大小写查重，暂存时清空）。入库后保留原始槽位和当前装机槽位。型号错误删旧项后新增，不偷换草稿身份 |
| DELETE `/receipts/:id/items/:itemID/components/:componentID` | expected_version；只删草稿组件 |
| POST `/receipts/:id/preview` | expected_version；只读预检，不修改版本、不预占资源 |
| POST `/receipts/:id/complete` | expected_version；原子验收归档及生成实物 |
| POST `/receipts/:id/cancel` | expected_version、reason；仅 draft |
| GET `/receipts/:id/result` | completed 的稳定结果摘要；未完成返回 STATE_CONFLICT |
| GET `/receipts/:id/result/items` | 分页逐台结果，包含 pass/reject、device_id?、baseline_id?、part_count；每页不嵌入几千个组件 ID |
| GET `/receipts/:id/history` | 分页操作审计 |

任一组件新增、修改、删除使该设备 `configuration_confirmed=false`，前端最终确认后再设 true。图片变动和设备信息变动递增聚合版本；只调整备注不重置组件确认。新 item 从订单配置展开只是待核验预填，不表示已经到货实物。

location 请求统一为 `{warehouse_id:"<uuid>",bin_id:null}` 或 `{warehouse_id:"<uuid>",bin_id:"<uuid>"}`。输出额外含 custody_location_id、warehouse_name、bin_name、path；客户端不提交这些派生字段。

按数量添加 8 根内存：

```json
{
  "expected_version": 4,
  "part_model_revision_id": "<memory-revision-id>",
  "quantity": 8,
  "initial_placement": "installed",
  "location": null
}
```

可额外传 units，长度必须等于 quantity，每项 `{serial_number:null}`。不传 units 时服务端生成 quantity 个未知 SN的草稿组件，不复制相同序列号。响应 `{items:[{id,part_model_revision_id,serial_number,initial_placement,location}],receipt_version}`，每项 id 稳定；数量上限 min(512,剩余单批组件额度)。修改时以返回 ID 定位，补录 SN 不依赖数组顺序。

保存逐台验收信息示例：

```json
{
  "expected_version": 5,
  "data": {
    "serial_number": "SERVER-SN-001",
    "location": {"warehouse_id": "<warehouse-id>", "bin_id": "<bin-id>"},
    "inspection_result": "pass",
    "inspected_at": "2026-11-14T03:00:00Z",
    "difference_reason": null,
    "reject_reason": null,
    "configuration_confirmed": true
  }
}
```

inspection_result=reject 时必须给 reject_reason；pending 允许保存不完整数据。最终 pass/reject 均要求 inspected_at，不能晚于服务端当前时间。草稿保存仍校验类型、已知 SN 格式、有效父子关系等，不把所有错误推迟到 complete。

扫码输入也走新增/编辑草稿：相同 Idempotency-Key 重试返回原 item；不同键录入本草稿已有 SN 返回 SERIAL_CONFLICT 及 existing_item_id，前端定位已有项。不同草稿中的重复已知 SN 可预警，最终由提交唯一约束裁决。

## 6. 图片上传与读取

| 方法与路径 | 请求/返回 |
| --- | --- |
| POST `/receipts/:id/items/:itemID/photos` | multipart/form-data：expected_version、file；必带 Idempotency-Key。校验后直接绑定该项，返回 id、mime、size、sha256、content_url、receipt_version |
| GET `/receipts/:id/items/:itemID/photos` | 分页已关联图片摘要；完成后仍可读取 |
| DELETE `/receipts/:id/items/:itemID/photos/:attachmentID` | expected_version；仅草稿解除关联，返回 receipt_version；已归档拒绝 |
| GET `/asset-attachments/:id/content` | 校验当前角色及所属验收/资产的读取权限后返回图片，不公开底层 object_key |

上传字节也参与幂等摘要（服务端 SHA256 + 元数据），同键不同文件返回冲突。每张图片独立上传并更新 receipt_version，前端先串行上传；以后引入并行上传前必须新增不丢失聚合并发语义的设计。

使用同源认证 URL，响应私有缓存策略、正确 Content-Type 和 nosniff，不返回长期公开 URL。资产读取者可查看已通过验收并关联到对应基线的图片；拒收照片仅有验收读取权限者可看。图片权限在每次读取时检查，不凭知道 UUID 或历史上传者身份永久放行。

上传过程中按钮显示进度；上传/关联失败不得展示为已持久化。本批图片字节与关联直接存入 PostgreSQL，删除草稿图片在同一事务删除未冻结附件。完成后不可删除或替换，不涉及对象存储孤立清理。支持格式以 metadata.accepted_image_types 为准，当前为 JPEG/PNG。

## 7. 预检、提交与恢复

preview 返回 HTTP 200 的业务校验报告；请求版本已过期则 HTTP 409，不以旧数据生成报告：

```json
{
  "receipt_id": "<receipt-id>",
  "checked_version": 9,
  "can_complete": false,
  "summary": {"accepted_device_count": 1, "rejected_device_count": 0, "created_part_count": 16},
  "errors": [{"reason": "EVIDENCE_REQUIRED", "item_id": "<item-id>", "component_id": null, "field": "photos", "message": "至少上传一张验收图片"}],
  "warnings": [{"reason": "PART_SERIAL_MISSING", "item_id": "<item-id>", "component_id": "<component-id>", "field": "serial_number", "message": "组件序列号可后补"}]
}
```

以上仅展示 summary 计数字段和一条提示；实际 summary 使用 ReceiptResult 结构，warnings 按组件逐条返回。

缺组件 SN 是提示，不阻止验收。实际与计划差异必须已填写原因且满足兼容性才可提交。所有 pending 判定、缺设备 SN、缺照片、缺位置、不兼容、超收均为 errors。

complete 只提交 `{expected_version:9}`，不让前端重复上传一整份已保存配置。服务端完整重检，不能信任 can_complete。成功 data：

```json
{
  "receipt_id": "<receipt-id>",
  "state": "completed",
  "version": 10,
  "completed_at": "2026-11-14T03:10:00Z",
  "action_id": "<action-id>",
  "accepted_device_count": 1,
  "rejected_device_count": 0,
  "created_part_count": 16,
  "purchase_batch_id": "<order-id>",
  "order_version": 4,
  "result_items_url": "/api/v1/receipts/<receipt-id>/result/items"
}
```

请求超时/断网：保留同键与相同 expected_version 重试，或 GET receipt/result 核实；不能立即新建第二份验收。HTTP 409 要求重读并让用户确认差异，不自动换新 version 提交。已完成不能回到草稿，也不能通过原编辑页面移动组件。

### 7.1 快捷收货异常与分批入库

以下接口以 `/receiving-jobs/:id` 为前缀，`:id` 是采购订单 ID。写入请求必带 `Idempotency-Key`。

| 方法与路径 | 请求与结果 | 权限 |
| --- | --- | --- |
| GET `/items` | 可按 `line_id`、`operator_id`、完整 `serial_number`、`search`、`item_ids` 组合过滤。`operator_id` 是首位快捷登记人。`item_ids` 最多 50 个 UUID，以逗号分隔。 | `receipts:read` |
| GET `/progress` | 返回订单 `state`、`order_version`、汇总 `totals`、明细 `lines` 和本订单的登记人 `operators`（`id`、`name`）。 | `receipts:read` |
| POST `/scans` | 单 SN 登记返回设备记录。同一订单、明细和库位上的重复登记返回原记录，并带 `already_registered: true`。登记人归属继续使用原 `operator_id`。 | `receipts:update` |
| POST `/submit-batch` | 传 1 至 50 条 `{id, version}`，结构为 `{items: [...]}`。返回 `{receipt?, issues: [...]}`，每个异常含 `item_id`、`reason`、`message`，可附 `line_id`、`serial_number`、`current_version`。`receipt` 为本批入库结果。 | `receipts:complete` |
| POST `/items/:itemID/transfer` | 传 `{expected_version, reason}`。返回 `{quick_item_id, receipt_id, receipt_item_id}`，普通验收草稿带入 SN、库位、计划组件和已同步照片。 | `receipts:create` |

`state` 支持 `pending`（全部未转验收且未入库）、`missing_photo`（缺照片）、`ready`（有照片待核验）、`review`（普通验收中）、`accepted`（已入库）。`review_item_id` 指向普通验收项，`receipt_id` 指向对应单据。本机同步异常保存在操作员所在浏览器，按订单和 SN 查询。

共享进度的 `planned_quantity` 是计划数量，`accepted_quantity` 是订单已入库数量，含普通验收和快捷入库。`registered_count` 统计当前快捷登记，包含缺照片、待核验、转普通验收中及已入库的快捷记录。`missing_photo_count`、`ready_count` 和 `review_count` 分别对应快捷清单的三个待处理状态。`lines` 还返回 `line_id`、`line_no`、`device_model_revision_id`。进度与登记人名单取自同一数据库快照。

收货工作台打开时约每 5 秒刷新共享进度与设备清单。本机未同步的登记和照片保留在本地队列，服务端写入成功后计入共享进度。操作员可按登记人查看设备，有补拍或入库权限的操作员可接手处理已有登记。使用相同幂等键重试扫码会重放原响应。

按 API 权限点授权的自定义收货角色需要分配 `GET /api/v1/receiving-jobs/:id/progress` 才能读取共享进度和登记人选项。

分批接口在订单锁下逐台核验，合格设备在同一事务入库，异常设备保持原状态。整批设备均未通过校验时仅返回 `issues`。网络超时可原样重放，服务端重放同一结果。针对异常设备核对最新版本后再使用新键提交。旧 `/submit` 支持整批原子提交。

转普通验收后快捷收货暂停处理该设备。取消草稿或移除对应验收项会恢复快捷登记及原照片。验收通过后保留入库链接，拒收及相关照片留在普通验收结果中。订单收齐后可为已登记的异常设备补照片并转普通验收，此时验收单仅能记录拒收。

## 8. 设备、组件与配置读取

| 方法与路径 | 参数与返回 |
| --- | --- |
| GET `/assets/devices` | search（编号/SN）、device_model_id、manufacturer_id、supplier_id、warehouse_id、lifecycle_state、source_receipt_id、receipt_number（验收单号片段）；分页返回型号、订购配置、当前位置、来源验收单与订单号、合同号、入库时间、维保及 hardware。hardware 按在位组件型号版本分组，每组含 kind、name、spec、quantity、revision_id。include_cost=true 仅允许具备采购价接口权限的系统管理员或订单管理员调用，返回 purchase_price_cents（人民币分，缺价省略，免费为 0）。默认响应省略单价。 |
| GET `/assets/devices/:id` | 编号、SN、型号版本、状态、当前位置、来源订单/验收、version、configuration_version、组件数量汇总 |
| GET `/assets/devices/:id/original-configuration` | 不可变基线头、验收时型号/位置快照、照片、组件总数和验收时已安装的 hardware 规格汇总；不内嵌全部明细 |
| GET `/assets/devices/:id/original-configuration/items` | 分页原始成员；含 part_item_id、serial_number_at_receipt、original_slot_key、snapshot；include_current_identity=true 可返回独立 current_identity，默认 false |
| GET `/assets/devices/:id/current-configuration` | 当前配置摘要、configuration_version、confirmed_at、是否有未知槽位；不等同于实时采集结果 |
| GET `/assets/devices/:id/current-configuration/items` | 分页有效安装成员；含 part_item_id、当前 SN、slot_key、型号版本、allocation_id |
| GET `/assets/devices/:id/configuration-diff` | 分页按实物 ID 比较原始安装成员与当前安装成员，filter=added/removed/moved/unchanged；返回 baseline_id/configuration_version |
| GET `/assets/devices/:id/history` | 验收和后续资产动作，单独 history 权限 |
| GET `/assets/components` | source_receipt_id（按原始验收单）、search、part_model_id、source_device_id、current_device_id、warehouse_id、placement_kind、serial_status；分页组件摘要 |
| GET `/assets/components/:id` | 当前身份、来源基线/验收、当前安装或库房位置、version；source_device 与 current_device 明确分开 |
| PATCH `/assets/components/:id/serial-number` | expected_version、serial_number、reason；只填未知 SN，不移动实物；必带 Idempotency-Key |
| GET `/assets/components/:id/history` | 身份补录、初始收货及未来移动事件，recorded_at 与 effective_at 分开 |

原始配置条目的 current_identity 只是查询时补充，基线序列号不被替换。configuration-diff 以原始 initial_placement=installed 的成员与当前有效安装成员比较；随货 stored 散件在原始成员中可查，但不误判成从设备拆下。相同型号不同 part_item_id 仍显示一移除一新增，不能只比数量。

当前配置与差异的分页可传 expected_configuration_version；若设备硬件配置已变化返回 VERSION_CONFLICT，前端重新加载，避免拼接两个配置版本。组件 SN 是独立身份版本，返回 part_version，补录不会增加 configuration_version。当前摘要 confirmed_at 取最近确认配置的动作时间，不使用查询时间。

SN 补录示例：

```json
{
  "expected_version": 1,
  "serial_number": "MEM-SN-0008",
  "reason": "核对内存标签后补录"
}
```

成功返回组件详情（version 递增）及 identity_event_id。NULL→已知才写事件；已经是同一个规范化 SN 时检查 expected_version 后返回无变化结果。已知→不同/清空返回 SERIAL_CORRECTION_REQUIRED。不能通过该接口修改 part_model_revision_id、source_device_id、current_device_id 或位置。

## 9. 错误契约

沿用当前业务码，不直接占用尚未登记的 409xxx 编号。新增 domain sentinel/typed error，由统一错误映射输出安全 data.reason，不将数据库约束名、SQL、驱动文本返回前端。

| HTTP / code | data.reason | 前端处理 |
| --- | --- | --- |
| 400 / 400001 | VALIDATION_FAILED、LIMIT_EXCEEDED | 定位 fields，保留草稿 |
| 401 / 401xxx | 沿用认证错误 | 清理身份并恢复登录流程 |
| 403 / 403001 | PERMISSION_DENIED | 禁止操作，不自动重试 |
| 404 / 404007 | RESOURCE_NOT_FOUND | 资源不存在或嵌套父子关系不匹配 |
| 409 / 409001 | VERSION_CONFLICT | 返回 current_version/resource，重读并保留输入 |
| 409 / 409001 | IDEMPOTENCY_KEY_REUSED | 同键不同请求，必须停止重复提交 |
| 409 / 409001 | STATE_CONFLICT、ORDER_NOT_OPEN、RECEIPT_ALREADY_COMPLETED | 刷新状态，已完成提供 result_url |
| 409 / 409001 | ORDER_QUANTITY_EXCEEDED | 返回 line_id、remaining_quantity，请用户调整本批 |
| 409 / 409001 | SERIAL_CONFLICT | 标明 item/component、字段；只有具备目标读取权限时返回 existing_resource_id |
| 409 / 409001 | REFERENCE_DISABLED、MODEL_NOT_PUBLISHED、RESOURCE_REFERENCED | 提示停用/未发布/被引用原因 |
| 409 / 409001 | INCOMPATIBLE_COMPONENT | 定位组件，不能强行跳过 |
| 409 / 409001 | EVIDENCE_REQUIRED、LOCATION_REQUIRED、CONFIGURATION_UNCONFIRMED、INSPECTION_PENDING、DIFFERENCE_REASON_REQUIRED | 返回逐项问题，与 preview 同结构 |
| 409 / 409001 | IMMUTABLE_RECORD、SERIAL_CORRECTION_REQUIRED | 不开放普通修改入口 |
| 413 / 413000 | UPLOAD_TOO_LARGE | 缩小图片；实现时登记领域常量 |
| 415 / 415000 | UNSUPPORTED_IMAGE_TYPE | 更换支持的真实图片；实现时登记领域常量 |
| 503 / 503002 | EVIDENCE_STORAGE_UNAVAILABLE | 保留草稿，稍后使用同动作键重试 |
| 500 / 500001 或 500002 | 安全通用错误 | 展示 request_id，先查询确认提交结果 |

错误示例：

```json
{
  "code": 409001,
  "message": "验收内容已被修改，请重新加载后确认",
  "data": {"reason": "VERSION_CONFLICT", "resource": "receipt", "resource_id": "<receipt-id>", "current_version": 12, "fields": []},
  "request_id": "<request-id>",
  "timestamp": 1794614400
}
```

批量问题 fields 每项 `{item_id?,component_id?,field,reason,message}`；权限不足时不泄漏其他资产 SN/位置/供应商。preview 使用相同问题结构，前端不解析中文 message 分支。

## 10. 权限与路由映射

每条实际 method+route 都登记 API 权限。菜单父节点不会自动授予写权限；allowed_actions 仅表示状态允许的动作，前端必须继续与 can() 权限取交集，后端每次重新校验。表中前缀后接 `:<action>`，不是运行时通配符。

| 权限前缀 | action 与覆盖范围 |
| --- | --- |
| `model-management:component-models` / `model-management:device-models` | read=列表/详情/版本读取/引用；create=档案及版本创建；update=档案及草稿版本编辑；publish=发布；status=启停；delete=误建档案/草稿删除；history=审计 |
| `arrival-orders` | read=主单/行查询；create=创建主单；update=主单/行新增编辑删除；submit=正式提交（含旧 open 路径）；pricing=受限金额查询；contract-read/manage=合同原件读取/维护；close=提前关闭；cancel=取消；history=审计 |
| `receipts` | read=主单/项/组件/照片列表/完成结果；create=创建主单；update=主单/项/组件编辑增删；evidence=上传/解除照片；complete=最终提交；cancel=取消；history=审计 |
| `assets:devices` | read=设备/原始/当前/差异；history=设备历史 |
| `assets:components` | read=组件及来源/当前位置；serial=补录 SN；history=组件历史 |

preview 对应 receipts:complete API 权限。metadata 对应 asset-management:read；图片下载路由对应 asset-attachments:read，并继续做下面的父对象读取权限检查。文件下载允许 receipts:read（所属验收）或 assets:devices:read（已生成且关联对应设备基线），通过对象关系复核；未归属资产的拒收附件不能靠资产读权限查看。模型选项和库房选项须为业务操作角色配套现有 read 权限；不在前端临时增加免鉴权选择器。

建议角色组合：模型维护员管理模型及发布；收货登记员维护订单/验收草稿和证据；验收员具有读取、预检和 complete；资产查看员只读资产；身份补录员可读组件并补 SN。本批不强制两人审批，由既有角色分配控制，后续工单职责分离另行接入。

## 11. 前端页面对应与实现交付

1. 模型管理：档案列表→版本草稿编辑→发布；型号选择仅显示启用且有已发布版本的模型。
2. 到货单：创建→添加设备型号/数量及每台计划配置→开放收货→查看累计和剩余。
3. 验收工作台：创建草稿→逐台录 SN→按计划预填并核对实际组件→选择库房/库位→上传图片→确认配置/判定→预检→提交。
4. 提交结果：明确成功设备数、拒收数及生成组件数，链接实物资产；网络错误不得宣称完成或再次新建。
5. 设备详情：分别展示到货原始配置、当前确认配置、差异、来源及照片；本批不显示可用的组件移动按钮。
6. 组件列表：按当前位置/所属设备/序列号待补筛选，补录基于实物 ID；不把来源设备当成当前设备。

表格复用项目 DataTable，权限用 can/Can/RequirePermission，危险操作用 useConfirm，结果用 notify；409 保留输入。正式实现需交付与本契约对应的 OpenAPI、Go DTO、前端类型、真实 PostgreSQL 约束测试、普通角色 API 正反例、图片授权及浏览器联调。验证结果见 [后端实现与验收说明](ASSET_RECEIVING_IMPLEMENTATION.md)。


## 12. 实际响应补充

- 模型版本统一返回 model_id 和 id。模型列表/详情另含 latest_published_revision。
- 验收项和组件草稿的 id 仅为草稿身份；结果接口中的 device_id、组件实物接口中的 id 才是最终实物身份。
- 当前配置明细每条是安装关系（id 为 allocation ID、part_item_id 为组件 ID），当前组件信息放在 part 对象。原始明细的 snapshot 是冻结信息，current_identity 是可选的当前身份补充。
- 上传图片响应直接包含附件 id（用作后续 attachmentID）、detected_mime、size_bytes、sha256、content_url 和 receipt_version；不返回图片字节。photos 列表返回相同元数据。
- API 路径中的 childID 是对应 revisionID/lineID，componentID 在 photos 路径表示附件 ID；这些是路由模板参数名，不影响实际 URL。
- 本批组件 PATCH 的 data 是该组件可编辑字段的完整对象（serial_number、initial_placement、location），未提供必要的放置方式会被拒绝。前端先读取当前值再提交完整对象。
- 预检响应 data.summary使用 accepted_device_count、rejected_device_count、created_part_count；逐项 errors/warnings 含 item_id、component_id、field、reason、message。缺少组件序列号按实物逐条提示。

## 13. 设备配置版本选用

以下路径省略 `/api/v1`。版本仍使用 `device_model_revision_id` 引用，同一设备型号可有多个可选配置版本。

| 方法和路径 | 契约 |
| --- | --- |
| GET `/model-management/device-models/:id/revisions` | 分页，支持 `state`、`status=1/2`、`selectable=true`。选用时只返回所属型号及厂商可用、已发布且启用的版本，列表含名称、说明和标配明细。 |
| PUT `/model-management/device-models/:id/revisions/:childID` | 版本草稿的 `data` 支持 `name`（必有值，最多 128 字节）和 `description`（最多 1024 字节）。省略时保留原值。新草稿与迁移的已有版本默认以版本号命名。 |
| PATCH `/model-management/device-models/:id/revisions/:childID/status` | 请求 `{ "expected_version": 3, "status": 2 }`。仅已发布版本可启停，1 启用、2 停用；返回版本详情。沿用 `model-management:device-models:status`。 |
| GET `/model-management/device-models/:id/revisions/:childID/compatible-components` | 分页，支持 `kind`、`search`（组件名称或料号）。返回已确认兼容的组件型号版本、规格。沿用 `model-management:device-models:read`。 |

兼容候选根据设备配置归属的型号读取共享清单。保存到货行仍逐项校验兼容性。停用版本只禁止新到货明细选用，已有明细仍可查看和继续执行。已发布版本的名称、说明和配置内容仍不可变。

### 整机供货目录

设备型号与供应商共用 `ast_supplier_device_model`，型号关联覆盖该型号的各个配置版本。以下路径省略 `/api/v1`。

| 方法 | 路径 | 请求与结果 |
| --- | --- | --- |
| GET | `/model-management/device-models/{id}/suppliers` | 分页查询型号的供应商关系 |
| POST | `/model-management/device-models/{id}/suppliers` | 提交 `supplier_ids`，返回关联数组 |
| PATCH | `/model-management/device-models/{id}/suppliers/{childID}` | 提交 `expected_version`、`status` 或 `note`，返回更新后的关联 |
| GET | `/vendor-management/companies/{id}/supply-models` | 分页查询供应商的型号关系 |
| POST | `/vendor-management/companies/{id}/supply-models` | 提交 `device_model_ids`，返回关联数组 |
| PATCH | `/vendor-management/companies/{id}/supply-models/{childID}` | 修改同一条关联，格式与型号侧相同 |
| GET | `/arrival-orders/{id}/selectable-device-models` | 根据草稿单头供应商，分页返回可加入该单的设备型号 |

目录列表支持 `search`、`status`，也支持用逗号分隔的 `counterpart_ids` 查询当前候选页的已有关系。新增请求必须携带 `Idempotency-Key`，每批最多 100 项，已存在的关系保持原状态。恢复停用关系使用 PATCH。两侧目录使用同一个供货关系读权限和同一个写权限（`model-management:device-models:supply-read`、`model-management:device-models:supply-manage`）。选择候选项还使用企业或设备型号的已有列表权限。

草稿新增明细、更换供应商或开放收货时，遇到缺失或停用的关系，返回 HTTP 409，`data.reason = SUPPLY_MODEL_UNAVAILABLE`。`data.supply_conflicts` 包含 `supplier_id`、`device_model_id`，针对已有明细时还包含 `line_id` 和 `line_no`。已开放的单据验收不复核供货目录。

发布时在恢复制单前完成迁移并补齐草稿供货关系。可用下面的只读查询检查缺口。每个供应商和型号组合由采购人员确认后，通过目录接口批量添加或恢复。

```sql
SELECT DISTINCT b.supplier_id, r.model_id AS device_model_id
FROM ast_purchase_batch b
JOIN ast_purchase_line l ON l.purchase_batch_id = b.id
JOIN ast_device_model_revision r ON r.id = l.device_model_revision_id
LEFT JOIN ast_supplier_device_model s ON s.supplier_id = b.supplier_id
    AND s.device_model_id = r.model_id AND s.status = 1
WHERE b.state = 'draft' AND s.id IS NULL
ORDER BY b.supplier_id, r.model_id;
```

### 三类设备专项详情和监控预留

按 server、fc_switch、storage 类别查询设备列表时，列表行的 equipment 提供基于当前在位组件的汇总。设备详情也返回该汇总，以及 monitoring 指标定义。接口沿用设备读取权限；原始验收基线独立保留。汇总按组件型号规格乘以在位数量计算；同类组件缺失必要规格或累计超出整数范围时，该总量返回 null。分布中的未知规格单列。

| 类型 | 在位配置与分布 | 待接入的观测指标 |
| --- | --- | --- |
| 服务器 | 物理核心、硬件线程、网卡与 HBA 端口数、内存代际 | 进风温度、整机功耗、风扇转速 |
| 光纤交换机 | 光模块、电源、风扇件数、模块标称速率分布 | 在线 FC 端口、端口接收速率、端口 CRC 错误累计 |
| 存储 | 在位磁盘原始容量、控制器标称缓存总量、磁盘介质分布 | 存储池可用容量、阵列 IOPS、平均 I/O 时延 |

监控定义携带指标键、单位和对象范围。当前状态为 not_connected，各指标的 readings 为空数组。后续接入的每条读数携带对象、数值、采样时间与实际来源；同一阵列或交换机的不同存储池、端口可分别显示。计划来源只表示拟接入的接口。本阶段只读展示，不创建采集任务。

### Brocade 手工 SAN 台账

无需部署采集器。进入「实物资产 → 光纤交换机 → 硬件概览」，选中端口后登记端口及对端。一个物理口可录入多个独立的 WWPN（含 NPIV）。远端存储可在「逻辑配置 → 对端 WWPN」中登记，未直连本机的端点将本机端口留空。设备、HBA 与控制器名称由操作员核对填写。手工台账不会改变设备健康度、采样时间、实物配置版本或交换机配置。

在「逻辑配置」中按 Alias、Zone、Defined Config 的顺序维护定义。按设备实际生效记录填写 Active Config，每行形如 `Z_DB = 1000000000000001; 5000000000000002`。可以先从同名定义展开再逐项核对。定义修改不会自动覆盖生效成员。台账仅表示人工核对结果，共同生效分区、主机与存储 WWPN 映射分别呈现，均不能证明路径在线或存在 I/O。当前仅处理普通 Zone，不推断 Peer Zone 权限、默认分区策略或跨交换机链路。

设备详情的 `san` 字段含 `version`、`updated_at`、`updated_by`、`objects`，未创建时省略。保存使用 `PUT /api/v1/assets/devices/:id/san`，按钮权限 `assets:devices:edit-san`，接口权限 `api:PUT:/api/v1/assets/devices/:id/san`。使用 `Idempotency-Key`，重试复用原键。首次创建传版本 0，后续传上次读取的版本。按设备整份替换，上限 1 MiB。版本过期返回 409，刷新后重新核对。清空需显式传空数组。示例如下。

```json
{
  "expected_version": 0,
  "objects": [
    {"kind":"port","context":"SAN_A","fid":10,"name":"3/12","members":[],"attributes":{"index":"90","domain":"3","type":"F_Port","state":"Online","speed":"32"}},
    {"kind":"endpoint","context":"SAN_A","fid":10,"name":"1000000000000001","members":[],"attributes":{"port":"3/12","role":"initiator","login":"物理","server":"DB01","hba":"HBA 1","connector":"P0"}},
    {"kind":"endpoint","context":"SAN_A","fid":10,"name":"5000000000000002","members":[],"attributes":{"role":"target","storage":"Array01","controller":"A","connector":"FC2"}},
    {"kind":"alias","context":"SAN_A","fid":10,"name":"db_hba","members":["1000000000000001"]},
    {"kind":"zone","context":"SAN_A","fid":10,"name":"Z_DB","members":["db_hba","5000000000000002"]},
    {"kind":"defined_config","context":"SAN_A","fid":10,"name":"CFG_A","members":["Z_DB"]},
    {"kind":"active_config","context":"SAN_A","fid":10,"name":"CFG_A","members":["Z_DB"]},
    {"kind":"effective_zone","context":"SAN_A","fid":10,"name":"Z_DB","members":["1000000000000001","5000000000000002"]},
    {"kind":"mapping","context":"SAN_A","fid":10,"name":"LUN 42","members":["1000000000000001","5000000000000002"]}
  ]
}
```

- 本机按 Fabric 标识 `context` 和可选 `fid` 隔离对象。FID 取 1 至 128，省略表示未登记。相同 FID 不会跨设备合并。一个范围只有一份 Active Config。其成员引用独立的 `effective_zone`，允许与当前定义不同。
- `alias`、`effective_zone` 成员使用 WWPN 或十进制 `Domain,Index`，普通 `zone` 还可引用 Alias。WWPN 支持 16 位十六进制、冒号和短横线分隔。端点角色为 `initiator`、`target` 或 `unknown`。映射的两个成员依次为主机、存储 WWPN。被引用的对象需先解除引用才能删除。
- 端口使用面板号或 Slot/Port。Index 单独登记。可选端口属性包括 `address`、`blade_model`、`speed`（Gbit/s）、`rx` 和 `tx`（dBm）、`temperature`（°C）、`wavelength`（nm）、`crc`、`discard`、`resets`。手工台账与运行快照各自追溯。
- 在端口对象的 `attributes` 中提供 `"physical-states":"online"`，面板优先使用物理状态，缺省时读取 `state`。在线为绿色闪烁，离线（`offline`）为红色，未插模块（`no_module`）为灰色实心，状态未知为空心。SFP-DD 左右两灯分别对应 A、B 通道，独立着色和闪烁，点击左右两侧可选中相应端口。G620、G630 和 FC32-64 的 QSFP 插位从左到右分别显示 4 个连续 FC 端口，各灯独立着色和闪烁。点击灯位或使用左右方向键切换端口。核心刀片的 ICL 按物理插位保留单灯。仅同一端口的状态来源冲突时显示蓝色。闪烁可手动关闭，也遵循系统的减少动态效果设置。状态灯仅反映已记录状态。

### 设备运行快照

以下接口预留给后续采集模块。采集器使用已授权账号向 `POST /api/v1/assets/devices/:id/observations` 上报一次完整快照。接口权限为 `api:POST:/api/v1/assets/devices/:id/observations`，每次新采集使用新的 `Idempotency-Key`，重试复用原键。设备详情 GET 接口的 `observation` 返回该设备最近一次被接受的快照。迟到或相同采集时间的另一份快照返回 409。

以下为光纤交换机的上报示例。

```json
{
  "source": "SAN 采集器",
  "observed_at": "2026-12-01T08:05:00Z",
  "health": "degraded",
  "alerts": [{"level":"warning","subject":"FC 端口 12","message":"链路降级"}],
  "logical_config": [{"kind":"zone","name":"app01_storage","context":"SAN_A","fid":10,"members":["app01_hba0","array01_port0"],"attributes":{"分区模式":"标准"}}]
}
```

- `health` 支持 healthy、degraded、critical、offline、unknown。活动告警级别支持 critical、warning、info。
- 交换机对象支持 fabric 和上述 Brocade 台账对象。允许部分上报，未提供展开成员时不推断生效关系。存储对象支持 pool、volume、host、host_group、mapping。context 表示所属范围，members 列出该对象的成员或映射端点。
- `alerts` 和 `logical_config` 省略表示本次未采集，空数组表示采集成功且没有记录。每次上报整体替换该设备的上一份快照。单份请求上限为 1 MiB。

逻辑对象可用可选的 `attributes` 字符串字典上报逐项设置，键为字段名，值包含实际值及适用单位。例如交换机端口的 WWPN、模式、协商速率，或存储卷的标识、容量、精简配置及映射 LUN 号。详情页逐字段展示。

#### Brocade 端口展示约定

型号库的 `model_name` 始终保存采购型号代码。仅 `fc_switch` 支持在新建、编辑型号时填写 `brocade_model`。可指定下表原型或 X7-4、X7-8，`GENERIC` 强制使用通用槽位图。更新时省略该字段保留原设置，空字符串恢复自动匹配。型号和设备查询返回非空的手动设置。调整设置会改变这个型号下所有设备的展示，不修改已发布规格、验收快照或组件位置。

自动模式由前端根据型号代码独立匹配，支持大小写和常见分隔符，匹配不唯一或未命中时使用通用视图。端口数是硬件上限，不能据此推断授权或在线状态。

| Brocade 原型 | 华为示例 | 物理插位 | FC 端口编号 |
| --- | --- | --- | --- |
| 6505 / 6510 / 6520 | SNS2224 / SNS2248 / SNS3096 | 24 / 48 / 96 个 SFP+ | 0–23 / 0–47 / 0–95 |
| G610 | — | 24 个 SFP+ | 0–23 |
| G620 / G630 | SNS3664 / SNS3696E | 48 / 96 个 SFP+，另有 4 / 8 个 QSFP | 0–63 / 0–127 |
| G720 / G730 | — | 48 / 96 个 SFP+，另有 8 / 16 个 SFP-DD | 0–63 / 0–127 |

G620 的 `QSFP0` 对应 FC 48–51，G630 的 `QSFP0` 对应 FC 96–99。可以按物理插位登记模块，但 Index 必须来自具体 FC 端口。对应关系参考 [华为 SNS3664/SNS3696E 数据表](https://docs.broadcom.com/doc/huawei-oceanstor-sns3664-sns3696e-data-sheet)、[第五代 OEM 对照](https://micronode.ru/enterprise/brocade/description/oem_versions) 和 [IBM 型号对照](https://www.ibm.com/docs/en/storage-networking?topic=pd-brocade-product-matrix-1)。

台账的 `slot_key` 记录物理位置，快照 `logical_config` 的每条 `port` 记录一个逻辑端口。Index 使用实际记录，不能根据槽号推算。

- 固定机型光模块填 `FC-04` 或 `4`。X7 刀片按组件登记，例如型号 `FC64-48`、种类 `other`、槽位 `SLOT-3`，该刀片上的光模块填 `3/12`。核心刀片的物理 ICL 插位使用 `5/QSFP0`。一个双通道光模块只登记一次，两条通道分别上报。
- 推荐采集端把端口地址写入 `name`，或提供 `attributes.slot_port`，也可分为 `slot` 和 `port`。Index 使用 `attributes.index` 或 `port_index`。可用 `blade_model` 补充未建档的刀片型号。字段值为字符串。
- 页面兼容同时写有端口与 Index 的槽位文本，如 `3/12 #108`。此兼容格式只在展示时解析，数据库仍按整个槽位字符串查重。Index 重复或与采集记录冲突时，按端口地址核对。未识别的业务刀片不生成端口布局，未匹配的装机组件保留在其他组件列表。

```json
{"kind":"port","name":"3/12","context":"Fabric A","members":[],"attributes":{"index":"108","blade_model":"FC64-48","state":"Online","speed":"64G"}}
```

上报快照亦支持可选的 `firmware`（固件版本）、`system_info`（系统属性键值）与 `metrics`（指标键值 `key`、对象 `subject`、数值 `value` 及可选采样时间 `observed_at`）；当 `metrics` 包含与设备监控定义匹配的指标时，设备详情 `monitoring.status` 会自动切换为 `connected` 并填充读数。按类别查询设备列表（`GET /api/v1/assets/devices?category=...`）时，每条记录返回 `observation_summary` 摘要。

### 设备告警处理

值班或运维人员可通过 `POST /api/v1/assets/devices/:id/alerts/handle`（权限 `assets:devices:handle-alerts` 与对应 API 权限，需携带 `Idempotency-Key`）对当前采集告警或手工登记告警执行状态流转（`open`、`acknowledged`、`in_progress`、`resolved`、`suppressed`），记录处理说明与关联维修工单 ID；每次操作追加到该告警的 `history` 审计轨迹。当后续采集快照不再上报该告警时，原处理记录保留在设备详情 `alert_history` 中。
