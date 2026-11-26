param([switch]$Packaged, [switch]$SkipPreflight)

# 统一 UTF-8：node 输出的运行记录含中文名称，按控制台默认代码页解码会导致比对失败。
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot

if (-not $Packaged -and -not $SkipPreflight) {
    # 真实窗口测试必须针对当前源码编译结果；单独运行 test:ui 时也先完成构建和纯状态回归。
    & pnpm run build
    if ($LASTEXITCODE -ne 0) { throw '构建失败' }
    foreach ($test in @(
        @{ File = 'test-draft.ps1'; Sta = $false; Label = '草稿模型回归' },
        @{ File = 'test-ui-state.ps1'; Sta = $true; Label = '界面状态回归' },
        @{ File = 'test-ui-layout.ps1'; Sta = $true; Label = '小窗口布局检查' }
    )) {
        $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass')
        if ($test.Sta) { $arguments += '-Sta' }
        $arguments += @('-File', (Join-Path $PSScriptRoot $test.File))
        & powershell.exe @arguments
        if ($LASTEXITCODE -ne 0) { throw "$($test.Label)失败" }
    }
}

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
$nativeSource = @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class WinToolUiNative {
    [StructLayout(LayoutKind.Sequential)]
    public struct SYSTEMTIME {
        public ushort Year, Month, DayOfWeek, Day, Hour, Minute, Second, Milliseconds;
    }

    private delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumProc proc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extraInfo);
    [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr VirtualAllocEx(IntPtr process, IntPtr address, IntPtr size, uint allocationType, uint protect);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool VirtualFreeEx(IntPtr process, IntPtr address, IntPtr size, uint freeType);
    [DllImport("kernel32.dll", SetLastError = true)] private static extern bool WriteProcessMemory(IntPtr process, IntPtr address, ref SYSTEMTIME value, IntPtr size, out IntPtr written);

    public static IntPtr FindWindowByTitle(string title, int processId) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((hwnd, state) => {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid != (uint)processId || !IsWindowVisible(hwnd)) return true;
            var text = new StringBuilder(256);
            GetWindowText(hwnd, text, text.Capacity);
            if (text.ToString() == title) { found = hwnd; return false; }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static void ClickMessageBoxYes(IntPtr dialog) {
        // WM_COMMAND + IDYES，避免额外 UIA 查询干扰模态窗口。
        SendMessage(dialog, 0x0111, (IntPtr)6, IntPtr.Zero);
    }

    public static IntPtr FindChildByClass(IntPtr parent, string className) {
        IntPtr found = IntPtr.Zero;
        EnumChildWindows(parent, (hwnd, state) => {
            var text = new StringBuilder(256);
            GetClassName(hwnd, text, text.Capacity);
            if (text.ToString().IndexOf(className, StringComparison.OrdinalIgnoreCase) >= 0) {
                found = hwnd;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static void ClickAt(int x, int y) {
        SetCursorPos(x, y);
        mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
        mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    }

    public static long SetDateTime(IntPtr hwnd, int pid, ushort year, ushort month, ushort day,
        ushort hour, ushort minute, ushort second) {
        const uint PROCESS_VM_OPERATION = 0x0008, PROCESS_VM_WRITE = 0x0020;
        const uint MEM_COMMIT = 0x1000, MEM_RESERVE = 0x2000, MEM_RELEASE = 0x8000, PAGE_READWRITE = 0x04;
        var process = OpenProcess(PROCESS_VM_OPERATION | PROCESS_VM_WRITE, false, pid);
        if (process == IntPtr.Zero) return -1;
        IntPtr remote = IntPtr.Zero;
        try {
            int size = Marshal.SizeOf(typeof(SYSTEMTIME));
            remote = VirtualAllocEx(process, IntPtr.Zero, (IntPtr)size, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
            if (remote == IntPtr.Zero) return -2;
            var value = new SYSTEMTIME { Year = year, Month = month, Day = day, Hour = hour, Minute = minute, Second = second };
            IntPtr written;
            if (!WriteProcessMemory(process, remote, ref value, (IntPtr)size, out written)) return -3;
            // DTM_SETSYSTEMTIME 属于 WM_USER 之后的私有消息，参数不会被跨进程封送，必须传目标进程地址。
            return (long)SendMessage(hwnd, 0x1002, IntPtr.Zero, remote);
        } finally {
            if (remote != IntPtr.Zero) VirtualFreeEx(process, remote, IntPtr.Zero, MEM_RELEASE);
            CloseHandle(process);
        }
    }
}
'@
Add-Type -TypeDefinition $nativeSource

$checkRoot = Join-Path $projectRoot ('.ui-check-' + [Guid]::NewGuid().ToString('N'))
$dataRoot = Join-Path $checkRoot 'Roaming/wintool'
$configPath = Join-Path $dataRoot 'config.json'
$databasePath = Join-Path $dataRoot 'runtime.sqlite'
New-Item -ItemType Directory -Path $dataRoot -Force | Out-Null

# 测试配置只包含可安全自行退出的命令；全局暂停计划，避免任何调度触发或系统关机。
$initialConfig = @'
{
  "modules": {
    "tasks": {
      "paused": true,
      "maxConcurrent": 2,
      "commands": [
        {
          "id": "e2e",
          "name": "E2E 命令",
          "shell": "cmd",
          "script": "echo UI_HISTORY_OK & exit /b 0",
          "successExitCodes": [0]
        }
      ],
      "flows": [],
      "plans": []
    },
    "otherTool": { "setting": "其他工具保留" }
  },
  "extraRoot": "根字段保留"
}
'@
[IO.File]::WriteAllText($configPath, $initialConfig, (New-Object Text.UTF8Encoding($false)))

function Wait-Until([scriptblock]$condition, [string]$description, [int]$seconds = 20) {
    $deadline = [DateTime]::UtcNow.AddSeconds($seconds)
    do {
        $result = & $condition
        if ($result) { return $result }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "验证超时：$description"
}

function Find-Window([string]$title = 'WinTool 工具箱') {
    $processCondition = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ProcessIdProperty, $script:uiProcessId)
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        $windows = [System.Windows.Automation.AutomationElement]::RootElement.FindAll(
            [System.Windows.Automation.TreeScope]::Children, $processCondition)
        foreach ($candidate in $windows) {
            if ($candidate.Current.Name -eq $title -and -not $candidate.Current.IsOffscreen) { return $candidate }
        }
        Start-Sleep -Milliseconds 100
    }
}

function Find-Control($parent, [string]$id) {
    $condition = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::AutomationIdProperty, $id)
    # WPF 切页和保存同步会短暂重建自动化树，重试到稳定状态再判定缺失。
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        $control = $parent.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
        if ($control) { return $control }
        Start-Sleep -Milliseconds 100
    }
    throw "找不到控件：$id"
}

function Click($parent, [string]$id) {
    $control = Find-Control $parent $id
    $pattern = [System.Windows.Automation.InvokePattern]$control.GetCurrentPattern(
        [System.Windows.Automation.InvokePattern]::Pattern)
    $pattern.Invoke()
}

function Confirm-Run-Dialog {
    # “演练运行”“实际运行”共用预览确认框；自动化必须显式确认，不能只等运行开始。
    # MessageBox 是原生模态窗口，用 Win32 查找并按“是”；模态期间额外的 UIA 树查询会超时。
    $handle = [IntPtr]::Zero
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        $handle = [WinToolUiNative]::FindWindowByTitle('确认立即执行', $script:uiProcessId)
        if ($handle -ne [IntPtr]::Zero) { break }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($handle -eq [IntPtr]::Zero) {
        $feedback = try { (Find-Control $window 'Feedback').Current.Name } catch { '<无反馈控件>' }
        throw ('运行确认对话框未出现。反馈：' + $feedback)
    }
    [WinToolUiNative]::ClickMessageBoxYes($handle)
}

function Set-Text($parent, [string]$id, [string]$value) {
    $control = Find-Control $parent $id
    $pattern = [System.Windows.Automation.ValuePattern]$control.GetCurrentPattern(
        [System.Windows.Automation.ValuePattern]::Pattern)
    $pattern.SetValue($value)
}

function Read-Text($parent, [string]$id) {
    $control = Find-Control $parent $id
    try {
        $pattern = [System.Windows.Automation.ValuePattern]$control.GetCurrentPattern(
            [System.Windows.Automation.ValuePattern]::Pattern)
        return [string]$pattern.Current.Value
    } catch {
        return [string]$control.Current.Name
    }
}

function Read-Selected($parent, [string]$id) {
    $picker = Find-Control $parent $id
    $pattern = [System.Windows.Automation.SelectionPattern]$picker.GetCurrentPattern(
        [System.Windows.Automation.SelectionPattern]::Pattern)
    $selection = $pattern.Current.GetSelection()
    if (-not $selection.Count) { return '' }
    return [string]$selection[0].Current.Name
}

function Select-Option($parent, [string]$id, [string]$value) {
    $picker = Find-Control $parent $id
    if ((Read-Selected $parent $id) -eq $value) { return }
    $expand = [System.Windows.Automation.ExpandCollapsePattern]$picker.GetCurrentPattern(
        [System.Windows.Automation.ExpandCollapsePattern]::Pattern)
    $expand.Expand()
    $nameCondition = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::NameProperty, $value)
    $typeCondition = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::ListItem)
    $condition = New-Object System.Windows.Automation.AndCondition($nameCondition, $typeCondition)
    $item = $null
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        $item = $picker.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
        if ($item) { break }
        Start-Sleep -Milliseconds 50
    }
    if (-not $item) {
        $options = $picker.FindAll([System.Windows.Automation.TreeScope]::Descendants, $typeCondition)
        throw "选项不存在：$id / $value；实际选项：$(@($options | ForEach-Object { $_.Current.Name }) -join ' | ')"
    }
    ([System.Windows.Automation.SelectionItemPattern]$item.GetCurrentPattern(
        [System.Windows.Automation.SelectionItemPattern]::Pattern)).Select()
    if ($expand.Current.ExpandCollapseState -eq 'Expanded') { $expand.Collapse() }
}

