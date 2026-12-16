# First-logon configuration for us-win2022-srv (Windows Server 2022 Datacenter Desktop Experience)
# Network mode: behind iKuai soft router on vmbr1 (NAT) -> keep DHCP, iKuai hands out the LAN address.
# Pure ASCII on purpose: this file is injected into install.wim and run by PowerShell 5.1.
$ErrorActionPreference = 'Continue'
$log = 'C:\win2022-setup.log'

function Log([string]$m) {
    try { Add-Content -Path $log -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $m) -Encoding ASCII } catch {}
}

Log '=== win2022 first logon setup start ==='

# --- 0) wait for PnP / network stack
Start-Sleep -Seconds 8

# --- 1) locate the virtio-win CD by volume label (drive letter independent)
$cd = $null
try {
    $cd = Get-CimInstance Win32_LogicalDisk -ErrorAction SilentlyContinue |
          Where-Object { $_.DriveType -eq 5 -and $_.VolumeName -like 'virtio-win*' } |
          Select-Object -First 1
} catch {}
if ($cd) { Log ('virtio cd: ' + $cd.DeviceID + ' label=' + $cd.VolumeName) } else { Log 'virtio cd NOT found' }

# --- 2) make sure all 2k22 virtio drivers are installed in the running OS
if ($cd) {
    $infs = @()
    try {
        $infs = Get-ChildItem -Path ($cd.DeviceID + '\') -Recurse -Filter '*.inf' -ErrorAction SilentlyContinue |
                Where-Object { $_.FullName -match '\\2k22\\' }
    } catch {}
    $n = 0
    foreach ($inf in $infs) {
        try { & pnputil.exe /add-driver $inf.FullName /install 2>&1 | Out-Null; $n++ } catch {}
    }
    Log ('virtio infs processed: ' + $n)
}

# --- 3) network: bring up the virtio NIC in DHCP mode and wait for the iKuai lease
Start-Sleep -Seconds 3
$nic = $null
try {
    $nic = Get-NetAdapter -ErrorAction SilentlyContinue |
           Where-Object { $_.InterfaceDescription -like '*VirtIO*' } |
           Select-Object -First 1
    if (-not $nic) {
        $nic = Get-NetAdapter -ErrorAction SilentlyContinue |
               Where-Object { $_.Status -eq 'Up' } | Select-Object -First 1
    }
} catch {}
if ($nic) {
    $idx = $nic.ifIndex
    Log ('nic: ' + $nic.Name + ' idx=' + $idx + ' desc=' + $nic.InterfaceDescription)
    try {
        Set-NetIPInterface -InterfaceIndex $idx -Dhcp Enabled -ErrorAction SilentlyContinue
        & ipconfig.exe /release 2>&1 | Out-Null
        & ipconfig.exe /renew 2>&1 | Out-Null
        $ip = $null
        for ($i = 0; $i -lt 24; $i++) {
            $addr = Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                    Where-Object { $_.IPAddress -notlike '169.254.*' -and $_.IPAddress -ne '127.0.0.1' } |
                    Select-Object -First 1
            if ($addr) { $ip = $addr; break }
            Start-Sleep -Seconds 5
        }
        if ($ip) {
            Log ('dhcp lease: ' + $ip.IPAddress + '/' + $ip.PrefixLength)
        } else {
            Log 'no dhcp lease yet (iKuai may not be serving DHCP yet)'
        }
    } catch {
        Log ('network error: ' + $_.Exception.Message)
    }
} else {
    Log 'no network adapter found'
}

# --- 4) QEMU guest agent (for PVE snapshots / shutdown / agent exec)
if ($cd) {
    $msi = Join-Path $cd.DeviceID 'guest-agent\qemu-ga-x86_64.msi'
    if (Test-Path $msi) {
        try {
            Start-Process -FilePath 'msiexec.exe' -ArgumentList ('/i "' + $msi + '" /qn /norestart') -Wait
            Log 'qemu-ga msi installed'
        } catch { Log ('qemu-ga install error: ' + $_.Exception.Message) }
    } else {
        Log 'qemu-ga msi missing on cd'
    }
}
Start-Sleep -Seconds 3
try {
    $svc = Get-Service -Name 'qemu-ga' -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -ne 'Running') { Start-Service -Name 'qemu-ga' -ErrorAction SilentlyContinue }
    Log 'qemu-ga service checked'
} catch {}

# --- 5) enable RDP + firewall rules (language independent)
try {
    Set-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server' -Name 'fDenyTSConnections' -Value 0 -ErrorAction Stop
    Enable-NetFirewallRule -Name 'RemoteDesktop-UserMode-In-TCP','RemoteDesktop-UserMode-In-UDP' -ErrorAction Stop
    New-NetFirewallRule -Name 'RDP-TCP-3389' -DisplayName 'RDP-TCP-3389' -Direction In -Protocol TCP -LocalPort 3389 -Action Allow -ErrorAction SilentlyContinue | Out-Null
    New-NetFirewallRule -Name 'RDP-UDP-3389' -DisplayName 'RDP-UDP-3389' -Direction In -Protocol UDP -LocalPort 3389 -Action Allow -ErrorAction SilentlyContinue | Out-Null
    New-NetFirewallRule -Name 'ICMPv4-Echo-In' -DisplayName 'ICMPv4-Echo-In' -Direction In -Protocol ICMPv4 -IcmpType 8 -Action Allow -ErrorAction SilentlyContinue | Out-Null
    Restart-Service -Name 'TermService' -Force -ErrorAction SilentlyContinue
    if ((Get-Service -Name 'TermService').Status -ne 'Running') { Start-Service -Name 'TermService' -ErrorAction Stop }
    Log 'rdp enabled'
} catch {
    Log ('rdp error: ' + $_.Exception.Message)
    throw
}

# --- 6) timezone / power / password policy
try { Set-TimeZone -Id 'China Standard Time' -ErrorAction SilentlyContinue; Log 'timezone set' } catch {}
try {
    powercfg.exe /h off 2>&1 | Out-Null
    powercfg.exe /setactive '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c' 2>&1 | Out-Null
    powercfg.exe /change 'standby-timeout-ac' 0 2>&1 | Out-Null
    powercfg.exe /change 'monitor-timeout-ac' 0 2>&1 | Out-Null
    Log 'power plan set'
} catch {}
try {
    & wmic.exe useraccount where "name='Administrator'" set PasswordExpires=FALSE 2>&1 | Out-Null
    Log 'administrator password expiry disabled'
} catch {}

# --- 7) done marker (used by the PVE host to confirm completion)
try { Set-Content -Path 'C:\WIN2022-READY.txt' -Value ('ready ' + (Get-Date -Format 's')) -Encoding ASCII } catch {}
Log '=== win2022 first logon setup done ==='
