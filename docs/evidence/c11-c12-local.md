# C11 本地验收与 C12 首批进度

使用本机隔离 PostgreSQL 17 / TimescaleDB、回环网络、合成事件及用户提供的离线抓取记录。未连接正式设备、未部署。使用方法见[采集告警](../COLLECTION_INCIDENTS.md)。

| 测试 | 已验证 |
| --- | --- |
| TestScheduledBrocadeCapture、TestSatelliteBrocade | 8.2.3e2、9.1.1d2 两版离线采集分别经中心、卫星回放。故障和通知场景另用合成数据 |
| TestPassiveIngest | 回环 SNMP、Syslog 共用一个端口故障实例，3 次触发；确认不恢复、重叠抑制、晚到、恢复、复发、抖动、瞬时超时。时间线和处置走 HTTP |
| TestIncidentHealth、TestPollRuntime | 调度、部分健康不清警、完整活动列表对账、连续健康复核 |
| TestServerWorkOrdersUpdateCurrentLedger | 实际测试工单生成维修记录，模拟告警拒绝无效维修引用，关联同设备维修后仍保持活动。上游关闭解除下游抑制，保留下游故障 |
| TestSatelliteTrust、TestOpenAPICoversRoutes | v60、v61 注入 DDL 冲突、失败回滚、重新迁移与重复启动，认证回归、路由覆盖 |
| TestIncidentIdentityUsesUnambiguousRawValue、TestIncidentWatermarkAndDebounce | 歧义共享来源不建警，译名不影响身份，冲突变量不归并，恢复先到、连续计数、严重升级与复发 |
| 站内投递 | TestPassiveIngest 验证抑制后重评、持久站内信与订阅事件、每分钟 20 条限流后的延迟复核、并发派发去重、失效事件丢弃、过期及无有效授权收件人拒投。使用本地订阅测试，未模拟外部服务回执 |
| 前端 | Chrome Playwright 的 collection-control.spec.ts 共 15 项通过，模拟 HTTP 验证告警详情、确认、活动状态。通知头部和采集目录 Vitest 共 3 项通过。变更文件 ESLint、生产构建通过，Vite 仍提示部分分包超过 500 kB |

后端以独立 INFRANEXUS_TEST_POSTGRES_DSN、INFRANEXUS_REQUIRE_TIMESCALE=1 和本地 FOS_CAPTURE_ROOT 运行上述 bootstrap 定向用例，启用 race 且禁用测试缓存。另执行 `go test -race ./internal/domain ./internal/service/... ./internal/repository ./internal/handler` 和 `go vet ./...`。没有执行全量现场验收。跨厂商共享管理入口、真实固件恢复语义、拓扑推断及外部通道仍须后续验证。