function Select-Tab([string]$id, [string]$pageControl) {
    $tab = Find-Control $window $id
    ([System.Windows.Automation.SelectionItemPattern]$tab.GetCurrentPattern(
        [System.Windows.Automation.SelectionItemPattern]::Pattern)).Select()
    [void](Wait-Until { -not (Find-Control $window $pageControl).Current.IsOffscreen } "切换到页签 $id")
}

function Set-Check($parent, [string]$id, [bool]$checked) {
    $control = Find-Control $parent $id
    $pattern = [System.Windows.Automation.TogglePattern]$control.GetCurrentPattern(
        [System.Windows.Automation.TogglePattern]::Pattern)
    $isChecked = $pattern.Current.ToggleState -eq 'On'
    if ($isChecked -ne $checked) { $pattern.Toggle() }
}

function Select-Radio([string]$id) {
    $control = Find-Control $window $id
    $pattern = [System.Windows.Automation.SelectionItemPattern]$control.GetCurrentPattern(
        [System.Windows.Automation.SelectionItemPattern]::Pattern)
    $pattern.Select()
}

function Select-GridItem($gridId, [string]$name) {
    $grid = Find-Control $window $gridId
    $rowCondition = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::DataItem)
    $nameCondition = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::NameProperty, $name)
    $rows = $grid.FindAll([System.Windows.Automation.TreeScope]::Descendants, $rowCondition)
    foreach ($row in $rows) {
        if ($row.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $nameCondition)) {
            ([System.Windows.Automation.SelectionItemPattern]$row.GetCurrentPattern(
                [System.Windows.Automation.SelectionItemPattern]::Pattern)).Select()
            return $true
        }
    }
    return $false
}

