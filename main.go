package main

import (
	"crypto/hmac"
	"crypto/sha1"
	"crypto/rand"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"io"
	"net/smtp"
	"database/sql"
	"embed"
	"archive/zip"
	"bytes"
	"encoding/base32"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"math"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

//go:embed index.html css/* js/* images/* db/schema.sql
var embeddedFS embed.FS

const (
	sessionCookieName = "dolphin_finance_sid"
	hashIterations    = 100000
)

type Session struct {
	Username  string
	LoginAt   string
	ExpiresAt time.Time
}

type Account struct {
	ID             int64   `json:"id"`
	Name           string  `json:"name"`
	Icon           string  `json:"icon"`
	InitialBalance float64 `json:"initial_balance"`
	CurrentBalance float64 `json:"current_balance"`
	CreatedAt      string  `json:"created_at"`
}

type Category struct {
	ID        int64  `json:"id"`
	Type      string `json:"type"` // income | expense
	Name      string `json:"name"`
	Icon      string `json:"icon"`
	SortOrder int    `json:"sort_order"`
	CreatedAt string `json:"created_at"`
}

type Transaction struct {
	ID          int64   `json:"id"`
	Type        string  `json:"type"` // income | expense
	Category    string  `json:"category"`
	AccountID   int64   `json:"account_id"`
	AccountName string  `json:"account_name"`
	AccountIcon string  `json:"account_icon"`
	Amount      float64 `json:"amount"`
	Cost        float64 `json:"cost"`
	ExtraAmount float64 `json:"extra_amount"`
	TxDate      string  `json:"tx_date"`
	Remark          string  `json:"remark"`
	CustomerName    string  `json:"customer_name"`
	CustomerPhone   string  `json:"customer_phone"`
	CustomerAddress string  `json:"customer_address"`
	CreatedAt   string  `json:"created_at"`
	UpdatedAt   string  `json:"updated_at"`
}

type CategoryStat struct {
	Category string  `json:"category"`
	Amount   float64 `json:"amount"`
	Percent  float64 `json:"percent"`
}

type LoginLockEntry struct {
	FailCount int
	BlockedAt time.Time
	LockedUntil time.Time
}

type Server struct {
	db            *sql.DB
	mu            sync.RWMutex
	sessions      map[string]Session
	loginFailures map[string]*LoginLockEntry
	loginRate     map[string][]time.Time
	lastTOTPStep  int64
	logsDir       string
}

func main() {
	configPath, configCreated := loadConfigEnv()

	addr := flag.String("addr", envOr("LISTEN_ADDR", ":8080"), "HTTP listen address")
	dataDir := flag.String("data", envOr("DATA_DIR", "./data"), "SQLite data directory")
	logsDirFlag := flag.String("logs", envOr("LOGS_DIR", "./logs"), "Operation logs directory")
	resetAuthFlag := flag.Bool("r", false, "重置管理员账号、密码与 2FA 绑定，恢复为首次部署初始化状态（保留全部账单、分类、账户与历史日志）")
	flag.Parse()

	if err := os.MkdirAll(*dataDir, 0o755); err != nil {
		log.Fatalf("创建数据目录失败: %v", err)
	}
	dbPath := filepath.ToSlash(filepath.Join(*dataDir, "dolphin_finance.db"))
	dsn := dbPath + "?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(ON)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		log.Fatalf("打开 SQLite 失败: %v", err)
	}
	defer db.Close()
	db.SetMaxOpenConns(10)

	logsDir := filepath.ToSlash(*logsDirFlag)
	if err := os.MkdirAll(logsDir, 0o755); err != nil {
		log.Fatalf("创建日志目录失败: %v", err)
	}

	srv := &Server{
		db:            db,
		sessions:      make(map[string]Session),
		loginFailures: make(map[string]*LoginLockEntry),
		loginRate:     make(map[string][]time.Time),
		logsDir:       logsDir,
	}
	if err := srv.initDB(); err != nil {
		log.Fatalf("初始化数据库失败: %v", err)
	}
	srv.loadLogsFromFiles()
	srv.logOp(nil, "系统服务", "启动服务", fmt.Sprintf("豚宝宝个人财务管理系统启动/重启成功（监听地址=%s，数据目录=%s，日志目录=%s，配置文件=%s，PID=%d）", *addr, *dataDir, logsDir, configPath, os.Getpid()))
	if *resetAuthFlag {
		srv.resetAuthAnd2FA()
	}
	srv.startCleanupLoop()
	if isDefaultAESKey() {
		log.Printf("[WARN] 当前仍在使用默认/占位数据库 AES 密钥，上线前请修改 %s 中的 DB_AES_KEY 或设置系统环境变量 DB_AES_KEY", configPath)
	}
	if configCreated {
		log.Printf("[INFO] 未检测到配置文件，已自动在 %s 生成默认模板，请按需填写 DB_AES_KEY 与 SMTP 配置", configPath)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})

	// Auth APIs
	mux.HandleFunc("/api/auth/status", srv.handleAuthStatus)
	mux.HandleFunc("/api/auth/setup", srv.handleAuthSetup)
	mux.HandleFunc("/api/auth/login", srv.handleAuthLogin)
	mux.HandleFunc("/api/auth/logout", srv.handleAuthLogout)
	mux.HandleFunc("/api/auth/password", srv.requireAuth(srv.handleChangePassword))
	mux.HandleFunc("/api/auth/2fa/status", srv.requireAuth(srv.handle2FAStatus))
	mux.HandleFunc("/api/auth/2fa/generate", srv.requireAuth(srv.handle2FAGenerate))
	mux.HandleFunc("/api/auth/2fa/enable", srv.requireAuth(srv.handle2FAEnable))
	mux.HandleFunc("/api/auth/2fa/disable", srv.requireAuth(srv.handle2FADisable))
	mux.HandleFunc("/api/auth/session-timeout", srv.requireAuth(srv.handleSessionTimeout))

	// Finance APIs
	mux.HandleFunc("/api/overview", srv.requireAuth(srv.handleOverview))
	mux.HandleFunc("/api/category-stats", srv.requireAuth(srv.handleCategoryStats))
	mux.HandleFunc("/api/income-12m-stats", srv.requireAuth(srv.handleIncome12MonthStats))
	mux.HandleFunc("/api/month-30d-stats", srv.requireAuth(srv.handleMonth30DayStats))
	mux.HandleFunc("/api/budget", srv.requireAuth(srv.handleBudget))
	mux.HandleFunc("/api/accounts", srv.requireAuth(srv.handleAccounts))
	mux.HandleFunc("/api/categories", srv.requireAuth(srv.handleCategories))
	mux.HandleFunc("/api/transactions", srv.requireAuth(srv.handleTransactions))
	mux.HandleFunc("/api/transactions/export", srv.requireAuth(srv.handleExportCSV))
	mux.HandleFunc("/api/logs", srv.requireAuth(srv.handleLogs))

	// Static files
	staticHandler := http.FileServer(http.FS(embeddedFS))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			data, err := fs.ReadFile(embeddedFS, "index.html")
			if err != nil {
				http.Error(w, "index.html missing", http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
			_, _ = w.Write(data)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/db/") {
			http.NotFound(w, r)
			return
		}
		staticHandler.ServeHTTP(w, r)
	})

	logged := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				log.Printf("[PANIC] %s %s: %v", r.Method, r.URL.Path, rec)
				http.Error(w, "Internal Server Error", http.StatusInternalServerError)
			}
		}()
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'")
		if r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
			w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			switch r.Method {
			case http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodPatch:
				r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
				if !isSameOrigin(r) {
					writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "非法跨站请求（CSRF 校验未通过）"})
					return
				}
			}
		}
		if blocked, rem := srv.isIPBlocked(r); blocked && strings.HasPrefix(r.URL.Path, "/api/") && r.URL.Path != "/api/auth/login" && r.URL.Path != "/api/auth/status" {
			mins := int(rem.Minutes()) + 1
			if mins < 1 {
				mins = 1
			}
			writeJSON(w, http.StatusTooManyRequests, map[string]any{
				"ok":          false,
				"ip_blocked":  true,
				"retry_after": int(rem.Seconds()),
				"error":       fmt.Sprintf("呜呜～你正在非法入侵他人计算机，豚宝宝已经报告主人啦！请 %d 分钟后再来～", mins),
			})
			return
		}
		mux.ServeHTTP(w, r)
	})

	displayAddr := *addr
	if strings.HasPrefix(displayAddr, ":") {
		displayAddr = "0.0.0.0" + displayAddr
	}
	aesStatus := "已自定义配置（config.env / 环境变量 DB_AES_KEY）"
	if isDefaultAESKey() {
		aesStatus = "未修改默认密钥（请编辑 config.env 中的 DB_AES_KEY）"
	}
	smtpStatus := "未开启（可在 config.env 中配置 SMTP_ENABLED=true）"
	if envBool("SMTP_ENABLED", false) && strings.TrimSpace(os.Getenv("SMTP_TO")) != "" {
		smtpStatus = fmt.Sprintf("已开启（%s:%d -> %s）", strings.TrimSpace(os.Getenv("SMTP_HOST")), envInt("SMTP_PORT", 465), strings.TrimSpace(os.Getenv("SMTP_TO")))
	}
	fmt.Println("========================================================================")
	fmt.Println("  豚宝宝个人财务管理系统 · 启动成功")
	fmt.Println("------------------------------------------------------------------------")
	fmt.Printf("  配置文件   : %s\n", configPath)
	fmt.Printf("  登录地址   : http://%s\n", displayAddr)
	fmt.Printf("  AES 密钥   : %s\n", aesStatus)
	fmt.Printf("  邮件通知   : %s\n", smtpStatus)
	fmt.Println("  重置参数   : 启动时加 -r 参数可重置账号密码与 2FA（保留全部账单与日志）")
	fmt.Println("               示例: go run . -r   或   ./dolphin-finance-server -r")
	fmt.Println("========================================================================")

	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           logged,
		ReadHeaderTimeout: 15 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("服务异常退出: %v", err)
	}
}

func envOr(k, def string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return def
}

func envBool(k string, def bool) bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv(k)))
	if v == "" {
		return def
	}
	switch v {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	default:
		return def
	}
}

func envInt(k string, def int) int {
	v := strings.TrimSpace(os.Getenv(k))
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return def
	}
	return n
}

const defaultConfigEnvTemplate = `# =====================================================================
# 豚宝宝个人财务管家 · 环境配置文件 (config.env)
# 请将此文件放在与可执行二进制文件相同的目录下，程序启动时会自动读取。
# 修改配置后重启服务生效；若系统环境变量已设置同名变量，则系统环境变量优先。
# =====================================================================

LISTEN_ADDR=:8080
DATA_DIR=./data
LOGS_DIR=./logs
TZ=Asia/Shanghai

# 数据库敏感字段 AES-256-GCM 加密密钥（上线前请务必修改为高强度随机密钥！）
DB_AES_KEY=ChangeMe-Please-Set-Your-Own-Strong-AES-Key-2026!

# SMTP 邮件告警与操作通知配置（SMTP_ENABLED=true 时开启，SMTP_TO 留空则自动跳过）
SMTP_ENABLED=false
SMTP_HOST=smtphz.qiye.163.com
SMTP_PORT=465
SMTP_USERNAME=
SMTP_PASSWORD=
SMTP_FROM=
SMTP_TO=
SMTP_USE_SSL=true
`

func resolveConfigEnvPath() string {
	if p := strings.TrimSpace(os.Getenv("CONFIG_ENV_PATH")); p != "" {
		return p
	}
	// 优先使用与可执行二进制文件同目录下的 config.env（排除 go run 临时目录）
	if exePath, err := os.Executable(); err == nil && exePath != "" {
		if realPath, rErr := filepath.EvalSymlinks(exePath); rErr == nil {
			exePath = realPath
		}
		exeDir := filepath.Dir(exePath)
		lowerDir := strings.ToLower(filepath.ToSlash(exeDir))
		tmpDir := strings.ToLower(filepath.ToSlash(os.TempDir()))
		isGoRunTemp := strings.Contains(lowerDir, "go-build") || (tmpDir != "" && strings.HasPrefix(lowerDir, strings.TrimRight(tmpDir, "/")))
		if !isGoRunTemp {
			cand := filepath.Join(exeDir, "config.env")
			if _, statErr := os.Stat(cand); statErr == nil {
				return cand
			}
			// 若当前工作目录已有 config.env 则兼容读取，否则默认在二进制同目录创建
			if _, cwdErr := os.Stat("config.env"); cwdErr == nil {
				return "config.env"
			}
			return cand
		}
	}
	return "config.env"
}

func loadConfigEnv() (string, bool) {
	cfgPath := resolveConfigEnvPath()
	data, err := os.ReadFile(cfgPath)
	created := false
	if err != nil {
		if os.IsNotExist(err) {
			if wErr := os.WriteFile(cfgPath, []byte(defaultConfigEnvTemplate), 0o600); wErr == nil {
				created = true
				data = []byte(defaultConfigEnvTemplate)
			} else {
				log.Printf("[WARN] 自动生成配置文件失败 (%s): %v", cfgPath, wErr)
				return cfgPath, false
			}
		} else {
			log.Printf("[WARN] 读取配置文件失败 (%s): %v", cfgPath, err)
			return cfgPath, false
		}
	}

	content := strings.TrimPrefix(string(data), "\uFEFF")
	for _, rawLine := range strings.Split(content, "\n") {
		line := strings.TrimSpace(strings.TrimSuffix(rawLine, "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "export ") {
			line = strings.TrimSpace(strings.TrimPrefix(line, "export "))
		}
		idx := strings.IndexByte(line, '=')
		if idx <= 0 {
			continue
		}
		key := strings.TrimSpace(line[:idx])
		val := strings.TrimSpace(line[idx+1:])
		if len(val) >= 2 && ((val[0] == '"' && val[len(val)-1] == '"') || (val[0] == '\'' && val[len(val)-1] == '\'')) {
			val = val[1 : len(val)-1]
		} else if hashIdx := strings.Index(val, " #"); hashIdx >= 0 {
			val = strings.TrimSpace(val[:hashIdx])
		} else if tabHashIdx := strings.Index(val, "\t#"); tabHashIdx >= 0 {
			val = strings.TrimSpace(val[:tabHashIdx])
		}
		if key != "" && os.Getenv(key) == "" {
			_ = os.Setenv(key, val)
		}
	}
	return cfgPath, created
}

func (s *Server) initDB() error {
	schemaBytes, err := fs.ReadFile(embeddedFS, "db/schema.sql")
	if err != nil {
		return err
	}
	if _, err := s.db.Exec(string(schemaBytes)); err != nil {
		return err
	}

	// Default accounts
	var accCnt int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM accounts`).Scan(&accCnt); err == nil && accCnt == 0 {
		now := time.Now().Format("2006-01-02 15:04:05")
		defaults := []struct {
			Name string
			Icon string
		}{
			{"微信零钱", "💚"},
			{"支付宝", "💙"},
			{"银行卡", "💳"},
			{"现金钱包", "💵"},
		}
		for _, a := range defaults {
			_, _ = s.db.Exec(`INSERT INTO accounts (name, icon, initial_balance, created_at) VALUES (?, ?, 0, ?)`, a.Name, a.Icon, now)
		}
	}

	// Default categories (Income: 收入1, 收入2, 收入3; Expense: 吃饭, 购物, 交通, 娱乐)
	var catCnt int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM categories`).Scan(&catCnt); err == nil && catCnt == 0 {
		now := time.Now().Format("2006-01-02 15:04:05")
		defaultCats := []struct {
			Type string
			Name string
			Icon string
		}{
			{"income", "收入1", "💰"},
			{"income", "收入2", "💵"},
			{"income", "收入3", "💎"},
			{"expense", "吃饭", "🍜"},
			{"expense", "购物", "🛍️"},
			{"expense", "交通", "🚇"},
			{"expense", "娱乐", "🎮"},
		}
		for _, c := range defaultCats {
			_, _ = s.db.Exec(`INSERT OR IGNORE INTO categories (type, name, icon, created_at) VALUES (?, ?, ?, ?)`, c.Type, c.Name, c.Icon, now)
		}
	}

	// Migrate existing DBs: add cost column if missing
	_, _ = s.db.Exec(`ALTER TABLE transactions ADD COLUMN cost REAL NOT NULL DEFAULT 0`)
	_, _ = s.db.Exec(`ALTER TABLE transactions ADD COLUMN create_log_id TEXT NOT NULL DEFAULT ''`)
	_, _ = s.db.Exec(`ALTER TABLE transactions ADD COLUMN extra_amount REAL NOT NULL DEFAULT 0`)
	_, _ = s.db.Exec(`ALTER TABLE categories ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`)
	_, _ = s.db.Exec(`UPDATE categories SET sort_order = id WHERE sort_order = 0`)
	_, _ = s.db.Exec(`ALTER TABLE transactions ADD COLUMN customer_name TEXT NOT NULL DEFAULT ''`)
	_, _ = s.db.Exec(`ALTER TABLE transactions ADD COLUMN customer_phone TEXT NOT NULL DEFAULT ''`)
	_, _ = s.db.Exec(`ALTER TABLE transactions ADD COLUMN customer_address TEXT NOT NULL DEFAULT ''`)

	// Default monthly budget setting
	_, _ = s.db.Exec(`INSERT OR IGNORE INTO settings (key, value) VALUES ('monthly_budget', '3000')`)

	// Operation logs table for audit & viewing
	_, _ = s.db.Exec(`
		CREATE TABLE IF NOT EXISTS operation_logs (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			username TEXT NOT NULL DEFAULT '',
			action TEXT NOT NULL DEFAULT '',
			detail TEXT NOT NULL DEFAULT '',
			ip TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL
		)
	`)
	_, _ = s.db.Exec(`CREATE INDEX IF NOT EXISTS idx_operation_logs_created ON operation_logs(id DESC)`)
	return nil
}

