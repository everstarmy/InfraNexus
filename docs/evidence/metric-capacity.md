# v74 混合指标容量验证

2026-12-22，隔离 PostgreSQL 17、TimescaleDB 2.32.3。仅使用本地合成数据。未修改联合预览环境，未接入生产设备。

## 数据与结果

[混合指标测试](../../backend/internal/bootstrap/metric_capacity_test.go) 为三台模拟设备分别生成 64 路交换机端口、24 路风扇转速和 8 路存储池可用容量。每分钟一次，覆盖一个 UTC 日，合计 138,240 行原始记录。交换机每行包含接收速率和 CRC 计数。测试直接写入真实超表，时间通过固定时间戳推进，未模拟网络或等待整天。

| 对象 | 压缩前字节 | 压缩后字节 | 节省 |
| --- | ---: | ---: | ---: |
| 两张原始超表 | 37,404,672 | 5,849,088 | 84.4% |
| 六张连续聚合物化表 | 9,166,848 | 1,826,816 | 80.1% |

使用 public.hypertable_size 统计含索引的关系占用。两行来自不同维护阶段，不能相加推算同一时刻数据库总量。随机 UUID、索引布局及数值分布会影响结果。未计入 WAL、临时空间、备份和其他业务表。生产规划仍需依据实际对象基数、采样周期、补传、跨月分块和写入峰值测量。

- 288 个五分钟桶未完成刷新时，原始回收受到阻止。自下而上刷新后待办清零。
- 在已有历史的 v68 库上临时重命名最后一个视图使升级失败。验证已执行的变更与 v74 记录共同回滚，恢复视图后升级及重复启动成功。
- 原始数据仍可补传时，汇总保持可写。推进水位清除原始记录，经过两轮维护后六个物化表均存在压缩分块。每级端口和仪表样本计数分别为 92,160 与 46,080。
- 既有回归另覆盖压缩后迟到写入、断线、计数器重置、加权汇总、逐层过期和两类数据的备份还原。备份回归比较压缩原始点及三级汇总的行数和内容，未单独还原全量混合负载。

## 复测

进入 backend，按项目测试约定将 INFRANEXUS_TEST_POSTGRES_DSN 指向可丢弃的独立数据库，public 中预装 TimescaleDB。设置 INFRANEXUS_REQUIRE_TIMESCALE=1，备份验证另设 INFRANEXUS_METRIC_BACKUP_CONTAINER 为该数据库所在的 infranexus-metrics- 前缀容器名。

```sh
go test -race -count=1 -v ./internal/bootstrap -run '^Test(FOSMetricMigration|MetricRollups|GaugeHistory|MixedMetricCapacity)$'
go test -race -count=1 ./internal/service -run '^TestMetricWindows$'
go vet ./internal/bootstrap ./internal/repository ./internal/service
```
