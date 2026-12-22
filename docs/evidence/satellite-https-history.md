# 卫星自动采集、时序趋势和恢复验证

## 范围

本机使用独立、临时的 PostgreSQL 17 / TimescaleDB 和 HTTPS 设备模拟器。设备响应来自[三台设备的外部导出](automatic-https.md)，没有执行外部脚本、连接正式环境、投递外部通知或导入真实账号。G620 属于 FOS 9.1，未重跑缺少导出的 6510。

[卫星联验](../../backend/internal/bootstrap/collection_https_test.go)沿用登记、上架、IPAM 主备地址、加密凭据与型号关联。通过应用接口审批待配对节点并限定管理网，预览后把设备分配给卫星。卫星实际建立出站 mTLS，取得租约和密封凭据，自主调度并登录模拟设备。仅测试进程注入设备根证书和本机拨号器。首选地址模拟网络失败，备用地址通过管理 IP 的证书校验。中心没有启动直采调度器，核对无人工发起人的任务归属、备用地址优先级、详情、配置留版及历史接口。

## 结果

- H3C R4900 G5 的探测、配置、健康、性能和 Dorado 6000、G620 各五项能力共 14 项通过。存储另采活动告警，交换机另采历史日志。服务器未添加无样本支持的独立告警接口。
- 10 秒测试周期，每台单独观察 60 秒。首次竞态运行 H3C 22 次，Dorado 29 次，G620 28 次。最长同能力启动间隔约 10.35 秒，结束检查未见积压或缺口。登录次数还包括身份不符的拒绝检查。排期错峰和审批耗时计入观察窗口，未按理论满周期数计算丢失率。
- Dorado 单独开启时序库进行 300 秒加速采集，五项能力完成 148 次任务、837 次资源读取，最长相邻启动间隔约 10.36 秒。未复现此前[中心组合测试](automatic-https.md)中的超时，卫星验证不能替代对该偶发超时的根因定位。
- 中心直采和卫星采集均核对 H3C 的 46 条历史序列、Dorado 的存储池容量和 G620 的在线端口数。
- 另一组混合写入使用 80 个合成设备，含 30000 条端口宽表数据、1000 条接收记录和 1000 条标准事件，重复上报未增加计数。写入约 2.00 秒，刷新约 0.19 秒。该测试不代表多卫星现场吞吐量。
- [时序验证](../../backend/internal/bootstrap/metric_gauge_test.go)覆盖迁移中断回滚、重新执行、同编号传感器隔离、真实零值、重复点、迟到修补跨桶断点、加权统计、压缩后补写和留存。隔离容器分别为 FOS 和新增指标执行 pg_dump 与独立数据库恢复，压缩原始表和三级聚合的行数及内容摘要匹配。
- [探测断链](../../backend/internal/bootstrap/satellite_runtime_test.go)采用合成探测驱动。中心监听中断 120.025 秒，期间重启卫星，111 个实际产生的探测逐一核对，111 个恢复，重连后约 1.22 秒核对完成。另测过期租约、越权网段、旧执行者、重复回执、进程异常退出和队列恢复。
- 设备页 62 项单测、28 项采集控制和设备监控浏览器测试、修改文件 ESLint 和前端构建通过。浏览器使用合成接口响应，检查小屏、对象切换、TiB 换算与断点。构建保留大分块提示。后端相关包通过竞态测试与 go vet。

### 三类设备离线性能补传

各设备另行开启时序存储，按 10 秒周期采集，运行 60 秒后停止中心通信监听。断开约 17 秒后重启卫星客户端，复用原状态目录，继续离线约 18 秒。检查中心已判节点离线、未提前收到离线数据。恢复监听后，按设备、卫星、任务和启动时段核对。等待条件包括离线性能任务均有关联时序点、新在线任务成功、心跳更新且队列归零。

| 设备 | 重启前离线性能批次 | 重启后离线性能批次 | 重连至全部条件满足 |
| --- | ---: | ---: | ---: |
| H3C R4900 G5 | 1 | 2 | 17.83 秒 |
| Dorado 6000 | 2 | 2 | 15.33 秒 |
| G620 | 1 | 2 | 17.48 秒 |

共核对 10 个离线性能批次。计时包含等待心跳和下一次在线采集，不能直接用作纯队列传输耗时。此项以中心收到的批次核对关联时序点，逐条比对发送量和接收量另见上面的 111 次探测测试。

## 复跑

按[设备模拟器说明](automatic-https.md)设置外部记录与专用数据库环境，安装 TimescaleDB 至 public。进入 backend。时序测试仅在隔离测试库运行，跳过不计入通过。

```sh
export INFRANEXUS_REQUIRE_TIMESCALE=1
go test -count=1 -v ./internal/bootstrap -run '^(TestSatelliteHTTPS|TestAutomaticHTTPS)$/^(h3c|dorado|g620)$'
INFRANEXUS_SATELLITE_SECONDS=60 INFRANEXUS_HTTPS_RECOVERY=1 go test -race -timeout 15m -count=1 -v ./internal/bootstrap -run '^TestSatelliteHTTPS$/^(h3c|dorado|g620)$'
go test -count=1 -v ./internal/bootstrap -run '^(TestGaugeHistory|TestMetricRollups|TestFOSMetricMigration)$'
INFRANEXUS_C14=1 go test -race -count=1 -v ./internal/bootstrap -run '^TestCollectionOutage$'
```

备份验证额外设置 `INFRANEXUS_METRIC_BACKUP_CONTAINER`，只允许测试专用的 infranexus-metrics- 前缀容器，须独占且与测试 DSN 指向同一实例。转储和恢复库在测试容器内，随容器一起销毁。性能历史需 `collection.timescale`、v68 和历史读取权限，详见[配置说明](../COLLECTION_CONTROL.md)。

## 限制

本轮数据为固定快照，多次读取用于验证持续执行、幂等及时间顺序。曲线变化和异常值使用合成序列单独验证。未验证现场证书、真实跨网时延、长时间控制器故障、多节点同时追赶、24 小时以上长稳或生产容量。保留[已有超载边界](c14-c15-local.md)。尚无可靠单位的存储 IOPS 和时延未进入曲线。
