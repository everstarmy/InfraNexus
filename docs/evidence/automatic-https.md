# 设备登记至自动采集的本机联验

本轮优先完成监控采集，S01 暂缓。使用外置导出、回环 HTTPS 服务和独立的 PostgreSQL 17 / TimescaleDB。未连接真实设备，未向仓库复制抓取记录。操作说明见[设备工作台](../COLLECTION_CONTROL.md)。

## 验证路径

[集成测试](../../backend/internal/bootstrap/collection_https_test.go)通过应用接口完成收货登记、上架工单、审批执行与验收，分配主备管理地址，创建测试密码凭据，关联型号，预览并保存中心采集配置。主动验证错误序列号会遭拒绝。随后仅启动调度器，保留全局默认周期和错峰，等候数据库出现无人工发起人的成功任务。首选地址模拟网络失败，备用地址仅在测试进程内路由到临时监听器，证书仍须匹配备用 IP。核对会话注销、任务能力、地址优先级、设备详情、采样时间、逻辑配置和历史记录。

| 设备 | 自动任务 | 数据范围 |
| --- | --- | --- |
| H3C R4900 G5 | 探测、配置、健康、性能 | 系统和机箱身份，CPU、内存、盘、RAID、网卡、风扇、电源、温度与功率。未确认的 FC HBA 标识保持未知 |
| OceanStor Dorado 6000 V600R005C50 | 探测、配置、健康、性能、活动告警 | 控制器、盘、FC 前端口、池、卷、主机、组和映射。性能仅发布有单位依据的池可用容量。活动告警为经总数校验的空列表 |
| Brocade G620 | 探测、配置、健康、性能、日志 | 按既有 FOS 契约读取。日志单独归档 |

三台合计 14 类设备任务组合。首选直连与主备切换分别在本机验证。正式服务不能通过请求指定回放目录、改写连接目的地或绕过 TLS。设备模拟器复现导出的 GET 数据，登录与注销使用独立模拟会话，采样时刻取本次模拟请求时间。真实采集记录的批次差异与历史指标限制另见[H01/H02](h01-h02-local.md)。

浏览器测试采用独立的合成 API 响应。覆盖批量预览保存、凭据、主备排序、工单入口、最近自动任务、备用地址和采样展示，另测小屏设备详情。浏览器与后端分别验证，未在浏览器里操作生产数据。新建索引迁移 v67 覆盖从 v66 升级、重名失败后重试和重复启动。旧绑定及手动任务不参与最近自动任务查询。

## 复跑

进入 backend。提供独立可销毁的测试数据库环境变量 `INFRANEXUS_TEST_POSTGRES_DSN`，设置 `R4900_CAPTURE_ROOT` 指向包含 raw 的单机目录，`DORADO_CAPTURE_ROOT` 指向包含 core 和 relationships 的导出根目录，`FOS_CAPTURE_ROOT` 指向包含 output-g620-full 的父目录。缺输入导致跳过时不能计入通过。

```sh
go test -race ./internal/bootstrap -count=1 -v \
  -run '^(TestAutomaticHTTPS|TestAutomaticAttemptMigration)$/^(h3c|dorado|g620)$'
go test -race ./internal/devicemock ./internal/service/... ./internal/repository
go vet ./...
```

进入 frontend。

```sh
npm run test -- src/pages/equipment src/pages/assets
npm run build
PW_CHROME_CHANNEL=chrome npm run test:e2e -- e2e/equipment-monitoring.spec.ts e2e/collection-control.spec.ts
```

## 独立模拟器

集成测试会自行启动模拟器。单独调试协议时，从 backend 运行下面的命令。通过环境单独注入一次性 `INFRANEXUS_MOCK_USER` 和 `INFRANEXUS_MOCK_PASSWORD`，仅在受控本机使用。证书需匹配本地客户端使用的地址。不要使用生产凭据、转发监听端口或分享返回内容。

```sh
go run ./cmd/device-mock -adapter h3c.redfish -dir "$R4900_CAPTURE_ROOT" \
  -port 9444 -cert "$MOCK_TLS_CERT" -key "$MOCK_TLS_KEY"
```

只绑定 127.0.0.1。其他适配器可指定 `huawei.oceanstor` 和阵列导出根目录，或 `brocade.fos` 和交换机单机目录。该命令用于本机协议调试。正式服务仍拒绝将回环地址登记为管理目标。

## 保留项

本次提供的可用目录未找到 6510 导出，FOS 8.2 仅保留[此前回放证据](f01-f02-local.md)。现场账户权限、证书、设备固件差异、实际双控制器切换、两种新设备经卫星的现场执行仍需核验。未假设 H3C 有活动告警接口，未推算存储 IOPS、时延或非空告警等级。缺少独立计数的资源仍需现场确认分页和缺失语义，已识别的未完整集合或达到读取上限时拒绝发布。未把历史事件回放为当前故障。

## 本轮结果

- 三台设备的主备联验最终组合竞态测试全部通过。一次早期组合竞态测试中，Dorado 在 65 秒等待窗口内未满足所有断言，截断的输出不足以定位具体条件。保持相同超时和判定条件，Dorado 单独复跑通过，三台组合复跑也通过。现场长稳验证时继续观察。
- 采集控制、卫星运行时、探测履历、迁移回归通过。相关 Go 包竞态测试和全后端 go vet 通过。独立 device-mock 进程用 H3C 导出验证 TLS 登录、读取系统集合、注销与正常退出。
- 资产和设备页面 87 项单测、采集控制及监控页面 28 项浏览器测试通过。监控卡片调整后重跑对应 10 项，含小屏读数范围和性能失败时保留旧值。修改文件 ESLint 与前端构建通过，构建仍提示部分分块超过 500 kB。