function Assert-Reachable([string]$id, [string]$scenario) {
    $control = Find-Control $window $id
    $bounds = $control.Current.BoundingRectangle
    $outer = $window.Current.BoundingRectangle
    if ($control.Current.IsOffscreen -or $bounds.Width -lt 20 -or $bounds.Height -lt 10 -or
        $bounds.Left -lt $outer.Left - 2 -or $bounds.Top -lt $outer.Top - 2 -or
        $bounds.Right -gt $outer.Right + 2 -or $bounds.Bottom -gt $outer.Bottom + 2) {
        throw "控件不可达：$id（$scenario），bounds=$bounds，window=$outer"
    }
}

function Read-Root {
    try {
        if (-not (Test-Path -LiteralPath $configPath)) { return $null }
        return (Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json)
    } catch {
        # 原子替换和外部监听之间可能读到极短窗口；等待条件会重新读取。
        return $null
    }
}

function Convert-ConfigTime([string]$value) {
    return [DateTime]::ParseExact($value, 'yyyy-MM-ddTHH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
}

function Read-Runs {
    if (-not (Test-Path -LiteralPath $databasePath)) { return @() }
    try {
        $raw = & node --disable-warning=ExperimentalWarning (Join-Path $PSScriptRoot 'read-runtime.cjs') $databasePath
        if ($LASTEXITCODE -ne 0 -or -not $raw) { return @() }
        return @($raw | ConvertFrom-Json)
    } catch {
        return @()
    }
}

function Get-NativeTimeHandle([string]$hostId) {
    $hostControl = Find-Control $window $hostId
    $handle = [IntPtr]::Zero
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        $handle = [IntPtr]$hostControl.Current.NativeWindowHandle
        if ($handle -ne [IntPtr]::Zero) {
            $native = [WinToolUiNative]::FindChildByClass($handle, 'SysDateTimePick32')
            if ($native -ne [IntPtr]::Zero) { return $native }
        }
        Start-Sleep -Milliseconds 100
    }
    throw "找不到原生时间控件：$hostId"
}