// ---------- Auth (HMAC-SHA256 x 100000 + Salt, matching dolphin-2fa) ----------

func derivePasswordHash(password, salt string) string {
	mac := hmac.New(sha256.New, []byte(salt))
	mac.Write([]byte(password))
	dk := mac.Sum(nil)
	for i := 1; i < hashIterations; i++ {
		m := hmac.New(sha256.New, []byte(salt))
		m.Write(dk)
		dk = m.Sum(nil)
	}
	return hex.EncodeToString(dk)
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (s *Server) resetAuthAnd2FA() {
	var oldUser string
	_ = s.db.QueryRow(`SELECT username FROM users WHERE id = 1`).Scan(&oldUser)
	was2FA := s.is2FAEnabled()

	// Clear users table so hasAdmin() returns false (triggers first-time deployment setup UI)
	if _, err := s.db.Exec(`DELETE FROM users`); err != nil {
		log.Fatalf("重置管理员账号失败: %v", err)
	}
	// Reset 2FA settings completely
	_, _ = s.db.Exec(`DELETE FROM settings WHERE key IN ('totp_enabled', 'totp_secret', 'totp_pending_secret')`)

	// Clear all in-memory sessions & IP lockouts
	s.mu.Lock()
	s.sessions = make(map[string]Session)
	s.loginFailures = make(map[string]*LoginLockEntry)
	s.lastTOTPStep = 0
	s.mu.Unlock()

	operator := strings.TrimSpace(oldUser)
	if operator == "" {
		operator = "命令行(-r)"
	}
	detail := fmt.Sprintf("通过启动参数 -r 重置了管理员账号密码及 2FA（原账号=%s，原2FA开启=%v），已恢复为首次部署初始化状态，所有账单/分类/账户/历史日志均已保留", oldUser, was2FA)
	s.logOp(nil, operator, "重置密码", detail)
	log.Printf("[系统安全] 已执行 -r 参数重置：管理员账号密码与 2FA 已清空，账单与日志数据完整保留，请打开网页重新设置管理员账号密码！")
}

func (s *Server) hasAdmin() bool {
	var cnt int
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM users WHERE id = 1`).Scan(&cnt)
	return cnt > 0
}

func (s *Server) getSessionTimeoutMinutes() int {
	raw := strings.TrimSpace(s.getSettingVal("session_timeout_minutes"))
	if raw == "" {
		return 10
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v < 1 {
		return 10
	}
	if v > 43200 {
		v = 43200
	}
	return v
}

func (s *Server) handleSessionTimeout(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		mins := s.getSessionTimeoutMinutes()
		var remSec int64
		if c, err := r.Cookie(sessionCookieName); err == nil && c.Value != "" {
			s.mu.RLock()
			if sess, ok := s.sessions[c.Value]; ok {
				rem := time.Until(sess.ExpiresAt)
				if rem > 0 {
					remSec = int64(rem.Seconds())
				}
			}
			s.mu.RUnlock()
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"minutes":           mins,
			"remaining_seconds": remSec,
		})

	case http.MethodPost:
		var req struct {
			Minutes int `json:"minutes"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "参数格式错误"})
			return
		}
		if req.Minutes < 1 || req.Minutes > 43200 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "会话过期时间需在 1 ~ 43200 分钟之间"})
			return
		}
		oldMins := s.getSessionTimeoutMinutes()
		s.setSettingVal("session_timeout_minutes", strconv.Itoa(req.Minutes))

		// Update current session expiration immediately based on new timeout
		newExp := time.Now().Add(time.Duration(req.Minutes) * time.Minute)
		if c, err := r.Cookie(sessionCookieName); err == nil && c.Value != "" {
			s.mu.Lock()
			if sess, ok := s.sessions[c.Value]; ok {
				sess.ExpiresAt = newExp
				s.sessions[c.Value] = sess
			}
			s.mu.Unlock()
			secure := r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https"
			http.SetCookie(w, &http.Cookie{
				Name:     sessionCookieName,
				Value:    c.Value,
				Path:     "/",
				Expires:  newExp,
				HttpOnly: true,
				SameSite: http.SameSiteStrictMode,
				Secure:   secure,
			})
		}

		if sess, ok := s.getSession(r); ok {
			s.logOp(r, sess.Username, "修改会话过期时间", fmt.Sprintf("修改会话过期时间：%d 分钟 -> %d 分钟", oldMins, req.Minutes))
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":                true,
			"minutes":           req.Minutes,
			"remaining_seconds": int64(req.Minutes) * 60,
		})

	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
	}
}

func (s *Server) getSession(r *http.Request) (Session, bool) {
	c, err := r.Cookie(sessionCookieName)
	if err != nil || c.Value == "" {
		return Session{}, false
	}
	s.mu.Lock()
	sess, ok := s.sessions[c.Value]
	if !ok {
		s.mu.Unlock()
		return Session{}, false
	}
	if time.Now().After(sess.ExpiresAt) {
		delete(s.sessions, c.Value)
		s.mu.Unlock()
		s.logOp(r, sess.Username, "会话过期退出", fmt.Sprintf("会话已超过设定过期时间（%d 分钟），系统自动退出登录", s.getSessionTimeoutMinutes()))
		return Session{}, false
	}
	s.mu.Unlock()
	return sess, true
}

func (s *Server) setSessionCookie(w http.ResponseWriter, r *http.Request, username string) {
	token := randomHex(32)
	nowStr := time.Now().Format("2006-01-02 15:04:05")
	mins := s.getSessionTimeoutMinutes()
	exp := time.Now().Add(time.Duration(mins) * time.Minute)
	s.mu.Lock()
	s.sessions[token] = Session{Username: username, LoginAt: nowStr, ExpiresAt: exp}
	s.mu.Unlock()

	secure := r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https"
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    token,
		Path:     "/",
		Expires:  exp,
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
		Secure:   secure,
	})
}

func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.getSession(r); !ok {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "请先登录"})
			return
		}
		next(w, r)
	}
}

func (s *Server) handleAuthStatus(w http.ResponseWriter, r *http.Request) {
	initialized := s.hasAdmin()
	sess, ok := s.getSession(r)
	blocked, rem := s.isIPBlocked(r)
	mins := 0
	if blocked {
		mins = int(rem.Minutes()) + 1
		if mins < 1 {
			mins = 1
		}
	}
	var remSessionSec int64
	if ok {
		if d := time.Until(sess.ExpiresAt); d > 0 {
			remSessionSec = int64(d.Seconds())
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"initialized":             initialized,
		"authenticated":           initialized && ok && !blocked,
		"username":                sess.Username,
		"ip_blocked":              blocked,
		"retry_after":             int(rem.Seconds()),
		"block_minutes":           mins,
		"session_timeout_minutes": s.getSessionTimeoutMinutes(),
		"remaining_seconds":       remSessionSec,
	})
}

func (s *Server) handleAuthSetup(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
		return
	}
	if !s.allowLoginRate(r) {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"ok":    false,
			"error": "请求过于频繁啦，请稍等 1 分钟再试～",
		})
		return
	}
	if blocked, rem := s.isIPBlocked(r); blocked {
		mins := int(rem.Minutes()) + 1
		if mins < 1 {
			mins = 1
		}
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"ok":          false,
			"ip_blocked":  true,
			"retry_after": int(rem.Seconds()),
			"error":       fmt.Sprintf("呜呜～你正在非法入侵他人计算机，豚宝宝已经报告主人啦！请 %d 分钟后再来～", mins),
		})
		return
	}
	if s.hasAdmin() {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "管理员已初始化，请直接登录"})
		return
	}
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "参数错误"})
		return
	}
	req.Username = strings.TrimSpace(req.Username)
	if len(req.Username) < 2 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "账号至少需要 2 个字符"})
		return
	}
	if len(req.Password) < 6 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "密码至少需要 6 位"})
		return
	}
	salt := randomHex(16)
	hash := derivePasswordHash(req.Password, salt)
	now := time.Now().Format("2006-01-02 15:04:05")
	if _, err := s.db.Exec(
		`INSERT INTO users (id, username, password_hash, salt, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)`,
		req.Username, hash, salt, now, now,
	); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "初始化失败: " + err.Error()})
		return
	}
	s.setSessionCookie(w, r, req.Username)
	s.logOp(r, req.Username, "初始化账号", fmt.Sprintf("首次初始化管理员账号 %s", req.Username))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "username": req.Username})
}

const (
	maxLoginFailures = 5
	ipBanDuration   = 15 * time.Minute
)

// ==================== 运行时加密与邮件配置（统一从同目录 config.env 或系统环境变量读取） ====================
const (
	defaultPlaceholderAESKey = "ChangeMe-Please-Set-Your-Own-Strong-AES-Key-2026!"
	legacyDefaultAESKey      = "DolphinFinance-AES256-ChangeMe-2026!"
)

func getDBAESKey() string {
	k := strings.TrimSpace(os.Getenv("DB_AES_KEY"))
	if k == "" {
		return defaultPlaceholderAESKey
	}
	return k
}

func isDefaultAESKey() bool {
	k := strings.TrimSpace(os.Getenv("DB_AES_KEY"))
	return k == "" || k == defaultPlaceholderAESKey || k == legacyDefaultAESKey || strings.HasPrefix(k, "ChangeMe-")
}

func validMoney(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func roundMoney(v float64) float64 {
	if !validMoney(v) {
		return 0
	}
	return math.Round(v*100) / 100
}

func isSameOrigin(r *http.Request) bool {
	if sfs := strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")); sfs != "" {
		if strings.EqualFold(sfs, "cross-site") || strings.EqualFold(sfs, "cross-origin") {
			return false
		}
	}
	host := strings.TrimSpace(r.Host)
	if host == "" {
		return false
	}
	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
		u, err := url.Parse(origin)
		if err != nil || !strings.EqualFold(u.Host, host) {
			return false
		}
		return true
	}
	if ref := strings.TrimSpace(r.Header.Get("Referer")); ref != "" {
		u, err := url.Parse(ref)
		if err != nil || !strings.EqualFold(u.Host, host) {
			return false
		}
		return true
	}
	sfs := strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))
	return strings.EqualFold(sfs, "same-origin") || strings.EqualFold(sfs, "none")
}

func (s *Server) startCleanupLoop() {
	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for now := range ticker.C {
			var expiredUsers []string
			s.mu.Lock()
			for tok, sess := range s.sessions {
				if now.After(sess.ExpiresAt) {
					expiredUsers = append(expiredUsers, sess.Username)
					delete(s.sessions, tok)
				}
			}
			for ip, entry := range s.loginFailures {
				if entry == nil {
					delete(s.loginFailures, ip)
					continue
				}
				if !entry.LockedUntil.IsZero() && now.After(entry.LockedUntil) {
					delete(s.loginFailures, ip)
				} else if entry.LockedUntil.IsZero() && now.Sub(entry.BlockedAt) > 30*time.Minute {
					delete(s.loginFailures, ip)
				}
			}
			rateCutoff := now.Add(-1 * time.Minute)
			for ip, tsList := range s.loginRate {
				kept := tsList[:0]
				for _, t := range tsList {
					if t.After(rateCutoff) {
						kept = append(kept, t)
					}
				}
				if len(kept) == 0 {
					delete(s.loginRate, ip)
				} else {
					s.loginRate[ip] = kept
				}
			}
			s.mu.Unlock()
			for _, u := range expiredUsers {
				s.logOp(nil, u, "会话过期退出", fmt.Sprintf("会话已超过设定过期时间（%d 分钟），后台自动清理并退出登录", s.getSessionTimeoutMinutes()))
			}
		}
	}()
}

func isTrustedProxyIP(host string) bool {
	ip := net.ParseIP(strings.TrimSpace(host))
	if ip == nil {
		return false
	}
	return ip.IsLoopback() || ip.IsPrivate()
}

// clientIP 仅在直连来源为本机或内网反代（如宝塔 Nginx / Docker 网桥）时信任代理头，
// 优先使用 Nginx 覆盖写入的 X-Real-IP，防止攻击者伪造 X-Forwarded-For 绕过 IP 封禁。
func clientIP(r *http.Request) string {
	remoteHost := strings.TrimSpace(r.RemoteAddr)
	if h, _, err := net.SplitHostPort(remoteHost); err == nil && h != "" {
		remoteHost = h
	}
	if isTrustedProxyIP(remoteHost) {
		if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
			if ip := net.ParseIP(xri); ip != nil {
				return ip.String()
			}
		}
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			parts := strings.Split(xff, ",")
			var fallback string
			for i := len(parts) - 1; i >= 0; i-- {
				cand := strings.TrimSpace(parts[i])
				if ip := net.ParseIP(cand); ip != nil {
					if fallback == "" {
						fallback = ip.String()
					}
					if !ip.IsLoopback() && !ip.IsPrivate() {
						return ip.String()
					}
				}
			}
			if fallback != "" {
				return fallback
			}
		}
	}
	if ip := net.ParseIP(remoteHost); ip != nil {
		return ip.String()
	}
	return remoteHost
}

func (s *Server) isIPBlocked(r *http.Request) (bool, time.Duration) {
	ip := clientIP(r)
	if ip == "" {
		return false, 0
	}
	now := time.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, exists := s.loginFailures[ip]
	if !exists || entry == nil {
		return false, 0
	}
	if !entry.LockedUntil.IsZero() {
		if now.Before(entry.LockedUntil) {
			return true, entry.LockedUntil.Sub(now)
		}
		delete(s.loginFailures, ip)
		return false, 0
	}
	return false, 0
}

