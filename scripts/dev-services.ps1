# Quản lý PostgreSQL + Redis portable trong .tools (dùng khi máy không có Docker)
# Cách dùng:  powershell -File scripts/dev-services.ps1 -Action start|stop|status
param(
  [ValidateSet('start','stop','status')]
  [string]$Action = 'status'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tools = Join-Path $root '.tools'
$pgBin = Join-Path $tools 'pgsql\bin'
$pgData = Join-Path $tools 'pgdata'
$redisDir = Join-Path $tools 'redis'
$env:Path = (Join-Path $tools 'node-v22.24.0-win-x64') + ';' + $pgBin + ';' + $redisDir + ';' + $env:Path

switch ($Action) {
  'start' {
    & (Join-Path $pgBin 'pg_ctl.exe') -D $pgData -o '"-p 5432"' -l (Join-Path $tools 'pg.log') start
    if (-not (Get-Process redis-server -ErrorAction SilentlyContinue)) {
      Start-Process -FilePath (Join-Path $redisDir 'redis-server.exe') -ArgumentList '--port','6379','--save','""','--appendonly','no' -WindowStyle Hidden -RedirectStandardOutput (Join-Path $tools 'redis.log') -RedirectStandardError (Join-Path $tools 'redis.err')
    }
    Start-Sleep -Seconds 1
    & (Join-Path $redisDir 'redis-cli.exe') -p 6379 ping
  }
  'stop' {
    & (Join-Path $pgBin 'pg_ctl.exe') -D $pgData stop
    Get-Process redis-server -ErrorAction SilentlyContinue | Stop-Process -Force
  }
  'status' {
    & (Join-Path $pgBin 'pg_isready.exe') -p 5432 -h localhost
    if (Get-Process redis-server -ErrorAction SilentlyContinue) { 'redis: running' } else { 'redis: stopped' }
  }
}