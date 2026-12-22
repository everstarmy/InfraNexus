# Brocade FOS 离线回放

本次验证范围为 Spider 抓取目录 → Go 适配器 → 现有资产观测 HTTP 接口 → PostgreSQL → 资产详情查询。命令行工具只做前两步，数据库读写仅在隔离的集成测试中进行。没有对交换机发送请求。

## 复跑

在 backend 目录执行。输入为包含 device.json、raw、schema 的设备目录，抓取记录放在仓库外。schema 可能包含敏感样本，按原始报文保护。

```sh
export FOS_CAPTURE_ROOT="$HOME/Downloads/spider"
go run ./cmd/fos-replay \
  "$FOS_CAPTURE_ROOT/output-g620-full/g620-01" \
  "$FOS_CAPTURE_ROOT/output-6510/brocade-6510-01"
go test -race ./internal/service/brocade ./internal/repository -run '^(TestCollect|TestFOSCapture)$'
```

集成测试另需设置 INFRANEXUS_TEST_POSTGRES_DSN，指向隔离、可销毁的 PostgreSQL 测试库。测试会写入实际抓取中的 SAN 对象名及 WWPN，禁止使用共享业务库。测试还会读取 output-g620-session/g620-01 和 output-6510-session/brocade-6510-01，两次抓取必须对应同一机箱。检查两个子测试均为 PASS，缺少环境时的 SKIP 不表示通过。

```sh
go test -race ./internal/bootstrap -run '^TestBrocadeCapture$' -count=1 -v
go vet ./...
```

## 2026-12-17 实测

| 首次抓取 | G620 v9.1.1d2 | 6510 v8.2.3e2 |
| --- | ---: | ---: |
| raw 与 schema 同名文件对 | 140 | 110 |
| HTTP 200 / 400 / 404 | 126 / 11 / 3 | 51 / 51 / 8 |
| 端口 / 在线 / 有统计 | 64 / 10 / 61 | 48 / 2 / 48 |
| 已定义 Zone / 生效 Zone | 200 / 174 | 199 / 173 |
| Alias / 已定义配置 | 96 / 3 | 94 / 2 |
| Name Server 条目 | 73 | 73 |
| error-log 历史事件 | 510 | 1024 |

- G620 按 FID 100、110、128 分别读取 1、2、61 个端口，默认视图只用于识别，避免重复计数。无统计值的端口不补零。
- 6510 的 vf-id 为 -1，归一化为未设置 FID。default-index 单独保留，不冒充运行时 Index。
- 仅对采集使用的 GET 200 文件核对 Response 对象、顶层类型和数组长度，缺失必要响应则整次回放失败。文件配对数不代表适配器已覆盖所有接口。G620 首次抓取的 audit-log 正文含未转义控制字符，未解析、未改写。
- 按 UTC+8 解释无时区的 finished_at，作为批次时间。FOS 9.1.1 按随附手册将接收速率从 FC 字每秒换算为 Mbps。8.2 的速率及两版光功率保留原始量值，尚需校验单位。error-log 单独解码，不写为活动告警。
- PostgreSQL 17 隔离测试用模拟资产验证了观测写入、详情读回、重复提交拒绝、第二次更新和旧批次拒绝。测试走现有资产接口，未验证真实资产绑定或生产授权。
- 本次未覆盖在线认证、定时调度、卫星通信与补传、TimescaleDB 历史、自动版本归档、Trap、Syslog、告警通知及前端页面。REST 抓取只能证明样本解析和观测接口行为。

## C04 通过中心任务调度回放

在 backend 下沿用上述外部抓取根目录和隔离 PostgreSQL，运行以下命令。

```sh
go test -race ./internal/bootstrap -run '^TestScheduledBrocadeCapture$' -count=1 -v
```

[集成测试](../backend/internal/bootstrap/brocade_replay_test.go)从机箱响应读取身份，在临时测试库经收货登记、上架、IPAM 分配、型号映射、凭据引用和启用预览后，将[只读回放驱动](../backend/internal/service/brocade/replay.go)限定到这一台测试资产。HTTP 调用方只能申请已绑定能力，不能指定本地目录。普通 server 启动不挂载抓取目录。

两版抓取均通过 POST /api/v1/collection/tasks、中心调度、核对机箱序列号、正式观测写入、任务及设备详情回查。分能力回放使用抓取时间并合并各自负责的字段，来源标记为 offline replay。探测仅检查抓取中的身份，不测试真实网络、认证或主备地址切换。重复采样的任务以 older_observation 结束，原观测不被改写。[C04 本地验收](evidence/c04-c05-20261217.md)已分别开放配置、健康、性能、探测和历史日志回放。
