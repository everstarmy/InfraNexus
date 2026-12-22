# L01 配线资源

2026-12-14 · [PostgreSQL v44](../backend/internal/bootstrap/cabling.sql) · [验证记录](evidence/l01-20261214.md)

## 登记与复核

1. 从「配线资源」进入 `/assets/cabling`。新增配线架或 ODF，选择机房或该机房内的机柜。每架支持 1–48 盘、每盘 1–96 口，同一架使用相同接口规格。架号和线号分别忽略大小写判重。
2. 进入「查看端面」。前后侧各有独立插口，同一盘位同一口的内部映射初始未知。按现场依据选择直通或反序。直通保持通道顺序，反序将第 i 道对应到第 N+1−i 道。撤回至未知会结束有效映射，保留已插接的插头。跨口、任意排列须保持未知。
3. 在「线缆」登记跳线或主干，两端分别选择接口。光缆支持 OS2、OM3、OM4、OM5，1–288 芯，芯数必须能分别被两端插头宽度整除。LC、SC 为单芯，LC-DUPLEX 为双芯，MPO 支持 8、12、24 芯。任一端为双芯时按 A 端连续两芯分对。极性未知时 B 端通道留空。铜缆支持 CAT6、CAT6A 的 RJ45 跳线，不生成纤芯。
4. 进入「查看插头」，逐个选择空闲端面、填写依据并保存。主干只接配线架，跳线可接设备。设备侧优先使用在位模块登记的接口，未提供时按端口接口匹配，不能从 SFP 插槽推断 LC。多通道插口整体占用。
5. 拔出时确认插头编号及位置。只释放目标插头及对应端面。仍有物理插接的板卡或模块无法通过拆件验收。可从架、线缆、端口详情及[已拆端口历史](PORT_LIFECYCLE.md)查看插拔记录。

## 接口

下表路径相对于 `/api/v1/assets/cabling`，权限相对于 `assets:cabling:`。按[公共契约](ASSET_RECEIVING_API.md)认证和分页。写入要求 Idempotency-Key，同一次重试沿用原键。冲突后刷新并核对当前状态。

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| GET | locations、frames、faces | read | 安装位置、配线架、端面 |
| GET | cables、ends、cores、connections | read | 线缆、插头、纤芯、插拔历史 |
| POST | frames、cables | manage | 新增配线架或线缆 |
| POST | ports/:id/mapping、cables/:id/mapping | manage | 传 expected_version、polarity、evidence。端口使用 faces 的 port_id |
| POST | ends/:id/connect | connect | 传插头 expected_version、termination_id 和 evidence |
| POST | ends/:id/disconnect | disconnect | 传插头 expected_version、connection_id 和 evidence |

分页支持 search、page、page_size。端面按 frame_id、side、connector、available 筛选。插头与纤芯按 cable_id 查询。插拔记录可按 frame_id、cable_id 或在 search 中输入原设备端口 UUID 查询。插拔成功返回连接 id 及新插头 version。完整字段见 [OpenAPI](../backend/internal/bootstrap/openapi.json)。

## 范围

当前记录物理插接，独立于端口人工核对的运行和占用状态。插拔历史保留连接起止时间和依据。[L02 线路追踪](CABLING_TRACE.md) 通过 v45 极性历史、插拔记录和端面映射还原指定时刻的路径。[L03 线路工单](CABLING_WORK_ORDERS.md) 管理工单和业务预占。[L04 批量线路作业](CABLING_BATCH.md)支持空闲路径查找、标签核对和工作簿导入。