const maxTrackedFailureIPs = 10000

func (s *Server) recordFailedLogin(r *http.Request) (blocked bool, remaining int, remDur time.Duration) {
	ip := clientIP(r)
	now := time.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loginFailures == nil {
		s.loginFailures = make(map[string]*LoginLockEntry)
	}
	if _, exists := s.loginFailures[ip]; !exists && len(s.loginFailures) >= maxTrackedFailureIPs {
		for k, v := range s.loginFailures {
			if v == nil || (!v.LockedUntil.IsZero() && now.After(v.LockedUntil)) || (v.LockedUntil.IsZero() && now.Sub(v.BlockedAt) > 30*time.Minute) {
				delete(s.loginFailures, k)
			}
		}
		if len(s.loginFailures) >= maxTrackedFailureIPs {
			for k, v := range s.loginFailures {
				if v == nil || v.LockedUntil.IsZero() {
					delete(s.loginFailures, k)
					break
				}
			}
		}
	}
	entry := s.loginFailures[ip]
	if entry == nil {
		entry = &LoginLockEntry{}
		s.loginFailures[ip] = entry
	}
	if !entry.LockedUntil.IsZero() && now.Before(entry.LockedUntil) {
		return true, 0, entry.LockedUntil.Sub(now)
	}
	if entry.LockedUntil.IsZero() && !entry.BlockedAt.IsZero() && now.Sub(entry.BlockedAt) > 30*time.Minute {
		entry.FailCount = 0
	}
	entry.FailCount++
	entry.BlockedAt = now
	if entry.FailCount >= maxLoginFailures {
		entry.LockedUntil = now.Add(ipBanDuration)
		return true, 0, ipBanDuration
	}
	return false, maxLoginFailures - entry.FailCount, 0
}

func (s *Server) clearFailedLogin(r *http.Request) {
	ip := clientIP(r)
	if ip == "" {
		return
	}
	s.mu.Lock()
	delete(s.loginFailures, ip)
	s.mu.Unlock()
}

