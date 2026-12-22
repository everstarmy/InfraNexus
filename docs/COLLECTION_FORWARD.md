# C12 通知通道

在采集管理的「通知通道」中查看状态、启停、发送测试及核查回执。站内信与 SSE 共用一个通道，默认启用，按[站内收件资格](COLLECTION_INCIDENTS.md)投递，测试只发给操作人。外部通道默认停用，启用和测试都需要管理权限。测试会实际发送至指定目标。停用只取消尚未派发的任务。

## 中心配置

在中心配置文件的 collection 下合并 forward 数组。下例只声明环境变量名。请通过服务运行环境注入目标和密钥，不要将真实地址、密钥和手机号提交到仓库。

```yaml
collection:
  forward:
    - id: "3816e699-c7b3-4a68-bef7-857dd868ec18"
      name: "值班组"
      kind: "webhook"
      target_env: "INX_DUTY_URL"
      secret_env: "INX_DUTY_BEARER"
      critical: true
      rate: 20
      template: "InfraNexus {event} {level} {code} {incident}"
```

每项使用独立稳定 UUID，同一类通道同目标收件人只配置一次。可选 device 填设备 UUID，省略表示全部设备及[采集平台告警](COLLECTION_PLATFORM_ALERTS.md)。critical 默认 false，设为 true 只接收严重告警及其恢复或关闭。模板可用 event、level、code、incident、id、node_id 六个花括号占位符，id 为投递编号。node_id 为节点 UUID，设备事件留空。未自定义模板时平台事件自动附带节点 UUID。限制模板 512 字节，渲染结果 2048 字节，不转发原始报文、变量或处置说明。目标、密钥、路由或模板变更后重启中心，核对配置并重新启用。多中心实例应使用一致配置。

| kind | target_env 对应的值 | 配置和语义 |
| --- | --- | --- |
| smtp | 主机名和端口，如 mail.example.test:465 | 隐式 TLS，校验证书。from、to 各一个邮箱，username 与 secret_env 配对用于 PLAIN 认证。未实现 STARTTLS |
| webhook | HTTPS URL | POST JSON，字段 id、event、incident、text，可选 Bearer。2xx 表示接口受理 |
| syslog | 主机名和端口 | TLS，RFC5424 格式，按字节数分帧。写入完成只表示已发出 |
| trap | 主机名和端口 | UDP SNMP v2c Trap。secret_env 指向团体字，oid 为现场分配的企业通知 OID，文本变量使用该 OID 的 .1 子项。仅用于隔离可信网络，不提供加密或接收确认 |
| wecom、dingtalk、feishu | 机器人 HTTPS URL | 文本机器人模式。检查 errcode 或 code / StatusCode。只支持 URL 凭据模式，额外签名需由受控网关处理 |
| sms | 短信网关 HTTPS URL | 必填 to 与 secret_env。与 webhook 相同并增加 to 字段，使用 Bearer。网关须将 2xx 保留给已受理请求。供应商模板、签名和运营商送达回执由网关处理 |

## 投递与核查

- 告警变化与任务同事务提交。每个通道每个事件只建一次任务。按通道独立执行，发送前复核通道版本、启用人的管理权限、抑制、失效与过期条件。测试使用操作人的权限。没有发出过故障的通道不补发孤立恢复。
- 每个外部目标每分钟默认 20 次，rate 范围 1–60，重试也计入。普通事件有效期 24 小时，测试 5 分钟。明确的连接失败或 HTTP 429 最多尝试 4 次，等待 20、40、80 秒。HTTP 使用 Idempotency-Key，禁止跳转。SMTP 使用稳定 Message-ID。
- 请求后断链、HTTP 5xx、无法解释的机器人应答或发送中断超过一分钟，进入「待核查」。先按投递编号核对网关，再填写核查依据并选择已收到或未收到。核查不重发。站内信写入数据库后推送 SSE，断线后从通知中心查看。
- GET /api/v1/collection/forward 以 offset 分批查询，每批 50 条。POST 同路径，要求 collection:forward:manage 对应的 API 权限。action 为 enable、disable、test、confirmed 或 rejected。route 必填，后两项还须 job 与 note。接口不回传地址、模板、密钥或响应正文。

平台事件还受[告警策略中心](COLLECTION_ALERT_POLICY.md)的通知等级和维护日历约束。重复提醒使用 reminder 事件，超时升级使用 escalated 事件。
