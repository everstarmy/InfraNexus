# 统一端口身份与型号模板

2026-12-14 · B8 / 1C · P01、P02 · PostgreSQL v40

## 如何维护

进入型号管理，在设备型号的配置草稿或组件型号的版本草稿中找到「端口模板」。固定端口登记在设备上，可更换板卡的端口登记在组件上。同一个插口只登记一次。组件支持网卡、HBA、控制器及其他带端口的板卡。光模块是装在插口上的实物，不能再声明一套宿主端口。

1. 选择「添加端口」，填写面板名称、协议、连接器及单通道额定速率。按分路顺序添加逻辑编号。有确认依据时才填写 Index。数字 0 是有效值。
2. 批量维护可导入 UTF-8 JSON 数组。文件上限 4 MiB。确认替换后只修改本地草稿，保存前可放弃。导出内容是当前表单的模板数组，不包括型号、BOM、实物或观测。超过 8 个端口时可搜索名称、协议、连接器和通道编号。
3. 保存并复核，然后发布。旧版本需要调整时先复制为草稿。已发布版本只读。旧设备仍引用原来的版本，新增模板不会触发资产回填。无模板表示尚未配置，不能据此判断设备没有端口。

## 可导入样本

下列文件都是模拟片段，单独导入对应版本。速率、介质和 Index 仅供测试，生产发布前按现场样机核对。

| 样本 | 所属版本 | 核对方式 |
| --- | --- | --- |
| [G620](examples/ports/g620.json) | 固定 FC 交换机 | QSFP0 对应 FC 48、49、50、51，四个 Index 均未知 |
| [X7 业务刀片](examples/ports/x7-blade.json) | 组件 other | P0 含两个相对编号。插入槽 3 后可展示 3/0 和 3/1，模板中不写机箱槽号 |
| [双口 HBA](examples/ports/hba.json) | 组件 hba | P0、P1 共两个物理口，规格 port_count 为 2，换卡后不沿用旧 WWPN |
| [存储控制器](examples/ports/controller.json) | 组件 controller | FE0 对应 FC0，显式 Index 0，另一控制器可以有同名端口 |

## P01 身份和基数

v40 持久化型号版本及其端口模板。v41 已实现[物理端口与设备侧通道](PORT_INSTANCES.md)。以下字典同时列出后续换件和布线的目标字段。现场 R03 样本尚待确认。统一以 UUID 标识实物，以 UTC 时间记录有效区间 `[valid_from, valid_until)`，结束时间为空表示仍有效。版本号用于并发检查，和时间及型号修订号分别维护。

| 对象 | 主键和主要字段 | 有效期内关系 |
| --- | --- | --- |
| 设备 | id、device_model_revision_id | 1 台引用 1 个原始配置版本，可有多个固定口和多个在位 FRU |
| 可更换组件 FRU | part_item_id、part_model_revision_id、serial_number | 1 件实物同时最多归属 1 条有效安装关系，可以携带多个端口。SN 可未知，不作主键 |
| 插位与安装 | installation_id、device_id、part_item_id、slot_key、valid_from、valid_until | 同一设备的已确认插位同时最多 1 件实物。无槽位和多义槽位不得按行序或名称推断 |
| 物理端口 | cab_device_port.id、device_id、part_item_id?、device_revision_id 或 part_revision_id、port_name、version、有效区间 | 固定口宿主为设备，可换口宿主为 FRU。宿主内名称唯一。来源版本和名称用于追溯，实例 UUID 独立 |
| 逻辑通道 | device_port_id、channel、number、port_index? | 每口 1 至 64 条，channel 为模板数组的顺序，从 1 开始。number 为宿主相对编号。Index 为可选的厂商映射信息，不能从位置、顺序或编号计算 |
| 端面 | cab_termination.id、device_port_id?、odf_port_id?、side、channel、connector_type、version | 两种所有者恰选一个。按物理口或 ODF 口、侧别、通道区分可接线端面。一个插口可分路，分路不新增物理口。ODF 内部映射未知时停止追踪 |
| 光模块 | part_item_id、port_id、installation_id、有效区间 | 一个物理插口同时最多安装一件可插拔模块，多个通道可共用。替换模块保留端口 UUID，替换 HBA 关闭旧关系并为新卡建立新端口 |

