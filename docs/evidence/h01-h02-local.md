# H01 / H02 真实导出离线联验

2026-12-21。只读本地导出，时间按 UTC+8 解析设备元数据的 finished_at。外部原始文件、设备标识、请求头、凭据与现场告警文本均不随代码分发。目录中的脚本、报告和请求日志不参与执行。

## 能力与验收等级

v66 在原生适配器目录增加 huawei.oceanstor 和 h3c.redfish，验证等级均为 replay。设备类型分别限定 storage、server。中心联验在隔离测试进程注入绑定具体设备 UUID 的回放驱动，逐次核对设备类别、适配器、验证等级及序列号。配置、健康、性能快照和身份探测按原调度链路验证。回放没有发起网络探测。普通 server 和卫星进程没有启用这两个在线驱动，选择型号映射不会开始访问设备。命令行工具仅验证并输出脱敏汇总，不导入业务库。

### H01 华为 OceanStor Dorado 6000 · V600R005C50

| 批次 | 结果 |
| --- | --- |
| 16:21:09 关系 | 4 个主机组共 60 个主机成员，4 个 LUN 组共 12 个卷成员，4 个映射视图。逐组核对对象 ID、成员数和引用 |
| 16:22:12 性能 | 再次核对系统 ID 与控制器 ID、序列号、位置。12 份指标响应，164 个按类型区分的对象，1955 个原始指标值，保留编号和采样时间 |
| 16:27:20 历史告警 | 193 页，导出前后均为 48166 条，逐页校验总量、唯一序列及必要字段。按原始级别汇总，不投递、不清警 |
| 17:25:27 核心 | 1 个阵列、4 个控制器、66 块磁盘、32 个 FC 端口、1 个池、12 个 LUN、60 台主机。当前告警列表为空，计数为 0。此时历史计数为 48168，保留时间差异 |

核心清单根据 GET 文件名和系统响应核对身份，逐项比对 schema 数量。关系批次还核对系统、版本、对象清单、名称与组引用，单列组成员时间。采样有时间差，不能据此证明路径畅通。共享管理入口以系统为界，控制器按部件入账。独立双入口、跨资产分配、控制器切换仍需双地址现场验证。当前样本只覆盖活动列表为空，非空列表使用合成测试，暂以待核对的 warning 表示，不推断厂商严重级别。历史分析只在离线工具中汇总。

容量按设备报告的扇区数与扇区大小计算，磁盘与 LUN 使用自身字段，池使用阵列扇区大小。保留精确整数字节字符串，空值、非法值和溢出拒绝发布。池空闲容量接入现有监控快照。性能编号的单位待确认，未将原始值写入 FOS 时序表。后续 S02 应区分 FC 和 iSCSI 启动器，并核对完整端口组及映射语义。

### H02 H3C UniServer R4900 G5

17:45:03，核对唯一系统、机箱链接及两个序列号。按本批实际的 Storages、Chassis/1/Drives 和 NetworkAdapters 读取。限定同一集合的直接成员，拒绝分页未完、数量不符、重复、错路径及系列不匹配。

- 2 颗 CPU、8 条内存，按 MiB 汇总与 512 GiB 系统摘要一致。4 块物理盘、1 个 RAID 控制器、2 个 RAID1 逻辑盘，每卷有 2 块成员盘。
- 2 个电源、12 个风扇。57 个温度条目中 33 个有有效读数，24 个停用条目不补零。温度、风扇转速和功耗共 46 条读数。
- 3 张以太网适配器、8 个以太网端口。未检出可验证的 FC HBA WWPN，界面显示未知。不能从以太网地址推断 WWPN，不能据此判定缺失 HBA。

## 本地复跑

使用一次性 PostgreSQL 库。回放会把设备标识和配置写入隔离库，禁止使用共享业务库。DORADO_CAPTURE_ROOT 指向包含 core、relationships 等的导出根。R4900_CAPTURE_ROOT 指向服务器导出下包含 device.json、raw、schema 的单设备目录。缺少样本导致的跳过不算通过。

```sh
cd backend
go run ./cmd/equipment-replay huawei.oceanstor "$DORADO_CAPTURE_ROOT"
go run ./cmd/equipment-replay h3c.redfish "$R4900_CAPTURE_ROOT"
go test -race ./internal/service/expansion -run 'TestEquipmentExports|TestAlarmCoverage|TestCapacityUnits|TestRejectTruncatedInventory' -count=1 -v
go test -race ./internal/bootstrap -run '^(TestExpansionMigration|TestExpansionPoll|TestHardwareHistory|TestObservedConfigurationHistory|TestCollectionControlAPI)$' -v -count=1
go vet ./...
cd ../frontend
npm run test -- src/pages/equipment
PW_CHROME_CHANNEL=chrome npm run test:e2e -- e2e/equipment-monitoring.spec.ts
npm run build
```

- 后端使用 INFRANEXUS_TEST_POSTGRES_DSN。迁移验证从 v65 升级、重名失败回滚及重复运行。两类设备通过上架、绑定、中心调度、设备详情读取及硬件历史联验。分别模拟断网、残缺清单、换盘、重复与迟到，期望只有初始与换盘两版，保留采购和验收，换件待核查。配置独立留版，运行计数不进入版本摘要。
- 前端在本机 4173 端口以 Playwright 调用 Chrome。Browser 插件不可用。模拟接口覆盖服务器和存储详情页，桌面 1280×720、手机 390×844，检查标题、非空渲染、控制台错误、框架错误浮层、卡片宽度、逻辑盘与 FC 端口筛选。浏览器截图使用演示数值。工作台单测 62 项、浏览器 10 项、改动范围 ESLint 与生产构建通过，Vite 有分块超过 500 kB 提示。
- Go race 检查覆盖 domain、service/...、repository、handler 和 cmd/...，go vet ./... 通过。最终并行运行其他包和集成回归时 TestCollectionControlAPI 在初始化测试设备时出现一次 i/o timeout，单独原参数复跑通过（18.25 秒），未调整超时。其余迁移、两类设备回放、硬件及配置历史在该组中通过。临时数据库容器已停止并自动移除。
