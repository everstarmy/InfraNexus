# InfraNexus AI 智能体开发规范与协作指南 (AGENTS.md)

本指南供所有参与 **InfraNexus** 项目研发的 AI 智能体（Agents）和工程师遵循。修改或扩展本代码库时必须严格遵循以下约定。

## 0. 发布前开发原则

当前项目尚未发布。全仓库代码均可按实际需求完整重构，无需兼容前期实现。可以直接调整领域模型、数据库结构、接口契约、页面及测试，统一更新调用方与文档。无需为旧设计保留兼容分支、双写或过渡接口。重构仍须保护现有用户数据和无关工作区改动。

## 1. 目录结构规范 (Project Layout)

项目采用现代前后端分离 monorepo/双目录结构：

```
InfraNexus/
├── backend/                        # Go 后端工程
│   ├── cmd/
│   │   └── server/
│   │       └── main.go             # 薄入口，仅负责配置加载、依赖注入组装与平滑启停
│   ├── internal/
│   │   ├── config/                 # Viper 配置映射结构体与加载器
│   │   ├── core/                   # 核心通用设施 (logger, response, errors, validator)
│   │   │   ├── errors/             # 领域错误定义与 HTTP 映射
│   │   │   ├── logger/             # slog 结构化日志包装器
│   │   │   ├── response/           # 统一 JSON 包装工具函数 (Success, Error, Page)
│   │   │   └── validator/          # gofiber 验证器包装
│   │   ├── domain/                 # 核心领域实体与接口定义 (解耦边界)
│   │   │   ├── user.go             # 用户实体与 UserRepository / UserService 接口
│   │   │   ├── role.go             # 角色实体与 RoleRepository / RoleService 接口
│   │   │   └── permission.go       # 权限实体与接口
│   │   ├── handler/                # HTTP 接入层 (Fiber v3 c fiber.Ctx)
│   │   │   ├── auth_handler.go
│   │   │   ├── user_handler.go
│   │   │   ├── role_handler.go
│   │   │   └── sse_handler.go
│   │   ├── service/                # 业务逻辑层 (事务、规则计算、密码散列)
│   │   │   ├── auth_service.go
│   │   │   ├── user_service.go
│   │   │   └── role_service.go
│   │   ├── repository/             # 数据持久化层 (GORM 数据库查询 + Redis 缓存)
│   │   │   ├── user_repository.go
│   │   │   ├── role_repository.go
│   │   │   └── casbin_repository.go
│   │   ├── middleware/             # 认证、鉴权、全局拦截器
│   │   │   ├── auth_jwt.go         # gofiber/contrib/jwt 适配
│   │   │   ├── casbin.go           # contrib 同形 Casbin 中间件（casbin/v3 SyncedEnforcer；gofiber/contrib/casbin 依赖 casbin/v2，不可混用）
│   │   │   ├── request_log.go      # 请求链路日志与 RequestID 关联
│   │   │   └── error_handler.go    # 全局异常捕获与格式化转换
│   │   ├── storage/                # Fiber Storage 统一驱动工厂
│   │   │   └── factory.go          # 支持 memory, postgres, redis, s3
│   │   └── bootstrap/              # 启动装配器 (wire/ioc 接口装配)
│   │       ├── database.go         # GORM PostgreSQL 初始化
│   │       ├── redis.go            # Redis 客户端初始化
│   │       └── casbin.go           # Casbin Enforcer 初始化
│   ├── config.yaml                 # 默认配置文件
│   ├── go.mod
│   └── go.sum
├── frontend/                       # React 19 + Vite 前端工程
│   ├── public/
│   ├── src/
│   │   ├── assets/
│   │   ├── components/             # 通用基础与业务组件
│   │   │   ├── ui/                 # shadcn / base-ui 原子组件 (Button, Input, Dialog 等)
│   │   │   └── data-table/         # 深度复用的企业级数据表格 (TanStack Table v9)
│   │   │       ├── data-table.tsx
│   │   │       ├── data-table-column-header.tsx
│   │   │       ├── data-table-pagination.tsx
│   │   │       ├── data-table-toolbar.tsx
│   │   │       ├── data-table-faceted-filter.tsx
│   │   │       ├── data-table-date-range-filter.tsx
│   │   │       ├── data-table-view-options.tsx
│   │   │       ├── data-table-skeleton.tsx
│   │   │       ├── data-table-empty.tsx
│   │   │       ├── types.ts
│   │   │       └── index.ts
│   │   ├── layouts/                # 单极性一体工作台外壳 (AdminLayout, PrimaryRail, Header, SecondaryPanel, AppSidebar)
│   │   ├── pages/                  # 业务路由页面
│   │   │   ├── auth/login.tsx
│   │   │   ├── dashboard/index.tsx
│   │   │   ├── users/index.tsx
│   │   │   ├── roles/index.tsx
│   │   │   └── permissions/index.tsx
│   │   ├── services/               # API 接口层与 Axios 实例 (Cookie 会话请求)
│   │   │   ├── api.ts              # Axios 实例与 Request/Response 拦截器
│   │   │   ├── auth.ts
│   │   │   └── users.ts
│   │   ├── stores/                 # 客户端状态管理 (Zustand 或 Context)
│   │   │   └── use-auth-store.ts
│   │   ├── types/                  # 全局 TypeScript 类型声明
│   │   ├── App.tsx
│   │   ├── main.tsx
│   │   └── index.css               # Tailwind CSS v4 入口
│   ├── package.json
│   ├── vite.config.ts
│   └── tsconfig.json
├── docs/                            # 项目文档
└── AGENTS.md                        # 本协作规范
```