func dbAESGCM() (cipher.AEAD, error) {
	keySrc := getDBAESKey()
	sum := sha256.Sum256([]byte(keySrc))
	block, err := aes.NewCipher(sum[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func encryptDBField(plain string) string {
	if plain == "" || strings.HasPrefix(plain, "enc:v1:") {
		return plain
	}
	aead, err := dbAESGCM()
	if err != nil {
		return plain
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return plain
	}
	ct := aead.Seal(nonce, nonce, []byte(plain), nil)
	return "enc:v1:" + hex.EncodeToString(ct)
}

func decryptDBField(stored string) string {
	if !strings.HasPrefix(stored, "enc:v1:") {
		return stored
	}
	rawHex := strings.TrimPrefix(stored, "enc:v1:")
	data, err := hex.DecodeString(rawHex)
	if err != nil {
		return stored
	}
	aead, err := dbAESGCM()
	if err != nil {
		return stored
	}
	ns := aead.NonceSize()
	if len(data) < ns {
		return stored
	}
	plain, err := aead.Open(nil, data[:ns], data[ns:], nil)
	if err != nil {
		return stored
	}
	return string(plain)
}

func (s *Server) sendLoginFailureAlert(ip, triedUsername string, failCount int, blocked bool, attemptTime time.Time, logID string, failReason ...string) {
	reason := "password"
	if len(failReason) > 0 && failReason[0] != "" {
		reason = failReason[0]
	}

	ts := attemptTime.Format("2006-01-02 15:04:05")
	if strings.TrimSpace(ip) == "" {
		ip = "未知 IP"
	}
	if strings.TrimSpace(triedUsername) == "" {
		triedUsername = "未填写"
	}
	if strings.TrimSpace(logID) == "" {
		logID = "未生成"
	}

	var eventTitle, mascotLine, statusText string
	switch reason {
	case "totp":
		eventTitle = "TOTP 验证失败告警"
		mascotLine = "主人注意！密码已通过但 2FA 动态验证码输入错误～"
		statusText = fmt.Sprintf("2FA 动态验证码错误（当前累计失败 %d 次）", failCount)
		if blocked {
			statusText = fmt.Sprintf("2FA 动态验证码错误（累计 %d 次，已封禁该 IP 15 分钟）", failCount)
		}
	case "change_password":
		eventTitle = "修改密码校验失败告警"
		mascotLine = "主人注意！检测到修改密码时原密码校验失败～"
		statusText = fmt.Sprintf("原密码校验失败（当前累计失败 %d 次）", failCount)
		if blocked {
			statusText = fmt.Sprintf("原密码校验失败（累计 %d 次，已封禁该 IP 15 分钟）", failCount)
		}
	case "disable_2fa":
		eventTitle = "关闭 2FA 校验失败告警"
		mascotLine = "主人注意！检测到尝试关闭 2FA 时密码校验失败～"
		statusText = fmt.Sprintf("关闭 2FA 密码校验失败（当前累计失败 %d 次）", failCount)
		if blocked {
			statusText = fmt.Sprintf("关闭 2FA 密码校验失败（累计 %d 次，已封禁该 IP 15 分钟）", failCount)
		}
	default:
		eventTitle = "登录密码错误告警"
		mascotLine = "呜呜～检测到有人输错密码尝试登录，豚宝宝立刻来报信啦！"
		statusText = fmt.Sprintf("账号或密码错误（当前累计错误 %d 次）", failCount)
		if blocked {
			statusText = fmt.Sprintf("账号或密码错误（累计 %d 次，已封禁该 IP 15 分钟）", failCount)
		}
	}

	subject := fmt.Sprintf("豚宝宝安全警报 · %s [%s]", eventTitle, logID)
	htmlBody := fmt.Sprintf(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin:0;padding:24px 12px;background-color:#fff1f2;font-family:'PingFang SC','Microsoft YaHei',-apple-system,BlinkMacSystemFont,sans-serif;color:#334155;">
  <table role="presentation" width="100%%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:24px;overflow:hidden;border:2px solid #fecdd3;box-shadow:0 10px 25px rgba(244,63,94,0.10);">
    <tr>
      <td style="background:linear-gradient(135deg,#fb7185 0%%,#f43f5e 55%%,#e11d48 100%%);padding:22px 24px;text-align:center;color:#ffffff;">
        <div style="font-size:30px;line-height:1.1;margin-bottom:6px;">⚠️</div>
        <div style="font-size:18px;font-weight:700;letter-spacing:0.5px;">豚宝宝个人财务管家 · 安全小警报</div>
        <div style="font-size:12px;opacity:0.95;margin-top:4px;">%s</div>
      </td>
    </tr>
    <tr>
      <td style="padding:22px 24px 10px 24px;">
        <div style="text-align:center;margin-bottom:16px;">
          <span style="display:inline-block;padding:6px 16px;border-radius:999px;background:#ffe4e6;color:#be123c;font-size:13px;font-weight:700;">
            🚨 告警类型：%s
          </span>
        </div>

        <table role="presentation" width="100%%" cellspacing="0" cellpadding="0" style="background:#fffafb;border:1px dashed #fda4af;border-radius:16px;padding:6px 14px;">
          <tr>
            <td style="padding:10px 6px;border-bottom:1px solid #ffe4e6;font-size:13px;color:#64748b;width:110px;">🆔 系统日志ID</td>
            <td style="padding:10px 6px;border-bottom:1px solid #ffe4e6;font-size:13px;font-weight:700;color:#e11d48;font-family:Consolas,Monaco,monospace;">%s</td>
          </tr>
          <tr>
            <td style="padding:10px 6px;border-bottom:1px solid #ffe4e6;font-size:13px;color:#64748b;">🌐 来源 IP</td>
            <td style="padding:10px 6px;border-bottom:1px solid #ffe4e6;font-size:13px;font-weight:600;color:#1e293b;font-family:Consolas,Monaco,monospace;">%s</td>
          </tr>
          <tr>
            <td style="padding:10px 6px;border-bottom:1px solid #ffe4e6;font-size:13px;color:#64748b;">⏰ 触发时间</td>
            <td style="padding:10px 6px;border-bottom:1px solid #ffe4e6;font-size:13px;font-weight:600;color:#1e293b;font-family:Consolas,Monaco,monospace;">%s</td>
          </tr>
          <tr>
            <td style="padding:10px 6px;border-bottom:1px solid #ffe4e6;font-size:13px;color:#64748b;">👤 尝试账号</td>
            <td style="padding:10px 6px;border-bottom:1px solid #ffe4e6;font-size:13px;font-weight:600;color:#1e293b;">%s</td>
          </tr>
          <tr>
            <td style="padding:10px 6px;font-size:13px;color:#64748b;">📋 告警状态</td>
            <td style="padding:10px 6px;font-size:13px;font-weight:700;color:#be123c;">%s</td>
          </tr>
        </table>

        <div style="margin-top:16px;padding:12px 14px;border-radius:14px;background:#fff1f2;border:1px solid #fecdd3;font-size:12.5px;color:#9f1239;line-height:1.6;text-align:center;">
          💡 如非本人操作请立即检查账号安全，并可按日志 ID <strong>%s</strong> 在<strong>「系统日志」</strong>或后台终端核对详情哦～
        </div>
      </td>
    </tr>
    <tr>
      <td style="padding:14px 24px 20px 24px;text-align:center;font-size:11.5px;color:#94a3b8;">
        由豚宝宝个人财务管家自动发送 · 守护你的每一笔收支
      </td>
    </tr>
  </table>
</body>
</html>`,
		htmlEscMail(mascotLine),
		htmlEscMail(eventTitle),
		htmlEscMail(logID),
		htmlEscMail(ip),
		htmlEscMail(ts),
		htmlEscMail(triedUsername),
		htmlEscMail(statusText),
		htmlEscMail(logID),
	)
	s.sendSMTPAsync(subject, htmlBody, true)
}

func htmlEscMail(s string) string {
	r := strings.NewReplacer(
		"&", "&amp;",
		"<", "&lt;",
		">", "&gt;",
		`"`, "&quot;",
		"'", "&#39;",
	)
	return r.Replace(s)
}

func (s *Server) sendSMTPAsync(subject, bodyContent string, isHTML ...bool) {
	if !envBool("SMTP_ENABLED", false) {
		return
	}
	host := strings.TrimSpace(os.Getenv("SMTP_HOST"))
	port := envInt("SMTP_PORT", 465)
	username := strings.TrimSpace(os.Getenv("SMTP_USERNAME"))
	password := os.Getenv("SMTP_PASSWORD")
	toAddr := strings.TrimSpace(os.Getenv("SMTP_TO"))
	useSSL := envBool("SMTP_USE_SSL", true)
	if host == "" || port <= 0 || toAddr == "" {
		return
	}
	fromAddr := strings.TrimSpace(os.Getenv("SMTP_FROM"))
	if fromAddr == "" {
		fromAddr = username
	}
	if fromAddr == "" {
		return
	}

	contentType := "Content-Type: text/plain; charset=UTF-8"
	if len(isHTML) > 0 && isHTML[0] {
		contentType = "Content-Type: text/html; charset=UTF-8"
	}

	encodedSubject := mime.BEncoding.Encode("UTF-8", subject)
	msgDomain := host
	if parts := strings.Split(fromAddr, "@"); len(parts) == 2 && strings.TrimSpace(parts[1]) != "" {
		msgDomain = strings.TrimSpace(parts[1])
	}
	msgID := fmt.Sprintf("<%d.%s@%s>", time.Now().UnixNano(), randomHex(6), msgDomain)

	msg := strings.Join([]string{
		fmt.Sprintf("From: %s", fromAddr),
		fmt.Sprintf("To: %s", toAddr),
		fmt.Sprintf("Subject: %s", encodedSubject),
		fmt.Sprintf("Date: %s", time.Now().Format(time.RFC1123Z)),
		fmt.Sprintf("Message-ID: %s", msgID),
		"MIME-Version: 1.0",
		contentType,
		"",
		bodyContent,
	}, "\r\n") + "\r\n"

	addr := fmt.Sprintf("%s:%d", host, port)
	var auth smtp.Auth
	if username != "" {
		auth = smtp.PlainAuth("", username, password, host)
	}

	go func() {
		var err error
		if useSSL {
			tlsCfg := &tls.Config{
				ServerName: host,
				MinVersion: tls.VersionTLS12,
			}
			conn, dialErr := tls.DialWithDialer(&net.Dialer{Timeout: 8 * time.Second}, "tcp", addr, tlsCfg)
			if dialErr != nil {
				log.Printf("[MAIL] TLS 连接邮箱服务器失败: %v", dialErr)
				return
			}
			defer conn.Close()

			c, clientErr := smtp.NewClient(conn, host)
			if clientErr != nil {
				log.Printf("[MAIL] 创建 SMTP 客户端失败: %v", clientErr)
				return
			}
			defer c.Close()

			if auth != nil {
				if authErr := c.Auth(auth); authErr != nil {
					log.Printf("[MAIL] SMTP 认证失败: %v", authErr)
					return
				}
			}
			if err = c.Mail(fromAddr); err == nil {
				if err = c.Rcpt(toAddr); err == nil {
					var wc io.WriteCloser
					if wc, err = c.Data(); err == nil {
						_, err = io.WriteString(wc, msg)
						if closeErr := wc.Close(); err == nil {
							err = closeErr
						}
					}
				}
			}
			_ = c.Quit()
		} else {
			err = smtp.SendMail(addr, auth, fromAddr, []string{toAddr}, []byte(msg))
		}
		if err != nil {
			log.Printf("[MAIL] 发送邮件通知 (%s) 至 %s 失败: %v", subject, toAddr, err)
		} else {
			log.Printf("[MAIL] 发送邮件通知 (%s) 至 %s 成功", subject, toAddr)
		}
	}()
}

func (s *Server) sendOperationNotifyMail(eventTitle, username, ip, loginAt, actionAt, logID string) {
	badgeBg := "#e0f2fe"
	badgeColor := "#0369a1"
	mascotLine := "小海豚正在认真帮主人看管小金库哦～"
	switch eventTitle {
	case "登入成功":
		badgeBg = "#dbeafe"
		badgeColor = "#1d4ed8"
		mascotLine = "欢迎主人回家！豚宝宝已经准备好继续记账啦～"
	case "收入记账":
		badgeBg = "#dcfce7"
		badgeColor = "#15803d"
		mascotLine = "叮咚～又有一笔甜甜的收入进账啦，继续加油呀！"
	case "支出记账":
		badgeBg = "#ffedd5"
		badgeColor = "#c2410c"
		mascotLine = "已帮主人记好这笔开销啦，花钱也要开心哦～"
	case "编辑账单":
		badgeBg = "#fef3c7"
		badgeColor = "#b45309"
		mascotLine = "账单信息已经帮主人修改妥当啦，随时可对照核查～"
	case "删除账单":
		badgeBg = "#ffe4e6"
		badgeColor = "#be123c"
		mascotLine = "主人删除了一笔账单记录，豚宝宝特意发信提醒确认～"
	}

	if strings.TrimSpace(loginAt) == "" {
		loginAt = actionAt
	}
	if strings.TrimSpace(ip) == "" {
		ip = "未知 IP"
	}

	subject := fmt.Sprintf("豚宝宝小信箱 · %s通知 [%s]", eventTitle, logID)
	htmlBody := fmt.Sprintf(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin:0;padding:24px 12px;background-color:#f0f9ff;font-family:'PingFang SC','Microsoft YaHei',-apple-system,BlinkMacSystemFont,sans-serif;color:#334155;">
  <table role="presentation" width="100%%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:24px;overflow:hidden;border:2px solid #bae6fd;box-shadow:0 10px 25px rgba(14,165,233,0.10);">
    <tr>
      <td style="background:linear-gradient(135deg,#38bdf8 0%%,#60a5fa 55%%,#818cf8 100%%);padding:22px 24px;text-align:center;color:#ffffff;">
        <div style="font-size:30px;line-height:1.1;margin-bottom:6px;">📃</div>
        <div style="font-size:18px;font-weight:700;letter-spacing:0.5px;">豚宝宝个人财务管家 · 贴心小通知</div>
        <div style="font-size:12px;opacity:0.92;margin-top:4px;">%s</div>
      </td>
    </tr>
    <tr>
      <td style="padding:22px 24px 10px 24px;">
        <div style="text-align:center;margin-bottom:16px;">
          <span style="display:inline-block;padding:6px 16px;border-radius:999px;background:%s;color:%s;font-size:13px;font-weight:700;">
            📌 操作类型：%s
          </span>
        </div>

        <table role="presentation" width="100%%" cellspacing="0" cellpadding="0" style="background:#f8fafc;border:1px dashed #bae6fd;border-radius:16px;padding:6px 14px;">
          <tr>
            <td style="padding:10px 6px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#64748b;width:110px;">🆔 系统日志ID</td>
            <td style="padding:10px 6px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:700;color:#0284c7;font-family:Consolas,Monaco,monospace;">%s</td>
          </tr>
          <tr>
            <td style="padding:10px 6px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#64748b;">🌐 操作 IP</td>
            <td style="padding:10px 6px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:600;color:#1e293b;font-family:Consolas,Monaco,monospace;">%s</td>
          </tr>
          <tr>
            <td style="padding:10px 6px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#64748b;">🔑 登入时间</td>
            <td style="padding:10px 6px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:600;color:#1e293b;font-family:Consolas,Monaco,monospace;">%s</td>
          </tr>
          <tr>
            <td style="padding:10px 6px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#64748b;">⏰ 操作时间</td>
            <td style="padding:10px 6px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:600;color:#1e293b;font-family:Consolas,Monaco,monospace;">%s</td>
          </tr>
          <tr>
            <td style="padding:10px 6px;font-size:13px;color:#64748b;">👤 操作账号</td>
            <td style="padding:10px 6px;font-size:13px;font-weight:600;color:#1e293b;">%s</td>
          </tr>
        </table>

        <div style="margin-top:16px;padding:12px 14px;border-radius:14px;background:#f0fdf4;border:1px solid #bbf7d0;font-size:12.5px;color:#166534;line-height:1.6;text-align:center;">
          💡 具体账单与修改详情请登录系统查看<strong>「系统日志」</strong>，或按日志 ID <strong>%s</strong> 在后台终端核对哦～
        </div>
      </td>
    </tr>
    <tr>
      <td style="padding:14px 24px 20px 24px;text-align:center;font-size:11.5px;color:#94a3b8;">
        由豚宝宝个人财务管家自动发送 · 守护你的每一笔收支
      </td>
    </tr>
  </table>
</body>
</html>`,
		htmlEscMail(mascotLine),
		badgeBg,
		badgeColor,
		htmlEscMail(eventTitle),
		htmlEscMail(logID),
		htmlEscMail(ip),
		htmlEscMail(loginAt),
		htmlEscMail(actionAt),
		htmlEscMail(username),
		htmlEscMail(logID),
	)
	s.sendSMTPAsync(subject, htmlBody, true)
}

func (s *Server) allowLoginRate(r *http.Request) bool {
	ip := clientIP(r)
	now := time.Now()
	cutoff := now.Add(-1 * time.Minute)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.loginRate == nil {
		s.loginRate = make(map[string][]time.Time)
	}
	prev := s.loginRate[ip]
	kept := prev[:0]
	for _, t := range prev {
		if t.After(cutoff) {
			kept = append(kept, t)
		}
	}
	if len(kept) >= 20 {
		s.loginRate[ip] = kept
		return false
	}
	kept = append(kept, now)
	s.loginRate[ip] = kept
	return true
}

func (s *Server) handleAuthLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		http.Redirect(w, r, "/", http.StatusFound)
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
		return
	}
	if !s.allowLoginRate(r) {
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"ok":    false,
			"error": "请求过于频繁啦，请稍等 1 分钟再试～",
		})
		return
	}
	if blocked, rem := s.isIPBlocked(r); blocked {
		mins := int(rem.Minutes()) + 1
		if mins < 1 {
			mins = 1
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          false,
			"ip_blocked":  true,
			"retry_after": int(rem.Seconds()),
			"error":       fmt.Sprintf("呜呜～你正在非法入侵他人计算机，豚宝宝已经报告主人啦！请 %d 分钟后再来～", mins),
		})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
		TOTPCode string `json:"totp_code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "哎呀，参数格式有点小迷糊～"})
		return
	}
	var username, hash, salt string
	err := s.db.QueryRow(`SELECT username, password_hash, salt FROM users WHERE id = 1`).Scan(&username, &hash, &salt)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "还没有设置管理员账号呢～"})
		return
	}
	computed := derivePasswordHash(req.Password, salt)
	if strings.TrimSpace(req.Username) != username || subtle.ConstantTimeCompare([]byte(computed), []byte(hash)) != 1 {
		blockedNow, left, _ := s.recordFailedLogin(r)
		failCount := maxLoginFailures - left
		if blockedNow {
			failCount = maxLoginFailures
		}
		failLogID := s.logOp(r, strings.TrimSpace(req.Username), "登录失败", fmt.Sprintf("账号或密码错误（累计失败 %d 次，已封禁=%v）", failCount, blockedNow))
		s.sendLoginFailureAlert(clientIP(r), strings.TrimSpace(req.Username), failCount, blockedNow, time.Now(), failLogID)
		if blockedNow {
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":         false,
				"ip_blocked": true,
				"error":      "呜呜～你正在非法入侵他人计算机，豚宝宝已经报告主人啦！已封禁该 IP 15 分钟～",
			})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":    false,
			"error": fmt.Sprintf("呀！账号或密码不对哦（还能再试 %d 次，输错 5 次豚宝宝就会封禁 15 分钟并报告主人～）", left),
		})
		return
	}
	if s.is2FAEnabled() {
		code := strings.TrimSpace(req.TOTPCode)
		if code == "" {
			writeJSON(w, http.StatusOK, map[string]any{"ok": false, "requires_2fa": true, "error": "主人开启了 2FA 盾牌，请输入 6 位动态验证码～"})
			return
		}
		secret := s.get2FASecret()
		if secret == "" || !s.verifyTOTPOnce(secret, code, time.Now()) {
			blockedNow, left, _ := s.recordFailedLogin(r)
			failCount := maxLoginFailures - left
			if blockedNow {
				failCount = maxLoginFailures
			}
			failLogID := s.logOp(r, username, "2FA验证失败", fmt.Sprintf("动态验证码错误（累计失败 %d 次，已封禁=%v）", failCount, blockedNow))
			s.sendLoginFailureAlert(clientIP(r), username, failCount, blockedNow, time.Now(), failLogID, "totp")
			if blockedNow {
				writeJSON(w, http.StatusOK, map[string]any{
					"ok":         false,
					"ip_blocked": true,
					"error":      "呜呜～你正在非法入侵他人计算机，豚宝宝已经报告主人啦！密码已通过但 TOTP 连续失败 5 次，已封禁该 IP 15 分钟～",
				})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":           false,
				"requires_2fa": true,
				"error":        fmt.Sprintf("密码验证成功，但 TOTP 验证码不对呀（还能再试 %d 次，累计失败 5 次将封禁 IP 15 分钟并报告主人～）", left),
			})
			return
		}
	}
	s.clearFailedLogin(r)
	s.setSessionCookie(w, r, username)
	s.logOp(r, username, "登入系统", "登录成功")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "username": username})
}
func (s *Server) handleAuthLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
		return
	}
	logoutUser := ""
	if sess, ok := s.getSession(r); ok {
		logoutUser = sess.Username
	}
	if c, err := r.Cookie(sessionCookieName); err == nil && c.Value != "" {
		s.mu.Lock()
		delete(s.sessions, c.Value)
		s.mu.Unlock()
	}
	s.logOp(r, logoutUser, "退出系统", "用户退出登录")
	secure := r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https"
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		Expires:  time.Unix(0, 0),
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
		Secure:   secure,
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
		return
	}
	var req struct {
		OldPassword string `json:"old_password"`
		NewPassword string `json:"new_password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "参数错误"})
		return
	}
	if len(req.NewPassword) < 6 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "新密码不能少于 6 位"})
		return
	}
	var username, hash, salt string
	if err := s.db.QueryRow(`SELECT username, password_hash, salt FROM users WHERE id = 1`).Scan(&username, &hash, &salt); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "用户不存在"})
		return
	}
	if subtle.ConstantTimeCompare([]byte(derivePasswordHash(req.OldPassword, salt)), []byte(hash)) != 1 {
		blockedNow, left, _ := s.recordFailedLogin(r)
		failCount := maxLoginFailures - left
		if blockedNow {
			failCount = maxLoginFailures
		}
		failLogID := s.logOp(r, username, "修改密码失败", fmt.Sprintf("修改密码时原密码校验失败（累计失败 %d 次，已封禁=%v）", failCount, blockedNow))
		s.sendLoginFailureAlert(clientIP(r), username, failCount, blockedNow, time.Now(), failLogID, "change_password")
		if blockedNow {
			writeJSON(w, http.StatusTooManyRequests, map[string]any{"error": "密码连续错误 5 次，该 IP 已被封禁 15 分钟"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": fmt.Sprintf("原密码不正确（还可尝试 %d 次）", left)})
		return
	}
	s.clearFailedLogin(r)
	newSalt := randomHex(16)
	newHash := derivePasswordHash(req.NewPassword, newSalt)
	now := time.Now().Format("2006-01-02 15:04:05")
	_, _ = s.db.Exec(`UPDATE users SET password_hash=?, salt=?, updated_at=? WHERE id = 1`, newHash, newSalt, now)
	s.logOp(r, username, "修改密码", "修改了登录密码")

	// Invalidate all old sessions & issue fresh session
	s.mu.Lock()
	s.sessions = make(map[string]Session)
	s.mu.Unlock()
	s.setSessionCookie(w, r, username)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}


// ---------- TOTP 2FA Helpers & APIs ----------

func (s *Server) getSettingVal(key string) string {
	var v string
	_ = s.db.QueryRow(`SELECT value FROM settings WHERE key = ?`, key).Scan(&v)
	return decryptDBField(v)
}

func (s *Server) setSettingVal(key, val string) {
	encVal := encryptDBField(val)
	_, _ = s.db.Exec(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, encVal)
}

func (s *Server) is2FAEnabled() bool {
	return s.getSettingVal("totp_enabled") == "1" && s.get2FASecret() != ""
}

func (s *Server) get2FASecret() string {
	return strings.TrimSpace(s.getSettingVal("totp_secret"))
}

func generateTOTPSecret() string {
	raw := make([]byte, 20)
	_, _ = rand.Read(raw)
	return strings.TrimRight(base32.StdEncoding.EncodeToString(raw), "=")
}

func computeTOTPAt(secretBase32 string, counter int64) string {
	padded := strings.ToUpper(strings.TrimSpace(secretBase32))
	if rem := len(padded) % 8; rem != 0 {
		padded += strings.Repeat("=", 8-rem)
	}
	key, err := base32.StdEncoding.DecodeString(padded)
	if err != nil || len(key) == 0 {
		return ""
	}
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], uint64(counter))
	mac := hmac.New(sha1.New, key)
	_, _ = mac.Write(buf[:])
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	binCode := (int(sum[offset]&0x7f) << 24) |
		(int(sum[offset+1]&0xff) << 16) |
		(int(sum[offset+2]&0xff) << 8) |
		(int(sum[offset+3]) & 0xff)
	otp := binCode % 1000000
	return fmt.Sprintf("%06d", otp)
}

func verifyTOTPCode(secretBase32, code string, now time.Time) (int64, bool) {
	clean := strings.TrimSpace(code)
	if len(clean) != 6 {
		return 0, false
	}
	step := now.Unix() / 30
	for delta := int64(-1); delta <= 1; delta++ {
		cand := step + delta
		if computeTOTPAt(secretBase32, cand) == clean {
			return cand, true
		}
	}
	return 0, false
}

func (s *Server) verifyTOTPOnce(secretBase32, code string, now time.Time) bool {
	matchedStep, ok := verifyTOTPCode(secretBase32, code, now)
	if !ok {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if matchedStep <= s.lastTOTPStep {
		return false
	}
	s.lastTOTPStep = matchedStep
	return true
}

func (s *Server) handle2FAStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"enabled": s.is2FAEnabled(),
	})
}

func (s *Server) handle2FAGenerate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
		return
	}
	secret := generateTOTPSecret()
	s.setSettingVal("totp_pending_secret", secret)
	var username string
	_ = s.db.QueryRow(`SELECT username FROM users WHERE id = 1`).Scan(&username)
	if username == "" {
		username = "admin"
	}
	issuer := "DolphinFinance"
	uri := fmt.Sprintf("otpauth://totp/%s:%s?secret=%s&issuer=%s&algorithm=SHA1&digits=6&period=30", issuer, username, secret, issuer)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"secret":  secret,
		"otpauth": uri,
		"account": username,
		"issuer":  issuer,
	})
}

func (s *Server) handle2FAEnable(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
		return
	}
	var req struct {
		Secret string `json:"secret"`
		Code   string `json:"code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "参数错误"})
		return
	}
	// 强制只信任服务端生成的待绑定密钥，忽略客户端传入的 secret
	secret := strings.TrimSpace(s.getSettingVal("totp_pending_secret"))
	if secret == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请先生成 2FA 密钥"})
		return
	}
	if !s.verifyTOTPOnce(secret, req.Code, time.Now()) {
		blockedNow, left, _ := s.recordFailedLogin(r)
		if sess, ok := s.getSession(r); ok {
			s.logOp(r, sess.Username, "开启2FA失败", fmt.Sprintf("开启 2FA 验证码校验失败（剩余尝试 %d 次，已封禁=%v）", left, blockedNow))
		}
		if blockedNow {
			writeJSON(w, http.StatusTooManyRequests, map[string]any{"error": "验证连续错误 5 次，该 IP 已被封禁 15 分钟"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": fmt.Sprintf("6 位验证码无效或已被使用，请核对验证器时间后重试（还可尝试 %d 次）", left)})
		return
	}
	s.clearFailedLogin(r)
	s.setSettingVal("totp_secret", secret)
	s.setSettingVal("totp_enabled", "1")
	s.setSettingVal("totp_pending_secret", "")
	if sess, ok := s.getSession(r); ok { s.logOp(r, sess.Username, "开启2FA", "启用了双因素动态验证码") }
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "enabled": true})
}