function Set-NativeTime([string]$hostId, [DateTime]$value) {
    $native = Get-NativeTimeHandle $hostId
    $expected = $value.ToString('HH:mm:ss')
    $element = [System.Windows.Automation.AutomationElement]::FromHandle($native)
    $displayPattern = [System.Windows.Automation.ValuePattern]$element.GetCurrentPattern(
        [System.Windows.Automation.ValuePattern]::Pattern)
    $windowHandle = [IntPtr]$window.Current.NativeWindowHandle
    $lastState = '尚未输入'
    # 原生消息能改显示文本但不会刷新 WinForms 托管值；分段键入才会同时触发 ValueChanged 和摘要更新。
    for ($attempt = 0; $attempt -lt 5; $attempt++) {
        try {
            [void][WinToolUiNative]::SetForegroundWindow($windowHandle)
            Start-Sleep -Milliseconds 150
            # 点击文本最左侧，确保从“小时”段开始输入；上次停留在秒段时直接键入会把 HH 写错位置。
            $bounds = $element.Current.BoundingRectangle
            $clickX = [int]($bounds.Left + [Math]::Max(8, [Math]::Min(18, $bounds.Width / 10)))
            [WinToolUiNative]::ClickAt($clickX, [int]($bounds.Top + $bounds.Height / 2))
            Start-Sleep -Milliseconds 200
            $element.SetFocus()
            Start-Sleep -Milliseconds 200
            [System.Windows.Forms.SendKeys]::SendWait('{HOME}')
            Start-Sleep -Milliseconds 100
            [System.Windows.Forms.SendKeys]::SendWait($value.ToString('HH'))
            Start-Sleep -Milliseconds 250
            [System.Windows.Forms.SendKeys]::SendWait('{RIGHT}')
            [System.Windows.Forms.SendKeys]::SendWait($value.ToString('mm'))
            Start-Sleep -Milliseconds 250
            [System.Windows.Forms.SendKeys]::SendWait('{RIGHT}')
            [System.Windows.Forms.SendKeys]::SendWait($value.ToString('ss'))
            Start-Sleep -Milliseconds 800
            $display = $displayPattern.Current.Value
            $summary = (Find-Control $window 'PlanSummary').Current.Name
            if ($display -eq $expected -and $summary -match [regex]::Escape($expected)) {
                Start-Sleep -Milliseconds 250
                $stable = $displayPattern.Current.Value
                if ($stable -eq $expected) { return }
            }
            $lastState = "显示=$display，摘要=$summary"
        } catch {
            $lastState = $_.Exception.Message
        }
        Start-Sleep -Milliseconds 250
    }
    throw "原生时间未能同步到界面摘要：$hostId / $expected（$lastState）"
}

function Wait-SaveState([string]$expected = '已保存') {
    [void](Wait-Until { (Find-Control $window 'SaveState').Current.Name -eq $expected } "保存状态为 $expected")
}

function Start-App {
    if ($Packaged) {
        $executable = Join-Path $checkRoot 'WinTool.exe'
        Copy-Item -LiteralPath (Join-Path $projectRoot 'dist/WinTool.exe') -Destination $executable
        return Start-Process -FilePath $executable -WorkingDirectory $checkRoot -WindowStyle Hidden -PassThru
    }
    $node = (Get-Command node).Source
    $entry = Join-Path $projectRoot 'dist/index.js'
    return Start-Process -FilePath $node -ArgumentList ('"' + $entry + '"') -WorkingDirectory $checkRoot -WindowStyle Hidden -PassThru
}

$oldAppData = $env:APPDATA
$appProcess = $null
$secondProcess = $null
$script:uiProcessId = 0
$passed = $false

