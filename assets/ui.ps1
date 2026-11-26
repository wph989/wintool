# 入口只装配窗口、状态、编辑器和通信，业务合并由后端负责。
$ErrorActionPreference='Stop'
foreach ($module in @('state','view','editors','transport','events')) { . (Join-Path $PSScriptRoot "ui-$module.ps1") }
Register-UiEvents
$timer=New-Object Windows.Threading.DispatcherTimer
$timer.Interval=[TimeSpan]::FromMilliseconds(100)
$timer.Add_Tick({
    while ($null -ne ($line=[WinToolMessages]::Take())) {
        try { Receive-Message ($line | ConvertFrom-Json) } catch { Feedback ('界面更新失败：' + $_.Exception.Message) $true }
    }
    if ([WinToolMessages]::Closed -and -not $script:quitting) { $script:quitting=$true; $script:window.Close() }
})
$script:c.WorkspaceTabs.SelectedIndex=0
$script:loading=$false
[WinToolMessages]::Start(); $timer.Start()
$application=New-Object Windows.Application
$application.ShutdownMode='OnMainWindowClose'
[void]$application.Run($script:window)
$timer.Stop()
