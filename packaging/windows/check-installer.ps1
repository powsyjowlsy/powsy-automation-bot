# Installs the built installer, opens Powsy, installs over it and uninstalls it, and checks
# what stays behind. It changes the computer it runs on, so it only runs on GitHub's own
# build machines, which are thrown away afterwards. Needs `npm run package:windows` first.
# Plain ASCII only: Windows PowerShell reads a file without a byte order mark as ANSI.
param([string]$Setup)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Stop-Refused([string]$why) {
    [Console]::Error.WriteLine("$why Nothing was done.")
    exit 2
}

if ($env:CI -ne 'true' -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    Stop-Refused "This script installs and removes Powsy, so it only runs on GitHub's own build machines."
}

$program = Join-Path $env:LOCALAPPDATA 'Programs\Powsy Automation Bot'
$homeFolder = Join-Path $env:LOCALAPPDATA 'Powsy Automation Bot'
if ((Test-Path -LiteralPath $program) -or (Test-Path -LiteralPath $homeFolder)) {
    Stop-Refused 'This machine already has Powsy or its data.'
}

$data = Join-Path $homeFolder 'data'
$database = Join-Path $data 'powsy.sqlite'
$marker = Join-Path $data 'installer-check.txt'
$launcher = Join-Path $program 'Powsy.exe'
$shippedNode = Join-Path $program 'node\node.exe'
$shortcut = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Powsy Automation Bot.lnk'
$sharedShortcut = Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Powsy Automation Bot.lnk'
$entry = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{A426DFDD-0079-401F-8342-60414D8A2A73}_is1'
$sharedEntries = @("HKLM:\$entry", "HKLM:\$($entry -replace '^Software', 'Software\WOW6432Node')")
$silent = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART')
$setupLog = Join-Path ([IO.Path]::GetTempPath()) 'powsy-setup.log'
$version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\..\package.json') -Raw | ConvertFrom-Json).version
if (-not $Setup) { $Setup = Join-Path $PSScriptRoot "..\out\Powsy-Setup-$version.exe" }

# Anything long and unbroken could be a token or a key.
function Hide-Secrets([string]$text) { $text -replace '[A-Za-z0-9_\-]{32,}', '[hidden]' }

function Step([string]$text) { Write-Host "== $text" }

function Assert([bool]$holds, [string]$what) {
    if (-not $holds) { throw "Not true: $what" }
}

# Asks until the block gives something.
function Wait-For([string]$what, [int]$seconds, [scriptblock]$look) {
    $end = (Get-Date).AddSeconds($seconds)
    while ($true) {
        $found = & $look
        if ($found) { return $found }
        if ((Get-Date) -gt $end) { throw "Waited $seconds seconds in vain for $what." }
        Start-Sleep -Milliseconds 500
    }
}

function Invoke-Program([string]$file, [string[]]$arguments, [int]$seconds) {
    $process = Start-Process -FilePath $file -ArgumentList $arguments -PassThru
    # Without this the exit code is lost once the program has ended.
    $null = $process.Handle
    if (-not $process.WaitForExit($seconds * 1000)) { throw "$file did not end within $seconds seconds." }
    Assert ($process.ExitCode -eq 0) "$file ends with code 0 (it was $($process.ExitCode))"
}

# Every process that runs a program from the program folder. Wrap it in @() where it is used:
# none at all arrives as nothing, and nothing has no Count.
function Get-Ours {
    @(Get-CimInstance Win32_Process | Where-Object {
        $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$program\", [StringComparison]::OrdinalIgnoreCase)
    })
}

