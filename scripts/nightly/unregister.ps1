# Removes the "Algone nightly" scheduled task and its launcher. The nightly checkout, the log
# and the last-good snapshots stay.
#   powershell -ExecutionPolicy Bypass -File scripts/nightly/unregister.ps1
param([string]$TaskName = "Algone nightly")
$ErrorActionPreference = "Stop"
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host "Removed '$TaskName'."
} else {
  Write-Host "'$TaskName' was not registered."
}
$launcher = Join-Path $env:LOCALAPPDATA "Algone\nightly-task.cmd"
if (Test-Path $launcher) { Remove-Item $launcher -Confirm:$false }