---

## 2. 后端编码规范 (Go 1.27+ / Fiber v3)

### 2.1 语言版本与泛型深度支持 (Go 1.27+)
- 全面使用 Go 1.27+ 现代泛型语法，实现类型安全的基类抽象：
  - **泛型 Repository 基类**：在持久化层提供 `Repository[T any, ID comparable]`，提供通用的 `GetByID`, `List`, `Create`, `Update`, `Delete` 泛型实现。
  - **泛型 JSONB 字段**：使用 `gorm.io/datatypes.JSONType[T]` 强类型绑定配置、偏好与元数据，免除传统手动序列化与 `interface{}` 断言。
  - **泛型响应包装器**：`response.Success[T any](c fiber.Ctx, data T)` 与 `response.Page[T any](c fiber.Ctx, items []T, total int64, page, pageSize int)`。

### 2.2 严格的三层架构与接口注入 (Interface Injection)
- **禁止交叉越级调用**：`Handler` 只能调用 `Service`；`Service` 只能调用 `Repository` 或其他 `Service`；`Repository` 只负责底层数据库与缓存存取。
- **面向接口编程**：在 `internal/domain` 中声明所有接口（例如 `UserService`, `UserRepository`），实现类只暴露工厂函数（如 `NewUserService(repo domain.UserRepository) domain.UserService`），便于单测 Mock。
- **保持 `main.go` 极其精简**：`main.go` 只做：1) 读取配置；2) 初始化底层资源（DB, Redis, Logger）；3) 调用装配模块；4) 注册中间件与路由；5) 启动服务并监听 `os.Interrupt` / `SIGTERM` 平滑关闭。

### 2.3 GoFiber v3 规范要点
- **导入路径**：必须使用 `github.com/gofiber/fiber/v3`，而不是 v2。
- **Context 规范**：使用 `c fiber.Ctx`。处理 JSON 解析时使用 `c.Bind().JSON(&req)` 或 `c.Bind().Body(&req)`。
- **中间件扩展**：
  - 必须挂载 `requestid`，并在日志和响应中输出。
  - 必须挂载统一的 `ErrorHandler`，返回结构体必须符合统一响应模型。
- **日志记录规则**：
  - 统一使用注入的标准库 `*slog.Logger`，请求相关日志使用 `InfoContext/WarnContext/ErrorContext`；详细约定见下方 2.7。
  - HTTP 边界使用 `requestid.FromContext(c)`，通过 `requestmeta` 桥接到标准 Context，由日志 Handler 自动提取关联字段。
  - **严禁使用 `fmt.Println` 或 `log.Fatal` 直接输出业务信息**。

