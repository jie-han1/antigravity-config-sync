<#
.SYNOPSIS
Antigravity 配置同步插件安装脚本 (Windows PowerShell)
正常安装必须交互输入 GitHub 账号与 PAT 密码并校验私有仓库权限。
#>
[CmdletBinding()]
param(
  [string]$Repo = "",
  [string]$User = "",
  [string]$Email = "350018192@qq.com",
  [string]$RepoDir = (Join-Path $env:USERPROFILE ".gemini\antigravity\sync-repo"),
  [switch]$Pull,
  [switch]$NoPull,
  [switch]$LocalBootstrap
)

$ErrorActionPreference = "Stop"
$PluginName = "agy-config-sync"
$DefaultRepoName = "antigravity-config-sync"
$PluginInstallDir = Join-Path $env:USERPROFILE ".gemini\config\plugins\$PluginName"
$PluginDataDir = Join-Path $env:USERPROFILE ".gemini\antigravity\plugin_data\$PluginName"
$ConfigPath = Join-Path $PluginDataDir "config.json"

function Assert-Command($Name, $Hint) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "未检测到 $Name，$Hint"
  }
}

Assert-Command "git" "请先安装 Git for Windows。"
Assert-Command "node" "请先安装 Node.js (>= 18)。"

$NodeMajor = [int]((node -p "process.versions.node.split('.')[0]").Trim())
if ($NodeMajor -lt 18) {
  throw "需要 Node.js >= 18，当前版本: $(node -v)"
}

function Install-PluginFiles([string]$SrcPluginDir) {
  $Manifest = Join-Path $SrcPluginDir "plugin.json"
  if (-not (Test-Path $Manifest)) {
    throw "找不到有效的插件清单: $Manifest"
  }
  if (Test-Path $PluginInstallDir) {
    Remove-Item -Path $PluginInstallDir -Recurse -Force
  }
  New-Item -ItemType Directory -Path $PluginInstallDir -Force | Out-Null
  Copy-Item -Path (Join-Path $SrcPluginDir "*") -Destination $PluginInstallDir -Recurse -Force
  $Nm = Join-Path $PluginInstallDir "node_modules"
  if (Test-Path $Nm) {
    Remove-Item -Path $Nm -Recurse -Force
  }
}

function Write-SecureConfig([string]$RepoDirVal, [string]$RepoUrlVal, [string]$EmailVal, [string]$UserVal) {
  New-Item -ItemType Directory -Path $PluginDataDir -Force | Out-Null
  $Data = @{
    repoDir   = $RepoDirVal
    repoUrl   = $RepoUrlVal
    gitEmail  = $EmailVal
    gitUser   = $UserVal
    updatedAt = (Get-Date).ToUniversalTime().ToString("o")
  } | ConvertTo-Json -Depth 4
  [System.IO.File]::WriteAllText($ConfigPath, $Data + "`n", [System.Text.UTF8Encoding]::new($false))
}

if ($LocalBootstrap) {
  $SourceRoot = $PSScriptRoot
  if ((Test-Path (Join-Path $RepoDir "plugin\plugin.json"))) {
    $SourceRoot = $RepoDir
  } else {
    $RepoDir = $SourceRoot
  }
  Install-PluginFiles (Join-Path $SourceRoot "plugin")
  Write-SecureConfig $RepoDir $Repo $Email $User
  Write-Host "本地引导安装完成:"
  Write-Host "  插件目录: $PluginInstallDir"
  Write-Host "  仓库目录: $RepoDir"
  exit 0
}

Write-Host "=================================================="
Write-Host "  Antigravity 配置同步插件 ($PluginName) 安装"
Write-Host "=================================================="
Write-Host "说明: GitHub 已禁止在命令行使用登录密码，密码请填写 Personal Access Token (PAT)。"
Write-Host "      生成地址: https://github.com/settings/tokens (最小权限: Contents Read and write)"
Write-Host ""

if ([string]::IsNullOrWhiteSpace($User)) {
  $User = Read-Host "请输入 GitHub 账号 (用户名)"
}
if ([string]::IsNullOrWhiteSpace($User)) {
  throw "GitHub 账号不能为空。"
}

