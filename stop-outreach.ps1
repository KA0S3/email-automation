$ErrorActionPreference = 'Stop'
$site = 'http://localhost:4317'
$headers = @{ 'X-Outreach-Desk' = '1' }

function Get-OutreachListener {
    $match = netstat.exe -ano -p tcp | Select-String '^\s*TCP\s+127\.0\.0\.1:4317\s+\S+\s+LISTENING\s+(\d+)\s*$'
    if ($match) { [int]($match | Select-Object -First 1).Matches[0].Groups[1].Value }
}

function Get-OutreachState {
    Invoke-RestMethod -Uri "$site/api/state" -Headers $headers -TimeoutSec 4
}

try {
    $listenerId = Get-OutreachListener
    if (!$listenerId) { exit 0 }
    $listener = Get-Process -Id $listenerId
    $state = Get-OutreachState
    if ($listener.ProcessName -ne 'node' -or $state.messageTools -ne $true) {
        throw 'Port 4317 is in use by a process other than Outreach Control.'
    }
    if (!$state.settings.paused) {
        Invoke-RestMethod -Method Post -Uri "$site/api/queue" -Headers $headers -ContentType 'application/json' -Body '{"paused":true}' -TimeoutSec 4 | Out-Null
    }
    if ($state.metrics.sending -or $state.sendingTest) { Write-Host 'Waiting for the current email attempt to finish.' }
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    do {
        if ((Get-OutreachListener) -ne $listenerId) { throw 'The listener changed while preparing to restart. Run Restart again.' }
        $state = Get-OutreachState
        if (!$state.metrics.sending -and !$state.sendingTest -and $state.settings.paused) { break }
        Start-Sleep -Milliseconds 350
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($state.metrics.sending -or $state.sendingTest -or !$state.settings.paused) {
        throw 'Outreach Control still has an active send. Wait for it to finish, then run Restart again.'
    }
    if ((Get-OutreachListener) -ne $listenerId) { throw 'The listener changed while preparing to restart. Run Restart again.' }
    Stop-Process -InputObject $listener
    if (!$listener.WaitForExit(5000)) { throw 'Outreach Control did not stop within five seconds.' }
    Write-Host 'Stopped the previous Outreach Control server.'
} catch {
    Write-Host "Restart could not stop the server. $($_.Exception.Message)"
    exit 1
}
