# C13 本地验收与 C14 第一轮离线联验

本轮仅使用临时 PostgreSQL 17 / TimescaleDB、回环 mTLS、临时密钥与本地编译程序。未连接实际交换机、生产卫星或外部通知服务。未发布版本或部署。操作步骤见[卫星运维](../COLLECTION_OPERATIONS.md)。

| 测试 | 实测覆盖 |
| --- | --- |
| TestSatelliteTrust | v64 注入索引冲突后回滚、重试与重复启动。错误文件摘要拒绝、跨节点下载拒绝、按块读取、重复领取无动作、失败灰度禁止放行、回执幂等和取消 |
| TestSatelliteRuntime、TestSatelliteOffline | 真实出站认证与任务回传，中心下发诊断并读取回执。断链和租约回归 |
| TestSatelliteProcessUpgrade | 本地构建卫星进程，临时签名，实际切换工作进程、认证及心跳，版本 2 → 3 → 2。再使用签名正确但无法执行的测试文件触发自动回滚。版本 2 和 3 使用同一次编译产物，未声称验证不同构建的状态兼容 |
| TestReleaseIsolation | 拒绝签名字段、文件内容、平台及落盘后的篡改。独立放入一条待传告警，经历版本暂存和拒绝后重新打开队列并确认投递。此项与真实进程切换分别验证 |
| TestDiscoveryAndAnonymousBoundary、TestOpenAPICoversRoutes | 匿名运维 RPC 拒绝，HTTP 路由与 OpenAPI 覆盖 |
| 前端 | Chrome 采集工作台 17 项通过，包括分组、首台、版本选择、二次确认及身份代次。前端生产构建通过，Vite 仍提示较大分包 |

后端以隔离库 DSN、INFRANEXUS_REQUIRE_TIMESCALE=1、FOS_CAPTURE_ROOT 和本地构建的 INFRANEXUS_TEST_SATELLITE_BINARY 执行定向 bootstrap 测试，启用 race 和 -count=1。另运行 domain、config、service 子包、handler、repository、cmd 子包的 race 测试和 go vet ./...。

## C14 首轮结果

| FOS 抓取版本 | 中心调度 | 卫星调度 | 附加故障场景 |
| --- | --- | --- | --- |
| 8.2.3e2 | 通过，48 端口 | 通过，含时序入库 | 触发、部分结果、恢复、站内投递通过 |
| 9.1.1d2 | 通过，64 端口 | 通过，含时序入库 | 触发、部分结果、恢复、站内投递通过 |

TestScheduledBrocadeCapture 和 TestSatelliteBrocade 先执行原始离线配置、健康、性能、告警日志及探测，再通过[测试驱动](../../backend/internal/bootstrap/collection_acceptance_test.go)向健康样本附加合成活动列表。验证同一实例打开、部分空列表不恢复、完整空列表恢复，数据库存在触发和恢复两类站内信。合成列表不代表 FOS 实际返回完整活动列表。未提交外部抓取内容、私密参数或真实标识。

C14 仍需完成负载基线、长时间断链与恢复报告、真实固件和设备数据对照、现场协议与外部通知通道验证。现场接入须另获授权。
