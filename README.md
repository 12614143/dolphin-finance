# 豚宝宝个人财务管家 

> 技术栈：Go (`net/http`, `embed.FS`, `modernc.org/sqlite`) + 原生 JavaScript + Tailwind CSS (CDN)

---

## 一、 项目简介与核心功能

**豚宝宝个人财务管家（Dolphin Personal Finance）** 是一款轻量级、高安全性的自托管个人财务管理系统。后端基于 Go 语言与纯 Go SQLite 驱动构建，前端静态资源通过 `embed.FS` 直接打包进单一可执行文件，无需额外配置数据库服务，支持 Windows、Linux 及 Docker 一键部署。

### 核心功能特性
* **收支记账与账单管理**：支持「记收入」「记支出」内嵌快速记账与弹窗编辑；收入支持记录金额、成本、额外金额及客户信息（姓名、电话、地址）；支持按日期、分类、账户及关键字实时检索。
* **多维度统计报表**：
  * **当日总计**：按日查看当天利润、额外收入、支出汇总、各分类明细，以及当月每日（1日~31日）各分类增减柱状/圆点走势图（支持切换收入、利润、支出、额外 4 种走势）。
  * **当月总计**：按月统计总利润、总额外、总支出，支持为每个收入分类独立设置分成比例并实时重算利润，同时提供全年 12 个月各分类趋势对比图。
* **菜单管理（分类与账户）**：支持自定义收入/支出分类、调整分类排序；内置微信零钱、支付宝、银行卡、现金钱包，支持自由新增与删除账户。
* **Excel 报表导出**：一键将当前筛选条件下的账单导出为标准 `.xlsx` 文件，自动核算净利润与合计行。
* **企业级安全防护**：
  * 首次访问引导初始化管理员账号与密码。
  * 支持 TOTP 双因素认证（2FA），关闭 2FA 需同时校验登录密码与 6 位动态码。
  * 支持自定义会话过期时间（默认 10 分钟），到期自动退出登录。
  * 密码/验证码连续错误 5 次自动封禁来源 IP 15 分钟，并支持 SMTP 邮件告警与操作通知。
  * 审计日志双写（本地按日切分日志文件 + SQLite 镜像），Web 端支持脱敏查看，后台终端输出完整详情

