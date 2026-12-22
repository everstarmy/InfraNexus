# F01 / F02 交换机采集与面板联验

2026-12-20。本地只读回放、隔离 PostgreSQL / TimescaleDB、HTTPS 回环与 Chrome 模拟页面。未连接现场设备。完整范围见[能力矩阵](../BROCADE_FOS_ADAPTER.md)。

| 验证项 | 6510 · v8.2.3e2 | G620 · v9.1.1d2 |
| --- | --- | --- |
| 机箱及固定主板 | 同机箱两次抓取，槽位 0、48 口 | 同机箱两次抓取，槽位 0、64 口 |
| VF 范围 | 无 FID | 100、110、128 分别 1、2、61 口 |
| 端口证据 | 48 个 WWPN，仅 Default Index | 64 个 WWPN，Index 与 Default Index 独立 |
| POD 报告为 true | 48 / 48 | 48 / 64 |
| 统计 / 光模块响应行 | 48 / 48 | 61 / 45 |
| Name Server / 定义 Zone / 生效 Zone | 73 / 199 / 173 | 73 / 200 / 174 |

端口按物理名称对齐，配置在逻辑交换机范围内核对。POD 为端口报告状态，不能推算剩余可购买许可数。G620 的统计及光模块数据只使用已抓取范围，缺值保持未知。光功率原值单位、8.2 接收速率单位、Director 及未覆盖固件保留现场核验。配置周期和性能周期独立，面板灯反映最近一次配置状态。

## 验收链路

- [双版回放测试](../../backend/internal/bootstrap/brocade_replay_test.go)对照原始 GET 与设备详情 HTTP 结果，核对端口范围、WWPN、两个 Index、速率换算、POD、CRC、收发光功率。中心调度核对任务 ID、各能力时间。两版卫星回放及型号面板映射通过。
- TestMetricRollups 验证 CRC 降低时标重置、增量为空，缺口不跨越，迟到点重算。TestHTTPSPaths 验证断开的主入口、备用入口、立即及延迟回切、身份不符拒绝。TestPanelProbeHistory 验证失败、恢复、迟到失败、绑定换代。TestPanelMigration 验证 v64 升 v65，冲突回滚和重复迁移。
- [工作台测试](../../frontend/e2e/equipment-monitoring.spec.ts)使用模拟接口，验证 Default Index 定位、端口切换、零与未知、离线暂停闪烁、入口优先级变化、台账冲突。浏览器与真实回放分别验收，未把原始设备资料导出到前端。Browser 插件不可用，Playwright 使用本机 Chrome，默认 headless shell 版本未安装。测试地址为本机 4173 端口的 /assets/fc-switches/panel，桌面 1280×720、1440×1050，手机 390×844。页面标题、内容、交互、控制台、遮罩及截图检查通过。
- 后端 domain、service/...、repository、handler、cmd/... 的 race 回归与 go vet 通过。前端工作台 62 个单测、8 个浏览器场景、改动文件 ESLint 与生产构建通过。Vite 提示部分分块超过 500 kB。

## 3A 复测材料

[合成样本与断言](../../backend/internal/service/brocade/panel_test.go)覆盖两台 Fabric 成员、端口、登录 WWPN、Alias、定义与生效配置。用于解析器复测，虚构标识不关联现场。另据 G620 的 fibrechannel-trunk/trunk 响应保留以下结构，组名、邻居和两侧端口按组重新编号，未保留原始值。此处只记录单侧报告，S01 需另核范围和对端证据，不能直接写入物理线路。

| 组 | 本端 | 邻居 | 对端 | Master |
| --- | --- | --- | --- | --- |
| A | P1 | B | B1 | 是 |
| A | P2 | B | B2 | 否 |
| B | P3 | C | C1 | 是 |

## 复跑

按[回放说明](../BROCADE_FOS_REPLAY.md)设置外部抓取目录与一次性测试数据库，启用 TimescaleDB。缺样本跳过不属于验收通过。

```sh
cd backend
INFRANEXUS_REQUIRE_TIMESCALE=1 go test -race ./internal/bootstrap -count=1 -v -run '^(TestPanelMigration|TestPanelProbeHistory|TestBrocadeCapture|TestScheduledBrocadeCapture|TestSatelliteBrocade|TestMetricRollups|TestReceivingBrocadePanelMapping)$'
go test -race ./internal/service/brocade -count=1
go vet ./...
cd ../frontend
npm run test -- src/pages/equipment
PW_CHROME_CHANNEL=chrome npm run test:e2e -- e2e/equipment-monitoring.spec.ts
npm run build
```