func (s *Server) handle2FADisable(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
		return
	}
	var req struct {
		Password string `json:"password"`
		TOTPCode string `json:"totp_code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "参数错误"})
		return
	}
	var username, hash, salt string
	if err := s.db.QueryRow(`SELECT username, password_hash, salt FROM users WHERE id = 1`).Scan(&username, &hash, &salt); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "用户不存在"})
		return
	}
	if req.Password == "" || subtle.ConstantTimeCompare([]byte(derivePasswordHash(req.Password, salt)), []byte(hash)) != 1 {
		blockedNow, left, _ := s.recordFailedLogin(r)
		failCount := maxLoginFailures - left
		if blockedNow {
			failCount = maxLoginFailures
		}
		failLogID := s.logOp(r, username, "关闭2FA失败", fmt.Sprintf("关闭 2FA 时当前密码校验失败（累计失败 %d 次，已封禁=%v）", failCount, blockedNow))
		s.sendLoginFailureAlert(clientIP(r), username, failCount, blockedNow, time.Now(), failLogID, "disable_2fa")
		if blockedNow {
			writeJSON(w, http.StatusTooManyRequests, map[string]any{"error": "验证连续错误 5 次，该 IP 已被封禁 15 分钟"})
			return
		}
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": fmt.Sprintf("当前登录密码错误（还可尝试 %d 次）", left)})
		return
	}
	if s.is2FAEnabled() {
		secret := s.get2FASecret()
		code := strings.TrimSpace(req.TOTPCode)
		if secret == "" || !s.verifyTOTPOnce(secret, code, time.Now()) {
			blockedNow, left, _ := s.recordFailedLogin(r)
			failCount := maxLoginFailures - left
			if blockedNow {
				failCount = maxLoginFailures
			}
			failLogID := s.logOp(r, username, "关闭2FA失败", fmt.Sprintf("关闭 2FA 时动态验证码校验失败（累计失败 %d 次，已封禁=%v）", failCount, blockedNow))
			s.sendLoginFailureAlert(clientIP(r), username, failCount, blockedNow, time.Now(), failLogID, "disable_2fa")
			if blockedNow {
				writeJSON(w, http.StatusTooManyRequests, map[string]any{"error": "验证连续错误 5 次，该 IP 已被封禁 15 分钟"})
				return
			}
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": fmt.Sprintf("6 位动态验证码无效或已被使用（还可尝试 %d 次）", left)})
			return
		}
	}
	s.clearFailedLogin(r)
	s.setSettingVal("totp_enabled", "0")
	s.setSettingVal("totp_secret", "")
	s.setSettingVal("totp_pending_secret", "")
	s.mu.Lock()
	s.lastTOTPStep = 0
	s.mu.Unlock()
	if sess, ok := s.getSession(r); ok { s.logOp(r, sess.Username, "关闭2FA", "关闭了双因素动态验证码") }
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "enabled": false})
}

// ---------- Overview & Budget ----------

func (s *Server) handleOverview(w http.ResponseWriter, r *http.Request) {
	month := strings.TrimSpace(r.URL.Query().Get("month"))
	if month == "" {
		month = time.Now().Format("2006-01")
	} else if month != "all" {
		if _, err := time.Parse("2006-01", month); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "月份格式无效，请使用 YYYY-MM"})
			return
		}
	}

	var monthIncome, monthExpense float64
	if month == "all" {
		_ = s.db.QueryRow(`SELECT COALESCE(SUM(amount), 0) FROM transactions WHERE type = 'income'`).Scan(&monthIncome)
		_ = s.db.QueryRow(`SELECT COALESCE(SUM(amount), 0) FROM transactions WHERE type = 'expense'`).Scan(&monthExpense)
	} else {
		like := month + "%"
		_ = s.db.QueryRow(`SELECT COALESCE(SUM(amount), 0) FROM transactions WHERE type = 'income' AND tx_date LIKE ?`, like).Scan(&monthIncome)
		_ = s.db.QueryRow(`SELECT COALESCE(SUM(amount), 0) FROM transactions WHERE type = 'expense' AND tx_date LIKE ?`, like).Scan(&monthExpense)
	}

	// Net worth across all accounts
	var totalInit, totalInc, totalExp float64
	_ = s.db.QueryRow(`SELECT COALESCE(SUM(initial_balance), 0) FROM accounts`).Scan(&totalInit)
	_ = s.db.QueryRow(`SELECT COALESCE(SUM(amount), 0) FROM transactions WHERE type = 'income'`).Scan(&totalInc)
	_ = s.db.QueryRow(`SELECT COALESCE(SUM(amount), 0) FROM transactions WHERE type = 'expense'`).Scan(&totalExp)
	netWorth := totalInit + totalInc - totalExp

	// Monthly budget (via getSettingVal to transparently decrypt AES-encrypted value)
	budgetStr := s.getSettingVal("monthly_budget")
	budget, _ := strconv.ParseFloat(budgetStr, 64)
	budget = roundMoney(budget)
	monthIncome = roundMoney(monthIncome)
	monthExpense = roundMoney(monthExpense)
	netWorth = roundMoney(netWorth)

	// Expense breakdown by category
	var rows *sql.Rows
	var err error
	if month == "all" {
		rows, err = s.db.Query(`SELECT category, COALESCE(SUM(amount), 0) as total FROM transactions WHERE type = 'expense' GROUP BY category ORDER BY total DESC`)
	} else {
		rows, err = s.db.Query(`SELECT category, COALESCE(SUM(amount), 0) as total FROM transactions WHERE type = 'expense' AND tx_date LIKE ? GROUP BY category ORDER BY total DESC`, month+"%")
	}
	catStats := make([]CategoryStat, 0)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var cs CategoryStat
			if rows.Scan(&cs.Category, &cs.Amount) == nil {
				if monthExpense > 0 {
					cs.Percent = (cs.Amount / monthExpense) * 100
				}
				catStats = append(catStats, cs)
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"month":          month,
		"income":         monthIncome,
		"expense":        monthExpense,
		"balance":        roundMoney(monthIncome - monthExpense),
		"net_worth":      netWorth,
		"monthly_budget": budget,
		"expense_cats":   catStats,
	})
}

func (s *Server) handleBudget(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
		return
	}
	var req struct {
		Budget float64 `json:"budget"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || !validMoney(req.Budget) || req.Budget < 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "预算金额无效"})
		return
	}
	req.Budget = roundMoney(req.Budget)
	s.setSettingVal("monthly_budget", fmt.Sprintf("%.2f", req.Budget))
	if sess, ok := s.getSession(r); ok { s.logOp(r, sess.Username, "修改预算", fmt.Sprintf("设置月度预算为 %.2f 元", req.Budget)) }
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}


func (s *Server) handleMonth30DayStats(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
		return
	}
	txType := strings.TrimSpace(r.URL.Query().Get("type"))
	if txType != "income" && txType != "expense" {
		txType = "income"
	}
	monthStr := strings.TrimSpace(r.URL.Query().Get("month"))
	if monthStr == "" || monthStr == "all" {
		monthStr = time.Now().Format("2006-01")
	}
	parsedMonth, err := time.Parse("2006-01", monthStr)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "月份格式无效"})
		return
	}
	daysInMonth := time.Date(parsedMonth.Year(), parsedMonth.Month()+1, 0, 0, 0, 0, 0, time.UTC).Day()
	if daysInMonth < 28 || daysInMonth > 31 {
		daysInMonth = 31
	}

	days := make([]string, daysInMonth)
	for d := 1; d <= daysInMonth; d++ {
		days[d-1] = fmt.Sprintf("%02d日", d)
	}

	type Cat30D struct {
		Category string    `json:"category"`
		Icon     string    `json:"icon"`
		Days     []string  `json:"days"`
		Amounts  []float64 `json:"amounts"`
		Costs    []float64 `json:"costs"`
		Extras   []float64 `json:"extras"`
		Profits  []float64 `json:"profits"`
		TotalAmt float64   `json:"total_amount"`
		TotalExt float64   `json:"total_extra"`
		TotalPft float64   `json:"total_profit"`
	}

	catOrder := make([]string, 0)
	catIconMap := make(map[string]string)
	catRows, err := s.db.Query(`SELECT name, icon FROM categories WHERE type = ? ORDER BY COALESCE(sort_order, id) ASC, id ASC`, txType)
	if err == nil {
		defer catRows.Close()
		for catRows.Next() {
			var cname, cicon string
			if catRows.Scan(&cname, &cicon) == nil && strings.TrimSpace(cname) != "" {
				catOrder = append(catOrder, cname)
				if strings.TrimSpace(cicon) == "" {
					cicon = "💰"
				}
				catIconMap[cname] = cicon
			}
		}
	}

	seenCat := make(map[string]bool)
	for _, n := range catOrder {
		seenCat[n] = true
	}

	txRows, err := s.db.Query(`
		SELECT category, tx_date, COALESCE(amount, 0), COALESCE(cost, 0), COALESCE(extra_amount, 0)
		FROM transactions
		WHERE type = ? AND tx_date LIKE ?`, txType, monthStr+"-%")
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	defer txRows.Close()

	type dAgg struct {
		amt   float64
		cost  float64
		extra float64
	}
	agg := make(map[string][31]dAgg)

	var shareMap map[string]float64
	if rawRates := strings.TrimSpace(r.URL.Query().Get("rates")); rawRates != "" {
		_ = json.Unmarshal([]byte(rawRates), &shareMap)
	}

	for txRows.Next() {
		var cat, dt string
		var amt, cost, extra float64
		if txRows.Scan(&cat, &dt, &amt, &cost, &extra) == nil {
			cat = strings.TrimSpace(cat)
			if cat == "" {
				cat = "未分类"
			}
			normDate := normalizeTxDate(dt)
			if len(normDate) < 10 || normDate[:7] != monthStr {
				continue
			}
			dIdx, dErr := strconv.Atoi(normDate[8:10])
			if dErr != nil || dIdx < 1 || dIdx > daysInMonth {
				continue
			}
			if !seenCat[cat] {
				seenCat[cat] = true
				catOrder = append(catOrder, cat)
				catIconMap[cat] = "💰"
			}
			arr := agg[cat]
			cur := arr[dIdx-1]
			cur.amt += amt
			cur.cost += cost
			cur.extra += extra
			arr[dIdx-1] = cur
			agg[cat] = arr
		}
	}

	items := make([]Cat30D, 0, len(catOrder))
	for _, cname := range catOrder {
		arr := agg[cname]
		amts := make([]float64, daysInMonth)
		costs := make([]float64, daysInMonth)
		extras := make([]float64, daysInMonth)
		pfts := make([]float64, daysInMonth)
		var sumAmt, sumExt, sumPft float64
		ratePct := 0.0
		if shareMap != nil {
			if rv, ok := shareMap[cname]; ok && rv >= 0 && rv <= 100 {
				ratePct = rv
			}
		}
		for i := 0; i < daysInMonth; i++ {
			a := roundMoney(arr[i].amt)
			c := roundMoney(arr[i].cost)
			e := roundMoney(arr[i].extra)
			shareAmt := arr[i].amt * (ratePct / 100.0)
			p := roundMoney(arr[i].amt - arr[i].cost - shareAmt)
			amts[i] = a
			costs[i] = c
			extras[i] = e
			pfts[i] = p
			sumAmt += a
			sumExt += e
			sumPft += p
		}
		items = append(items, Cat30D{
			Category: cname,
			Icon:     catIconMap[cname],
			Days:     days,
			Amounts:  amts,
			Costs:    costs,
			Extras:   extras,
			Profits:  pfts,
			TotalAmt: roundMoney(sumAmt),
			TotalExt: roundMoney(sumExt),
			TotalPft: roundMoney(sumPft),
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"month": monthStr,
		"type":  txType,
		"days":  days,
		"items": items,
	})
}

func (s *Server) handleIncome12MonthStats(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
		return
	}
	txType := strings.TrimSpace(r.URL.Query().Get("type"))
	if txType != "income" && txType != "expense" {
		txType = "income"
	}
	yearStr := strings.TrimSpace(r.URL.Query().Get("year"))
	var year int
	if yearStr == "" {
		year = time.Now().Year()
	} else {
		y, err := strconv.Atoi(yearStr)
		if err != nil || y < 1970 || y > 2100 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "年份参数无效"})
			return
		}
		year = y
	}

	months := make([]string, 12)
	for m := 1; m <= 12; m++ {
		months[m-1] = fmt.Sprintf("%04d-%02d", year, m)
	}

	type Cat12M struct {
		Category string    `json:"category"`
		Icon     string    `json:"icon"`
		Months   []string  `json:"months"`
		Amounts  []float64 `json:"amounts"`
		Costs    []float64 `json:"costs"`
		Extras   []float64 `json:"extras"`
		Profits  []float64 `json:"profits"`
		TotalAmt float64   `json:"total_amount"`
		TotalExt float64   `json:"total_extra"`
		TotalPft float64   `json:"total_profit"`
	}

	catOrder := make([]string, 0)
	catIconMap := make(map[string]string)
	catRows, err := s.db.Query(`SELECT name, icon FROM categories WHERE type = ? ORDER BY COALESCE(sort_order, id) ASC, id ASC`, txType)
	if err == nil {
		defer catRows.Close()
		for catRows.Next() {
			var cname, cicon string
			if catRows.Scan(&cname, &cicon) == nil && strings.TrimSpace(cname) != "" {
				catOrder = append(catOrder, cname)
				if strings.TrimSpace(cicon) == "" {
					cicon = "💰"
				}
				catIconMap[cname] = cicon
			}
		}
	}

	seenCat := make(map[string]bool)
	for _, n := range catOrder {
		seenCat[n] = true
	}

	// Query all income transactions in the target year and aggregate by month + category
	txRows, err := s.db.Query(`
		SELECT category, tx_date, COALESCE(amount, 0), COALESCE(cost, 0), COALESCE(extra_amount, 0)
		FROM transactions
		WHERE type = ? AND tx_date LIKE ?`, txType, fmt.Sprintf("%04d-%%", year))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	defer txRows.Close()

	// map[category][monthIndex(0..11)] -> {amt, cost, extra}
	type mAgg struct {
		amt   float64
		cost  float64
		extra float64
	}
	agg := make(map[string][12]mAgg)

	var shareMap map[string]float64
	if rawRates := strings.TrimSpace(r.URL.Query().Get("rates")); rawRates != "" {
		_ = json.Unmarshal([]byte(rawRates), &shareMap)
	}

	for txRows.Next() {
		var cat, dt string
		var amt, cost, extra float64
		if txRows.Scan(&cat, &dt, &amt, &cost, &extra) == nil {
			cat = strings.TrimSpace(cat)
			if cat == "" {
				cat = "未分类"
			}
			normDate := normalizeTxDate(dt)
			if len(normDate) < 7 || normDate[:4] != fmt.Sprintf("%04d", year) {
				continue
			}
			mIdx, mErr := strconv.Atoi(normDate[5:7])
			if mErr != nil || mIdx < 1 || mIdx > 12 {
				continue
			}
			if !seenCat[cat] {
				seenCat[cat] = true
				catOrder = append(catOrder, cat)
				catIconMap[cat] = "💰"
			}
			arr := agg[cat]
			cur := arr[mIdx-1]
			cur.amt += amt
			cur.cost += cost
			cur.extra += extra
			arr[mIdx-1] = cur
			agg[cat] = arr
		}
	}

	items := make([]Cat12M, 0, len(catOrder))
	for _, cname := range catOrder {
		arr := agg[cname]
		amts := make([]float64, 12)
		costs := make([]float64, 12)
		extras := make([]float64, 12)
		pfts := make([]float64, 12)
		var sumAmt, sumExt, sumPft float64
		ratePct := 0.0
		if shareMap != nil {
			if rv, ok := shareMap[cname]; ok && rv >= 0 && rv <= 100 {
				ratePct = rv
			}
		}
		for i := 0; i < 12; i++ {
			a := roundMoney(arr[i].amt)
			c := roundMoney(arr[i].cost)
			e := roundMoney(arr[i].extra)
			shareAmt := arr[i].amt * (ratePct / 100.0)
			p := roundMoney(arr[i].amt - arr[i].cost - shareAmt)
			amts[i] = a
			costs[i] = c
			extras[i] = e
			pfts[i] = p
			sumAmt += a
			sumExt += e
			sumPft += p
		}
		items = append(items, Cat12M{
			Category: cname,
			Icon:     catIconMap[cname],
			Months:   months,
			Amounts:  amts,
			Costs:    costs,
			Extras:   extras,
			Profits:  pfts,
			TotalAmt: roundMoney(sumAmt),
			TotalExt: roundMoney(sumExt),
			TotalPft: roundMoney(sumPft),
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"year":   year,
		"type":   txType,
		"months": months,
		"items":  items,
	})
}