![](https://github.com/12614143/dolphin-finance/blob/b4dae4c7dc98702bd285e545192cbdfebc9a358f/202612010815461.png?raw=true)



![](https://github.com/12614143/dolphin-finance/blob/b4dae4c7dc98702bd285e545192cbdfebc9a358f/202612010815462.png?raw=true)

![](https://github.com/12614143/dolphin-finance/blob/b4dae4c7dc98702bd285e545192cbdfebc9a358f/202612010815463.png?raw=true)

![](https://github.com/12614143/dolphin-finance/blob/b4dae4c7dc98702bd285e545192cbdfebc9a358f/202612010815464.png?raw=true)

![](https://github.com/12614143/dolphin-finance/blob/b4dae4c7dc98702bd285e545192cbdfebc9a358f/202612010815465.png?raw=true)

![](https://github.com/12614143/dolphin-finance/blob/b4dae4c7dc98702bd285e545192cbdfebc9a358f/202612010815466.png?raw=true)

## 二、 环境配置与部署运维指南

### 2.1 环境配置说明 (`config.env`)

程序启动时会自动读取与可执行文件同目录下的 `config.env`（若不存在则自动生成默认模板）。**如果系统环境变量已设置同名变量，则系统环境变量优先级高于 `config.env`。**

```env
# HTTP 服务监听地址
LISTEN_ADDR=:8080

# SQLite 数据库存储目录
DATA_DIR=./data

# 按日切分的操作日志存储目录
LOGS_DIR=./logs

# 时区设置
TZ=Asia/Shanghai

# 【上线必改】数据库敏感字段 AES-256-GCM 加密密钥（建议使用 32 位以上高强度随机字符串）
DB_AES_KEY=ChangeMe-Please-Set-Your-Own-Strong-AES-Key-2026!

# SMTP 邮件通知配置（SMTP_ENABLED=true 且 SMTP_TO 非空时生效）
SMTP_ENABLED=false
SMTP_HOST=smtphz.qiye.163.com
SMTP_PORT=465
SMTP_USERNAME=your_email@example.com
SMTP_PASSWORD=your_smtp_auth_password
SMTP_FROM=your_email@example.com
SMTP_TO=admin@example.com
SMTP_USE_SSL=true
```

> **安全提示**：
>
> 1. 生产环境上线前**必须修改 `DB_AES_KEY`**，且后续不可随意更改，否则已加密的账单备注、客户信息与系统配置将无法解密。
> 2. 建议在 Linux 服务器上执行 `chmod 600 config.env`，防止同机其他用户读取密钥与邮箱授权码。

### 2.2 Docker Cmpose 部署（推荐）

1. 准备好源码目录，编辑 `config.env` 填写自定义 `DB_AES_KEY` 与（可选）SMTP 配置。
2. 在项目根目录执行：
   ```bash
   docker compose up -d --build
   ```
3. 默认配置下，服务仅映射至宿主机 `127.0.0.1:8080`，配合 Nginx/Caddy 反向代理开启 HTTPS 即可安全对外提供服务。

### 2.3 本地编译与运行

确保已安装 Go 1.21+ 环境：

```bash
# 拉取依赖
go mod tidy

# 直接运行
go run .

# 或编译为二进制文件运行
go build -o dolphin-finance-server .
./dolphin-finance-server

# Windows（PowerShell）交叉编译
$v="v1.0.0"; $env:CGO_ENABLED="0"; New-Item -ItemType Directory -Force -Path dist | Out-Null; @(@("windows","amd64","dolphin-finance-$v-windows-amd64.exe"),@("linux","amd64","dolphin-finance-$v-linux-amd64"),@("linux","arm64","dolphin-finance-$v-linux-arm64"),@("darwin","arm64","dolphin-finance-$v-mac-arm64"),@("darwin","amd64","dolphin-finance-$v-mac-amd64")) | ForEach-Object { $env:GOOS=$_[0]; $env:GOARCH=$_[1]; go build -trimpath -ldflags="-s -w" -o "dist/$($_[2])" . }; Remove-Item Env:GOOS,Env:GOARCH,Env:CGO_ENABLED -ErrorAction SilentlyContinue

# Windows（CMD) 交叉编译
(if not exist dist mkdir dist) && set CGO_ENABLED=0 && set GOOS=windows && set GOARCH=amd64 && go build -trimpath -ldflags="-s -w" -o dist\dolphin-finance-v1.0.0-windows-amd64.exe . && set GOOS=linux && set GOARCH=amd64 && go build -trimpath -ldflags="-s -w" -o dist\dolphin-finance-v1.0.0-linux-amd64 . && set GOOS=linux && set GOARCH=arm64 && go build -trimpath -ldflags="-s -w" -o dist\dolphin-finance-v1.0.0-linux-arm64 . && set GOOS=darwin && set GOARCH=arm64 && go build -trimpath -ldflags="-s -w" -o dist\dolphin-finance-v1.0.0-mac-arm64 . && set GOOS=darwin && set GOARCH=amd64 && go build -trimpath -ldflags="-s -w" -o dist\dolphin-finance-v1.0.0-mac-amd64 .

# Linux（Bash）交叉编译

v="v1.0.0" && mkdir -p dist && CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o "dist/dolphin-finance-${v}-windows-amd64.exe" . && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o "dist/dolphin-finance-${v}-linux-amd64" . && CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o "dist/dolphin-finance-${v}-linux-arm64" . && CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o "dist/dolphin-finance-${v}-mac-arm64" . && CGO_ENABLED=0 GOOS=darwin GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o "dist/dolphin-finance-${v}-mac-amd64" .


```



### 2.4 命令行启动参数

| 参数 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `-addr` | `:8080` | HTTP 监听地址，优先读取 `LISTEN_ADDR` |
| `-data` | `./data` | SQLite 数据目录，优先读取 `DATA_DIR` |
| `-logs` | `./logs` | 操作日志目录，优先读取 `LOGS_DIR` |
| `-r` | `false` | **应急重置**：清空管理员账号密码与 2FA 绑定，恢复为首次部署初始化状态（**完整保留**全部账单、分类、账户与历史日志） |

重置账号示例：
```bash
./dolphin-finance-server -r
```

### 2.5 Nginx 反向代理参考配置

为了确保真实客户端 IP 封禁、HTTPS `Secure` Cookie 与 `HSTS` 生效，反向代理必须正确转发 `X-Real-IP` 和 `X-Forwarded-Proto`：

```nginx
server {
    listen 443 ssl http2;
    server_name finance.example.com;

    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### 2.6 日常使用与运维说明

1. **首次登录**：打开浏览器访问站点，系统会自动进入「首次部署 · 设置管理员」界面，设置管理员账号（至少 2 位）与密码（至少 6 位）后即可进入主界面。
2. **开启 2FA 两步验证**：点击右上角「⚙️ 设置」->「🛡️ 2FA 验证」-> 点击「生成密钥」，使用 Google Authenticator / Microsoft Authenticator / Bitwarden 等验证器添加密钥，输入 6 位动态码验证开启。
3. **修改会话过期时间**：在「⚙️ 设置」->「⏱️ 会话过期」中可设置 `1 ~ 43200` 分钟，保存后立即对当前会话生效。
4. **数据备份**：
   * 定期备份 `./data/dolphin_finance.db`（建议在低峰期或停服时连同 `-wal`/`-shm` 文件一并备份，或使用 SQLite `.backup` 命令在线热备）。
   * 妥善保管 `config.env` 中的 `DB_AES_KEY`，恢复数据库时必须使用相同的加密密钥。
5. **故障排查**：
   * 健康检查接口：`GET /health`，正常返回 `200 OK` 及文本 `ok`。
   * 详细操作日志：查看 `./logs/operations_YYYY-MM-DD.log` 或容器标准输出，可按日志 ID（如 `LOG-XXXXXXXX`）精准核对每笔操作。

---

## 三、 项目目录结构

```
dolphin-finance-go/
├── main.go                 # 后端核心：HTTP 服务、鉴权、安全中间件、业务逻辑、SQLite 与 XLSX 导出
├── go.mod / go.sum         # Go 模块依赖（使用纯 Go SQLite 驱动 modernc.org/sqlite，无 CGO 依赖）
├── config.env              # 运行时环境配置模板（监听地址、目录、AES 密钥、SMTP 配置）
├── index.html              # 单页应用主模板（含登录/初始化页、主工作区与全部弹窗）
├── css/
│   └── style.css           # 糖果海洋风主题、日/夜间模式变量、动效与响应式布局样式
├── js/
│   ├── tailwind-config.js  # Tailwind CSS 自定义配色（ocean/mint/coral）与字体配置
│   ├── mascot.js           # 豚宝宝吉祥物互动彩蛋与背景气泡动画
│   └── app.js              # 前端核心：路由视图切换、表单校验、统计图表 SVG 渲染、API 通信
├── images/                 # SVG 静态资源（日/夜海豚、海浪装饰、日/夜图标）
├── db/
│   └── schema.sql          # SQLite 初始化建表脚本
├── Dockerfile              # 多阶段构建镜像文件
└── docker-compose.yaml     # Docker 编排配置
```

---

## 四、 系统架构与安全设计

### 4.1 整体单体嵌入架构

系统采用**零外部依赖的单体自包含架构**，前后端最终编译为单一可执行文件，运行时仅依赖本地文件系统中的 SQLite 数据库与日志目录。

```
+-----------------------------------------------------------------------+
|                         客户端浏览器 (PC / 移动端)                        |
|   index.html + Tailwind CSS + js/app.js + js/mascot.js (纯原生 SVG)     |
+-----------------------------------+-----------------------------------+
                                    | HTTPS (推荐 Nginx / Caddy 反代)
                                    v
+-----------------------------------------------------------------------+
|                      Go HTTP Server (main.go)                         |
|  +-----------------------------------------------------------------+  |
|  | 全局中间件层 (logged)                                             |  |
|  | Panic 恢复 -> 安全响应头 (CSP/HSTS) -> 请求体限流(1MB)             |  |
|  | -> CSRF 同源校验 -> IP 封禁拦截                                   |  |
|  +-----------------------------------------------------------------+  |
|                 |                                    |                |
|                 v                                    v                |
|  +-----------------------------+      +----------------------------+  |
|  | 静态资源路由 (embed.FS)       |      | RESTful API 路由 (/api/*)   |  |
|  | /, /css/*, /js/*, /images/* |      | requireAuth 会话鉴权中间件   |  |
|  | (禁止访问 /db/*)             |      +-------------+--------------+  |
|  +-----------------------------+                     |                |
|                                                      v                |
|  +-----------------------------------------------------------------+  |
|  | 核心业务与安全服务层 (Server 结构体 + sync.RWMutex)                |  |
|  | 认证与 TOTP | 账单/分类/账户 CRUD | 统计聚合 | XLSX 导出 | 审计日志 |  |
|  +--------+-------------------------+--------------------+---------+  |
+-----------|-------------------------|--------------------|------------+
            v                         v                    v
   +------------------+    +---------------------+   +--------------+
   | SQLite (WAL 模式) |    | 本地日志文件 (按日切分) |   | 异步 SMTP 邮件 |
   | ./data/*.db      |    | ./logs/*.log        |   | (SSL / TLS)  |
   +------------------+    +---------------------+   +--------------+
```

* **静态资源嵌入**：通过 `//go:embed index.html css/* js/* images/* db/schema.sql` 将全部前端资源与建表 SQL 打包进二进制文件。访问 `/` 时强制下发 `Cache-Control: no-cache, no-store, must-revalidate`；访问 `/db/` 前缀路径直接返回 `404`。
* **数据库与连接池**：采用纯 Go 实现的 `modernc.org/sqlite`（无需 CGO，便于跨平台编译），开启 `journal_mode(WAL)`、`busy_timeout(5000)` 与 `foreign_keys(ON)`，连接池上限设为 `10`（`db.SetMaxOpenConns(10)`）。启动时自动执行 `initDB()` 完成建表、字段平滑迁移（`ALTER TABLE`）与默认账户/分类初始化。
* **并发与后台任务**：`Server` 结构体内部通过 `sync.RWMutex` 保护内存会话表（`sessions`）、IP 失败锁定表（`loginFailures`）、接口频控表（`loginRate`）及日志文件追加写入。后台协程 `startCleanupLoop()` 每 15 秒扫描一次，自动清理过期会话（并记录「会话过期退出」日志）、解封到期 IP 及回收 1 分钟前的频控时间戳。

### 4.2 核心业务数据流设计

1. **加密字段检索流（`handleTransactions`）**：
   * 账单的 `remark`、`customer_name`、`customer_phone`、`customer_address` 在入库前均经过 AES-256-GCM 加密，无法直接在 SQL 中进行 `LIKE` 模糊匹配。
   * 当查询参数不含关键字 `q` 时，直接通过 SQL `LIMIT/OFFSET` 分页；当包含关键字 `q` 时，先按月份、类型、分类、账户等明文索引条件缩小结果集，再在内存中逐条解密并执行大小写不敏感匹配，最后切片分页返回。
2. **零依赖原生 XLSX 导出（`buildFinanceXLSX`）**：
   * 不引入重型第三方 Excel 库，直接使用 Go 标准库 `archive/zip` 在内存中组装符合 OpenXML 规范的 `[Content_Types].xml`、`_rels/.rels`、`xl/workbook.xml`、`xl/styles.xml` 与 `xl/worksheets/sheet1.xml`。
   * 自动设置列宽、表头蓝底白字样式、金额两位小数格式（`0.00`）、单笔净利润及末尾合计行。
3. **审计日志双写与脱敏展示（`logOp`）**：
   * 每次关键操作生成唯一随机日志 ID（`LOG-XXXXXXXX`），同步执行四步动作：① 追加写入 `./logs/operations_YYYY-MM-DD.log`（JSON Lines 格式）；② 打印完整详情至后台终端；③ 镜像写入 SQLite `operation_logs` 表；④ 对登入、新增/编辑/删除账单等动作异步发送 HTML 邮件通知。
   * Web 端 `/api/logs` 接口仅返回脱敏后的 `log_id`、`summary`、`action`、`created_at`，不暴露 IP、客户隐私与具体金额，详细核对需按 `log_id` 在后台终端或日志文件中查询。

### 4.3 安全防护体系设计 (`main.go`)

| 安全维度 | 具体实现机制 | 防护目标 |
| :--- | :--- | :--- |
| **密码学存储** | 随机 16 字节 Salt + 100,000 次迭代 HMAC-SHA256（`derivePasswordHash`）；比对采用 `subtle.ConstantTimeCompare` | 抵御彩虹表、离线暴力破解与时序侧信道攻击 |
| **双因素认证 (2FA)** | 符合 RFC 6238（HMAC-SHA1，6 位数字，30s 步长，±1 步容错）；服务端维护 `lastTOTPStep`（`verifyTOTPOnce`）；开启 2FA 仅信任服务端暂存的 `totp_pending_secret`；关闭 2FA 强制二次校验「登录密码 + 6 位 TOTP 码」 | 防止密码泄露导致接管、防止动态码重放与客户端伪造密钥 |
| **会话与 Cookie** | 32 字节随机 Token 存内存表；Cookie 标记 `HttpOnly` 与 `SameSite=Strict`；HTTPS 或 `X-Forwarded-Proto: https` 时自动开启 `Secure` 与 `HSTS`；改密后立即吊销全部旧会话；前端监听 `401` 与剩余秒数定时器自动登出 | 防止 XSS 窃取凭证、CSRF 劫持与会话固定 |
| **CSRF 与请求限流** | 所有 `POST`/`PUT`/`DELETE`/`PATCH` 强制限制 Body 最大 `1MB`（`http.MaxBytesReader`）；`isSameOrigin` 严格校验 `Sec-Fetch-Site`、`Origin` 与 `Referer` 是否与 `r.Host` 一致 | 防止跨站请求伪造与大包体内存耗尽 (DoS) |
| **防爆破与 IP 识别** | `clientIP` 仅在直连来源为本机回环或内网地址（`IsLoopback() \|\| IsPrivate()`）时信任 `X-Real-IP` / `X-Forwarded-For`；单 IP 限流 20 次/分钟；登录/2FA/改密/关闭 2FA 累计失败 5 次封禁 15 分钟并触发邮件告警；失败记录表上限 10,000 条防内存溢出 | 防止伪造代理头绕过封禁与账号密码暴力破解 |
| **静态数据加密** | 基于 `DB_AES_KEY` 经 SHA-256 派生 32 字节密钥，采用 AES-256-GCM 随机 Nonce 加密敏感字段（密文前缀 `enc:v1:`），启动时检测默认占位密钥并输出告警 | 防止数据库文件泄露导致备注、客户隐私与 2FA 密钥明文暴露 |
| **注入与 XSS 防护** | 全量 SQL 使用 `?` 参数化占位符；XLSX 单元格对 `=`, `+`, `-`, `@`, `\t`, `\r` 前置 `'`；HTTP 响应头下发 `CSP`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`Referrer-Policy`、`Permissions-Policy`；前端渲染统一调用 `escapeHTML` / `escapeLogHtml` | 防止 SQL 注入、Excel 公式注入、点击劫持与存储型 XSS |

---

## 五、 数据库表结构 (`db/schema.sql` & `initDB`)

| 表名 | 主要字段 | 说明 |
| :--- | :--- | :--- |
| `users` | `id (CHECK=1)`, `username`, `password_hash`, `salt`, `created_at`, `updated_at` | 单管理员账号表 |
| `accounts` | `id`, `name (UNIQUE)`, `icon`, `initial_balance`, `created_at` | 资金账户表，删除前校验关联账单 |
| `categories` | `id`, `type (income/expense)`, `name`, `icon`, `sort_order`, `created_at` | 收支分类表，`UNIQUE(type, name)`，支持自定义排序 |
| `transactions` | `id`, `type`, `category`, `account_id`, `amount`, `cost`, `extra_amount`, `tx_date`, `remark*`, `customer_name*`, `customer_phone*`, `customer_address*`, `create_log_id`, `created_at`, `updated_at` | 核心账单流水表（标 `*` 字段采用 AES-256-GCM 加密存储） |
| `settings` | `key (PK)`, `value*` | 系统配置表（月度预算、2FA 密钥与开关、会话超时分钟数等） |
| `operation_logs` | `id`, `username`, `action`, `detail`, `ip`, `created_at` | 审计日志 SQLite 镜像表，启动时从 `./logs/*.log` 同步 |

---

## 六、 RESTful API 接口文档

除 `/health` 及 `/api/auth/{status,setup,login,logout}` 外，其余 `/api/*` 接口均需携带有效 `dolphin_finance_sid` Cookie；未登录返回 `401 Unauthorized`。

### 6.1 认证与安全接口

| 方法 | 路径 | 说明 | 请求体 / 参数 |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | 健康检查 | 无 |
| `GET` | `/api/auth/status` | 获取初始化、登录、IP 封禁及会话剩余时间状态 | 无 |
| `POST` | `/api/auth/setup` | 首次部署初始化管理员 | `{"username","password"}` |
| `POST` | `/api/auth/login` | 登录（开启 2FA 时需传 `totp_code`） | `{"username","password","totp_code"}` |
| `POST` | `/api/auth/logout` | 退出登录并清除 Cookie | 无 |
| `POST` | `/api/auth/password` | 修改密码（成功后重置全部旧会话） | `{"old_password","new_password"}` |
| `GET` | `/api/auth/session-timeout` | 获取当前会话超时设置与剩余秒数 | 无 |
| `POST` | `/api/auth/session-timeout` | 更新会话超时时间（1 ~ 43200 分钟） | `{"minutes": 10}` |
| `GET` | `/api/auth/2fa/status` | 查询 2FA 开启状态 | 无 |
| `POST` | `/api/auth/2fa/generate` | 生成新的 Base32 密钥与 `otpauth://` URI | 无 |
| `POST` | `/api/auth/2fa/enable` | 校验 6 位动态码并启用 2FA | `{"code":"123456"}` |
| `POST` | `/api/auth/2fa/disable` | 校验当前密码与 6 位动态码并关闭 2FA | `{"password","totp_code"}` |

### 6.2 财务与统计接口

| 方法 | 路径 | 说明 | 参数 / 请求体 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/overview` | 周期收支概览、净资产与月度预算进度 | `?month=YYYY-MM\|all` |
| `POST` | `/api/budget` | 设置月度预算 | `{"budget": 3000}` |
| `GET` | `/api/category-stats` | 按日或按月统计各分类金额、成本、额外与笔数 | `?type=income\|expense&month=YYYY-MM` 或 `&date=YYYY-MM-DD` |
| `GET` | `/api/month-30d-stats` | 当月每日（1日~月末）各分类走势数据 | `?month=YYYY-MM&type=income\|expense&rates={JSON}` |
| `GET` | `/api/income-12m-stats` | 全年 12 个月各分类走势数据 | `?year=YYYY&type=income\|expense&rates={JSON}` |
| `GET` | `/api/accounts` | 获取账户列表及实时核算余额 | 无 |
| `POST` | `/api/accounts` | 新增账户 | `{"name","icon","initial_balance"}` |
| `PUT` | `/api/accounts` | 修改账户名称或图标 | `{"id","name","icon"}` |
| `DELETE` | `/api/accounts` | 删除无账单关联的账户 | `?id=1` |
| `GET` | `/api/categories` | 获取分类列表（按 `sort_order` 升序） | `?type=income\|expense` |
| `POST` | `/api/categories` | 新增分类 | `{"type","name","icon"}` |
| `PUT` | `/api/categories` | 修改分类或调整排序（`action="reorder"`） | `{"id","name","icon"}` 或 `{"action":"reorder","ids":[...]}` |
| `DELETE` | `/api/categories` | 删除分类 | `?id=1` |
| `GET` | `/api/transactions` | 分页查询账单（支持解密后关键字检索） | `?month=&type=&category=&account_id=&q=&page=1&page_size=14` |
| `POST` | `/api/transactions` | 新增收支账单 | `Transaction` JSON |
| `PUT` | `/api/transactions` | 编辑账单 | `Transaction` JSON（含 `id`） |
| `DELETE` | `/api/transactions` | 删除账单 | `?id=1` |
| `GET` | `/api/transactions/export` | 导出当前筛选条件的 `.xlsx` 报表 | 同 `GET /api/transactions` 筛选参数 |
| `GET` | `/api/logs` | 获取脱敏操作日志（供 Web 端展示） | `?limit=200&q=` |

---

## 七、 前端模块与开发约定 (`js/app.js`)

* **视图状态管理**：
  * 主工作区包含 5 个互斥视图：`txListView`（收支流水）、`todaySummaryView`（当日总计）、`totalSummaryView`（当月总计）、`inlineEntryView`（内嵌记账）与 `logsView`（操作日志）。
  * 顶部收支标签切换由 `.type-tab` 统一驱动；内嵌与弹窗记账保存成功后统一调用 `scrollToPageTop()` 并失焦收起移动端软键盘。
* **日期与月份选择器**：
  * 账单筛选（`txDayPopover`）与当日总计（`todayDayPopover`）均采用自定义糖果风浮层选择器，内置边界检测与移动端自适应缩放。
  * 「当日总计」选择月份后仅切换日历面板，需点击具体日期才触发数据刷新。
* **SVG 统计图表**：
  * `buildCategory30DaySVG` 与 `buildCategory12MonthSVG` 纯前端生成响应式 SVG 柱状与圆点图，支持 `<title>` 原生悬停提示，不依赖第三方图表库。
* **静态资源版本更新**：
  * 修改 `css/style.css` 或 `js/app.js` 后，请同步递增 `index.html` 中的 `?v=xx` 查询参数，并重新执行 `go build` 将最新静态资源嵌入二进制文件。