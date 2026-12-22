# AfterUpdate: reads how this PC is set up and prints one JSON document.
# It only reads. No administrator rights needed. Each section may fail alone.
# Works with Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }

$items = New-Object System.Collections.ArrayList
$sections = @{}
$meta = @{ build = ''; version = ''; termsrv = ''; hotfixes = @(); elevated = $false }

function Add-Item([string]$Group, [string]$Key, [string]$Name, [string]$State, [hashtable]$More) {
    $o = @{ id = "${Group}:$Key"; group = $Group; name = $Name; state = $State }
    if ($More) { foreach ($k in $More.Keys) { $o[$k] = $More[$k] } }
    [void]$items.Add($o)
}
function Section([string]$Name, [scriptblock]$Body) {
    try { & $Body; $sections[$Name] = 'ok' } catch { $sections[$Name] = [string]$_.Exception.Message }
}

try {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $meta.elevated = (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
} catch { }

Section 'build' {
    $cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $meta.build = "$($cv.CurrentBuildNumber).$($cv.UBR)"
    $meta.version = [string]$cv.DisplayVersion
}
Section 'hotfix' { $meta.hotfixes = @(Get-HotFix | ForEach-Object { [string]$_.HotFixID } | Sort-Object -Unique) }
Section 'termsrv' {
    $v = (Get-Item (Join-Path $env:SystemRoot 'System32\termsrv.dll')).VersionInfo
    $meta.termsrv = "$($v.FileMajorPart).$($v.FileMinorPart).$($v.FileBuildPart).$($v.FilePrivatePart)"
}

Section 'rdp' {
    $v = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server').fDenyTSConnections
    $state = 'off'; if ($v -eq 0) { $state = 'on' }
    Add-Item 'rdp' 'enabled' 'Remote Desktop' $state
}
Section 'firewall' {
    $rules = @(Get-NetFirewallRule -Group '@FirewallAPI.dll,-28752' | Where-Object { "$($_.Direction)" -eq 'Inbound' })
    $on = @($rules | Where-Object { "$($_.Enabled)" -eq 'True' }).Count
    $state = 'partial'
    if ($on -eq 0) { $state = 'off' } elseif ($on -eq $rules.Count) { $state = 'on' }
    Add-Item 'firewall' 'rdp' 'Remote Desktop firewall rules' $state
}
Section 'port' {
    $open = @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | ForEach-Object { $_.Port })
    foreach ($p in @(@(3389, 'Remote Desktop port 3389'), @(22, 'SSH port 22'))) {
        $state = 'closed'; if ($open -contains $p[0]) { $state = 'listening' }
        Add-Item 'port' ([string]$p[0]) $p[1] $state
    }
}
Section 'rdpwrap' {
    $ini = Join-Path $env:ProgramFiles 'RDP Wrapper\rdpwrap.ini'
    if (Test-Path -LiteralPath $ini) {
        if (-not $meta.termsrv) { throw 'The termsrv.dll version could not be read.' }
        $pattern = '^\s*\[' + [regex]::Escape($meta.termsrv) + '\]\s*$'
        $state = 'missing'
        if (Select-String -LiteralPath $ini -Pattern $pattern -Quiet) { $state = 'ok' }
        Add-Item 'rdpwrap' 'section' 'RDP Wrapper support for this Windows' $state @{ detail = $meta.termsrv }
    }
}

Section 'service' {
    $core = 'sshd', 'TermService', 'Tailscale'
    foreach ($s in @(Get-CimInstance Win32_Service)) {
        $n = [string]$s.Name
        if ($n -match '_[0-9a-fA-F]{4,}$') { continue }
        $key = "HKLM:\SYSTEM\CurrentControlSet\Services\$n"
        $trigger = $false; $delayed = $false
        try {
            if ($core -notcontains $n) { $trigger = Test-Path -LiteralPath "$key\TriggerInfo" }
            $delayed = [bool]((Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).DelayedAutostart)
        } catch { }
        $start = 'other'
        if ($s.StartMode -eq 'Auto') { $start = 'auto' } elseif ($s.StartMode -eq 'Manual') { $start = 'manual' } elseif ($s.StartMode -eq 'Disabled') { $start = 'disabled' }
        $state = 'stopped'; if ($s.State -eq 'Running') { $state = 'running' }
        Add-Item 'service' $n ([string]$s.DisplayName) $state @{ serviceName = $n; startType = $start; trigger = $trigger; delayed = $delayed }
    }
}

Section 'task' {
    foreach ($t in @(Get-ScheduledTask)) {
        if ($t.TaskPath -like '\Microsoft\*') { continue }
        $state = 'enabled'; if ("$($t.State)" -eq 'Disabled') { $state = 'disabled' }
        Add-Item 'task' "$($t.TaskPath)$($t.TaskName)" ([string]$t.TaskName) $state @{ taskPath = [string]$t.TaskPath; taskName = [string]$t.TaskName }
    }
}