func (s *Server) handleCategoryStats(w http.ResponseWriter, r *http.Request) {
	dateStr := strings.TrimSpace(r.URL.Query().Get("date"))
	month := strings.TrimSpace(r.URL.Query().Get("month"))
	if dateStr != "" {
		norm := normalizeTxDate(dateStr)
		if norm == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "日期格式无效，请使用 YYYY-MM-DD"})
			return
		}
		dateStr = norm
		month = norm[:7]
	} else if month == "" {
		month = time.Now().Format("2006-01")
	} else {
		if _, err := time.Parse("2006-01", month); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "月份格式无效，请使用 YYYY-MM"})
			return
		}
	}
	txType := strings.TrimSpace(r.URL.Query().Get("type"))
	if txType != "income" && txType != "expense" {
		txType = "income"
	}

	type CatMonthlyStat struct {
		Category    string  `json:"category"`
		Amount      float64 `json:"amount"`
		Cost        float64 `json:"cost"`
		ExtraAmount float64 `json:"extra_amount"`
		Count       int     `json:"count"`
	}

	like := month + "%"
	if dateStr != "" {
		like = dateStr + "%"
	}
	rows, err := s.db.Query(`
		SELECT category, COALESCE(SUM(amount), 0), COALESCE(SUM(COALESCE(cost, 0)), 0), COALESCE(SUM(COALESCE(extra_amount, 0)), 0), COUNT(*)
		FROM transactions
		WHERE type = ? AND tx_date LIKE ?
		GROUP BY category
		ORDER BY SUM(amount) DESC`, txType, like)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	defer rows.Close()

	items := make([]CatMonthlyStat, 0)
	var totalAmount, totalCost, totalExtra float64
	var totalCount int
	for rows.Next() {
		var it CatMonthlyStat
		if rows.Scan(&it.Category, &it.Amount, &it.Cost, &it.ExtraAmount, &it.Count) == nil {
			totalAmount += it.Amount
			totalCost += it.Cost
			totalExtra += it.ExtraAmount
			totalCount += it.Count
			items = append(items, it)
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"month":        month,
		"type":         txType,
		"total_amount": totalAmount,
		"total_cost":   totalCost,
		"total_extra":  totalExtra,
		"total_count":  totalCount,
		"items":        items,
	})
}

// ---------- Accounts CRUD ----------

func (s *Server) handleAccounts(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		rows, err := s.db.Query(`
			SELECT a.id, a.name, a.icon, a.initial_balance, a.created_at,
			       a.initial_balance
			       + COALESCE((SELECT SUM(t.amount) FROM transactions t WHERE t.account_id = a.id AND t.type = 'income'), 0)
			       - COALESCE((SELECT SUM(t.amount) FROM transactions t WHERE t.account_id = a.id AND t.type = 'expense'), 0)
			FROM accounts a ORDER BY a.id ASC`)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		defer rows.Close()
		items := make([]Account, 0)
		for rows.Next() {
			var a Account
			if rows.Scan(&a.ID, &a.Name, &a.Icon, &a.InitialBalance, &a.CreatedAt, &a.CurrentBalance) == nil {
				items = append(items, a)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items})

	case http.MethodPost:
		var req Account
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "参数错误"})
			return
		}
		req.Name = strings.TrimSpace(req.Name)
		req.Icon = strings.TrimSpace(req.Icon)
		if req.Name == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "账户名称不能为空"})
			return
		}
		if !validMoney(req.InitialBalance) {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "初始余额无效"})
			return
		}
		req.InitialBalance = roundMoney(req.InitialBalance)
		if req.Icon == "" {
			req.Icon = "💳"
		}
		now := time.Now().Format("2006-01-02 15:04:05")
		res, err := s.db.Exec(`INSERT INTO accounts (name, icon, initial_balance, created_at) VALUES (?, ?, ?, ?)`, req.Name, req.Icon, req.InitialBalance, now)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "账户名称已存在或创建失败"})
			return
		}
		id, _ := res.LastInsertId()
		req.ID = id
		if sess, ok := s.getSession(r); ok { s.logOp(r, sess.Username, "新增账户", fmt.Sprintf("新增账户「%s」(图标 %s，初始余额 %.2f)", req.Name, req.Icon, req.InitialBalance)) }
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "item": req})

	case http.MethodPut:
		var req struct {
			ID   int64  `json:"id"`
			Icon string `json:"icon"`
			Name string `json:"name"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ID <= 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "参数错误"})
			return
		}
		icon := strings.TrimSpace(req.Icon)
		name := strings.TrimSpace(req.Name)
		var updRes sql.Result
		var updErr error
		if name != "" && icon != "" {
			updRes, updErr = s.db.Exec(`UPDATE accounts SET name = ?, icon = ? WHERE id = ?`, name, icon, req.ID)
			if updErr != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "账户名称已存在"})
				return
			}
		} else if icon != "" {
			updRes, updErr = s.db.Exec(`UPDATE accounts SET icon = ? WHERE id = ?`, icon, req.ID)
			if updErr != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "修改账户失败: " + updErr.Error()})
				return
			}
		} else if name != "" {
			updRes, updErr = s.db.Exec(`UPDATE accounts SET name = ? WHERE id = ?`, name, req.ID)
			if updErr != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "账户名称已存在"})
				return
			}
		} else {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请提供要修改的账户名称或图标"})
			return
		}
		if aff, _ := updRes.RowsAffected(); aff == 0 {
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "账户不存在"})
			return
		}
		if sess, ok := s.getSession(r); ok { s.logOp(r, sess.Username, "修改账户", fmt.Sprintf("修改账户 #%d（名称=%s，图标=%s）", req.ID, name, icon)) }
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})

	case http.MethodDelete:
		id, err := strconv.ParseInt(strings.TrimSpace(r.URL.Query().Get("id")), 10, 64)
		if err != nil || id <= 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "无效的账户 ID"})
			return
		}
		var txCnt int
		_ = s.db.QueryRow(`SELECT COUNT(*) FROM transactions WHERE account_id = ?`, id).Scan(&txCnt)
		if txCnt > 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "该账户下已有账单记录，无法删除"})
			return
		}
		delRes, err := s.db.Exec(`DELETE FROM accounts WHERE id = ?`, id)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "删除账户失败: " + err.Error()})
			return
		}
		if aff, _ := delRes.RowsAffected(); aff == 0 {
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "账户不存在"})
			return
		}
		if sess, ok := s.getSession(r); ok { s.logOp(r, sess.Username, "删除账户", fmt.Sprintf("删除了账户 #%d", id)) }
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})

	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
	}
}


// ---------- Categories CRUD ----------

func (s *Server) handleCategories(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		ctype := strings.TrimSpace(r.URL.Query().Get("type"))
		var rows *sql.Rows
		var err error
		if ctype == "income" || ctype == "expense" {
			rows, err = s.db.Query(`SELECT id, type, name, icon, COALESCE(sort_order, id), created_at FROM categories WHERE type = ? ORDER BY COALESCE(sort_order, id) ASC, id ASC`, ctype)
		} else {
			rows, err = s.db.Query(`SELECT id, type, name, icon, COALESCE(sort_order, id), created_at FROM categories ORDER BY type ASC, COALESCE(sort_order, id) ASC, id ASC`)
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		defer rows.Close()
		items := make([]Category, 0)
		for rows.Next() {
			var c Category
			if rows.Scan(&c.ID, &c.Type, &c.Name, &c.Icon, &c.SortOrder, &c.CreatedAt) == nil {
				items = append(items, c)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items})

	case http.MethodPost:
		var req Category
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "参数错误"})
			return
		}
		req.Name = strings.TrimSpace(req.Name)
		req.Icon = strings.TrimSpace(req.Icon)
		if req.Type != "income" && req.Type != "expense" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "无效的分类类型"})
			return
		}
		if req.Name == "" || req.Name == "全部" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "分类名称不能为空"})
			return
		}
		if req.Icon == "" {
			if req.Type == "income" {
				req.Icon = "💰"
			} else {
				req.Icon = "🏷️"
			}
		}
		var maxSort int
		_ = s.db.QueryRow(`SELECT COALESCE(MAX(COALESCE(sort_order, id)), 0) FROM categories WHERE type = ?`, req.Type).Scan(&maxSort)
		req.SortOrder = maxSort + 1
		now := time.Now().Format("2006-01-02 15:04:05")
		res, err := s.db.Exec(`INSERT INTO categories (type, name, icon, sort_order, created_at) VALUES (?, ?, ?, ?, ?)`, req.Type, req.Name, req.Icon, req.SortOrder, now)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "该分类已存在"})
			return
		}
		id, _ := res.LastInsertId()
		req.ID = id
		req.CreatedAt = now
		if sess, ok := s.getSession(r); ok { catTypeCN := "支出"; if req.Type == "income" { catTypeCN = "收入" }; s.logOp(r, sess.Username, "新建分类", fmt.Sprintf("新建%s分类 [分类ID=#%d] | 名称=%s | 图标=%s", catTypeCN, req.ID, req.Name, req.Icon)) }
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "item": req})

	case http.MethodPut:
		var payload struct {
			Action string  `json:"action"`
			ID     int64   `json:"id"`
			Icon   string  `json:"icon"`
			Name   string  `json:"name"`
			IDs    []int64 `json:"ids"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "参数错误"})
			return
		}
		if payload.Action == "reorder" {
			tx, err := s.db.Begin()
			if err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
				return
			}
			for idx, cid := range payload.IDs {
				if cid > 0 {
					_, _ = tx.Exec(`UPDATE categories SET sort_order = ? WHERE id = ?`, idx+1, cid)
				}
			}
			if err := tx.Commit(); err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
				return
			}
			if sess, ok := s.getSession(r); ok { s.logOp(r, sess.Username, "调整分类排序", fmt.Sprintf("调整了 %d 个分类的顺序", len(payload.IDs))) }
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
			return
		}
		if payload.ID <= 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "无效的分类 ID"})
			return
		}
		icon := strings.TrimSpace(payload.Icon)
		name := strings.TrimSpace(payload.Name)
		if name != "" && name != "全部" {
			var oldName, ctype string
			if err := s.db.QueryRow(`SELECT type, name FROM categories WHERE id = ?`, payload.ID).Scan(&ctype, &oldName); err == nil {
				tx, txErr := s.db.Begin()
				if txErr != nil {
					writeJSON(w, http.StatusInternalServerError, map[string]any{"error": txErr.Error()})
					return
				}
				if icon == "" {
					_, err = tx.Exec(`UPDATE categories SET name = ? WHERE id = ?`, name, payload.ID)
				} else {
					_, err = tx.Exec(`UPDATE categories SET name = ?, icon = ? WHERE id = ?`, name, icon, payload.ID)
				}
				if err != nil {
					_ = tx.Rollback()
					writeJSON(w, http.StatusBadRequest, map[string]any{"error": "分类名称冲突"})
					return
				}
				if oldName != "" && oldName != name {
					if _, err = tx.Exec(`UPDATE transactions SET category = ? WHERE type = ? AND category = ?`, name, ctype, oldName); err != nil {
						_ = tx.Rollback()
						writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
						return
					}
				}
				if err = tx.Commit(); err != nil {
					writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
					return
				}
			}
		} else if icon != "" {
			if _, err := s.db.Exec(`UPDATE categories SET icon = ? WHERE id = ?`, icon, payload.ID); err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
				return
			}
		}
		if sess, ok := s.getSession(r); ok { s.logOp(r, sess.Username, "修改分类", fmt.Sprintf("修改分类 #%d（名称=%s，图标=%s）", payload.ID, name, icon)) }
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})

	case http.MethodDelete:
		id, err := strconv.ParseInt(strings.TrimSpace(r.URL.Query().Get("id")), 10, 64)
		if err != nil || id <= 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "无效的分类 ID"})
			return
		}
		delRes, err := s.db.Exec(`DELETE FROM categories WHERE id = ?`, id)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "删除分类失败: " + err.Error()})
			return
		}
		if aff, _ := delRes.RowsAffected(); aff == 0 {
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "分类不存在"})
			return
		}
		if sess, ok := s.getSession(r); ok { s.logOp(r, sess.Username, "删除分类", fmt.Sprintf("删除了分类 #%d", id)) }
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})

	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
	}
}

// ---------- Transactions CRUD ----------

func (s *Server) buildTxSQLFilter(r *http.Request) (string, []any, string) {
	month := strings.TrimSpace(r.URL.Query().Get("month"))
	txType := strings.TrimSpace(r.URL.Query().Get("type"))
	category := strings.TrimSpace(r.URL.Query().Get("category"))
	accountID := strings.TrimSpace(r.URL.Query().Get("account_id"))
	q := strings.TrimSpace(r.URL.Query().Get("q"))

	var conds []string
	var args []any
	if month != "" && month != "all" {
		conds = append(conds, "t.tx_date LIKE ?")
		args = append(args, month+"%")
	}
	if txType == "income" || txType == "expense" {
		conds = append(conds, "t.type = ?")
		args = append(args, txType)
	}
	if category != "" && category != "全部" {
		conds = append(conds, "t.category = ?")
		args = append(args, category)
	}
	if aid, err := strconv.ParseInt(accountID, 10, 64); err == nil && aid > 0 {
		conds = append(conds, "t.account_id = ?")
		args = append(args, aid)
	}
	if len(conds) == 0 {
		return "", args, q
	}
	return " WHERE " + strings.Join(conds, " AND "), args, q
}

func txMatchesQuery(t Transaction, qLower string) bool {
	if qLower == "" {
		return true
	}
	fields := []string{t.Category, t.AccountName, t.Remark, t.CustomerName, t.CustomerPhone, t.CustomerAddress}
	for _, f := range fields {
		if strings.Contains(strings.ToLower(f), qLower) {
			return true
		}
	}
	return false
}

func normalizeTxDate(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Now().Format("2006-01-02")
	}
	s = strings.ReplaceAll(s, "/", "-")
	s = strings.ReplaceAll(s, ".", "-")
	if idx := strings.IndexAny(s, " T"); idx > 0 {
		s = s[:idx]
	}
	if len(s) >= 10 {
		if t, err := time.Parse("2006-01-02", s[:10]); err == nil {
			return t.Format("2006-01-02")
		}
	}
	if t, err := time.Parse("2006-1-2", s); err == nil {
		return t.Format("2006-01-02")
	}
	return ""
}

