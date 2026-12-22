# v75 时序运维监控本地验证

2026-12-23，PostgreSQL 17、TimescaleDB 2.32.3，独立数据库与测试模式。未访问真实设备。

- [混合容量和工作台接口](../../backend/internal/bootstrap/metric_capacity_test.go) 校验 138,240 行合成数据的四层总量、压缩前后字节、空分块、回收两块、重复采样、维护失败保留与恢复、积压清零。缺少时序迁移时主工作台仍可查询。
- [预测测试](../../backend/internal/service/metric_test.go) 校验连续 24 小时、样本过期、采样缺口和四级不完整。使用固定时钟，未完成 24 小时实时时钟观察。
- [工作台回归](../../frontend/e2e/collection-overview.spec.ts) 使用 Chrome 验证加权节省率、预测、四级存储、积压、维护异常、停用和 390 像素布局。另以三类导出记录、真实中心与回环卫星联验了新库初始采样、清理结果和浏览器展示。长期容量和生产采样开销仍待现场复核。

后端按[隔离库说明](metric-capacity.md)配置测试 DSN 及扩展开关，分别在 backend 与 frontend 执行以下验证。

```sh
go vet ./internal/bootstrap ./internal/repository ./internal/service
go test -race -count=1 ./internal/service -run '^Test(MetricWindows|MetricStorageProjection|TaskArchiveForecast)$'
go test -race -count=1 ./internal/bootstrap -run '^Test(MetricStorageOverview|CollectionOverview|FOSMetricMigration|MetricRollups|GaugeHistory|MixedMetricCapacity)$'
```

```sh
npm run build
npx eslint src/pages/collection/overview.tsx src/pages/collection/overview-runtime.tsx src/services/collection-overview.ts e2e/collection-overview.spec.ts
PW_CHROME_CHANNEL=chrome npx playwright test e2e/collection-overview.spec.ts
```
