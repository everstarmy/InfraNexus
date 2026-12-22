# Brocade FOS 适配与验证矩阵

首个适配器键 brocade.fos。现有实现见[归一化服务](../backend/internal/service/brocade/collect.go)、[分区解析](../backend/internal/service/brocade/fabric.go)及[离线复跑说明](BROCADE_FOS_REPLAY.md)。两个型号目前均为抓取回放等级，不推断整个系列已联机兼容。

| 接口（相对 /rest/running/brocade-） | G620 v9.1.1d2 | 6510 v8.2.3e2 | 处理 |
| --- | --- | --- | --- |
| chassis/chassis | VF 开启 | VF 关闭 | product-name、serial-number、vf-enabled，校验机箱 |
| fibrechannel-switch/fibrechannel-switch | 默认 128 | -1 | name、domain-id、firmware-version、vf-id。-1 归一为空 |
| fibrechannel-logical-switch/fibrechannel-logical-switch | 100、110、128 | 400 | 只在 VF 启用时枚举，显式请求 vf-id，默认视图不重复合并 |
| fru/blade | 固定主板槽 0，64 口 | 固定主板槽 0，48 口 | 仅在表中两个型号及固件组合核对主板数量、类型、槽位与端口总数 |
| interface/fibrechannel | 1 + 2 + 61 口 | 48 口 | name、wwn、physical-state、operational-status、端口类型、Trunk 设置码、POD。speed 从 bit/s 转为 Gbit/s。index 与 default-index 分存，禁止由面板位置推算 |
| interface/fibrechannel-statistics | 61 口 | 48 口 | name 对齐，in-crc-errors 累计，9.1.1 的 in-rate 按 FC 字/秒折算 Mbps，8.2 单位待证实 |
| media/media-rdp | 45 条 | 48 条 | fc/ 前缀归一，RX/TX 原值不冒充 dBm |
| maps/switch-status-policy-report、fru/fan、fru/power-supply | 可用 | 可用 | switch-health 与部件状态分开，未知状态为 unknown |
| fabric/fabric-switch、name-server/fibrechannel-name-server | 多 FID | 非 VF | 远端成员、WWPN、节点、角色及原始特征。登录不等于物理连线 |
| zone/defined-configuration | 200 Zone | 199 Zone | cfg、zone、alias 和成员按 FID 保存，保留类型与 Principal |
| zone/effective-configuration | 174 生效 Zone | 173 生效 Zone | 区分生效配置、空配置与缺少正文 |
| logging/error-log | 首份 510 条 | 首份 1,024 条 | 时间、序号、级别、消息 ID、FID 与正文仅作历史事件。raslog 目录不作为活动告警 |

两次样本同机箱按时间回放，覆盖重复与晚到拒绝。首份 G620 audit-log 含非法控制字符，不改写原件。现有读取器只接受明确的 GET 200 及同名 schema，缺少必需响应中止整次离线快照。400/404 需要结合范围、权限和版本判断，不能自动认定不支持。

已在本地拆分五类能力，完成会话、注销、证书和主备路径模拟测试。下一步在授权环境验证凭据轮换和现场切换。[F01/F02 本地报告](evidence/f01-f02-local.md)覆盖端口读数、配置批次及计数器重置。现场继续验证 Director 刀片及通道、ISL、NPIV、授权容量、计数器重置、光功率单位、告警游标和有效列表。未经授权不接真实设备，不执行抓取目录里的脚本或 Zone 写操作。

[HTTPS 实现](../backend/internal/service/brocade/https.go)使用 TLS 1.2 以上，账号密码登录后只在同一入口复用会话。每次任务独立登录、读取、注销。仅对 /rest/login 和 /rest/logout 发送 POST，其余走受限的 GET。读取响应上限每条 16 MiB。主备共用任务截止时间。详情见[操作说明](COLLECTION_CONTROL.md)及[验收证据](evidence/c04-c05-20261217.md)。

| 能力 | 读取及发布 |
| --- | --- |
| probe | 仅核对机箱身份 |
| configuration | 机箱、逻辑交换机、Fabric、端口、Name Server、Zone 与 Alias |
| health | 机箱、运行健康、风扇与电源 |
| performance | 按 FID 对齐端口，统计、光模块原值、在线端口数量 |
| alerts | 读取错误日志并去重入库，不视为活动故障 |