### 2.4 统一响应与业务状态码挂钩规范 (Business-Linked Response)
业务码规则为 `HHHCCC`（HTTP 三位状态码 + 三位业务细分）。Handler 中禁止散乱构造 map，必须使用 `response` 包的标准函数，并且**业务状态码 `code` 必须与领域错误强挂钩**：
```go
// 业务状态码示例：
// 200000 = Success
// 400001 = 参数校验未通过
// 401001 = Token/Session 已过期
// 403001 = 角色权限不足 (Casbin)
// 404001 = 目标资源不存在
// 500001 = 数据库异常

// 成功响应 (带泛型推导)
return response.Success(c, userDTO)

// 分页成功响应
return response.Page(c, userList, total, page, pageSize)

// 失败响应：必须传入业务状态码常量与国际化提示
return response.Error(c, fiber.StatusNotFound, response.CodeUserNotFound, "用户不存在")
```

### 2.5 PostgreSQL 与 UUID / JSONB 支持规范 (`gorm.io/datatypes`)
- **表主键全量使用 UUID**：
  - 杜绝自增整型，统一使用 `github.com/google/uuid` 的 `uuid.UUID`（推荐时间有序的 UUIDv7 或标准 UUIDv4）。
  - 数据库使用 PostgreSQL 原生 `uuid` 类型。
  ```go
  type BaseEntity struct {
      ID        uuid.UUID      `gorm:"type:uuid;primaryKey" json:"id"`
      CreatedAt time.Time      `json:"created_at"`
      UpdatedAt time.Time      `json:"updated_at"`
      DeletedAt gorm.DeletedAt `gorm:"index" json:"-"`
  }

  func (b *BaseEntity) BeforeCreate(tx *gorm.DB) error {
      if b.ID == uuid.Nil {
          b.ID = uuid.New()
      }
      return nil
  }
  ```
- **复杂结构与配置统一使用 `datatypes.JSONType[T]`**：
  - 底层使用 PostgreSQL 原生 `jsonb`，可使用 GIN 索引，Go 侧保持编译期类型安全。
  - 参考：`https://gorm.io/docs/data_types.html` 及 `datatypes/json_type.go`。
  ```go
  type User struct {
      BaseEntity
      Username    string                               `gorm:"size:64;uniqueIndex;not null" json:"username"`
      Settings    datatypes.JSONType[UserSettings]     `gorm:"type:jsonb" json:"settings"`
      ExtraMeta   datatypes.JSON                       `gorm:"type:jsonb" json:"extra_meta"`
  }
  ```
- 外键关系（如 `sys_user_roles`）统一使用 `user_id uuid.UUID` 与 `role_id uuid.UUID` 关联。
- 开发、测试和生产统一使用 PostgreSQL。连接与连接池参数由 Viper 注入。

### 2.6 认证双通道策略 (Session Cookie 与 JWT 分级)
- **Web 端 SaaS 工作台**：采用 **HttpOnly + Secure + SameSite=Lax 的 Session Cookie**。免除前端存储 Token 被 XSS 窃取的风险，支持服务端空闲/绝对有效期及滑动续期；当前只实现单会话退出。
- **外部 API / OpenAPI / CLI 工具**：采用 **JWT Bearer Token** 鉴权（`Authorization: Bearer <jwt>`），支持跨系统调用，令牌族撤销状态需查询认证存储。
- **Fiber 统一中间件适配**：认证中间件优先解析 Header 凭证，回退匹配 Cookie 会话，统一输出 `c.Locals("current_user")`。

---

### 2.7 日志记录与请求关联规范

运行配置与完整示例见 [后端日志使用说明](docs/BACKEND_LOGGING.md)，正式回归与证据见 [日志专项验收](docs/BACKEND_LOGGING_VALIDATION.md)。新增或修改日志时必须遵守以下约定。

**Context 与依赖注入**：

- 服务启动统一由 `core/logger.New(cfg)` 创建受管理的 logger，通过构造函数注入 Service；业务模块不得自行创建 stdout/file Handler，避免绕过关联、分类和脱敏。
- HTTP 入口使用项目的 `middleware.RequestID()` 包装官方中间件，再挂载 `RequestLogger`；超长外部 ID 在官方存储前处理。保持请求日志在 recover、CORS、认证/鉴权外侧，覆盖下游 panic 和提前返回。
- Handler 传 `c.Context()`，Service/Repository 各操作、事务和重试继续传原 ctx；元数据仅通过 `core/requestmeta` 读写，不新增另一套 request_id Context 键。Service、Repository 和核心日志设施不得为读取请求 ID 依赖 Fiber HTTP 中间件。
- 请求相关日志必须使用 `InfoContext/DebugContext/WarnContext/ErrorContext` 或 `Log(ctx, ...)`。标准 slog 不会自行提取 Context；项目统一 Handler 已实现该能力，无需每次手工追加 request_id。
- 不得把带某次请求信息的 logger 赋回共享 Service 字段；不要在请求链路中用 `context.Background()` 替换 ctx。`request_id/task_id/operator_id` 是保留字段，不能伪造或覆盖其来源，也不能用于授权。
- 后台任务从应用/任务生命周期派生 Context，添加 task_id；用户触发任务从持久化记录恢复可用的 request_id/operator_id。无 HTTP 来源的定时任务不伪造 request_id；异步处理和 SSE 不得持有 fiber.Ctx，复制字符串及关联信息后使用独立生命周期。