func (s *Server) handleTransactions(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		where, args, q := s.buildTxSQLFilter(r)
		page, _ := strconv.Atoi(r.URL.Query().Get("page"))
		if page < 1 {
			page = 1
		}
		pageSize, _ := strconv.Atoi(r.URL.Query().Get("page_size"))
		if pageSize <= 0 || pageSize > 200 {
			pageSize = 20
		}
		offset := (page - 1) * pageSize

		// 当存在关键字搜索 q 时，因为备注与客户信息已 AES 加密存储，需先按条件查出候选记录并在内存解密后匹配
		if q != "" {
			rows, err := s.db.Query(`
				SELECT t.id, t.type, t.category, t.account_id, COALESCE(a.name, '未知账户'), COALESCE(a.icon, '💳'),
				       t.amount, COALESCE(t.cost, 0), COALESCE(t.extra_amount, 0), t.tx_date, t.remark,
				       COALESCE(t.customer_name, ''), COALESCE(t.customer_phone, ''), COALESCE(t.customer_address, ''),
				       t.created_at, t.updated_at
				FROM transactions t
				LEFT JOIN accounts a ON t.account_id = a.id`+where+`
				ORDER BY t.tx_date DESC, t.id DESC`, args...)
			if err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
				return
			}
			defer rows.Close()

			qLower := strings.ToLower(q)
			matched := make([]Transaction, 0)
			for rows.Next() {
				var t Transaction
				if rows.Scan(&t.ID, &t.Type, &t.Category, &t.AccountID, &t.AccountName, &t.AccountIcon, &t.Amount, &t.Cost, &t.ExtraAmount, &t.TxDate, &t.Remark, &t.CustomerName, &t.CustomerPhone, &t.CustomerAddress, &t.CreatedAt, &t.UpdatedAt) == nil {
					t.Amount = roundMoney(t.Amount)
					t.Cost = roundMoney(t.Cost)
					t.ExtraAmount = roundMoney(t.ExtraAmount)
					t.TxDate = normalizeTxDate(t.TxDate)
					t.Remark = decryptDBField(t.Remark)
					t.CustomerName = decryptDBField(t.CustomerName)
					t.CustomerPhone = decryptDBField(t.CustomerPhone)
					t.CustomerAddress = decryptDBField(t.CustomerAddress)
					if txMatchesQuery(t, qLower) {
						matched = append(matched, t)
					}
				}
			}
			total := len(matched)
			start := offset
			if start > total {
				start = total
			}
			end := start + pageSize
			if end > total {
				end = total
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"items":     matched[start:end],
				"total":     total,
				"page":      page,
				"page_size": pageSize,
			})
			return
		}

		var total int
		_ = s.db.QueryRow(`SELECT COUNT(*) FROM transactions t LEFT JOIN accounts a ON t.account_id = a.id`+where, args...).Scan(&total)

		qArgs := append(append([]any{}, args...), pageSize, offset)
		rows, err := s.db.Query(`
			SELECT t.id, t.type, t.category, t.account_id, COALESCE(a.name, '未知账户'), COALESCE(a.icon, '💳'),
			       t.amount, COALESCE(t.cost, 0), COALESCE(t.extra_amount, 0), t.tx_date, t.remark,
			       COALESCE(t.customer_name, ''), COALESCE(t.customer_phone, ''), COALESCE(t.customer_address, ''),
			       t.created_at, t.updated_at
			FROM transactions t
			LEFT JOIN accounts a ON t.account_id = a.id`+where+`
			ORDER BY t.tx_date DESC, t.id DESC LIMIT ? OFFSET ?`, qArgs...)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		defer rows.Close()

		items := make([]Transaction, 0)
		for rows.Next() {
			var t Transaction
			if rows.Scan(&t.ID, &t.Type, &t.Category, &t.AccountID, &t.AccountName, &t.AccountIcon, &t.Amount, &t.Cost, &t.ExtraAmount, &t.TxDate, &t.Remark, &t.CustomerName, &t.CustomerPhone, &t.CustomerAddress, &t.CreatedAt, &t.UpdatedAt) == nil {
				t.Amount = roundMoney(t.Amount)
				t.Cost = roundMoney(t.Cost)
				t.ExtraAmount = roundMoney(t.ExtraAmount)
				t.TxDate = normalizeTxDate(t.TxDate)
				t.Remark = decryptDBField(t.Remark)
				t.CustomerName = decryptDBField(t.CustomerName)
				t.CustomerPhone = decryptDBField(t.CustomerPhone)
				t.CustomerAddress = decryptDBField(t.CustomerAddress)
				items = append(items, t)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"items":     items,
			"total":     total,
			"page":      page,
			"page_size": pageSize,
		})

	case http.MethodPost:
		var req Transaction
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "参数错误"})
			return
		}
		if req.Type != "income" && req.Type != "expense" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请选择收支类型"})
			return
		}
		req.Category = strings.TrimSpace(req.Category)
		req.Remark = strings.TrimSpace(req.Remark)
		req.TxDate = strings.TrimSpace(req.TxDate)
		if req.Category == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请选择或填写分类"})
			return
		}
		if req.AccountID <= 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请选择账户"})
			return
		}
		var accCnt int
		_ = s.db.QueryRow(`SELECT COUNT(*) FROM accounts WHERE id = ?`, req.AccountID).Scan(&accCnt)
		if accCnt == 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "所选账户不存在"})
			return
		}
		if !validMoney(req.Amount) || req.Amount <= 0 || !validMoney(req.Cost) || !validMoney(req.ExtraAmount) || req.Cost < 0 || req.ExtraAmount < 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "金额、成本或额外金额数值无效"})
			return
		}
		req.Amount = roundMoney(req.Amount)
		req.Cost = roundMoney(req.Cost)
		req.ExtraAmount = roundMoney(req.ExtraAmount)
		now := time.Now().Format("2006-01-02 15:04:05")
		req.TxDate = normalizeTxDate(req.TxDate)
		if req.TxDate == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "日期格式无效，请使用 YYYY-MM-DD"})
			return
		}
		req.CustomerName = strings.TrimSpace(req.CustomerName)
		req.CustomerPhone = strings.TrimSpace(req.CustomerPhone)
		req.CustomerAddress = strings.TrimSpace(req.CustomerAddress)
		res, err := s.db.Exec(
			`INSERT INTO transactions (type, category, account_id, amount, cost, extra_amount, tx_date, remark, customer_name, customer_phone, customer_address, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			req.Type, req.Category, req.AccountID, req.Amount, req.Cost, req.ExtraAmount, req.TxDate,
			encryptDBField(req.Remark), encryptDBField(req.CustomerName), encryptDBField(req.CustomerPhone), encryptDBField(req.CustomerAddress),
			now, now,
		)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "记账失败: " + err.Error()})
			return
		}
		id, _ := res.LastInsertId()
		req.ID = id
		if sess, ok := s.getSession(r); ok {
			actionName := "新增支出记账"
			typeLabel := "支出"
			if req.Type == "income" {
				actionName = "新增收入记账"
				typeLabel = "收入"
			}
			var accName string
			_ = s.db.QueryRow(`SELECT name FROM accounts WHERE id = ?`, req.AccountID).Scan(&accName)
			createLogID := s.logOp(r, sess.Username, actionName, fmt.Sprintf("新增%s账单 [账单ID=#%d] | 分类=%s | 账户=%s(#%d) | 金额=%.2f | 成本=%.2f | 额外金额=%.2f | 时间=%s | 客户=%s | 电话=%s | 地址=%s | 备注=%s",
				typeLabel, req.ID, req.Category, accName, req.AccountID, req.Amount, req.Cost, req.ExtraAmount, req.TxDate, req.CustomerName, req.CustomerPhone, req.CustomerAddress, req.Remark))
			if createLogID != "" {
				_, _ = s.db.Exec(`UPDATE transactions SET create_log_id = ? WHERE id = ?`, createLogID, req.ID)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "item": req})

	case http.MethodPut:
		var req Transaction
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ID <= 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "无效的账单 ID"})
			return
		}
		if req.Type != "income" && req.Type != "expense" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请选择收支类型"})
			return
		}
		req.Category = strings.TrimSpace(req.Category)
		req.Remark = strings.TrimSpace(req.Remark)
		req.TxDate = strings.TrimSpace(req.TxDate)
		if req.Category == "" || req.AccountID <= 0 || !validMoney(req.Amount) || req.Amount <= 0 || !validMoney(req.Cost) || !validMoney(req.ExtraAmount) || req.Cost < 0 || req.ExtraAmount < 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请完整填写分类、账户与有效金额"})
			return
		}
		var accCnt int
		_ = s.db.QueryRow(`SELECT COUNT(*) FROM accounts WHERE id = ?`, req.AccountID).Scan(&accCnt)
		if accCnt == 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "所选账户不存在"})
			return
		}
		req.Amount = roundMoney(req.Amount)
		req.Cost = roundMoney(req.Cost)
		req.ExtraAmount = roundMoney(req.ExtraAmount)
		now := time.Now().Format("2006-01-02 15:04:05")
		req.TxDate = normalizeTxDate(req.TxDate)
		if req.TxDate == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "日期格式无效，请使用 YYYY-MM-DD"})
			return
		}
		req.CustomerName = strings.TrimSpace(req.CustomerName)
		req.CustomerPhone = strings.TrimSpace(req.CustomerPhone)
		req.CustomerAddress = strings.TrimSpace(req.CustomerAddress)
		var oldType, oldCat, oldDate, oldRem, oldCreateLogID string
		var oldAccID int64
		var oldAmt, oldCost, oldExtra float64
		if err := s.db.QueryRow(`SELECT type, category, account_id, amount, COALESCE(cost,0), COALESCE(extra_amount,0), tx_date, remark, COALESCE(create_log_id,'') FROM transactions WHERE id = ?`, req.ID).
			Scan(&oldType, &oldCat, &oldAccID, &oldAmt, &oldCost, &oldExtra, &oldDate, &oldRem, &oldCreateLogID); err != nil {
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "账单不存在"})
			return
		}
		oldRem = decryptDBField(oldRem)

		updRes, err := s.db.Exec(
			`UPDATE transactions SET type=?, category=?, account_id=?, amount=?, cost=?, extra_amount=?, tx_date=?, remark=?, customer_name=?, customer_phone=?, customer_address=?, updated_at=? WHERE id=?`,
			req.Type, req.Category, req.AccountID, req.Amount, req.Cost, req.ExtraAmount, req.TxDate,
			encryptDBField(req.Remark), encryptDBField(req.CustomerName), encryptDBField(req.CustomerPhone), encryptDBField(req.CustomerAddress),
			now, req.ID,
		)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "更新失败: " + err.Error()})
			return
		}
		if aff, _ := updRes.RowsAffected(); aff == 0 {
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "账单不存在"})
			return
		}
		if sess, ok := s.getSession(r); ok {
			typeLabel := "支出"
			if req.Type == "income" { typeLabel = "收入" }
			oldTypeLabel := "支出"
			if oldType == "income" { oldTypeLabel = "收入" }
			var accName string
			_ = s.db.QueryRow(`SELECT name FROM accounts WHERE id = ?`, req.AccountID).Scan(&accName)
			origRef := strings.TrimSpace(oldCreateLogID)
			if origRef == "" {
				origRef = fmt.Sprintf("#%d", req.ID)
			}
			s.logOp(r, sess.Username, "修改记账", fmt.Sprintf("编辑原账单 [原账单ID=%s] | 原记录=(%s | 分类=%s | 账户ID=#%d | 金额=%.2f | 成本=%.2f | 额外=%.2f | 时间=%s | 备注=%s) -> 新记录=(%s | 分类=%s | 账户=%s(#%d) | 金额=%.2f | 成本=%.2f | 额外=%.2f | 时间=%s | 客户=%s | 电话=%s | 地址=%s | 备注=%s)",
				origRef, oldTypeLabel, oldCat, oldAccID, oldAmt, oldCost, oldExtra, oldDate, oldRem,
				typeLabel, req.Category, accName, req.AccountID, req.Amount, req.Cost, req.ExtraAmount, req.TxDate, req.CustomerName, req.CustomerPhone, req.CustomerAddress, req.Remark))
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})

	case http.MethodDelete:
		id, err := strconv.ParseInt(strings.TrimSpace(r.URL.Query().Get("id")), 10, 64)
		if err != nil || id <= 0 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "无效的账单 ID"})
			return
		}
		var delType, delCat, delDate, delRem, delCreateLogID string
		var delAmt, delCost, delExtra float64
		_ = s.db.QueryRow(`SELECT type, category, amount, COALESCE(cost,0), COALESCE(extra_amount,0), tx_date, remark, COALESCE(create_log_id,'') FROM transactions WHERE id = ?`, id).
			Scan(&delType, &delCat, &delAmt, &delCost, &delExtra, &delDate, &delRem, &delCreateLogID)
		delRem = decryptDBField(delRem)
		delRes, err := s.db.Exec(`DELETE FROM transactions WHERE id = ?`, id)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "删除失败: " + err.Error()})
			return
		}
		if aff, _ := delRes.RowsAffected(); aff == 0 {
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "账单不存在"})
			return
		}
		if sess, ok := s.getSession(r); ok {
			delTypeLabel := "支出"
			if delType == "income" { delTypeLabel = "收入" }
			origRef := strings.TrimSpace(delCreateLogID)
			if origRef == "" {
				origRef = fmt.Sprintf("#%d", id)
			}
			s.logOp(r, sess.Username, "删除记账", fmt.Sprintf("删除账单 [原账单ID=%s] | 类型=%s | 分类=%s | 金额=%.2f | 成本=%.2f | 额外=%.2f | 时间=%s | 备注=%s",
				origRef, delTypeLabel, delCat, delAmt, delCost, delExtra, delDate, delRem))
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})

	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
	}
}

type exportRow struct {
	ID              int64
	TypeCN          string
	Category        string
	Account         string
	Amount          float64
	Cost            float64
	ExtraAmount     float64
	NetProfit       float64
	TxDate          string
	Remark          string
	CustomerName    string
	CustomerPhone   string
	CustomerAddress string
}

func xmlEscape(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch r {
		case '&':
			b.WriteString("&amp;")
		case '<':
			b.WriteString("&lt;")
		case '>':
			b.WriteString("&gt;")
		case '"':
			b.WriteString("&quot;")
		case '\'':
			b.WriteString("&apos;")
		default:
			if r == 0x9 || r == 0xA || r == 0xD || (r >= 0x20 && r <= 0xD7FF) || (r >= 0xE000 && r <= 0xFFFD) || (r >= 0x10000 && r <= 0x10FFFF) {
				b.WriteRune(r)
			}
		}
	}
	return b.String()
}

func colLetter(idx int) string {
	res := ""
	for idx > 0 {
		rem := (idx - 1) % 26
		res = string(rune('A'+rem)) + res
		idx = (idx - 1) / 26
	}
	return res
}

func buildFinanceXLSX(rowsData []exportRow) ([]byte, error) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	addFile := func(name, content string) error {
		w, err := zw.Create(name)
		if err != nil {
			return err
		}
		_, err = w.Write([]byte(content))
		return err
	}

	contentTypes := `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`

	rootRels := `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`

	workbook := `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="账单明细" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`

	workbookRels := `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`

	styles := `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="0.00"/>
  </numFmts>
  <fonts count="3">
    <font><sz val="11"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="11"/><name val="Microsoft YaHei"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0EA5E9"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE0F2FE"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border/>
    <border>
      <left style="thin"><color rgb="FFBAE6FD"/></left>
      <right style="thin"><color rgb="FFBAE6FD"/></right>
      <top style="thin"><color rgb="FFBAE6FD"/></top>
      <bottom style="thin"><color rgb="FFBAE6FD"/></bottom>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="5">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="center" vertical="center"/>
    </xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="164" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
  </cellXfs>
</styleSheet>`

	var sheet strings.Builder
	sheet.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>
    <col min="1" max="1" width="10" customWidth="1"/>
    <col min="2" max="2" width="10" customWidth="1"/>
    <col min="3" max="3" width="16" customWidth="1"/>
    <col min="4" max="4" width="16" customWidth="1"/>
    <col min="5" max="8" width="14" customWidth="1"/>
    <col min="9" max="9" width="22" customWidth="1"/>
    <col min="10" max="10" width="26" customWidth="1"/>
    <col min="11" max="11" width="16" customWidth="1"/>
    <col min="12" max="12" width="16" customWidth="1"/>
    <col min="13" max="13" width="28" customWidth="1"/>
  </cols>
  <sheetData>`)

	headers := []string{"编号", "类型", "分类", "账户", "金额(元)", "成本(元)", "额外金额(元)", "净利润(元)", "日期", "备注", "客户名称", "电话", "地址"}
	sheet.WriteString(`<row r="1" ht="24" customHeight="1">`)
	for cIdx, h := range headers {
		ref := fmt.Sprintf("%s1", colLetter(cIdx+1))
		sheet.WriteString(fmt.Sprintf(`<c r="%s" s="1" t="inlineStr"><is><t>%s</t></is></c>`, ref, xmlEscape(h)))
	}
	sheet.WriteString(`</row>`)

	safeExcelText := func(s string) string {
		if s == "" {
			return s
		}
		switch s[0] {
		case '=', '+', '-', '@', '\t', '\r':
			return "'" + s
		}
		return s
	}
	writeStrCell := func(rowNum, colNum, style int, val string) {
		ref := fmt.Sprintf("%s%d", colLetter(colNum), rowNum)
		sheet.WriteString(fmt.Sprintf(`<c r="%s" s="%d" t="inlineStr"><is><t>%s</t></is></c>`, ref, style, xmlEscape(safeExcelText(val))))
	}
	writeNumCell := func(rowNum, colNum, style int, val float64) {
		ref := fmt.Sprintf("%s%d", colLetter(colNum), rowNum)
		sheet.WriteString(fmt.Sprintf(`<c r="%s" s="%d"><v>%.2f</v></c>`, ref, style, val))
	}

	var sumAmt, sumCost, sumExtra, sumNet float64
	for i, item := range rowsData {
		rNum := i + 2
		sumAmt += item.Amount
		sumCost += item.Cost
		sumExtra += item.ExtraAmount
		sumNet += item.NetProfit

		sheet.WriteString(fmt.Sprintf(`<row r="%d">`, rNum))
		writeStrCell(rNum, 1, 0, strconv.FormatInt(item.ID, 10))
		writeStrCell(rNum, 2, 0, item.TypeCN)
		writeStrCell(rNum, 3, 0, item.Category)
		writeStrCell(rNum, 4, 0, item.Account)
		writeNumCell(rNum, 5, 2, item.Amount)
		writeNumCell(rNum, 6, 2, item.Cost)
		writeNumCell(rNum, 7, 2, item.ExtraAmount)
		writeNumCell(rNum, 8, 2, item.NetProfit)
		writeStrCell(rNum, 9, 0, item.TxDate)
		writeStrCell(rNum, 10, 0, item.Remark)
		writeStrCell(rNum, 11, 0, item.CustomerName)
		writeStrCell(rNum, 12, 0, item.CustomerPhone)
		writeStrCell(rNum, 13, 0, item.CustomerAddress)
		sheet.WriteString(`</row>`)
	}

	totalRow := len(rowsData) + 2
	sheet.WriteString(fmt.Sprintf(`<row r="%d">`, totalRow))
	writeStrCell(totalRow, 1, 3, "合计")
	writeStrCell(totalRow, 2, 3, fmt.Sprintf("共 %d 笔", len(rowsData)))
	writeStrCell(totalRow, 3, 3, "")
	writeStrCell(totalRow, 4, 3, "")
	writeNumCell(totalRow, 5, 4, roundMoney(sumAmt))
	writeNumCell(totalRow, 6, 4, roundMoney(sumCost))
	writeNumCell(totalRow, 7, 4, roundMoney(sumExtra))
	writeNumCell(totalRow, 8, 4, roundMoney(sumNet))
	writeStrCell(totalRow, 9, 3, "")
	writeStrCell(totalRow, 10, 3, "")
	writeStrCell(totalRow, 11, 3, "")
	writeStrCell(totalRow, 12, 3, "")
	writeStrCell(totalRow, 13, 3, "")
	sheet.WriteString(`</row>`)

	sheet.WriteString(`</sheetData></worksheet>`)

	if err := addFile("[Content_Types].xml", contentTypes); err != nil {
		return nil, err
	}
	if err := addFile("_rels/.rels", rootRels); err != nil {
		return nil, err
	}
	if err := addFile("xl/workbook.xml", workbook); err != nil {
		return nil, err
	}
	if err := addFile("xl/_rels/workbook.xml.rels", workbookRels); err != nil {
		return nil, err
	}
	if err := addFile("xl/styles.xml", styles); err != nil {
		return nil, err
	}
	if err := addFile("xl/worksheets/sheet1.xml", sheet.String()); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func (s *Server) handleExportCSV(w http.ResponseWriter, r *http.Request) {
	where, args, q := s.buildTxSQLFilter(r)
	qLower := strings.ToLower(q)
	rows, err := s.db.Query(`
		SELECT t.id, t.type, t.category, COALESCE(a.name, ''), t.amount, COALESCE(t.cost, 0), COALESCE(t.extra_amount, 0), t.tx_date, t.remark,
		       COALESCE(t.customer_name, ''), COALESCE(t.customer_phone, ''), COALESCE(t.customer_address, '')
		FROM transactions t
		LEFT JOIN accounts a ON t.account_id = a.id`+where+`
		ORDER BY t.tx_date DESC, t.id DESC`, args...)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	exportItems := make([]exportRow, 0)
	for rows.Next() {
		var id int64
		var ttype, cat, acc, dt, rem, cname, cphone, caddr string
		var amt, cost, extra float64
		if rows.Scan(&id, &ttype, &cat, &acc, &amt, &cost, &extra, &dt, &rem, &cname, &cphone, &caddr) == nil {
			rem = decryptDBField(rem)
			cname = decryptDBField(cname)
			cphone = decryptDBField(cphone)
			caddr = decryptDBField(caddr)
			if qLower != "" && !txMatchesQuery(Transaction{Category: cat, AccountName: acc, Remark: rem, CustomerName: cname, CustomerPhone: cphone, CustomerAddress: caddr}, qLower) {
				continue
			}
			typeCN := "支出"
			netProfit := roundMoney(-amt)
			if ttype == "income" {
				typeCN = "收入"
				netProfit = roundMoney(amt - cost)
			}
			exportItems = append(exportItems, exportRow{
				ID:              id,
				TypeCN:          typeCN,
				Category:        cat,
				Account:         acc,
				Amount:          roundMoney(amt),
				Cost:            roundMoney(cost),
				ExtraAmount:     roundMoney(extra),
				NetProfit:       netProfit,
				TxDate:          normalizeTxDate(dt),
				Remark:          rem,
				CustomerName:    cname,
				CustomerPhone:   cphone,
				CustomerAddress: caddr,
			})
		}
	}

	xlsxBytes, err := buildFinanceXLSX(exportItems)
	if err != nil {
		http.Error(w, "生成 Excel 文件失败: "+err.Error(), http.StatusInternalServerError)
		return
	}

	filename := fmt.Sprintf("dolphin_finance_%s.xlsx", time.Now().Format("20060102_150405"))
	if sess, ok := s.getSession(r); ok {
		s.logOp(r, sess.Username, "导出账单", fmt.Sprintf("导出了 Excel 账单报表（文件=%s，共 %d 条记录）", filename, len(exportItems)))
	}
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
	w.Header().Set("Content-Length", strconv.Itoa(len(xlsxBytes)))
	_, _ = w.Write(xlsxBytes)
}