if ([string]::IsNullOrWhiteSpace($Repo)) {
  $DefaultUrl = "https://github.com/$User/$DefaultRepoName.git"
  $InputUrl = Read-Host "请输入私有仓库 HTTPS 地址 [$DefaultUrl]"
  $Repo = if ([string]::IsNullOrWhiteSpace($InputUrl)) { $DefaultUrl } else { $InputUrl.Trim() }
}

$SecurePat = Read-Host "请输入 GitHub 密码 (Personal Access Token / PAT，输入不回显)" -AsSecureString
$Bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecurePat)
try {
  $Pat = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($Bstr)
} finally {
  [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($Bstr)
}

if ([string]::IsNullOrWhiteSpace($Pat)) {
  throw "密码 (PAT) 不能为空。"
}

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("agy-askpass-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null
$AskpassCmd = Join-Path $TmpDir "askpass.cmd"
$AskpassContent = "@echo off`r`necho %~1 | findstr /i `"username`" >nul`r`nif %errorlevel%==0 (`r`n  echo %AGY_GIT_USER%`r`n) else (`r`n  echo %AGY_GIT_PASS%`r`n)`r`n"
[System.IO.File]::WriteAllText($AskpassCmd, $AskpassContent, [System.Text.Encoding]::ASCII)

try {
  $env:GIT_TERMINAL_PROMPT = "0"
  $env:GIT_ASKPASS = $AskpassCmd
  $env:AGY_GIT_USER = $User
  $env:AGY_GIT_PASS = $Pat

  Write-Host "正在校验 GitHub 账号与私有仓库权限..."
  & git ls-remote --heads $Repo | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "鉴权校验失败！无法访问 $Repo，请检查账号、PAT 权限或仓库地址。"
  }
  Write-Host "校验通过！"

  # 写入 Windows 凭据管理器
  if ($Repo -match "^(https?)://([^/]+)") {
    $Proto = $Matches[1]
    $HostName = $Matches[2]
    $CredInput = "protocol=$Proto`nhost=$HostName`nusername=$User`npassword=$Pat`n`n"
    $CredInput | & git credential approve | Out-Null
  }

  $ParentDir = Split-Path -Parent $RepoDir
  if (-not (Test-Path $ParentDir)) {
    New-Item -ItemType Directory -Path $ParentDir -Force | Out-Null
  }

  if (Test-Path (Join-Path $RepoDir ".git")) {
    Write-Host "检测到已有本地仓库，正在更新 $RepoDir..."
    & git -C $RepoDir remote set-url origin $Repo
    & git -C $RepoDir pull --ff-only
    if ($LASTEXITCODE -ne 0) { throw "git pull 失败。" }
  } else {
    Write-Host "正在克隆私有仓库到 $RepoDir..."
    & git clone $Repo $RepoDir
    if ($LASTEXITCODE -ne 0) { throw "git clone 失败。" }
  }

  & git -C $RepoDir config user.email $Email
  & git -C $RepoDir config user.name $User
} finally {
  Remove-Item Env:GIT_TERMINAL_PROMPT -ErrorAction SilentlyContinue
  Remove-Item Env:GIT_ASKPASS -ErrorAction SilentlyContinue
  Remove-Item Env:AGY_GIT_USER -ErrorAction SilentlyContinue
  Remove-Item Env:AGY_GIT_PASS -ErrorAction SilentlyContinue
  $Pat = $null
  Remove-Item -Path $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
}

Install-PluginFiles (Join-Path $RepoDir "plugin")
Write-SecureConfig $RepoDir $Repo $Email $User

Write-Host ""
Write-Host "插件安装成功！"
Write-Host "  插件目录: $PluginInstallDir"
Write-Host "  同步仓库: $RepoDir"

$DoPull = $false
if ($Pull) {
  $DoPull = $true
} elseif (-not $NoPull) {
  $Ans = Read-Host "是否立即从云端拉取配置覆盖本机 (操作前会自动备份本机当前配置)? [y/N]"
  if ($Ans -match "^[Yy]([Ee][Ss])?$") {
    $DoPull = $true
  }
}

if ($DoPull) {
  & node (Join-Path $PluginInstallDir "scripts\sync.mjs") pull --yes --no-git-pull
} else {
  Write-Host "你可以稍后在 Antigravity 中对 AI 说「下载配置」，或运行:"
  Write-Host "  node `"$PluginInstallDir\scripts\sync.mjs`" pull"
}
