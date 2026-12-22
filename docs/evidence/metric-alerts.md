# v76 时序告警本地验证

2026-12-23，独立 PostgreSQL 17 和 TimescaleDB 2.32.3。测试通过受控样本和维护状态模拟故障，不填满磁盘，不连接真实设备或生产通知接收端。

- [策略与事件联验](../../backend/internal/bootstrap/metric_alert_test.go) 使用真实中心 API、数据库、平台评估器和站内投递仓库。验证阈值非法返回 400，中心范围内五种异常可建立独立事件。压缩故障在全局维护期间保留事件并抑制投递，解除后补发、重复提醒、升级，再用不同维护记录恢复。重复读取同一成功记录不会再次计数。推迟清理时只触发持续积压。容量测试新建下一小时样本达到预算，核对严重级别。
- [规则与维护阶段](../../backend/internal/service/metric_alert_test.go) 覆盖整库预算回退、独立预算、预测阈值、恢复缓冲、过期样本、缺失快照与四种维护结果。未覆盖真实磁盘耗尽、长周期维护失败和生产外发链路。
- [浏览器回归](../../frontend/e2e/collection-overview.spec.ts) 使用模拟 API 验证全局发布、切换分组、时序预算与积压阈值、维护与分级通知。另在真实后端、回环卫星和三种设备离线回放中核对工作台、策略读取及移动端宽度。回放环境保持默认预算和通知设置。

按[时序验证说明](metric-capacity.md)配置隔离数据库和扩展开关。在 backend 运行以下命令。

```sh
go vet ./internal/bootstrap ./internal/repository ./internal/service ./internal/domain
go test -race -count=1 ./internal/domain ./internal/service -run 'Test(Metric|Storage|Platform|Alert|TaskArchiveForecast)'
go test -race -count=1 ./internal/bootstrap -run '^Test(PlatformDelivery|PlatformAutomaticFailures|AlertPolicyLifecycle|MetricStorageOverview|CollectionOverview|MetricAlertLifecycle|MetricRollups|GaugeHistory|MixedMetricCapacity)$'
```

在 frontend 运行以下命令。

```sh
npm run build
npx eslint src/pages/collection/alert-policy.tsx src/pages/collection/overview-runtime.tsx src/services/alert-policy.ts src/services/collection-overview.ts e2e/collection-overview.spec.ts
PW_CHROME_CHANNEL=chrome npx playwright test e2e/collection-overview.spec.ts
```
