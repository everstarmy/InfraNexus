# 全局端口台账

2026-12-14 · P04 · PostgreSQL v42

## 查找与核对

进入「实物资产 → 端口台账」。每行是一条设备侧通道。同一物理插口可能分多行，例如 QSFP0 可对应编号 48、49、50、51 四条通道。输入资产编码、设备 SN、型号、槽位、端口名称、通道编号、设备或端口或通道 UUID、WWPN、MAC 或模块 SN，即可搜索。多个匹配结果分别保留，请核对设备、位置及核对时间。

点击端口名称查看同一物理端口的全部通道，点击资产编码进入设备档案。机柜及 U 位、库位取自当前设备台账。设备「端口实例」与 Brocade 面板进入相同详情页。面板要求 FC 通道组和顺序唯一匹配，刀片还需当前实物和安装记录一致。无匹配或冲突时仍可查看面板原记录。

v43 增加[换件历史和按时间回看](PORT_LIFECYCLE.md)，分别展示在位模块与人工核对 SN。当前台账查询只包含[已有有效端口](PORT_INSTANCES.md)。四种状态来自人工核对，彼此独立。离线也可能仍被占用，缺数据一律显示未知。导入不推断 SAN 配置、不写实际接线，不会触发业务预占或释放。模块 SN 为通道核对值，不能替代光模块实物的安装关系。

## 用导出文件批量更新

1. 搜索目标设备，按页导出 JSON。每批最多 100 个通道。reference 用于核对设备编码、位置、端口名、通道顺序及 Index。以 termination_id 对照 items，文件中的行号不作为身份。
2. 在 items 中只保留要更新的行。保留 device_id、port_id、termination_id、number 及 expected_version。填入下表全部字段。空标识和未知状态会替代原有显示值，旧版本仍保存在库中。
3. 选择「导入核对记录」上传文件（最多 1 MiB）并确认。系统仅提交 items。任一行不合法、通道重复或版本过期将整批拒绝。核对时间早于当前记录时请重新导出比对。上传成功后可按新标识搜索并核对来源与时间。

| 字段 | 取值 |
| --- | --- |
| wwpn、mac | 16 位、12 位十六进制，可用冒号、连字符或点号分隔。统一保存为大写连续值。未核对填空字符串 |
| module_sn | 最多 128 字节，未知填空字符串 |
| link_state | up 在线、down 离线、unknown 未知 |
| license_state | licensed 已授权、unlicensed 未授权、unknown 未知 |
| occupancy | occupied 已占用、free 空闲、unknown 未知 |
| reservation | reserved 已预占、unreserved 未预占、unknown 未知 |
| source | 非空来源，最多 128 字节 |
| observed_at | 带时区的 RFC 3339 时间，如 `2026-12-14T08:00:00+08:00`，不得晚于提交时间 |

## 接口与权限

角色还需对应的 API 权限。列表和导出支持 search、page、page_size，默认每页 20 行，最多 100 行。

| 接口 | 权限 | 结果 |
| --- | --- | --- |
| GET /api/v1/assets/ports | assets:devices:read | 当前通道分页 |
| GET /api/v1/assets/ports/:id | assets:devices:read | 按物理口 UUID 返回全部通道，找不到有效端口返回 404 |
| GET /api/v1/assets/ports/export | assets:devices:export-ports | 分页记录，由客户端生成文件 |
| POST /api/v1/assets/ports/import | assets:devices:import-ports | 接收 `{"items":[...]}`，返回批次 id、imported 和 record_ids |

首次导入 expected_version 为 0，后续使用当前核对版本。导入请求需 Idempotency-Key，同一请求重试沿用原键。新请求遇到版本或时间冲突返回 409。只读权限允许查看标识，批量导入、导出按钮和接口单独授权。

[迁移 20261214_v42_port_ledger](../backend/internal/bootstrap/port_ledger.sql) 为每个通道追加核对版本，记录来源、核对时间、入库时间和操作人。旧端口保留原 UUID，升级后无核对数据的通道版本为 0。回退前独立保全新增记录和验收数据，按[迁移操作](MIGRATION_OPERATIONS.md)恢复配套库及应用。参见[本地验证](evidence/p04-20261214.md)。