**事件与错误处理**：

- 新增业务日志提供稳定的英文 `event`、明确的 `component`，按需追加 `operation`、目标资源 ID；msg 使用固定可读文本，不拼接敏感动态值。耗时统一使用数值毫秒 `duration_ms`。
- 错误向上返回并导致请求失败时，补充操作语义、保留错误链，通常由请求边界记录结果；禁止 Repository、Service、Handler 逐层重复打印同一个错误。SQL 执行事件与 HTTP 汇总属于不同事件，可用同一请求 ID 关联。
- 非致命错误被消化、主流程继续时，必须在处理处记录 Warn；后台任务最终失败记录 Error。重试中间失败按需 Debug，不逐次记录 Error；预期的参数错误、资源不存在、业务冲突不额外打印系统 Error。
- 不输出原始 `err.Error()`、驱动 detail/hint、请求体、配置、密码、Cookie、Token、Authorization 或 DSN。错误诊断使用 `logger.SafeError(err)` 或经审核的稳定安全字段；不能依赖输出层兜底替代调用方脱敏。

非致命辅助操作示例（若原业务要求返回错误，必须保留原返回行为）：

```go
if err := s.users.UpdateColumns(ctx, user.ID, updates); err != nil {
    s.logger.WarnContext(ctx, "Update last login timestamp failed",
        "event", "auth.last_login_update_failed",
        "operation", "update_last_login",
        "user_id", user.ID,
        "error_type", fmt.Sprintf("%T", err),
    ) // component 在构造 Service 时绑定；request_id 由统一 Handler 自动添加。
}
```

**SQL、输出与验证**：

- GORM 必须使用 `core/logger.NewGORM`，最外层适配器保持 `gormlogger.Interface` 和 `gorm.ParamsFilter` 实现；不得另接默认 logger、记录绑定参数或通过 `.Debug()` 绕过 SQL 禁用。Raw/Exec/表达式继续使用绑定参数，SQL 正文省略策略不是通用 SQL 脱敏器。
- 分类固定为 app/access/sql；应用和访问共用 app.log，SQL 使用 sql.log。默认 stdout，file/both 由 logging 配置启用；业务代码不得自开日志文件、共享多进程活动文件或叠加另一套轮转。
- 应用与 SQL 级别独立，不可用应用级别提前过滤 SQL。生产默认 JSON，单行事件保持合法、关联字段位于顶层且不重复；保留 16KiB 事件上限和超限关联摘要。
- 后台轮询如需降噪，只在该轮询查询的派生 Context 上使用 `requestmeta.WithSQLPoll(ctx)`；统一适配器仅过滤无请求来源、成功、非慢查询且返回零行的 INFO SQL。不得以 rows=0、task_id 或 sql_omitted 为通用过滤条件，也不得关闭整个 worker 的错误/慢查询日志；实际处理记录与普通请求 SQL 保留。
- 停机先停止请求/后台任务、关闭业务资源，记录最终结果，再关闭 logger；不要引入绕过清理的 os.Exit。输出故障的安全 stderr 诊断仅由统一日志设施负责，不能递归记录。
- 修改 Context、日志 Handler、SQL 适配器或请求中间件时，运行对应正式回归；至少验证真实 HTTP→Service→Repository 的请求 ID 一致、并发不串号、非致命错误仍保持原响应、敏感哨兵不泄露。涉及 SQL 的变更使用真实 PostgreSQL 验证；缺环境登记未覆盖，不以 Skip 代替通过。行为性改造完成后按项目要求运行 race/vet，纯文档变更检查链接和 diff。

---

## 3. 前端编码规范 (React 19 / shadcn / Base UI / Tailwind v4 / INDS v3 · Air Precision)

