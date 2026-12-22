# 被动接收与规则管理

采集管理下的 SNMP 接收和 Syslog 日志各有独立页面。两者共用版本、来源隔离、受限条件树、试算和标准事件存储。主动轮询不控制这两个监听器。默认没有发布策略，不打开端口。

## 使用步骤

1. 在隔离环境启用 [TimescaleDB](COLLECTION_DATABASE.md)，确认基础迁移 v58 和可选迁移 v59 成功。关闭时序开关时停止接收，保留原策略。再次启用前核对已发布的监听器。
2. 选择中心或已批准的卫星。每节点每协议有一份当前策略和一个地址空间，名称用英文字母开头，可含数字、下划线和短横线。设置端口和允许网段，多个 CIDR 用逗号分隔。卫星网段必须包含于准入范围。建议在专用管理网限制来源。端口被占用、权限不足、TLS 文件不可读时检查节点日志事件 `passive.listen_failed`。发布成功只表示中心已保存策略。
3. SNMP 选择凭据引用。v1/v2c 使用团体字，v3 使用 USM authPriv，认证口令与加密口令分别填写，算法为 SHA-256 和 AES-128。口令进入已有加密凭据库，不进入规则包。当前每个接收节点只使用一个 SNMP 凭据。接收器重新绑定后 v3 INFORM 发送方需重新发现引擎。只接收 Trap 和 INFORM，不执行 GET/WALK 轮询。
4. Syslog 可选 UDP、TCP 与 TLS。UDP 和明文 TCP 默认 514，TLS 默认 6514。中心使用 `collection.syslog_cert` 与 `collection.syslog_key` 指向本机 PEM 文件，卫星使用 `-syslog-cert` 与 `-syslog-key`。私钥不经网络下发。TLS 提供服务器身份认证，来源仍按网络和绑定校验。缺证书时 TLS 监听失败，不会自动回退到明文。
5. 在规则包的 sources 中填入设备 UUID 与来源地址，按需限制引擎和时间。认证通过且网段符合、来源未登记或匹配多台设备的报文进入隔离区，不产生事件。网段外、SNMP 认证错误直接丢弃。来源以网络对端为准，不使用 Syslog 主机名、v1 AgentAddress 代替对端。
6. 选择一条记录查看接收信息、变量、解析步骤和输出。用条件编辑器生成预填规则，或预填忽略，再编辑 JSON。历史试算只读取所选记录的脱敏数据，不改原记录、活动告警或通知。可载入旧版本再次试算或重新发布为新版本。关闭监听时取消启用并发布。

## 规则包示例

示例仅使用文档地址和虚构 UUID。导入前替换为已登记资产。只将经过审核、不含敏感信息的字节串标记为 public。位编号从第一个字节最高位的 0 开始。

```json
{
  "sources": [
    {"ip":"192.0.2.10","device":"00000000-0000-4000-8000-000000000001"}
  ],
  "modules": [
    {"name":"EXAMPLE-MIB","imports":["IF-MIB"],"entries":[
      {"name":"exampleFlags","oid":"1.3.6.1.4.1.9999.1","public":true,"bits":{"0":"fault","9":"high"}},
      {"name":"exampleTrap","oid":"1.3.6.1.4.1.9999.0.1"}
    ]}
  ],
  "rules": [
    {"id":"port_fault","priority":100,"exact":"1.3.6.1.4.1.9999.0.1",
     "when":{"op":"bit","oid":"1.3.6.1.4.1.9999.1","value":"9"},
     "outputs":[{"key":"port","resource":"${1.3.6.1.2.1.2.2.1.1.1}","text":"端口状态 ${1.3.6.1.4.1.9999.1}","level":"warning"}]}
  ]
}
```

- 来源可选 `engine`（小写十六进制 v3 Trap 引擎标识）、`from` 与 `until`（RFC3339 左闭右开）。设备身份歧义时使用独立接收节点或引擎标识消除冲突。
- MIB 浏览器合并内置与已发布自定义定义。支持批量转换常用 SMI 声明，包括 OBJECT IDENTIFIER、OBJECT-TYPE、NOTIFICATION-TYPE、TRAP-TYPE、枚举和 BITS。文件只在浏览器读取，最多 64 个、合计 1 MiB。复杂宏、文本约定以及其他未支持声明请先转换为规范化 JSON。服务端拒绝重复模块、重复 OID、缺依赖及循环。自定义条目支持 enum、bits、unit、public。缺少 MIB 时仍可用数字 OID 解析。
- 规则按 priority 降序、id 升序，device 可限定设备。exact 和 prefix 二选一，前缀按点分段。条件支持 all、any、not 的 children，叶节点支持 exists、eq、contains、prefix、regex 和 bit。空对象表示无附加条件。模板按 OID 或字段名取首个变量，匹配条件检查所有重复变量。每包最多 128 条规则、256 个条件节点、8 层嵌套，每条最多 8 项输出，单报最多 16 项。使用 Go 正则和固定模板，无脚本调用。
- 默认首个命中即停止，continue 可继续匹配，ignore 需配空 outputs，命中时不生成事件。level 为 info、warning 或 critical。恢复规则使用相同 key 和 resource 并设置 recovery 为 true。这里仅保存事件，告警状态与通知归 C11。
- Syslog 包的 modules 为空。使用 `local4.warning` 等分类或 `vendor` 匹配，条件字段可选 transport、facility、severity、format、timestamp、reported、time_status、hostname、app、pid、msgid、structured、message、encoding。3164 缺年份和时区时保留报告值。未知编码用替代字符并标记。TCP/TLS 支持字节计数、LF 和 CRLF，单帧上限 65535 字节。单字段显示及保存最多 1024 字节。敏感关键词匹配会遮盖整字段，无法覆盖所有厂商的自定义秘密格式。

## API 和权限

路径前缀为 `/api/v1/collection/snmp` 或 `/api/v1/collection/syslog`。菜单分别为 `collection:snmp`、`collection:syslog`。发布另需对应的 `:publish` 权限。维护凭据使用 `collection:credentials`，查看可分配节点使用 `collection:configure`。每条路由均校验对应 API 权限。

| 方法与路径 | 用途 |
| --- | --- |
| GET /catalog | 不传 version 返回每个节点当前版。node 指定节点，version 传 -1 列最近 100 个版本，正数查指定版 |
| GET /records | node、status、source、oid、search、id 筛选，按接收时间及 UUID 倒序，每页 50 条。下一页同时传末行的 before 与 before_id |
| POST /trial | 传 policy 和 sample_id，以草稿或指定历史策略试算原始脱敏样本 |
| POST /publish | 传 policy 和期望 version，初次为 0。并发修改时拒绝旧版，整包校验后创建不可覆盖的新版本 |

policy 包含 protocol、node、space、port、enabled、networks 和规则包三个数组。SNMP 另传 credential UUID，Syslog 另传 transports 数组和 tls_port。节点每三秒拉取策略，页面实时列表每五秒刷新，浏览历史页时暂停。
