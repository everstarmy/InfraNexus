# C12 本地验收与 C13 节点诊断

使用本机临时 PostgreSQL 17 / TimescaleDB、回环 TLS 和 UDP 接收端、合成数据及模拟 HTTP 浏览器测试。没有调用真实通信平台、运维生产节点、连接正式设备或部署。

| 范围 | 验证 |
| --- | --- |
| TestForwardProtocols | SMTP TLS 会话及邮件正文、Syslog TLS 分帧、UDP Trap 解码。HTTPS 模拟 Webhook、短信和三种机器人，覆盖 429、503、禁止重定向及幂等编号 |
| TestForwardLifecycle | 隔离数据库验证认领不重复、重试等待、发送中断转未知、人工核查、停用取消、权限复核、过期、站内自测与持久通知 |
| TestIncidentHealth、TestPassiveIngest | 健康采集触发及恢复经路由、严重度过滤和限流。站内抑制、并发去重、回执和 SSE 回归 |
| TestSatelliteTrust | v62、v63 失败回滚和重复迁移。心跳去重、增长、回落、清空、心跳中断后重建积压基线及时间差 |
| TestSatelliteRuntime、TestSatelliteOffline | 节点运行和断链回归。无自动迁移 |
| TestOpenAPICoversRoutes | 路由、权限元数据与 OpenAPI 覆盖 |
| 前端 | Chrome collection-control.spec.ts 16 项通过，含通知操作和卫星诊断。Vitest 3 项、改动文件 ESLint 和生产构建通过。Vite 仍提示部分分包大于 500 kB |

外部通道当前验证协议适配及任务状态，真实机器人安全策略、SMTP 中继、短信服务商和对端 Trap MIB 均需现场复验。C13 已进入监控诊断，未执行升级或远程控制。