实际 Index、WWPN、MAC、模块 SN、授权、运行、占用及线路证据都需要宿主、来源和有效时间。模板中的 Index 只描述已知编号映射，不能覆盖实测冲突。不同机箱或板卡上的相同编号不合并。不同型号版本不按名称自动合并实例。旧路径保留原端口及工单引用。

## P02 持久化和接口

迁移 `20261214_v40_port_templates` 在 `ast_device_model_revision` 和 `part_model_revision` 上增加非空 JSONB 数组 `port_templates`，默认 `[]`。每个元素属于当前修订版本，模板中的物理口由「修订版本 UUID + name」定位。嵌套数组随版本一起读写和冻结。无需独立模板主键。已发布版本上的 PostgreSQL 冻结触发器继续生效。

| 字段 | 格式与约束 |
| --- | --- |
| name | 宿主内物理口名称，版本内唯一 |
| protocol、connector | 协议和连接器名称，如 FC 和 QSFP |
| speed_mbps | 每个通道的标称 Mbps，整数 1 至 1,000,000,000，不是实时速率 |
| channels | 分路顺序数组，1 至 64 项 |
| channels[].number | 逻辑编号字符串，整个版本内唯一，保留前导零 |
| channels[].index | 可省略的整数 0 至 2,147,483,647，已填值在版本内唯一 |

每个版本最多 1024 个物理口。文本为 1 至 64 UTF-8 字节，不允许控制字符和首尾空白，名称、编号查重忽略大小写。有 port_count 且模板非空时按物理口数核对。所有字段均按白名单解析。旧字段 slots、ports 不接受。

接口前缀为 `/api/v1/model-management/{device-models|component-models}/:id/revisions`。沿用 [型号接口](ASSET_RECEIVING_API.md) 的 Cookie、幂等键、统一响应和版本校验，权限前缀为 `model-management:device-models:` 或 `model-management:component-models:`。

| 方法与相对路径 | 权限后缀 | 行为 |
| --- | --- | --- |
| GET 列表或 /:revisionID | read | 查看模板，页面可导出所见模板 |
| POST 根路径 | create | 创建空草稿，传 from_revision_id 复制同型号版本的模板 |
| PUT /:revisionID | update | 完整提交配置或组件规格，data.port_templates 缺省保留，显式 [] 清空。导入走同一保存接口 |
| POST /:revisionID/publish | publish | expected_version 校验、复核并冻结 |
| DELETE /:revisionID | delete | 删除未引用草稿，随版本移除模板 |

例如保存一个无标配组件的设备草稿时，提交以下 JSON。已有 BOM 的设备要同时提交原有明细，避免清空。

```json
{
  "expected_version": 1,
  "data": {
    "name": "固定口配置",
    "standard_components": [],
    "port_templates": [
      {
        "name": "QSFP0",
        "protocol": "FC",
        "connector": "QSFP",
        "speed_mbps": 32000,
        "channels": [{"number":"48"},{"number":"49"},{"number":"50"},{"number":"51"}]
      }
    ]
  }
}
```

成功返回 200000。模板格式、数量、重复值和组件类型错误返回 400001。权限拒绝为 403001，引用不存在为 404007。409001 按 data.reason 区分 VERSION_CONFLICT、IMMUTABLE_RECORD 等，前者保留本地编辑并重新核对 current_version，后者复制为新版本。详见 [OpenAPI](../backend/internal/bootstrap/openapi.json)。

迁移前备份。按 [迁移操作](MIGRATION_OPERATIONS.md) 演练，恢复旧库时配套使用旧程序。回退到 v39 无法读取 v40 新模板，需另行保留 v40 数据和模板导出。验证结果见 [P01、P02 验证记录](evidence/p01-p02-20261214.md)。