Section 'startup' {
    $approved = {
        param($Hive, $Kind, $Name)
        $k = "${Hive}:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\$Kind"
        $p = Get-ItemProperty -LiteralPath $k -ErrorAction SilentlyContinue
        if ($p -and $p.PSObject.Properties[$Name]) {
            $b = $p.PSObject.Properties[$Name].Value
            if ($b -and ($b[0] -band 1)) { return 'disabled' }
        }
        return 'enabled'
    }
    $runs = @(
        @('HKCU', 'SOFTWARE\Microsoft\Windows\CurrentVersion\Run', 'Run', 'user'),
        @('HKLM', 'SOFTWARE\Microsoft\Windows\CurrentVersion\Run', 'Run', 'all users'),
        @('HKLM', 'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run', 'Run32', 'all users 32-bit'))
    foreach ($r in $runs) {
        $key = Get-Item -LiteralPath "$($r[0]):\$($r[1])" -ErrorAction SilentlyContinue
        if (-not $key) { continue }
        foreach ($n in $key.GetValueNames()) {
            if (-not $n) { continue }
            Add-Item 'startup' "$($r[3]):$n" $n (& $approved $r[0] $r[2] $n)
        }
    }
    foreach ($f in @(@('HKCU', 'Startup', 'user folder'), @('HKLM', 'CommonStartup', 'all users folder'))) {
        $dir = [Environment]::GetFolderPath($f[1])
        if (-not $dir) { continue }
        foreach ($file in @(Get-ChildItem -LiteralPath $dir -File -ErrorAction SilentlyContinue)) {
            if ($file.Name -eq 'desktop.ini') { continue }
            Add-Item 'startup' "$($f[2]):$($file.Name)" $file.BaseName (& $approved $f[0] 'StartupFolder' $file.Name)
        }
    }
}

Section 'device' {
    foreach ($d in @(Get-PnpDevice -PresentOnly)) {
        $code = [int]$d.ConfigManagerErrorCode
        if ($code -eq 0) { continue }
        $name = [string]$d.FriendlyName; if (-not $name) { $name = [string]$d.InstanceId }
        Add-Item 'device' ([string]$d.InstanceId) $name 'problem' @{ detail = "code $code" }
    }
}

Section 'power' {
    $active = (& powercfg.exe /getactivescheme) -join ' '
    if ($active -notmatch '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})') { throw 'The power plan could not be read.' }
    $guid = $Matches[1]
    $label = $guid; if ($active -match '\((.+)\)') { $label = $Matches[1] }
    Add-Item 'power' 'plan' 'Power plan' $label @{ scheme = $guid }
    foreach ($q in @(@('SUB_BUTTONS', 'LIDACTION', 'lid', 'Closing the lid'), @('SUB_SLEEP', 'STANDBYIDLE', 'sleep', 'Sleep timer'))) {
        $out = (& powercfg.exe /qh $guid $q[0] $q[1]) -join "`n"
        $hex = @([regex]::Matches($out, '0x[0-9a-fA-F]{8}') | ForEach-Object { $_.Value })
        foreach ($i in 0, 1) {
            $src = 'ac', 'dc'
            $where = 'plugged in', 'on battery'
            $state = 'unknown'; $more = @{ scheme = $guid }
            if ($hex.Count -ge 2) { $state = [string][Convert]::ToInt64($hex[$hex.Count - 2 + $i], 16) }
            else { $more.reason = 'This PC does not report that setting.' }
            Add-Item 'power' "$($q[2])-$($src[$i])" "$($q[3]) ($($where[$i]))" $state $more
        }
    }
}

Section 'net' {
    $route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric | Select-Object -First 1
    if ($route) {
        $dns = @((Get-DnsClientServerAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4).ServerAddresses) -join ', '
        Add-Item 'net' 'dns' 'DNS servers' $dns
    }
    $i = Get-ItemProperty 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Internet Settings'
    $proxy = 'none'
    if ($i.ProxyEnable -eq 1) { $proxy = [string]$i.ProxyServer } elseif ($i.AutoConfigURL) { $proxy = [string]$i.AutoConfigURL }
    Add-Item 'net' 'proxy' 'Proxy' $proxy
}

Section 'tool' {
    foreach ($n in 'git', 'node', 'python', 'claude') {
        $c = Get-Command $n -CommandType Application, ExternalScript -ErrorAction SilentlyContinue | Where-Object { $_.Source -notlike '*\WindowsApps\*' } | Select-Object -First 1
        if ($c) { Add-Item 'tool' $n $n 'present' @{ detail = [string]$c.Source } } else { Add-Item 'tool' $n $n 'missing' }
    }
}

@{ platform = 'win32'; meta = $meta; sections = $sections; items = $items } | ConvertTo-Json -Depth 6 -Compress
