# 采集规模、连续运行与故障恢复

2026-12-22 本地验证。Go 1.27.2，darwin/arm64，Docker 中独立 PostgreSQL 17、TimescaleDB 2.32.3。数据库容器限 4 CPU、4 GiB 内存、2500 MiB tmpfs，Go 测试进程在宿主机。部分用例时间重叠，各自使用独立 schema。生产磁盘、跨网延迟和设备响应速度不在本次测量内。

## 结果和容量边界

| 场景 | 本轮实测 | 本地判定 |
| --- | --- | --- |
| 5,000 台交换机，20 个虚拟卫星，360 秒 | 最大滞后 50.10 秒，跳过 12,032 次 | 超载 |
| 同规模，50 / 100 个虚拟卫星，360 秒 | 最大滞后 4.26 / 2.97 秒，均无跳过和合并 | 通过 |
| 50 个虚拟卫星，5,000 台，模拟 24 小时 | 派发 30,259,817 次，最大滞后 4.26 秒 | 无重叠、跳过和合并，低于 10 秒预算 |
| 工作台 5,000 台、10 万条任务 | 4 并发共 24 次，P50 574 ms，P95 629 ms，最大 630 ms | P95 低于 2 秒，核对统计和分页 |
| 20 个 mTLS 客户端，1,000 台，10 秒探测 | 断链约 36 秒，重启前后分别产生 1,794 和 1,702 条，全部成功匹配 | 重连后 6.71 秒补齐，11.29 秒内恢复全部设备覆盖、心跳和空队列 |
| 20 个 mTLS 客户端，100 台，5 秒探测，开启竞态检测 | 重启前 364 条，重启后 342 条，706 条全部匹配 | 2.13 秒补齐，11.41 秒恢复覆盖、心跳和空队列 |
| 单卫星 120 秒断链，期间重启 | 111 条探测按时间逐条匹配 | 重连后 2.23 秒补齐 |
| Dorado 6000 HTTPS 回放，10 秒周期持续 600 秒 | 5 种能力各成功 60 次，主地址失败后使用备用地址 | 无失败或过期记录，最大相邻启动间隔未超过 20 秒 |
| 同一 Dorado 回放断链 35 秒，期间重启 | 重启前后分别收到 1 和 2 个离线性能批次，均有关联时序数据 | 20.38 秒内同时满足在线新采集、队列归零与心跳更新 |

[跨日调度](../../backend/internal/service/schedule/endurance_test.go)使用真实调度器、虚拟时钟、单次任务占用 1 秒、总并发 32、同类并发 16，每小时续一次两小时租约。每个设备每种能力的派发次数允许因结束边界少一次。主机实际耗时约 27 秒。20 节点组平均每节点需求约 17.51 次/秒，超过该模型同类处理能力。应先按实际响应时间验证分配，持续积压时由管理员从中心减载或迁移。不能据此将 50 个节点固定成最低配置。

[工作台压测](../../backend/internal/bootstrap/collection_scale_test.go)首台通过登记和上架流程，其他资产、采购、基线、管理地址和绑定在独立事务中批量合成。构造每台 20 次历史探测，四分之一失败，无当前样本。交替读取 24 小时窗口的缺样设备和失败任务。计时覆盖服务层及 PostgreSQL，不含浏览器和网络。10 万条记录仅覆盖所选窗口的一部分，不能代表高峰整日任务总量。

[多卫星演练](../../backend/internal/bootstrap/collection_fleet_test.go)每个客户端有独立状态目录、密钥、证书、租约和磁盘队列，运行在同一测试进程。中心经审批接口配对，测试库预置均匀分配，仅启用合成探测。停止中心通信监听，18 秒后停止并重新启动客户端，继续离线 18 秒。恢复监听并同时重启全部客户端。按任务 ID、设备 ID、节点归属及成功状态核对实际产生的任务，要求重启前后每台均有探测，45 秒内补齐，60 秒内全部节点上报新心跳、积压和缺口为零、全部设备取得新在线结果。客户端停止时未执行的周期不计入补传分母。

## 时序持续写入

[时序测试](../../backend/internal/bootstrap/collection_load_test.go)通过生产仓储层进行 4 路写入，5,000 个合成设备 ID，每台 100 个端口，每端口四个字段。预热一批，连续写入三个相邻分钟，期间读取同一条已知序列。每轮预算 60 秒，写批次和读取 P95 各 1 秒。

| 轮次 | 50 万宽表行耗时 | 输入指标值/秒 | 批次 P95 |
| --- | ---: | ---: | ---: |
| 1 | 9.10 秒 | 219,796 | 9.34 ms |
| 2 | 9.55 秒 | 209,533 | 9.72 ms |
| 3 | 13.17 秒 | 151,871 | 27.91 ms |

636 次并发读取 P95 为 1.20 ms。再写 250 批迟到、250 批重复数据，3.66 秒完成，低于 45 秒预算。最终 152.5 万行、610 万个指标值、102.5 万条 CRC 差分。另测 80 台、3 万行、1,000 条 Syslog 和 100 次重复投递，1.85 秒完成，聚合刷新 189 ms，事件无重复，待处理为零。第三轮写入变慢，现有三轮结果不足以判断长期趋势。端口宽表四字段吞吐不能直接折算为 50 万对象各十项指标的全链路容量。

## 复跑与未覆盖项

进入 backend。仅对独立可销毁的 PostgreSQL 设置 INFRANEXUS_TEST_POSTGRES_DSN，预装 TimescaleDB 至 public。回放输入按[模拟器说明](automatic-https.md)设置 DORADO_CAPTURE_ROOT。检查各子测试实际 PASS，跳过不计通过。

```sh
export INFRANEXUS_C14=1 INFRANEXUS_REQUIRE_TIMESCALE=1
go test -count=1 -v ./internal/service/schedule -run 'TestCapacitySweep|TestCollectionVirtualDay'
go test -count=1 -timeout 10m -v ./internal/bootstrap -run '^TestCollection(OverviewScale|SustainedLoad|MixedLoad|ThousandRecovery)$'
go test -race -count=1 -timeout 10m -v ./internal/bootstrap -run '^TestCollection(FleetRecovery|Outage)$'
INFRANEXUS_SATELLITE_SECONDS=600 INFRANEXUS_HTTPS_RECOVERY=1 go test -timeout 15m -count=1 -v ./internal/bootstrap -run '^TestSatelliteHTTPS$/^dorado$'
go test -race -count=1 ./internal/service/schedule ./internal/service/satellite
go vet ./...
```

调度和卫星包竞态回归及 go vet 通过。长测脚本调整后单独开启竞态检测，用 Dorado 复跑 60 秒，30 次任务全部成功，168 次资源读取，重启前后各 2 个离线性能批次，18.06 秒恢复。已验证重新登录流程，未实际等待令牌自然过期。

实际连续 24 小时需将最后一项 HTTPS 回放的持续时间设为 86400 秒，测试超时设为 26h，预留足够持久磁盘和不中断的运行环境。[长稳专项](collection-stability.md)每分钟记录任务、读取、会话、goroutine、自然 GC 后的存活堆、文件描述符和数据库体积，终验前通过正常登录更新测试管理员令牌。对比热身后的资源趋势，核对任务间隔、断链与补传结果。尚未完成全天实时时钟测试、5,000 台同时 HTTPS 采集、生产规模的混合厂商长测及现场验收。