### 3.1 设计体系与视觉 Token 规范（INDS v3 · Air Precision）

后续前端开发以 `inds-v3-baseline` 为基线。全站统一遵循 **InfraNexus Design System（INDS v3 · Air Precision）**，完整色板与示意图见 [前端设计规范](docs/FRONTEND_DESIGN.md)，唯一 Token 真相源为 [index.css](frontend/src/index.css)。

- **双极性色板（禁止硬编码非语义色板或深海军蓝块）**：
  - **浅色（Mineral Air）**：一体外框 `--background: #F4F5F7`（左上角叠加极淡靛蓝环境微光 `--shell-ambient`），悬浮工作区纸面 `--card: #FFFFFF`，表头 `--table-head: #FAFBFD`，主文字 `#111318` / 次文字 `#4B5563` / 弱提示 `#606A7B`，半透明发丝线 `--border: rgba(15,23,42,0.08)`，精密靛蓝 `--primary: #4F46E5`。
  - **深色（Obsidian Graphite，去蓝泥）**：一体外框 `#0A0B0E`，工作区纸面 `#111318`，控件 `#161922`，表头与次级表面 `#14171F`，发丝线 `rgba(255,255,255,0.075)`，精密靛蓝 `#525AE0`。
  - **文字对比度**：深色弱提示 `#969FAF`。品牌与状态文字使用 `text-primary` 或 `text-{状态}`，对应 `--*-ink`，信号色用于图形。普通文字与合成后的表面至少 4.5:1。
  - **状态信号色**：正常 `--success`（`#0F9D68` / `#22C58B`）、警告 `--warning`（`#C47F0F` / `#F2B94B`）、异常/危险 `--destructive`（`#D93E52` / `#F46B7A`）、信息 `--info`（`#2563EB` / `#60A5FA`）。
- **排版与字体**：
  - 标题与 UI：`Geist Variable` → `Inter Variable` → `PingFang SC` / `Microsoft YaHei`（`h1` 收紧字距 `tracking-[-0.02em]`）。
  - 技术标识与数值（ID、SN、IP/CIDR、WWPN、时间戳、计数）：`JetBrains Mono` / `SF Mono` + `tabular-nums`。
- **几何与密度（严格 3 档圆角）**：
  - 面板/卡片/弹窗：`rounded-xl`（`12px`）；按钮/输入框/菜单/导航胶囊：`rounded-lg`（`8px`）；徽章/芯片：`rounded-md`（`6px`）。
  - 工具栏所有交互控件统一 `h-8`（`32px`）基准线；外壳区域间距统一 `gap-2.5`（`10px`）。
- **Tailwind CSS v4**：所有颜色、阴影与圆角必须通过 `@theme` 语义变量消费，确保深浅模式无缝切换。

### 3.2 单极性外壳与布局架构（Shell）

1. **无缝单极性外框 + 悬浮纸面**：
   - `AdminLayout` 根容器使用 `.inds-shell-canvas`，让 **PrimaryRail（`56px`）+ Header（`44px`）+ SecondaryPanel（`208px`）** 共享同一层安静外框；仅主工作区与展开的右侧详情面板浮起为 `rounded-xl` 纸面卡片（两层视觉关系：外框 → 纸面）。
2. **PrimaryRail（一级域导航，`56px`）**：
   - 透明融于外框、右侧 `border-[var(--rail-border)]` 发丝线分隔；顶部极简黑曜（`#111318`）/ 象牙（`#F3F4F6`）Logo（`size-8`）；域项为 `w-10`（`17px` 图标 + `10px` 两字标签）。
   - 激活项呈**触感微凸键帽**（`--rail-active-bg` + `--shadow-rail-active` + 左侧 `2.5px` `bg-primary` 精密竖条 + `text-primary` 图标）。
3. **Header（无底线极简顶栏，`h-11` / `44px`）**：
   - 透明无底边横线；左侧放置导航折叠按钮与 `InfraNexus / 域 / 页面` 面包屑，异常时才显示 SSE 重连/离线胶囊；右侧放置 `h-7` `⌘K` 检索胶囊、扫码、通知、主题切换与用户菜单（通知状态点圆环使用 `ring-background`）。
