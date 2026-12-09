# Registers the Windows Task Scheduler job "Algone nightly": every day at 3:30 AM it runs
# tests/nightly/run.mjs through firefighter, from a stable checkout.
#   powershell -ExecutionPolicy Bypass -File scripts/nightly/register.ps1 [-Time 03:30] [-Minutes 75]
#
# The checkout comes from the "repo" key in %LOCALAPPDATA%\Algone\personal.json, or this
# repo if that key is missing. If the folder does not exist yet it is cloned from this repo's
# origin and its packages installed.
#
# Runs only while you are logged on: running when logged off would need your Windows password
# stored in the task. Wake-to-run is off, so a sleeping PC runs it when it next wakes
# (StartWhenAvailable). Nothing machine-specific is written into this repo: the launcher with
# the resolved paths goes to %LOCALAPPDATA%\Algone\nightly-task.cmd.
param(
  [string]$Time = "03:30",
  [int]$Minutes = 75,
  [string]$TaskName = "Algone nightly"
)
$ErrorActionPreference = "Stop"

$here = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$algone = Join-Path $env:LOCALAPPDATA "Algone"
New-Item -ItemType Directory -Force $algone | Out-Null
$personalFile = Join-Path $algone "personal.json"
$personal = $null
if (Test-Path $personalFile) { $personal = Get-Content $personalFile -Raw | ConvertFrom-Json }
$repo = if ($personal -and $personal.repo) { $personal.repo } else { "$here" }

function Find-Tool([string]$name) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $cmd) { throw "$name is not on PATH" }
  return $cmd.Source
}
$node = Find-Tool "node"
$git = Find-Tool "git"
$firefighter = Find-Tool "firefighter"

if (-not (Test-Path (Join-Path $repo ".git"))) {
  $origin = (& $git -C "$here" remote get-url origin).Trim()
  Write-Host "Cloning $origin into the nightly checkout"
  & $git clone --quiet $origin "$repo"
  if ($LASTEXITCODE) { throw "git clone failed" }
}
if (-not (Test-Path (Join-Path $repo "node_modules"))) {
  Write-Host "Installing packages in the nightly checkout"
  Push-Location $repo
  try { & (Find-Tool "npm") ci --no-audit --no-fund | Out-Host } finally { Pop-Location }
}

# The launcher pulls first, so the job picks up a newer run.mjs, then runs it through firefighter.
# Its output goes to nightly-last.log next to it.
$launcher = Join-Path $algone "nightly-task.cmd"
$log = Join-Path $algone "nightly-last.log"
@"
@echo off
rem Written by scripts/nightly/register.ps1. Runs the Algone nightly self-repair job.
cd /d "$repo"
echo %DATE% %TIME% start > "$log"
"$git" pull --ff-only -q >> "$log" 2>&1
if not exist "tests\nightly\run.mjs" (
  echo The nightly job is not on main yet. >> "$log"
  exit /b 1
)
"$firefighter" run --minutes $Minutes --name "Algone nightly" -- "$node" tests/nightly/run.mjs >> "$log" 2>&1
echo %DATE% %TIME% exit %ERRORLEVEL% >> "$log"
"@ | Set-Content -Encoding ascii $launcher

# conhost --headless keeps a console window from popping up at night.
$action = New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR "System32\conhost.exe") -Argument "--headless `"$launcher`"" -WorkingDirectory "$repo"
$at = [datetime]::ParseExact($Time, "HH:mm", $null)
$trigger = New-ScheduledTaskTrigger -Daily -At $at
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Hours 3) -MultipleInstances IgnoreNew
$settings.WakeToRun = $false
$principal = New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description "Algone: checks every site rule, repairs broken selectors, commits and pushes. See docs/nightly.md." -Force | Out-Null

$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Host "Registered '$TaskName': daily at $Time, only while logged on, wake-to-run off."
Write-Host "Next run: $($info.NextRunTime)"
Write-Host "Log: %LOCALAPPDATA%\Algone\nightly-last.log"
