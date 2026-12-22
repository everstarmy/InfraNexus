# C09 SNMP 与 C10 Syslog 本地验收

## 结论与范围

中心在本机回环地址使用临时高端口，真实 PostgreSQL 与 TimescaleDB 容器使用临时数据目录。全部网络样本为合成数据，未连接正式设备、未使用生产凭据、未部署。安装依赖增加 gosnmp v1.45.0。使用方法见[被动接收](../COLLECTION_PASSIVE.md)。

| 范围 | 验证内容 |
| --- | --- |
| SNMP 解码 | v1 企业通知，v2c、v3 Trap 与 INFORM，USM SHA-256/AES-128、引擎发现、错误密钥拒绝、原顺序及重复变量、脱敏、回执请求号及类型 |
| 可靠接收 | 回环 UDP 重发收到两次确认，数据库只有一条匹配事件，重复计数可查询。模拟保存失败，确认发送方读超时。卫星磁盘不足拒绝确认，分段重启后成功读取并补传 |
| 来源和规则 | 未知来源只入隔离，重叠与有效期边界、OID 精确与前缀、位 0 和 9、布尔组合、同优先级顺序、继续、多输出及恢复标记。试算前后事件数不变，发布后旧记录保留原解析，新报文使用新版 |
| MIB | 批量转换 SMI 子集、跨文件父 OID、两种通知、位声明。缺依赖、循环、冲突、未支持声明拒绝。服务器再次校验规范化包 |
| Syslog | 回环 UDP、TCP 和带本地测试证书的 TLS。拆包、粘包、多字节长度、LF/CRLF、截断及超长帧。3164、5424、时区未知、厂商文本、结构化字段。TCP 到实际数据库，按条件生成事件，搜索验证敏感哨兵未存明文 |
| 卫星 | 既有 mTLS 注册、断网与恢复回归。另用已批准的测试节点身份调用被动租约及上报服务，验证错代次、越网段、过期和重复。分段队列和中心受理分开验证 |
| 存储和权限 | 基础 v58、可选 v59 注入 DDL 冲突、回滚并重试，重复迁移。授予独立查看和发布权限，路由与 OpenAPI 覆盖检查。原凭据和 C07 时序迁移、汇总正常 |
| 页面 | 模拟 HTTP 的 Chrome 采集工作台 14 项通过，SNMP 和 Syslog 均验证详情、预填规则、历史试算且未发布。前端 4 个测试文件共 29 项通过 |

## 执行记录

- 后端指定独立测试 DSN 和 `INFRANEXUS_REQUIRE_TIMESCALE=1`，以 `go test -race ./internal/bootstrap -count=1 -run ...` 执行 TestCollectionCredentials、TestFOSMetricMigration、TestMetricRollups、TestOpenAPICoversRoutes、TestPassiveIngest、TestSatelliteRuntime、TestSatelliteOffline 和 TestSatelliteTrust，8 项通过。另行运行 TestCollectionControlAPI 通过。
- `go test -race ./internal/service/passive ./internal/service/satellite ./internal/config ./cmd/...`、`go vet ./...`、`go mod tidy -diff` 通过。
- 前端使用 Vitest 运行 mib、history-diff、workspace、devices 测试，Playwright 运行 e2e/collection-control.spec.ts。相关文件 ESLint 与生产构建通过，仍有超过 500 kB 的分包提示。
- 检查文档链接、示例 JSON、OpenAPI JSON 和 git diff 空白。

## 现场待验证

未验证物理设备、现场 MIB 全量兼容性、真实跨网段卫星从报文到中心的整链、长期留存回收与高并发压力。SNMP 每节点当前仅一份凭据，SMI 转换覆盖明确子集。Syslog 以文本规范化为主，未知编码不会猜测转码。脱敏前须以现场厂商样本复核字段策略。两类接收记录共用一个时序超表，按协议分开查询。C11 才更新活动告警与通知。