type AuditLogItem struct {
	LogID     string `json:"log_id"`
	Summary   string `json:"summary"`
	Action    string `json:"action"`
	Detail    string `json:"detail"`
	Username  string `json:"username"`
	IP        string `json:"ip"`
	CreatedAt string `json:"created_at"`
}

func generateRandomLogID() string {
	b := make([]byte, 4)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("LOG-%08X", time.Now().UnixNano()&0xFFFFFFFF)
	}
	return "LOG-" + strings.ToUpper(hex.EncodeToString(b))
}

func (s *Server) currentLogFilePath(t time.Time) string {
	dir := s.logsDir
	if strings.TrimSpace(dir) == "" {
		dir = filepath.ToSlash(filepath.Join(".", "logs"))
	}
	return filepath.ToSlash(filepath.Join(dir, fmt.Sprintf("operations_%s.log", t.Format("2006-01-02"))))
}

func (s *Server) appendLogToFile(item AuditLogItem) {
	if s.logsDir != "" {
		_ = os.MkdirAll(s.logsDir, 0o755)
	}
	parsedTime, err := time.Parse("2006-01-02 15:04:05", item.CreatedAt)
	if err != nil {
		parsedTime = time.Now()
	}
	filePath := s.currentLogFilePath(parsedTime)
	rawLine, err := json.Marshal(item)
	if err != nil {
		return
	}
	lineBytes := append(rawLine, '\n')
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := os.OpenFile(filePath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		log.Printf("[WARN] 写入日志文件失败 (%s): %v", filePath, err)
		return
	}
	_, _ = f.Write(lineBytes)
	_ = f.Sync()
	_ = f.Close()
}

func (s *Server) readLogsFromFiles(limit int, q string) ([]AuditLogItem, error) {
	dir := s.logsDir
	if strings.TrimSpace(dir) == "" {
		dir = filepath.ToSlash(filepath.Join(".", "logs"))
	}
	_ = os.MkdirAll(dir, 0o755)
	s.mu.RLock()
	defer s.mu.RUnlock()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var logFiles []string
	for _, ent := range entries {
		if ent.IsDir() {
			continue
		}
		name := ent.Name()
		if strings.HasSuffix(name, ".log") {
			logFiles = append(logFiles, filepath.ToSlash(filepath.Join(dir, name)))
		}
	}
	// Sort filenames descending so newest date files are read first, stopping early once limit is reached
	sort.Sort(sort.Reverse(sort.StringSlice(logFiles)))
	qLower := strings.ToLower(strings.TrimSpace(q))
	capHint := 64
	if limit > 0 && limit < 500 {
		capHint = limit
	}
	filtered := make([]AuditLogItem, 0, capHint)
	for _, fp := range logFiles {
		data, err := os.ReadFile(fp)
		if err != nil {
			continue
		}
		lines := strings.Split(string(data), "\n")
		for i := len(lines) - 1; i >= 0; i-- {
			ln := strings.TrimSpace(lines[i])
			if ln == "" {
				continue
			}
			var item AuditLogItem
			if json.Unmarshal([]byte(ln), &item) != nil || item.LogID == "" {
				continue
			}
			if qLower != "" {
				hay := strings.ToLower(item.LogID + " " + item.Summary + " " + item.Action + " " + item.Detail + " " + item.Username + " " + item.IP + " " + item.CreatedAt)
				if !strings.Contains(hay, qLower) {
					continue
				}
			}
			filtered = append(filtered, item)
			if limit > 0 && len(filtered) >= limit {
				return filtered, nil
			}
		}
	}
	return filtered, nil
}

func (s *Server) loadLogsFromFiles() {
	items, err := s.readLogsFromFiles(0, "")
	if err != nil {
		log.Printf("[日志系统] 启动读取日志文件失败: %v", err)
		return
	}
	if s.db != nil {
		if tx, txErr := s.db.Begin(); txErr == nil {
			_, _ = tx.Exec(`DELETE FROM operation_logs`)
			if stmt, prepErr := tx.Prepare(`INSERT INTO operation_logs (username, action, detail, ip, created_at) VALUES (?, ?, ?, ?, ?)`); prepErr == nil {
				for i := len(items) - 1; i >= 0; i-- {
					it := items[i]
					_, _ = stmt.Exec(it.Username, it.Action, "["+it.LogID+"] "+it.Summary+" | "+it.Detail, it.IP, it.CreatedAt)
				}
				_ = stmt.Close()
			}
			_ = tx.Commit()
		}
	}
	log.Printf("[日志系统] 启动已从 logs 目录读取 %d 条历史日志记录", len(items))
}

func buildShortSummary(action, detail string) string {
	switch action {
	case "新增收入记账":
		return "收入记了一笔"
	case "新增支出记账":
		return "支出记了一笔"
	case "新增记账":
		if strings.HasPrefix(strings.TrimSpace(detail), "收入") {
			return "收入记了一笔"
		}
		if strings.HasPrefix(strings.TrimSpace(detail), "支出") {
			return "支出记了一笔"
		}
		return "记账了一笔"
	case "修改记账":
		return "编辑了一笔"
	case "删除记账":
		return "删除了一笔"
	case "启动服务", "登入系统", "退出系统", "会话过期退出", "初始化账号", "登录失败", "2FA验证失败", "修改密码失败", "关闭2FA失败",
		"重置密码", "修改密码", "修改会话过期时间", "开启2FA", "关闭2FA", "修改预算",
		"新建分类", "新增分类", "修改分类", "删除分类", "调整分类排序",
		"新增账户", "修改账户", "删除账户", "导出账单":
		return action
	default:
		if strings.Contains(action, "新增记账") {
			return "记账了一笔"
		}
		if strings.Contains(action, "修改记账") {
			return "编辑了一笔"
		}
		if strings.Contains(action, "删除记账") {
			return "删除了一笔"
		}
		return action
	}
}

func (s *Server) logOp(r *http.Request, username, action, detail string) string {
	now := time.Now().Format("2006-01-02 15:04:05")
	ip := ""
	if r != nil {
		ip = clientIP(r)
	}
	u := strings.TrimSpace(username)
	if u == "" {
		u = "系统/访客"
	}
	logID := generateRandomLogID()
	summary := buildShortSummary(action, detail)

	item := AuditLogItem{
		LogID:     logID,
		Summary:   summary,
		Action:    action,
		Detail:    detail,
		Username:  u,
		IP:        ip,
		CreatedAt: now,
	}

	// 1. Write exact item (with item.LogID) to ./logs log file
	s.appendLogToFile(item)

	// 2. Print detailed log with exact item.LogID to backend terminal
	log.Printf("[操作日志][ID=%s] 时间=%s | 用户=%s | IP=%s | 动作=%s | 摘要=%s | 详细=%s",
		item.LogID, item.CreatedAt, item.Username, item.IP, item.Action, item.Summary, item.Detail)

	// 3. Mirror into SQLite operation_logs table using exact item.LogID
	if s.db != nil {
		_, _ = s.db.Exec(
			`INSERT INTO operation_logs (username, action, detail, ip, created_at) VALUES (?, ?, ?, ?, ?)`,
			item.Username, item.Action, "["+item.LogID+"] "+item.Summary+" | "+item.Detail, item.IP, item.CreatedAt,
		)
	}

	// 4. Send cute HTML email notification with operation IP, login time, and system log ID
	loginAt := now
	if r != nil {
		if sess, ok := s.getSession(r); ok && strings.TrimSpace(sess.LoginAt) != "" {
			loginAt = sess.LoginAt
		}
	}
	switch action {
	case "登入系统":
		s.sendOperationNotifyMail("登入成功", u, ip, now, now, logID)
	case "新增收入记账":
		s.sendOperationNotifyMail("收入记账", u, ip, loginAt, now, logID)
	case "新增支出记账":
		s.sendOperationNotifyMail("支出记账", u, ip, loginAt, now, logID)
	case "修改记账":
		s.sendOperationNotifyMail("编辑账单", u, ip, loginAt, now, logID)
	case "删除记账":
		s.sendOperationNotifyMail("删除账单", u, ip, loginAt, now, logID)
	}
	return logID
}

type WebAuditLogItem struct {
	LogID     string `json:"log_id"`
	Summary   string `json:"summary"`
	Action    string `json:"action"`
	CreatedAt string `json:"created_at"`
}

func (s *Server) handleLogs(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "Method Not Allowed"})
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	items, err := s.readLogsFromFiles(limit, q)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	webItems := make([]WebAuditLogItem, 0, len(items))
	for _, it := range items {
		webItems = append(webItems, WebAuditLogItem{
			LogID:     it.LogID,
			Summary:   it.Summary,
			Action:    it.Action,
			CreatedAt: it.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": webItems})
}

func writeJSON(w http.ResponseWriter, code int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(data)
}
