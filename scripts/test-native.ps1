[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
& (Join-Path $PSScriptRoot 'build-native.ps1')
$exe = Join-Path $projectRoot 'bin\ProxyWatch.exe'
$testPrefix = 'Software\PiWindowsSystemProxyTests\'
$testId = [Guid]::NewGuid().ToString('N')
$testPath = $testPrefix + $testId
$timeoutMs = 5000
$key = $null
$connections = $null
$parent = $null
$watch = $null
$created = $false

function Assert-True([bool] $Condition, [string] $Message) {
    if (-not $Condition) { throw $Message }
}

function Start-Helper([string] $Arguments) {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $exe
    $info.Arguments = $Arguments
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    return [Diagnostics.Process]::Start($info)
}

function Stop-TestProcess($Process) {
    if ($null -ne $Process) {
        try {
            if (-not $Process.HasExited) {
                $Process.Kill()
                Assert-True ($Process.WaitForExit($timeoutMs)) 'Timed out terminating test process.'
            }
        } finally {
            $Process.Dispose()
        }
    }
}

function Read-Snapshot($Task) {
    Assert-True ($Task.Wait($timeoutMs)) 'Timed out waiting for a JSON snapshot.'
    $line = $Task.GetAwaiter().GetResult()
    Assert-True (-not [string]::IsNullOrEmpty($line)) 'Helper closed stdout before a snapshot.'
    return ($line | ConvertFrom-Json)
}

function Assert-Snapshot($Snapshot, [hashtable] $Expected) {
    $names = @('proxyEnable', 'proxyServer', 'proxyOverride', 'autoConfigUrl', 'autoDetect', 'connectionFlags')
    Assert-True (($Snapshot.PSObject.Properties.Name -join ',') -ceq ($names -join ',')) 'Unexpected JSON schema.'
    foreach ($name in $names) {
        $actual = $Snapshot.$name
        $wanted = $Expected[$name]
        if ($null -eq $wanted) {
            Assert-True ($null -eq $actual) "Expected null for $name."
        } else {
            Assert-True ($actual -ceq $wanted) "Unexpected value for $name."
            if ($wanted -is [bool]) {
                Assert-True ($actual -is [bool]) "Expected boolean for $name."
            } elseif ($wanted -is [string]) {
                Assert-True ($actual -is [string]) "Expected string for $name."
            } else {
                Assert-True ($actual -is [int] -or $actual -is [long]) "Expected JSON integer for $name."
            }
        }
    }
}

function Write-Flags([uint32] $Flags) {
    $data = New-Object byte[] 12
    [BitConverter]::GetBytes($Flags).CopyTo($data, 8)
    $connections.SetValue('DefaultConnectionSettings', $data, [Microsoft.Win32.RegistryValueKind]::Binary)
}

try {
    # Reject unsafe paths BEFORE opening any registry key, including the real key.
    $invalidPaths = @(
        'Software\Microsoft\Windows\CurrentVersion\Internet Settings',
        'Software\PiWindowsSystemProxyTestsOther\x',
        $testPrefix,
        ($testPrefix + '..'),
        ($testPrefix + 'x\child'),
        ($testPrefix + 'x/child'),
        ($testPrefix + 'x y'),
        ($testPrefix + ('a' * 129))
    )
    foreach ($invalidPath in $invalidPaths) {
        $bad = Start-Helper ("$PID --test-key `"$invalidPath`"")
        try {
            $badOut = $bad.StandardOutput.ReadToEndAsync()
            $badErr = $bad.StandardError.ReadToEndAsync()
            Assert-True ($bad.WaitForExit($timeoutMs)) 'Unsafe-path rejection timed out.'
            Assert-True ($bad.ExitCode -ne 0) 'Unsafe test key was accepted.'
            Assert-True ($badOut.GetAwaiter().GetResult().Length -eq 0) 'Error case wrote to stdout.'
            Assert-True ($badErr.GetAwaiter().GetResult().Length -gt 0) 'Error case did not write stderr.'
        } finally {
            Stop-TestProcess $bad
        }
    }
    Write-Output 'PASS: unsafe test-key paths rejected.'

    # Only a fresh, random leaf in our isolated HKCU test namespace may be written.
    $existing = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($testPath)
    if ($null -ne $existing) {
        $existing.Dispose()
        throw 'Refusing to reuse an existing test key.'
    }
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($testPath)
    $created = $true
    $key.SetValue('ProxyEnable', 1, [Microsoft.Win32.RegistryValueKind]::DWord)
    $key.SetValue('ProxyServer', 'http=127.0.0.1:8123', [Microsoft.Win32.RegistryValueKind]::String)
    $bypass = '<local>;*.example.invalid;' + [char]0x6d4b + "`n`"quoted`"\path"
    $key.SetValue('ProxyOverride', $bypass, [Microsoft.Win32.RegistryValueKind]::String)
    $pac = '%SystemRoot%\test-proxy.pac'
    $key.SetValue('AutoConfigURL', $pac, [Microsoft.Win32.RegistryValueKind]::ExpandString)
    $connections = $key.CreateSubKey('Connections')
    Write-Flags 12

    # A disposable parent blocks on stdin, not a timer; every test wait is bounded.
    $parentInfo = New-Object System.Diagnostics.ProcessStartInfo
    $parentInfo.FileName = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $parentInfo.Arguments = '-NoProfile -NonInteractive -Command "[Console]::In.ReadLine() | Out-Null"'
    $parentInfo.UseShellExecute = $false
    $parentInfo.CreateNoWindow = $true
    $parentInfo.RedirectStandardInput = $true
    $parent = [Diagnostics.Process]::Start($parentInfo)
    $watch = Start-Helper ("$($parent.Id) --test-key $testPath")
    $stderr = $watch.StandardError.ReadToEndAsync()
    $expected = @{
        proxyEnable = $true
        proxyServer = 'http=127.0.0.1:8123'
        proxyOverride = $bypass
        autoConfigUrl = $pac
        autoDetect = $true
        connectionFlags = 12
    }
    Assert-Snapshot (Read-Snapshot ($watch.StandardOutput.ReadLineAsync())) $expected
    Write-Output 'PASS: initial snapshot, JSON escaping, raw PAC URL and flags at offset 8.'

    $pending = $watch.StandardOutput.ReadLineAsync()
    $key.SetValue('ProxyServer', 'socks=127.0.0.1:9123', [Microsoft.Win32.RegistryValueKind]::String)
    $expected.proxyServer = 'socks=127.0.0.1:9123'
    Assert-Snapshot (Read-Snapshot $pending) $expected
    Write-Output 'PASS: ProxyServer edit triggers a changed snapshot.'

    # Keep this SAME pending read after the quiet window: never abandon a read
    # that could consume a subsequent related notification.
    $pending = $watch.StandardOutput.ReadLineAsync()
    $key.SetValue('UnrelatedTestValue', 'ignored', [Microsoft.Win32.RegistryValueKind]::String)
    Assert-True (-not $pending.Wait(600)) 'Unrelated value produced an extra snapshot.'
    $key.SetValue('ProxyServer', 'http=127.0.0.1:8124', [Microsoft.Win32.RegistryValueKind]::String)
    $expected.proxyServer = 'http=127.0.0.1:8124'
    Assert-Snapshot (Read-Snapshot $pending) $expected
    Write-Output 'PASS: unrelated edit is suppressed; next related edit still arrives.'

    $pending = $watch.StandardOutput.ReadLineAsync()
    Write-Flags 4
    $expected.autoDetect = $false
    $expected.connectionFlags = 4
    Assert-Snapshot (Read-Snapshot $pending) $expected
    Write-Output 'PASS: Connections subtree edit triggers a snapshot; PAC URL is retained.'

    $pending = $watch.StandardOutput.ReadLineAsync()
    $connections.SetValue('DefaultConnectionSettings', (New-Object byte[] 11), [Microsoft.Win32.RegistryValueKind]::Binary)
    $expected.connectionFlags = $null
    Assert-Snapshot (Read-Snapshot $pending) $expected
    Write-Output 'PASS: truncated connection settings yield null flags and false autodetect.'

    $pending = $watch.StandardOutput.ReadLineAsync()
    $parent.StandardInput.Close()
    Assert-True ($parent.WaitForExit($timeoutMs)) 'Disposable parent failed to exit.'
    Assert-True ($watch.WaitForExit($timeoutMs)) 'Helper did not exit after its parent.'
    Assert-True ($watch.ExitCode -eq 0) 'Helper returned an error after parent exit.'
    Assert-True ($pending.Wait($timeoutMs)) 'stdout did not close.'
    Assert-True ($null -eq $pending.GetAwaiter().GetResult()) 'Unexpected trailing snapshot.'
    Assert-True ($stderr.GetAwaiter().GetResult().Length -eq 0) 'Helper wrote unexpected stderr.'
    Write-Output 'PASS: parent exit terminates helper normally; no extra JSON or stderr.'
} finally {
    # Even after an assertion/timeout, stop processes before deleting this leaf.
    try {
        try { Stop-TestProcess $watch } finally { Stop-TestProcess $parent }
    } finally {
        try {
            if ($null -ne $connections) { $connections.Dispose() }
            if ($null -ne $key) { $key.Dispose() }
        } finally {
            if ($created) {
                # Never delete the namespace root or accept a caller-supplied path.
                Assert-True ($testPath -ceq ($testPrefix + $testId)) 'Unsafe cleanup path.'
                [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($testPath, $false)
                $remaining = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($testPath)
                if ($null -ne $remaining) {
                    $remaining.Dispose()
                    throw 'Temporary registry key cleanup failed.'
                }
                Write-Output "CLEANUP: removed only HKCU\$testPath"
            }
        }
    }
}

Write-Output 'All isolated native helper tests passed.'