4. **SecondaryPanel（无框二级上下文区，`208px`）**：
   - 透明无框直落外框画布，支持一键折叠；上方域菜单（可折）与下方 `<SecondarySidebarSlot>` 资源树（`flex-1 min-h-0 overflow-y-auto` 独立滚动）以 `1px` `border-border` 分隔；无二级菜单且无资源树的单页自动隐藏。
   - 激活菜单与资源树节点统一采用微浮片（`bg-card shadow-[var(--shadow-nav-pill)] dark:bg-white/[0.075]` + `text-primary` 图标），禁止整块薰衣草紫铺底。
5. **右侧详情面板（`356px`）与移动端抽屉**：
   - 详情面板分级：`wide:`（`≥1520px`）推挤并排；`lg`–`1519px` Inset 覆盖抽屉；`<lg` 全宽抽屉。
   - 窄屏 `<lg` 使用 `<AppSidebar>` 抽屉，内部左侧 Rail 与桌面端保持一致的浅灰/黑曜键帽风格，确保无横向溢出与嵌套滚动陷阱。
6. **按内容选择布局**：看板可用 12 列网格，目录/工作台/表单可用 Grid、Flex 或分栏；独立表单页允许合理最大宽度，宽表、拓扑与机柜立面图充分利用剩余空间。

### 3.3 基础组件、浮层与交互约定

1. **原语体系（`@base-ui/react`）**：
   - 保持 Base UI 解构插槽与 ARIA 无障碍焦点/键盘导航；`src/components/ui/` 允许按 **INDS v3 · Air Precision** 规范进行系统级设计优化并回归共用场景，单页特例应在业务层实现。
2. **下拉选择约定（强制）**：
   - 业务界面下拉选择默认使用 shadcn/ui `<Select>`（`@/components/ui/select`），并显式传入 `items` 映射以确保初始即展示可读标签（空值 `""` 选项映射为哨兵值，数值做字符串转换）。
   - `<NativeSelect>`（`@/components/ui/native-select`）保持 100% 纯原生 `<select>` 语义，禁止在其内部包裹 Base UI，仅用于确需 OS 原生下拉行为的场景。
3. **磨砂浮层与实底表面边界**：
   - **轻磨砂（`.inds-glass` / 半透明模糊）**：仅用于瞬态浮层 —— `SelectContent`、`PopoverContent`、`DropdownMenuContent`、`CommandDialog`（`sm:max-w-lg`）与底部 `DataTableSelectionDock`。
   - **实底（`--card` / `--popover`）**：高密度表单弹窗与抽屉（`DialogContent`、`AlertDialogContent`、`SheetContent`、`Card`、`DataTableCard`）保持实底以保障长文本可读性。
4. **按钮、反馈与通用原语**：
   - 同一任务区只突出一个主操作，使用 `.inds-btn-primary`（实色 `--primary` + `1px` 顶部内高光 `--shadow-btn-primary`，无发光渐变）；次操作使用 outline/ghost。
   - 禁止 `window.confirm` / `window.alert`；危险操作通过 `useConfirm()`（AlertDialog）明确隔离，结果反馈使用 `notify`（Toast）。
   - 复用 `<PageHeader>`（`tracking-[-0.02em]`）、`<MetricStrip>`、`<PropertyStrip>`、`<CopyableCode>`、`<DepartmentTree>`；遵循“零值降噪”与“禁止 Demo 风格废话说明”。
   - 按钮级权限使用 `can("<code>")` / `<Can>`，页面级使用 `RequirePermission`（编码来自 `/auth/me` 有效权限）。

### 3.4 数据表格规范（DataTable）

- 优先复用 `src/components/data-table` 的查询、选择、分页和偏好能力，所有列配置必须使用强类型 `ColumnDef<TData, TValue>`：
  - **无竖线与轻量表头**：仅保留轻量水平分割线，取消纵向列分隔线；表头使用实底 `--table-head`、`h-9`（`36px`）、`text-xs font-medium text-muted-foreground`。
  - **去套娃**：`DataTable` 在 `DataTableCard` 内自动取消二次圆角外框。
  - **解耦详情态与批量态**：`activeRowId` 驱动 `data-viewing="true"` 行浅靛蓝底 + 左侧 `2.5px` 品牌竖线，仅表示右侧详情当前查看项；Checkbox 勾选驱动底部 `selectionArea.placement: "dock"` 轻磨砂命令坞（零布局抖动），不藏入分页栏气泡。
  - **工具栏与分页**：`DataTableToolbar` 单行清爽搜索、筛选与列设置（含标准/紧凑密度切换），所有控件统一 `h-8`；`DataTablePagination` 左侧总数与每页条数，右侧编号分页（当前页品牌主色高亮块）。

