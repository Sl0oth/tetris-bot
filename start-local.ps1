param(
    [string]$Opponent,
    [ValidateSet(1, 2)][int[]]$Seat = @(1, 2)
)
$ErrorActionPreference = 'Stop'
$base = 'http://127.0.0.1:4317'
$brave = @(
    "$env:ProgramFiles\BraveSoftware\Brave-Browser\Application\brave.exe"
    "${env:ProgramFiles(x86)}\BraveSoftware\Brave-Browser\Application\brave.exe"
    "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\Application\brave.exe"
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (!$brave) { throw 'Brave is required to open the two match windows.' }
$folder = Join-Path $PSScriptRoot '.duel'
New-Item -ItemType Directory -Force -Path $folder | Out-Null
function Read-Match {
    try { Invoke-RestMethod "$base/state" -TimeoutSec 2 } catch { $null }
}
function Start-LocalMatch {
    if ($Opponent) { $Opponent = (Resolve-Path -LiteralPath $Opponent).Path }
    $match = Read-Match
    if (!$match) {
        $arguments = @('"' + (Join-Path $PSScriptRoot 'versus.js') + '"')
        if ($Opponent) { $arguments += '"' + $Opponent + '"' }
        $server = Start-Process (Get-Command node).Source -ArgumentList $arguments -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $folder 'server-error.log') -RedirectStandardOutput (Join-Path $folder 'server.log')
        for ($i = 0; $i -lt 30 -and !$match; $i++) {
            if ($server.HasExited) { throw (Get-Content -Raw (Join-Path $folder 'server-error.log')) }
            Start-Sleep -Milliseconds 150
            $match = Read-Match
        }
        if (!$match) { throw 'The local match server did not start.' }
    }
    if ($match.arena -ne 'brave-bot-duel') { throw 'Port 4317 belongs to another application.' }
    if ([string]$match.opponentPath -ne [string]$Opponent) { throw 'Close both practice windows, wait 15 seconds, then relaunch with the requested opponent.' }
    return $match
}
$match = Start-LocalMatch
Add-Type -AssemblyName System.Windows.Forms
$area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$width = [int][Math]::Floor($area.Width / 2)
foreach ($player in $Seat) {
    if ($match.connected[$player - 1] -gt 0) { continue }
    $x = $area.X + ($player - 1) * $width
    $profile = Join-Path $folder "local-$player"
    $url = "$base/?seat=$player"
    $arguments = @("--app=$url", "--user-data-dir=`"$profile`"", '--no-first-run', '--no-default-browser-check',
        "--window-position=$x,$($area.Y)", "--window-size=$width,$($area.Height)")
    Start-Process $brave -ArgumentList $arguments
}
