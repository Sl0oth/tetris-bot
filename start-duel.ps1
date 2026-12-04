param(
    [switch]$Local,
    [switch]$Duel,
    [string]$Opponent,
    [ValidatePattern('^[A-Za-z0-9_-]+$')][string]$Room,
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
if ($Opponent -and !$Local) { throw 'Use -Local to load an opponent module in the practice arena.' }
$folder = Join-Path $PSScriptRoot '.duel'
New-Item -ItemType Directory -Force -Path $folder | Out-Null
if ($Duel) {
    if ($Local -or $Room -or $PSBoundParameters.ContainsKey('Seat')) { throw 'Use -Duel by itself to start both players.' }
    $profilesInUse = Get-CimInstance Win32_Process -Filter "Name='brave.exe'" | Where-Object {
        $_.CommandLine -and $_.CommandLine -notmatch '--type=' -and
        ($_.CommandLine.Contains((Join-Path $folder 'brave-1')) -or $_.CommandLine.Contains((Join-Path $folder 'brave-2')))
    }
    if ($profilesInUse) { throw 'Close the dedicated TETR.IO windows before starting a new duel so Brave can open their profiles together.' }
    $deps = Join-Path $folder 'test-deps'
    if (Test-Path -LiteralPath $deps) { $env:PYTHONPATH = "$deps;$env:PYTHONPATH" }
    & py (Join-Path $PSScriptRoot 'tests/live_duel.py') --brave $brave --headed
    exit $LASTEXITCODE
}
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
$match = if ($Local) { Start-LocalMatch }
if (!$Local) {
    $extension = Join-Path $folder 'game-extension'
    New-Item -ItemType Directory -Force -Path $extension | Out-Null
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'tetris-bot.user.js') -Destination $extension
    $manifest = @{
        manifest_version = 3
        name = 'SirStacksALot private match bot'
        version = '1.0'
        content_scripts = @(@{
            matches = @('https://tetr.io/*')
            js = @('tetris-bot.user.js')
            run_at = 'document_start'
            world = 'MAIN'
        })
    }
    $manifest | ConvertTo-Json -Depth 5 | Set-Content -Encoding ascii -LiteralPath (Join-Path $extension 'manifest.json')
}
Add-Type -AssemblyName System.Windows.Forms
$area = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$width = [int][Math]::Floor($area.Width / 2)
foreach ($player in $Seat) {
    if ($Local -and $match.connected[$player - 1] -gt 0) { continue }
    $x = $area.X + ($player - 1) * $width
    $profile = Join-Path $folder "brave-$player"
    $url = if ($Local) { "$base/?seat=$player" } elseif ($Room) { "https://tetr.io/#$Room" } else { 'https://tetr.io/' }
    $arguments = @("--app=$url", "--user-data-dir=`"$profile`"", '--no-first-run', '--no-default-browser-check',
        "--window-position=$x,$($area.Y)", "--window-size=$width,$($area.Height)")
    if (!$Local) { $arguments += "--load-extension=`"$extension`"" }
    Start-Process $brave -ArgumentList $arguments
}