### 3.5 明确禁止与反模式

- 传统深蓝/深黑左栏割裂浅色主工作区；
- 重渐变发光方块、满屏薰衣草紫铺底或大面积纯黑文字；
- 卡片套卡片（Card-in-Card-in-Card）或无意义的装饰性横幅/封面图；
- 目录列表页机械堆砌四张 `StatCard`；
- 表格内裸放高风险启停 `<Switch>`；
- 常态无限闪烁的 `animate-ping` 状态点；
- 无业务含义的 Demo 风格说明文字或冗余 tooltip；
- 业务代码中硬编码非语义 Tailwind 调色板色值。

### 3.6 Web Cookie 会话请求与验收门禁

- **会话请求**：Axios 设置 `withCredentials: true`，不从 localStorage 注入 Token，也不进行浏览器端 Token 刷新；启动时调用 `/api/v1/auth/me` 恢复身份，401 清理内存状态，网络/500 错误保留可重试状态；登录失败显示表单错误，退出失败不得宣称已注销。Cookie 写请求需可信 Origin 或 Referer（`security.trusted_origins`），外部客户端使用 `/api/v1/auth/token` 和 `/api/v1/auth/refresh`。
- **验收门禁**：完成界面修改后须运行 `npm run typecheck`、`npm run lint`（`--max-warnings 0`）、`npm test`、`npm run build`，并用真实浏览器检查桌面宽屏（`1600×960` 浅色/黑曜深色）、`1280×800` 覆盖抽屉与窄屏手机（`390×844`），确认无横向溢出与控制台报错。公共布局、交互或设计 Token 变更还需执行 `npm run test:e2e`，覆盖对比度、键盘导航及状态切换。

---

## 4. 协作工作流与指令规范 (Agent Execution Rules)

1. **环境与运行前置检查**：
   - 后端启动前确认依赖完整（`go mod tidy`），并准备可连接的 PostgreSQL 数据库。
   - 前端依赖安装推荐使用 `npm install`。
2. **渐进式验证**：
   - 每次完成核心模块后，AI Agent 必须编写或运行轻量验证脚本或单元测试，确保接口返回与响应结构 100% 吻合。
3. **保护用户资产**：
   - 绝对不可修改无关目录，非用户请求范围的文件切勿擅自改动。

## 5. 采集平台开发约定（C00，2026-12-17）

- 修改前核对[采集决策 Q01–Q41](docs/COLLECTION_REQUIREMENTS.md)、[阶段与验收](docs/COLLECTION_IMPLEMENTATION.md)和[总计划](docs/DEVELOPMENT_TODO.md)。阶段进度只按实测证据更新，区分设计、离线、集成与现场。保护现有 P/L 工单、端口、线路及未提交改动。
- 中心与卫星复用[同一引擎](docs/COLLECTION_ARCHITECTURE.md)和原生 Go [适配器](docs/COLLECTION_ADAPTER.md)。只读 REST，SNMP 仅被动 Trap/INFORM。不得运行外部抓取目录脚本、提交 raw/schema、凭据或真实标识。无明确授权不接真实设备。按[回放说明](docs/BROCADE_FOS_REPLAY.md)使用隔离数据库。
- 遵循[通信协议](docs/COLLECTION_PROTOCOL.md)。证书、角色、网络范围、租约、目标、版本、期限与完整性均须校验。迁移仅人工，入口切换先核身份。禁止绕过准入、远程任意命令、凭据回显及敏感诊断。复用标准审计、请求关联和安全错误处理。
- [存储边界](docs/COLLECTION_DATABASE.md)明确中心为 PostgreSQL，大流量时序用 TimescaleDB。卫星状态允许嵌入式 SQLite，离线报文用分段磁盘队列。SQLite 不用于替代中心数据库测试。新迁移追加版本，验证升级、重复启动与失败回滚。
- 复用现有设备工作台、IPAM、工单及凭据引用。原始采购、验收、当前装机、实际观测分别可查。硬件变化核查后经工单更新，业务配置自动留版且不报警。部分结果不判删除，失联不清警，过期结果不覆盖当前状态。