function Install-Powsy {
    Invoke-Program $Setup ($silent + "/LOG=`"$setupLog`"") 300
    foreach ($file in @($launcher, $shippedNode, (Join-Path $program 'app\server\dist\index.js'), (Join-Path $program 'unins000.exe'), $shortcut)) {
        Assert (Test-Path -LiteralPath $file) "$file exists"
    }
    Assert (Test-Path -LiteralPath "HKCU:\$entry") 'the uninstall entry is in the part of the registry for this person'
    Assert ((Get-ItemProperty -LiteralPath "HKCU:\$entry").DisplayVersion -eq $version) "the entry says version $version"
    # The build machine's account is an administrator, so look at what the installer used.
    foreach ($key in $sharedEntries) { Assert (-not (Test-Path -LiteralPath $key)) "there is no entry for everyone in $key" }
    Assert (-not (Test-Path -LiteralPath $sharedShortcut)) 'there is no Start menu entry for everyone'
    Assert ([bool](Select-String -LiteralPath $setupLog -SimpleMatch 'Administrative install mode: No')) 'it installed without administrator rights'
}

# Starts Powsy.exe as a double click does, and returns once the page answers.
function Open-Powsy {
    Start-Process -FilePath $launcher
    $found = Wait-For 'Powsy to listen' 120 {
        $node = @(Get-Ours | Where-Object { $_.ExecutablePath -eq $shippedNode })
        if ($node.Count -eq 1) {
            $listening = @(Get-NetTCPConnection -State Listen -OwningProcess $node[0].ProcessId -ErrorAction SilentlyContinue)
            if ($listening.Count -gt 0) { @{ Process = $node[0]; Listening = $listening } }
        }
    }
    Assert ($found.Process.CommandLine -like '*--launcher*') 'the shipped Node was started by the launcher'
    Assert (@($found.Listening | Where-Object { $_.LocalAddress -ne '127.0.0.1' }).Count -eq 0) 'it listens on 127.0.0.1 only'
    $port = $found.Listening[0].LocalPort
    Assert ($port -ge 4317 -and $port -le 4326) "port $port is one of the launcher's"
    $url = "http://127.0.0.1:$port"
    $page = Invoke-WebRequest -Uri "$url/" -UseBasicParsing -TimeoutSec 30
    Assert ($page.Content -like '*id="root"*') 'the page is served'
    $session = Invoke-RestMethod -Uri "$url/api/session" -TimeoutSec 30
    Assert ($session.app -eq 'Powsy Automation Bot' -and [bool]$session.token) '/api/session answers'
    Assert (Test-Path -LiteralPath $database) "the database is $database"
    Assert (-not (Test-Path -LiteralPath (Join-Path $program 'app\data'))) 'there is no data folder in the program folder'
    Write-Host "Powsy answers on $url."
    @{ Url = $url; Token = $session.token }
}

function Close-Powsy {
    Invoke-Program $launcher @('--quit') 90
    Assert (@(Get-Ours).Count -eq 0) 'nothing of Powsy runs after --quit'
}

# What winget wrote about its last run. The window with the reason can't be read from here.
function Show-WingetLog {
    $folder = Join-Path $env:LOCALAPPDATA 'Packages\Microsoft.DesktopAppInstaller_8wekyb3d8bbwe\LocalState\DiagOutputDir'
    $log = Get-ChildItem -Path (Join-Path $folder 'WinGet-*.log') -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1
    if (-not $log) { Write-Host 'winget left no log.'; return }
    Write-Host "---- $($log.Name) (last 40 lines)"
    Get-Content -LiteralPath $log.FullName -Tail 40 -Encoding UTF8 | ForEach-Object { Write-Host (Hide-Secrets $_) }
}

# A real install with winget, the way the button does it. It needs the network and may meet
# a question about terms that nobody here answers, so it can only warn.
function Test-FfmpegInstall($app) {
    $url = $app.Url
    try {
        $tool = (Invoke-RestMethod -Uri "$url/api/tools" -TimeoutSec 30).tools | Where-Object { $_.tool -eq 'ffmpeg' }
        if (-not $tool.canInstall) {
            Write-Host '::warning::winget was not found on this machine, so no real install was tried.'
            return
        }
        $headers = @{ Origin = $url; 'x-powsy-token' = $app.Token }
        $answer = Invoke-WebRequest -Method Post -Uri "$url/api/tools/ffmpeg/install" -Headers $headers -ContentType 'application/json' -Body '{}' -UseBasicParsing -SkipHttpErrorCheck -TimeoutSec 60
        if ($answer.StatusCode -ne 202 -and $answer.StatusCode -ne 200) {
            Write-Host "::warning::No real install was made: $(($answer.Content | ConvertFrom-Json).error)"
            return
        }
        # After a failure the window stays open for the person to read, but winget is gone.
        $seen = @{ Winget = Get-Date }
        $done = Wait-For 'the winget install to end' 300 {
            $now = (Invoke-RestMethod -Uri "$url/api/tools" -TimeoutSec 30).tools | Where-Object { $_.tool -eq 'ffmpeg' }
            if ($now.state -eq 'idle') { return $now }
            if (Get-Process -Name winget -ErrorAction SilentlyContinue) { $seen.Winget = Get-Date }
            if ($now.state -eq 'installing' -and ((Get-Date) - $seen.Winget).TotalSeconds -gt 20) { throw 'winget ended with a failure, and its window waits for Enter.' }
        }
        if ($done.problem) {
            Write-Host "::warning::winget did not install FFmpeg: $($done.problem)"
        } else {
            Write-Host 'winget installed FFmpeg through the app.'
            (Invoke-RestMethod -Uri "$url/api/engines" -TimeoutSec 60).checks |
                Where-Object { $_.id -eq 'ffmpeg' -or $_.id -eq 'ffprobe' } |
                ForEach-Object { Write-Host "$($_.label): $($_.status). $($_.detail)" }
        }
    } catch {
        Write-Host "::warning::The winget install did not work here: $(Hide-Secrets $_.Exception.Message)"
        Show-WingetLog
        # Nobody here can press Enter or answer. It is the window this check opened.
        Get-CimInstance Win32_Process |
            Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*Gyan.FFmpeg.Essentials*' } |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    }
}

# Every file of the data folder with its size and checksum.
function Get-Snapshot {
    (Get-ChildItem -LiteralPath $data -Recurse -File -Force | Sort-Object FullName | ForEach-Object {
        "$($_.FullName) $($_.Length) $((Get-FileHash -LiteralPath $_.FullName).Hash)"
    }) -join "`n"
}

# The Bot log lines, as text that is the same for the same line.
function Get-LogLines($app) {
    @((Invoke-RestMethod -Uri "$($app.Url)/api/log?limit=500" -TimeoutSec 30).entries | ForEach-Object { "$($_.id) $($_.message)" })
}

function Assert-DataKept([string]$markerHash, [long]$databaseSize) {
    Assert ((Get-FileHash -LiteralPath $marker).Hash -eq $markerHash) 'the marker file is unchanged'
    Assert ((Test-Path -LiteralPath $database) -and (Get-Item -LiteralPath $database).Length -ge $databaseSize) 'the database is still there and has not shrunk'
}

try {
    Assert (Test-Path -LiteralPath $Setup) "$Setup exists"

    Step 'Install silently'
    Install-Powsy
    Assert (-not (Test-Path -LiteralPath $data)) 'installing makes no data'

    Step 'Open, look around and quit'
    $app = Open-Powsy
    Test-FfmpegInstall $app
    Close-Powsy
    Set-Content -LiteralPath $marker -Value 'This file must survive updates and uninstalling.'
    $markerHash = (Get-FileHash -LiteralPath $marker).Hash
    $size = (Get-Item -LiteralPath $database).Length
    Write-Host "Database: $size bytes, SHA-256 $((Get-FileHash -LiteralPath $database).Hash)"

    Step 'Install over it while it is closed'
    $before = Get-Snapshot
    Install-Powsy
    Assert ((Get-Snapshot) -ceq $before) 'installing over changes nothing in the data folder'

    Step 'Install over it while it is open'
    $app = Open-Powsy
    $lines = @(Get-LogLines $app)
    Assert ($lines.Count -gt 0) 'the Bot log has lines'
    $leftover = Join-Path $program 'app\left-by-the-old-version.txt'
    Set-Content -LiteralPath $leftover -Value 'old'
    $old = @(Get-Ours | ForEach-Object { $_.ProcessId })
    Install-Powsy
    Assert (@(Get-Ours | Where-Object { $old -contains $_.ProcessId }).Count -eq 0) 'the open copy was closed'
    Assert (-not (Test-Path -LiteralPath $leftover)) 'files of the old version are gone'
    Assert-DataKept $markerHash $size

    Step 'Open the new one'
    $app = Open-Powsy
    $after = @(Get-LogLines $app)
    Assert (@($lines | Where-Object { $after -cnotcontains $_ }).Count -eq 0) 'the new copy still has the earlier Bot log lines'
    $oldest = $after[-1]
    $size = (Get-Item -LiteralPath $database).Length

    Step 'Uninstall while it is open'
    Invoke-Program (Join-Path $program 'unins000.exe') $silent 180
    # The uninstaller hands its work to a copy of itself and ends before that copy does.
    $null = Wait-For 'the program folder, Start menu entry and uninstall entry to go' 180 {
        -not (Test-Path -LiteralPath $program) -and -not (Test-Path -LiteralPath $shortcut) -and -not (Test-Path -LiteralPath "HKCU:\$entry")
    }
    Assert (@(Get-Ours).Count -eq 0) 'nothing of Powsy runs after uninstalling'
    Assert-DataKept $markerHash $size
    # Read with the build machine's Node, as the one that came with Powsy is gone.
    $read = "const {DatabaseSync}=require('node:sqlite');const row=new DatabaseSync(process.argv[1],{readOnly:true}).prepare('SELECT id, message FROM bot_log ORDER BY id LIMIT 1').get();console.log(row.id+' '+row.message)"
    $first = (& node --disable-warning=ExperimentalWarning -e $read $database) -join "`n"
    Assert ($LASTEXITCODE -eq 0 -and $first -ceq $oldest) 'the database still holds the first Bot log line'

    Write-Host 'The installer passed every check.'
} catch {
    Write-Host "::error::$(Hide-Secrets $_.Exception.Message)"
    Write-Host (Hide-Secrets $_.ScriptStackTrace)
    foreach ($log in @((Join-Path $homeFolder 'logs\powsy.old.log'), (Join-Path $homeFolder 'logs\powsy.log'), $setupLog)) {
        if (Test-Path -LiteralPath $log) {
            Write-Host "---- $log (last 200 lines)"
            Get-Content -LiteralPath $log -Tail 200 -Encoding UTF8 | ForEach-Object { Write-Host (Hide-Secrets $_) }
        }
    }
    exit 1
}
