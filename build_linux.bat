@echo off
chcp 65001 >nul
setlocal

set GOPROXY=https://goproxy.cn,direct
set CGO_ENABLED=0
set GOOS=linux
set GOARCH=amd64

go mod tidy
if %errorlevel% neq 0 (
    echo [ERROR] go mod tidy failed
    pause
    exit /b 1
)

if not exist dist mkdir dist
go build -trimpath -ldflags="-s -w" -o dist\dolphin-finance-server .
if %errorlevel% neq 0 (
    echo [ERROR] go build failed
    pause
    exit /b 1
)

if not exist dist\config.env if exist config.env copy /y config.env dist\config.env >nul

echo [OK] Build success: dist\dolphin-finance-server
echo [OK] Config file:   dist\config.env
pause