try {
    $env:APPDATA = Join-Path $checkRoot 'Roaming'
    $appProcess = Start-App
    $uiProcess = Wait-Until {
        Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" |
            Where-Object ParentProcessId -eq $appProcess.Id | Select-Object -First 1
    } '窗口进程启动'
    $script:uiProcessId = [int]$uiProcess.ProcessId
    $window = Wait-Until { Find-Window 'WinTool 工具箱' } '主窗口显示'
    [void](Wait-Until { (Find-Control $window 'Feedback').Current.Name -eq '工具箱已就绪。' } '配置加载')

    foreach ($tab in @(
        @{ Id = 'PlansTab'; Control = 'PlanSearch' },
        @{ Id = 'CommandsTab'; Control = 'CommandName' },
        @{ Id = 'FlowsTab'; Control = 'FlowName' },
        @{ Id = 'HistoryTab'; Control = 'RunsGrid' },
        @{ Id = 'JsonTab'; Control = 'JsonEditor' }
    )) {
        Select-Tab $tab.Id $tab.Control
    }
    Select-Tab 'PlansTab' 'PlanSearch'

    # 相对时间：快捷入口写入分钟单位，保存时由后端固定为绝对时刻，避免窗口重开重新计时。
    Click $window 'NewPlanButton'
    [void](Wait-Until { (Find-Control $window 'PlanHeading').Current.Name -eq '新建任务' } '打开新任务')
    Click $window 'QuickCustom'
    Set-Text $window 'InlineScript' 'cmd /c exit 0'
    Set-Text $window 'PlanName' '相对任务'
    Click $window 'After30'
    if ((Read-Selected $window 'ScheduleType') -ne '多久后执行' -or (Read-Text $window 'RelativeValue') -ne '30') {
        throw '30 分钟快捷入口没有选中相对时间'
    }
    Select-Radio 'PlanModeDrill'
    $relativeBefore = [DateTime]::Now
    Click $window 'SaveButton'
    [void](Wait-Until {
        $root = Read-Root
        $plan = if ($root) { @($root.modules.tasks.plans | Where-Object name -eq '相对任务') | Select-Object -First 1 }
        if (-not $plan -or $plan.type -ne 'once' -or -not $plan.inlineCommand -or $plan.testMode -ne $true) { return $false }
        $at = Convert-ConfigTime ([string]$plan.at)
        return $at -ge $relativeBefore.AddMinutes(29).AddSeconds(55) -and $at -le $relativeBefore.AddMinutes(30).AddSeconds(5)
    } '相对任务保存 30 分钟截止时间与演练模式')
    Wait-SaveState
    Write-Output '通过：相对时间任务'

    # 每天任务使用命令库目标和原生秒级时间，覆盖自动化测试最常用的可重复计划。
    Click $window 'NewPlanButton'
    [void](Wait-Until { (Find-Control $window 'PlanHeading').Current.Name -eq '新建任务' } '打开第二个新任务')
    Click $window 'QuickLibrary'
    Select-Option $window 'TargetPicker' 'E2E 命令'
    Set-Text $window 'PlanName' '每天命令'
    Select-Option $window 'ScheduleType' '每天'
    Set-NativeTime 'TaskTimeHost' ([DateTime]::Today.AddHours(23).AddMinutes(59).AddSeconds(57))
    Select-Radio 'PlanModeActual'
    Click $window 'SaveButton'
    [void](Wait-Until {
        $root = Read-Root
        $plan = if ($root) { @($root.modules.tasks.plans | Where-Object name -eq '每天命令') | Select-Object -First 1 }
        return $plan -and $plan.type -eq 'daily' -and $plan.time -eq '23:59:57' -and $plan.targetId -eq 'e2e' -and $plan.testMode -eq $false
    } '每天任务保存原生时间与实际执行模式')
    Wait-SaveState
    Write-Output '通过：每天任务和原生时间'

    # 指定日期任务同时验证日历快捷入口和日期字段落盘。
    $tomorrow = [DateTime]::Today.AddDays(1)
    Click $window 'NewPlanButton'
    [void](Wait-Until { (Find-Control $window 'PlanHeading').Current.Name -eq '新建任务' } '打开日期任务')
    Click $window 'QuickLibrary'
    Select-Option $window 'TargetPicker' 'E2E 命令'
    Set-Text $window 'PlanName' '日期命令'
    Select-Option $window 'ScheduleType' '指定日期时间'
    Click $window 'DateTomorrow'
    Set-NativeTime 'TaskTimeHost' ($tomorrow.AddHours(22).AddMinutes(15).AddSeconds(30))
    Select-Radio 'PlanModeDrill'
    Click $window 'SaveButton'
    $expectedAt = $tomorrow.ToString('yyyy-MM-dd') + 'T22:15:30'
    [void](Wait-Until {
        $root = Read-Root
        $plan = if ($root) { @($root.modules.tasks.plans | Where-Object name -eq '日期命令') | Select-Object -First 1 }
        return $plan -and $plan.type -eq 'once' -and $plan.at -eq $expectedAt
    } '指定日期任务保存日期和时间')
    Wait-SaveState
    Write-Output '通过：指定日期任务'

    # 每周任务覆盖多选星期和秒级时刻，避免只验证单日重复计划。
    Click $window 'NewPlanButton'
    [void](Wait-Until { (Find-Control $window 'PlanHeading').Current.Name -eq '新建任务' } '打开每周任务')
    Click $window 'QuickLibrary'
    Select-Option $window 'TargetPicker' 'E2E 命令'
    Set-Text $window 'PlanName' '每周命令'
    Select-Option $window 'ScheduleType' '每周指定星期'
    Set-Check $window 'Week1' $true
    Set-Check $window 'Week3' $true
    Set-Check $window 'Week2' $false
    Set-NativeTime 'TaskTimeHost' ([DateTime]::Today.AddHours(8).AddMinutes(5).AddSeconds(6))
    Select-Radio 'PlanModeDrill'
    Click $window 'SaveButton'
    [void](Wait-Until {
        $root = Read-Root
        $plan = if ($root) { @($root.modules.tasks.plans | Where-Object name -eq '每周命令') | Select-Object -First 1 }
        return $plan -and $plan.type -eq 'weekly' -and $plan.time -eq '08:05:06' -and (@($plan.weekdays) -join ',') -eq '1,3'
    } '每周任务保存星期和时刻')
    Wait-SaveState
    Write-Output '通过：每周任务'

    # 接近午夜时当天任务无法稳定选出未来时刻，跳过该边缘场景但保留其余四类计划覆盖。
    if ([DateTime]::Now.TimeOfDay.TotalMinutes -lt 1438) {
        $todayAt = [DateTime]::Now.AddMinutes(2)
        Click $window 'NewPlanButton'
        [void](Wait-Until { (Find-Control $window 'PlanHeading').Current.Name -eq '新建任务' } '打开当天一次任务')
        Click $window 'QuickLibrary'
        Select-Option $window 'TargetPicker' 'E2E 命令'
        Set-Text $window 'PlanName' '当天一次任务'
        Select-Option $window 'ScheduleType' '一次性任务（仅当天）'
        Set-NativeTime 'TaskTimeHost' $todayAt
        Select-Radio 'PlanModeDrill'
        Click $window 'SaveButton'
        [void](Wait-Until {
            $root = Read-Root
            $plan = if ($root) { @($root.modules.tasks.plans | Where-Object name -eq '当天一次任务') | Select-Object -First 1 }
            return $plan -and $plan.type -eq 'once' -and $plan.sameDayOnly -eq $true -and $plan.at -eq $todayAt.ToString('yyyy-MM-ddTHH:mm:ss')
        } '当天一次任务保存 sameDayOnly')
        Wait-SaveState
        Write-Output '通过：当天一次任务'
    } else {
        Write-Output '跳过：当前接近午夜，当天一次任务没有稳定的未来时刻'
    }

    Select-Tab 'CommandsTab' 'CommandName'
    Click $window 'NewCommandButton'
    Set-Text $window 'CommandName' 'UI 命令'
    Set-Text $window 'CommandScript' 'echo UI_HISTORY_OK & exit /b 0'
    Click $window 'SaveButton'
    [void](Wait-Until {
        $root = Read-Root
        $command = if ($root) { @($root.modules.tasks.commands | Where-Object name -eq 'UI 命令') | Select-Object -First 1 }
        return $command -and $command.shell -eq 'cmd' -and $command.script -match 'UI_HISTORY_OK'
    } '命令库保存命令')
    Wait-SaveState
    $uiCommandId = [string](@((Read-Root).modules.tasks.commands | Where-Object name -eq 'UI 命令') | Select-Object -First 1).id
    Write-Output '通过：命令库新增命令'

    Select-Tab 'FlowsTab' 'FlowName'
    Click $window 'NewFlowButton'
    Set-Text $window 'FlowName' 'UI 流程'
    Click $window 'NewStepButton'
    [void](Wait-Until { (Find-Control $window 'StepHeading').Current.Name -match '步骤 1' } '添加流程步骤')
    Select-Option $window 'StepCommand' 'UI 命令'
    Click $window 'SaveButton'
    [void](Wait-Until {
        $root = Read-Root
        $flow = if ($root) { @($root.modules.tasks.flows | Where-Object name -eq 'UI 流程') | Select-Object -First 1 }
        return $flow -and @($flow.steps).Count -eq 1 -and $flow.steps[0].commandId -eq $uiCommandId
    } '流程保存步骤')
    Wait-SaveState
    Write-Output '通过：流程新增步骤'

    Select-Tab 'JsonTab' 'JsonEditor'
    $beforeInvalid = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8
    Set-Text $window 'JsonEditor' '{ broken'
    Click $window 'SaveButton'
    [void](Wait-Until { (Find-Control $window 'Feedback').Current.Name -match 'JSON|Unexpected|Expected|position|token' } '无效 JSON 错误提示')
    Wait-SaveState '有未保存的修改'
    if ((Get-Content -LiteralPath $configPath -Raw -Encoding UTF8) -ne $beforeInvalid) { throw '无效 JSON 覆盖了配置文件' }

    # 有效 JSON 必须保留根字段、其他模块和任务扩展字段，图形保存后也不能被合并逻辑丢弃。
    $root = Read-Root
    $root | Add-Member NoteProperty jsonMarker '根字段新增' -Force
    $root.modules.otherTool | Add-Member NoteProperty jsonMarker '其他模块新增' -Force
    $root.modules.tasks | Add-Member NoteProperty jsonMarker '任务模块新增' -Force
    $dailyPlan = @($root.modules.tasks.plans | Where-Object name -eq '每天命令') | Select-Object -First 1
    $dailyPlan | Add-Member NoteProperty jsonMarker '计划扩展字段' -Force
    Set-Text $window 'JsonEditor' ($root | ConvertTo-Json -Depth 50)
    Click $window 'MoreButton'
    [void](Wait-Until { $null -ne (Find-Control $window 'CheckButton').Current } '打开更多菜单')
    Click $window 'CheckButton'
    [void](Wait-Until { (Find-Control $window 'Feedback').Current.Name -eq '配置检查通过。' } 'JSON 检查配置')
    Click $window 'SaveButton'
    [void](Wait-Until {
        $saved = Read-Root
        return $saved -and $saved.jsonMarker -eq '根字段新增' -and $saved.extraRoot -eq '根字段保留' -and
            $saved.modules.otherTool.jsonMarker -eq '其他模块新增' -and $saved.modules.tasks.jsonMarker -eq '任务模块新增' -and
            (@($saved.modules.tasks.plans | Where-Object name -eq '每天命令')[0].jsonMarker -eq '计划扩展字段')
    } 'JSON 保存扩展字段')
    Wait-SaveState
    Write-Output '通过：JSON 拦截与扩展字段保存'

    Select-Tab 'PlansTab' 'PlanSearch'
    [void](Wait-Until { Select-GridItem 'PlansGrid' '每天命令' } '选择每天任务')
    [void](Wait-Until { (Find-Control $window 'PlanHeading').Current.Name -eq '每天命令' } '载入每天任务')
    Set-Text $window 'PlanName' '每天命令-图形保存'
    Click $window 'SaveButton'
    [void](Wait-Until {
        $saved = Read-Root
        $plan = if ($saved) { @($saved.modules.tasks.plans | Where-Object name -eq '每天命令-图形保存') | Select-Object -First 1 }
        return $plan -and $plan.jsonMarker -eq '计划扩展字段' -and $saved.jsonMarker -eq '根字段新增' -and
            $saved.extraRoot -eq '根字段保留' -and $saved.modules.otherTool.jsonMarker -eq '其他模块新增'
    } '图形保存保留 JSON 扩展字段')
    Wait-SaveState
    Write-Output '通过：图形保存保留扩展字段'

    # 演练运行一次任务；该命令未标记跳过，因此仍会真实执行，以运行数据库验证命令确实启动过，再从结果入口读取步骤输出。
    Select-Tab 'PlansTab' 'PlanSearch'
    [void](Wait-Until { Select-GridItem 'PlansGrid' '每天命令-图形保存' } '选择待运行任务')
    [void](Wait-Until { (Find-Control $window 'PlanHeading').Current.Name -eq '每天命令-图形保存' } '载入待运行任务')
    [void](Wait-Until { (Find-Control $window 'TestButton').Current.IsEnabled } '演练运行按钮可用')
    Click $window 'TestButton'
    Confirm-Run-Dialog
    $runPlanName = '每天命令-图形保存'
    [void](Wait-Until {
        $runs = @(Read-Runs)
        $run = @($runs | Where-Object { $_.name -eq $runPlanName -and $_.status -eq 'succeeded' }) | Select-Object -First 1
        if (-not $run) { return $false }
        $attempt = @($run.steps[0].attempts) | Select-Object -Last 1
        return $attempt -and $attempt.exitCode -eq 0 -and ([string]$attempt.outputTail) -match 'UI_HISTORY_OK'
    } '运行数据库记录真实命令输出' 30)
    [void](Wait-Until { (Find-Control $window 'ResultsButton').Current.IsEnabled } '查看结果入口可用')
    Click $window 'ResultsButton'
    [void](Wait-Until {
        $details = Read-Text $window 'RunDetails'
        $details -match '状态：已完成' -and $details -match '步骤 1：' -and $details -match 'UI_HISTORY_OK' -and $details -match '退出码：0'
    } '历史页展示运行详情' 20)
    Write-Output '通过：演练执行与运行历史'

    $originalBounds = $window.Current.BoundingRectangle
    Select-Tab 'PlansTab' 'PlanSearch'
    $transform = [System.Windows.Automation.TransformPattern]$window.GetCurrentPattern(
        [System.Windows.Automation.TransformPattern]::Pattern)
    $transform.Resize(1000, 720)
    Start-Sleep -Milliseconds 500
    foreach ($id in @('PlanSearch', 'PlansGrid', 'PlanScroll', 'Feedback', 'MoreButton', 'SaveButton')) {
        Assert-Reachable $id '1000×720'
    }
    Write-Output '通过：1000×720 主要控件可达'
    $transform.Resize([int]$originalBounds.Width, [int]$originalBounds.Height)
    Start-Sleep -Milliseconds 300

    # 直接关闭窗口只会隐藏；重复启动必须唤回原实例，而不是创建第二个常驻进程。
    Select-Tab 'HistoryTab' 'RunsGrid'
    Click $window 'MoreButton'
    [void](Wait-Until { $null -ne (Find-Control $window 'HideButton').Current } '打开收起菜单')
    Click $window 'HideButton'
    [void](Wait-Until { $null -eq (Find-Window 'WinTool 工具箱') } '窗口收起到托盘' 15)
    $secondProcess = Start-App
    [void](Wait-Until { $secondProcess.HasExited } '重复实例退出' 20)
    $window = Wait-Until { Find-Window 'WinTool 工具箱' } '重复启动唤回窗口' 20
    if ($appProcess.HasExited) { throw '重复启动退出了主实例' }
    Write-Output '通过：收起与重复启动唤回'

    # 历史页没有未保存草稿，正常退出不应出现确认框；主进程和窗口进程都必须结束。
    Select-Tab 'HistoryTab' 'RunsGrid'
    Click $window 'MoreButton'
    [void](Wait-Until { $null -ne (Find-Control $window 'QuitButton').Current } '打开退出菜单')
    Click $window 'QuitButton'
    [void](Wait-Until { $appProcess.HasExited } '工具箱主进程退出' 25)
    $passed = $true
    "通过：五页签、五类计划、原生时间、命令库、流程、JSON 扩展字段、演练执行、运行历史、1000×720 布局、收起唤回与正常退出。证据目录：$checkRoot"
} catch {
    Write-Output $_.ScriptStackTrace
    throw
} finally {
    $env:APPDATA = $oldAppData
    if ($secondProcess -and -not $secondProcess.HasExited) {
        Stop-Process -Id $secondProcess.Id -Force -ErrorAction SilentlyContinue
    }
    if ($appProcess -and -not $appProcess.HasExited) {
        & taskkill.exe /PID $appProcess.Id /T /F 2>$null | Out-Null
    }
    if ($script:uiProcessId) {
        Stop-Process -Id $script:uiProcessId -Force -ErrorAction SilentlyContinue
    }
    if (-not $passed) { Write-Output "失败检查目录：$checkRoot" }
}
