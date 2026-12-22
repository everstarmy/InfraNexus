# 监控采集上线前验收清单

2026-12-23 本地复验，范围截至 v76。**暂不放行生产。** 三类设备的现有样本已跑通中心和卫星两条链路。FOS 8.2 当前版本复验、连续 24 小时、现场容量和实际通知投递仍待完成。所有测试只使用隔离 PostgreSQL 17 / TimescaleDB、回环 mTLS、离线设备响应或合成负载。

## 本轮检查

|检查项|操作及判定|结果|
|---|---|---|
|登记与配置|收货登记、上架、配置管理地址、关联凭据、指定中心或卫星并启用采集。主地址不可达时核验备用地址身份，错误身份拒绝写入|[自动采集](../backend/internal/bootstrap/collection_https_test.go)中 G620 9.1、Dorado 6000、R4900 G5 两条路径共 6 个子用例通过|
|自动调度与展示|等待周期调度，核对执行者、任务状态、设备详情和性能历史。区分最近任务与最后一次成功观测|[历史联验](evidence/satellite-https-history.md)的现有三类样本通过。检查趋势序列分别为 G620 1、Dorado 1、R4900 46|
|配置与硬件历史|查询采购、收货及后续异动。重复业务配置去重，自动留版。硬件观测和工单独立核查|TestHardwareHistory、TestObservedConfigurationHistory、TestReceivingConfigurationHistorySurvivesFutureMovement 通过|
|节点信任与权限|审批、证书与租约、离线、撤权、进程升级，核对单一执行责任和旧任务权限|TestSatelliteTrust、TestSatelliteOffline、TestPollPeriodicRevocation、TestSatelliteProcessUpgrade 通过|
|事件与告警|核对被动接收、触发、抑制、升级、恢复及通知。G620 9.1 回放补充合成故障和恢复|TestPassiveIngest、TestAlertPolicyLifecycle、TestMetricAlertLifecycle、TestPlatformDelivery、TestSatelliteBrocade/9.1 通过|
|运维与留存|查看覆盖率、任务、积压、层级用量与预测。检查降采样、归档、清理、告警证据和迁移回滚|TestCollectionOverview、TestMetricStorageOverview、TestMetricRollups、TestTaskArchiveLifecycle、轮询与 FOS 迁移回滚通过|
|浏览器|收货、台账、采集配置、设备监控、运维工作台、断线重连与账号隔离|Chrome 模拟接口 53/53 通过。另用回环服务登录三设备环境，检查时序面板、策略和 390px 页面|
|异常恢复|中心重启、卫星重复失联、磁盘压力、告警风暴、重复投递|隔离演练通过，详见下表及[判定口径](evidence/collection-stability.md)|

主批次 Go race 集成测试 29 个顶层用例中 27 个通过。TestAutomaticHTTPS 与 TestSatelliteHTTPS 均因 6510 子用例缺少输入而失败，整批退出失败。另跑 8 个专项顶层用例全部通过。go vet ./...、调度和卫星等包的 race 回归通过，Redfish 自检补齐输入后单独复跑通过。前端构建通过，仍有大于 500 kB 的分块提示。

### 本轮修复

[站内通知](../frontend/src/stores/notifications.tsx)按服务端 notification 事件订阅。首连、重连均拉取最近 50 条消息，2 秒未连通时先读取列表。按 ID 合并，保留已读与已处理状态，补收不重复弹窗，过期请求或旧账号结果丢弃。超出 50 条的离线历史不保证全部进入铃铛。更新[浏览器回归](../frontend/e2e/notifications-reconnect.spec.ts)并修正收货测试响应与当前接口契约的差异。

### 规模和故障复测

|场景|实测及边界|
|---|---|
|5,000 台虚拟设备|50 个虚拟节点跨日调度 30,259,817 次，最大滞后 4.259 秒，未跳过周期。相同规模的 20 节点压力档最大滞后 50.10 秒，跳过 12,032 次。持续超载应由中心减少节点分配量并复测，不能据此推算生产单机上限|
|查询与混合写入|5,000 台、10 万任务，4 并发共 24 次查询，P50 621.7 ms、P95 683.6 ms、最大 693.8 ms。混合写入 3 万行和 1,000 条 Syslog 加 100 次重复提交耗时 2.04 秒，刷新 230.8 ms|
|混合时序压缩|138,240 条合成样本。原始层 38,330,368 → 5,849,088 字节，聚合层 9,166,848 → 1,826,816 字节。现场预测另计 WAL、索引、备份和保留窗口|
|20 个卫星、100 台设备|3 轮中心中断各约 36 秒，690、696、691 条结果合计 2,077 条核对一致，队列归零。清空最长 3.68 秒，整体恢复最长 12.82 秒|
|风暴与磁盘压力|4,160 次仓储提交，2,080 条证据、40 个实例、80 次状态通知，验证每人每分钟 20 条上限，总计 5.52 秒。卫星磁盘压力循环 3 次。现场 UDP 收包率另测|

## 仍需完成的放行条件

- [ ] **交换机样本**　按[回放目录](BROCADE_FOS_REPLAY.md)补齐 6510 全量、6510 会话与 G620 第二批会话，复跑中心和卫星全矩阵，逐项确认无失败、无跳过。既往版本结果仅供参考。
- [ ] **连续长测**　上一轮中断于 10,443 秒。新一轮于 2026-12-23 00:23:15（UTC+8）启动。按[长稳专项](evidence/collection-stability.md)核对单次连续采样、资源增长、周期、重启补传和历史序列。90 秒预演通过，不能累计到长测。
- [ ] **现场联调**　获授权后在试点网段以只读凭据验证三类设备、双管理地址、证书续期及吊销。核验卫星离线不触发批量设备故障，业务配置变更无告警。用指定测试接收人核对真实投递、维护时段、重复提醒、升级和恢复回执。
- [ ] **容量与回退**　用现场整日任务量和响应分布复测调度、查询及压缩清理。复核时序预算、磁盘余量和耗尽预测。备份数据库和配置，在隔离环境恢复并对账采购版本、告警证据和待补传任务。出现身份误绑、数据缺失或持续积压时暂停扩容，保留队列和证据，按已演练的恢复点回退。

每项记录构建版本、环境、时间窗口、用例结果及脱敏证据。任何未通过项保留开放状态。现场测试另行授权。

## 复跑入口

按[自动采集说明](evidence/automatic-https.md)设置离线目录与可销毁数据库，按[规模说明](evidence/collection-endurance.md)准备 TimescaleDB。以下命令从仓库根目录分别执行。控制台原始日志留在本地。

```sh
(cd backend && INFRANEXUS_REQUIRE_TIMESCALE=1 go test -race -count=1 -timeout 15m -v ./internal/bootstrap -run '^Test(AutomaticHTTPS|SatelliteHTTPS|ScheduledBrocadeCapture|SatelliteBrocade)$')
(cd backend && INFRANEXUS_C14=1 go test -race -count=1 -timeout 12m -v ./internal/bootstrap -run '^TestCollection(RestartCycles|IncidentStorm)$')
(cd frontend && PW_CHROME_CHANNEL=chrome node_modules/.bin/playwright test e2e/{collection-control,collection-overview,equipment-monitoring,device-ledger,notifications-reconnect,receiving-workspace}.spec.ts)
node --test scripts/check-collection-soak.test.mjs
```
