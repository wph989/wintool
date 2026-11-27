$ErrorActionPreference='Stop'
$OutputEncoding=New-Object Text.UTF8Encoding($false)
$projectRoot=Split-Path -Parent $PSScriptRoot
$env:WINTOOL_LAYOUT=Join-Path $projectRoot 'assets/workspace.xaml'
# 直接加载生产模块和事件装配，不解析或抽取源代码 AST。
foreach ($module in @('state','view','editors','transport','events')) { . (Join-Path $projectRoot "assets/ui-$module.ps1") }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WinToolTimeRegionTest {
    [DllImport("gdi32.dll")] private static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr region);
    [DllImport("user32.dll")] private static extern int GetWindowRgn(IntPtr window, IntPtr region);
    public static bool IsEmpty(IntPtr window) {
        var region = CreateRectRgn(0, 0, 0, 0);
        try { return GetWindowRgn(window, region) == 1; }
        finally { DeleteObject(region); }
    }
}
'@

$script:window.WindowStartupLocation='Manual'; $script:window.Left=-10000
$script:window.ShowInTaskbar=$false; $script:window.ShowActivated=$false
$script:window.Show()
Register-UiEvents $true
function Confirm-Discard { $script:discardCalls++; return $true }
function Build-Config {
    $payload=@{config=$script:cfg;edit=(Build-Edit)} | ConvertTo-Json -Depth 80 -Compress
    $response=($payload | node (Join-Path $PSScriptRoot 'ui-editor-fixture.cjs')) | ConvertFrom-Json
    if ($response.error) { throw $response.error }
    return $response.config
}
function Write-Message($message) {
    $script:sent=[PSCustomObject]@{requestId=$message.requestId;action=$message.action;edit=$message.edit;revision=$message.revision;text=$message.configText;config=$null;planId=$message.planId;enabled=$message.enabled}
    if ($message.action -eq 'saveEntity') { $script:sent.config=Build-Config }
}
function Receive-Pause {
    Receive-Result ([PSCustomObject]@{requestId=$script:sent.requestId;action='togglePause';success=$true;message=''})
}
function Assert($condition,[string]$message) { if (-not $condition) { throw $message } }
function State-For($config,[int]$revision) {
    return [PSCustomObject]@{
        tasks=[PSCustomObject]@{ config=$config; plans=@(); runs=@(); activeCount=0; runningCommands=0 }
        configuration=[PSCustomObject]@{ revision=$revision; text=(@{modules=@{tasks=$config}} | ConvertTo-Json -Depth 80); error='' }
    }
}
function Present-Plan($plan,[long]$nextAt,[string]$next,[string]$type,[string]$dot='on') {
    # 只覆盖与排序/显示相关的字段，其余来自任务配置，避免两处字面量漂移。
    [PSCustomObject]@{id=$plan.id;name=$plan.name;enabled=$plan.enabled;nextAt=$nextAt
        displayEnabled=$(if ($plan.enabled) { '已启用' } else { '已停用' });displayNext=$next
        displayMode=$(if ($plan.testMode) { '演练' } else { '实际' });displayResult='';displayType=$type;displayDot=$dot}
}
function Reset-Editor($config,[int]$revision,[int]$page=1) {
    $script:dirty=$false; $script:pending=$false; $script:ownSave=$false; $script:configToken=''; $script:editId=''; $script:page=$page
    $script:drafts=@{}; $script:pageSelections=@{}; $script:plansToken=''; $script:requests=@{}; $script:runDetails=@{}; $script:detailRequests=@{}
    $script:pausePending=$false; $script:pauseChanged=$false; $script:pauseBaseToken=''
    $script:loading=$true; $script:c.WorkspaceTabs.SelectedIndex=$page; $script:loading=$false
    Update-State (State-For (Copy-Value $config) $revision)
    $script:window.UpdateLayout()
    # 原生宿主和日期模板完成加载后再检查状态，使用与真实窗口相同的生命周期。
    $script:window.Dispatcher.Invoke([Action]{},[Windows.Threading.DispatcherPriority]::ApplicationIdle)
}
function Receive-Save([bool]$success) {
    Receive-Result ([PSCustomObject]@{requestId=$script:sent.requestId;action=$script:sent.action;success=$success;message=''})
}
function Click([string]$id) { $script:c[$id].RaiseEvent((New-Object Windows.RoutedEventArgs([Windows.Controls.Button]::ClickEvent))) }
$initialConfig = '{"commands":[{"id":"a","name":"A","shell":"cmd","script":"echo A"},{"id":"b","name":"B","shell":"cmd","script":"echo B"}],"flows":[{"id":"f","name":"F","steps":[{"commandId":"a","maxRetries":0},{"commandId":"b","maxRetries":0}]}],"plans":[]}' | ConvertFrom-Json

# 通过真实选择事件验证三个时间入口的范围、秒精度和跨页草稿。
Reset-Editor $initialConfig 60 0
Assert ($script:c.TaskTimePicker -is [Windows.Forms.DateTimePicker] -and $script:c.TaskTimePicker.CustomFormat -eq 'HH:mm:ss' -and $script:c.TaskTimePicker.ShowUpDown) '执行时间没有使用一个完整的原生时间组件'
# 通过真实弹层选择完整时长，确认前不改草稿，零值限制仍保留在组件内。
$control=$script:c.RelativeValue; $template=$control.Template
$template.FindName('DurationPopup',$control).IsOpen=$true
$template.FindName('DurationDay',$control).SelectedIndex=1
$template.FindName('DurationTime',$control).Value=[DateTime]::Today.AddHours(2).AddMinutes(3).AddSeconds(4)
Assert ($control.IsReadOnly -and -not $script:dirty) '时长仍允许手输或未确认就改变草稿'
$template.FindName('DurationApply',$control).RaiseEvent((New-Object Windows.RoutedEventArgs([Windows.Controls.Button]::ClickEvent)))
Assert ($control.Text -eq '93784' -and $script:c.RelativeUnit.SelectedIndex -eq 2 -and $script:dirty -and $template.FindName('DurationDisplay',$control).Text -match '1 天 2 小时 3 分钟 4 秒') '时长组件未按秒精度保存选择'
$template.FindName('DurationPopup',$control).IsOpen=$true
$template.FindName('DurationDay',$control).SelectedIndex=0
$template.FindName('DurationTime',$control).Value=[DateTime]::Today
$template.FindName('DurationApply',$control).RaiseEvent((New-Object Windows.RoutedEventArgs([Windows.Controls.Button]::ClickEvent)))
Assert ($template.FindName('DurationPopup',$control).IsOpen -and $control.Text -eq '93784') '等待时长允许零或提交失败后破坏原选择'
$template.FindName('DurationPopup',$control).IsOpen=$false

# 原生窗口必须随 WPF 视口裁切，避免滚动后浮到固定摘要和操作区上方。
Reset-Editor $initialConfig 60 0
$script:c.ScheduleType.SelectedIndex=0; $script:c.PlanAdvanced.IsExpanded=$true
$script:window.Height=720; $script:window.Width=1000
$script:c.PlanScroll.ScrollToEnd()
$script:window.Dispatcher.Invoke([Action]{},[Windows.Threading.DispatcherPriority]::ApplicationIdle)
Assert ([WinToolTimeRegionTest]::IsEmpty($script:c.TaskTimeHost.Handle)) '滚出视口的原生时间组件没有裁切'
$script:c.TaskTimeHost.BringIntoView()
$script:window.Dispatcher.Invoke([Action]{},[Windows.Threading.DispatcherPriority]::ApplicationIdle)
Assert (-not [WinToolTimeRegionTest]::IsEmpty($script:c.TaskTimeHost.Handle)) '滚回视口后原生时间组件仍不可见'
$script:window.Height=820; $script:window.Width=1200

# 默认值在首次选择时取当前时间，不能沿用初始化的旧值，也不能覆盖已经选过的值。
Reset-Editor $initialConfig 59 0
$script:loading=$true; Set-Clock 'Task' '00:00:00'; $script:c.TaskDate.SelectedDate=[DateTime]::Today.AddDays(-3); $script:loading=$false
$before=[DateTime]::Now.AddSeconds(-1)
$script:c.ScheduleType.SelectedIndex=1
$moment=$script:c.TaskDate.SelectedDate.Date.Add([TimeSpan]::Parse((Read-Clock)))
Assert ($moment -ge $before -and $moment -le [DateTime]::Now) '首次选择的日期时刻不是当前值'
Assert (-not $script:c.TaskDate.Template.FindName('PART_TextBox',$script:c.TaskDate).IsReadOnly) '日期字段仍不允许直接输入'
Set-Clock 'Task' '08:09:10'; $script:c.TaskDate.SelectedDate=[DateTime]::Today.AddDays(3)
$script:c.TaskDate.IsDropDownOpen=$true; $script:c.TaskDate.IsDropDownOpen=$false
$script:c.ScheduleType.SelectedIndex=0; $script:c.ScheduleType.SelectedIndex=1
Assert ((Read-Clock) -eq '08:09:10' -and $script:c.TaskDate.SelectedDate -eq [DateTime]::Today.AddDays(3)) '重开日历或切换类型覆盖了已经选择的日期时刻'
$script:c.WorkspaceTabs.SelectedIndex=1; $script:c.CommandName.Text='另一页的旧草稿'
$script:c.WorkspaceTabs.SelectedIndex=0; Set-Clock 'Task' '09:10:11'
$script:c.WorkspaceTabs.SelectedIndex=1
Assert $script:c.TaskTimePicker.Tag '恢复命令页旧草稿清除了任务页已选时间的标记'
$script:c.WorkspaceTabs.SelectedIndex=0
Assert ((Read-Clock) -eq '09:10:11') '往返多个页面后已选时间被覆盖'
$script:loading=$true; Set-Clock 'PlanStart' '00:00:00'; $script:loading=$false
$script:c.PlanStartEnabled.IsChecked=$true; $before=[DateTime]::Now.AddSeconds(-1); Click 'PlanStartEnabled'
$moment=[DateTime]::Today.Add([TimeSpan]::Parse((Read-Clock 'PlanStart')))
Assert ($moment -ge $before -and $moment -le [DateTime]::Now) '首次启用最早开始时间仍为零点'
Reset-Editor $initialConfig 60 0
$script:c.ScheduleType.SelectedIndex=4; $script:c.InlineScript.Text='echo today'; $script:c.PlanModeDrill.IsChecked=$true
Set-Clock 'Task' '23:59:59'; $script:c.PlanStartEnabled.IsChecked=$true; Set-Clock 'PlanStart' '23:59:59'
Assert ($script:c.DateRow.Visibility -eq 'Collapsed' -and $script:c.OnceHint.Visibility -eq 'Visible') '当天任务仍要求选日期'
$script:c.WorkspaceTabs.SelectedIndex=1; $script:c.WorkspaceTabs.SelectedIndex=0
$built=Build-Config
Assert ($built.plans[0].sameDayOnly -and $built.plans[0].at -eq ([DateTime]::Today.ToString('yyyy-MM-dd') + 'T23:59:59') -and $built.plans[0].startTime -eq '23:59:59') '当天任务日期、时间选择或最早时间草稿丢失'
$yesterday=Copy-Value $built; $yesterday.plans[0].at=[DateTime]::Today.AddDays(-1).ToString('yyyy-MM-dd') + 'T23:59:59'
Reset-Editor $yesterday 61 0; Load-Editor $script:cfg.plans[0]
Assert ($script:c.TestButton.IsEnabled -and $script:c.RunButton.IsEnabled) '过期任务无法手动运行当前内容'
$script:c.PlanName.Text='只改名称'
Assert ((Build-Config).plans[0].at -eq $yesterday.plans[0].at -and $script:c.OnceHint.Text -match '已过期') '重新打开或编辑名称使过期任务绑定到今天'
$script:c.ScheduleType.SelectedIndex=0
Assert (-not (Build-Config).plans[0].PSObject.Properties['sameDayOnly']) '切换周期后遗留当天有效标记'
Reset-Editor $initialConfig 62 2; Load-Editor $script:cfg.flows[0]
$script:c.FlowStartEnabled.IsChecked=$true; Set-Clock 'FlowStart' '08:09:10'
$script:c.WorkspaceTabs.SelectedIndex=1; $script:c.WorkspaceTabs.SelectedIndex=2
Assert ((Build-Config).flows[0].startTime -eq '08:09:10') '流程最早开始时间选择未保留'
$script:c.FlowStartEnabled.IsChecked=$false
Assert (-not (Build-Config).flows[0].PSObject.Properties['startTime']) '取消最早开始时间后仍保留限制'
Reset-Editor $initialConfig 63 0; $script:c.ScheduleType.SelectedIndex=4; $script:c.InlineScript.Text='echo too late'; Set-Clock 'Task' '00:00:00'; $script:c.PlanModeDrill.IsChecked=$true
$rejected=$false
try { $null=Build-Config } catch { $rejected=$_.Exception.Message -match '执行时间已过' }
Assert $rejected '当天一次允许新建已过去且启用的执行时间'

# 保留草稿时不能提前接受新版本；确认放弃后选择、换页和新建都必须使用最新基底。
foreach ($navigation in @('select','new')) {
    Reset-Editor $initialConfig 1
    Load-Editor $script:cfg.commands[0]
    $script:c.CommandName.Text='尚未保存'
    $external=Copy-Value $initialConfig; $external.commands[1].script='echo external'
    $external.commands += [PSCustomObject]@{id='c';name='C';shell='cmd';script='echo C';extra='保留'}
    Update-State (State-For $external 2)
    Assert ($script:dirty -and $script:revision -eq 1 -and $script:c.CommandName.Text -eq '尚未保存') '外部更新覆盖草稿或提前更新版本'
    switch ($navigation) {
        'select' { $script:c.CommandsGrid.SelectedItem=$script:c.CommandsGrid.Items | Where-Object id -eq 'b' | Select-Object -First 1 }
        'new' { Click 'NewCommandButton' }
    }
    Assert ($script:revision -eq 2 -and $script:cfg.commands.Count -eq 3) "放弃草稿后未重载最新配置：$navigation"
    if ($navigation -eq 'select') {
        Assert ($script:c.CommandScript.Text -eq 'echo external') '选中对象仍使用外部修改前的内容'
        $script:c.CommandName.Text='重新命名'
        $built=Build-Config
        Assert ($built.commands[1].script -eq 'echo external' -and $built.commands[2].extra -eq '保留') '保存覆盖外部命令或扩展字段'
    }
}

# 切换列表选择不得弹窗；每个对象各自保留草稿，切回时恢复。
$script:discardCalls=0
Reset-Editor $initialConfig 80 1
Load-Editor $script:cfg.commands[0]
$script:c.CommandName.Text='命令 A 草稿'
$script:c.CommandsGrid.SelectedItem=$script:c.CommandsGrid.Items | Where-Object id -eq 'b' | Select-Object -First 1
Assert ($script:discardCalls -eq 0) '切换列表选择仍要求确认放弃'
Assert ($script:c.CommandName.Text -eq 'B' -and $script:drafts.ContainsKey('1/a') -and $script:pageSelections[1].id -eq 'b') '切换命令未保留上一个对象的草稿'
Assert ($script:c.CommandsTab.Header -match '草稿') '有草稿的标签页没有标记'
$row=$script:c.CommandsGrid.Items | Where-Object id -eq 'a' | Select-Object -First 1
Assert ($row.displaySubline -match '草稿') '列表行没有标记草稿'
$script:c.CommandName.Text='命令 B 草稿'
$script:c.CommandsGrid.SelectedItem=$script:c.CommandsGrid.Items | Where-Object id -eq 'a' | Select-Object -First 1
Assert ($script:c.CommandName.Text -eq '命令 A 草稿' -and $script:dirty) '切回对象未恢复其独立草稿'
$script:c.CommandsGrid.SelectedItem=$script:c.CommandsGrid.Items | Where-Object id -eq 'b' | Select-Object -First 1
Assert ($script:c.CommandName.Text -eq '命令 B 草稿') '多个对象的草稿互相覆盖'
Discard-CurrentDraft
Assert (-not $script:drafts.ContainsKey('1/b') -and $script:drafts.ContainsKey('1/a')) '显式放弃没有只清理当前对象的草稿'

# 页面切换保留原始草稿，连尚未完成的数字输入也不能丢失；外部变更不能自动解除冲突。
Reset-Editor $initialConfig 3 0
$script:c.InlineScript.Text="echo first`r`necho second"
$script:c.RelativeValue.Text='尚未输完'
$script:c.WorkspaceTabs.SelectedIndex=1
$script:c.CommandName.Text='命令草稿'
$external=Copy-Value $initialConfig; $external.commands[1].script='echo changed elsewhere'
Update-State (State-For $external 4)
$script:c.WorkspaceTabs.SelectedIndex=0
Assert ($script:c.InlineScript.Text -match 'first[\s\S]*second' -and $script:c.RelativeValue.Text -eq '尚未输完' -and $script:revision -eq 3 -and $script:dirty) '切换页面丢失原始草稿或绕过外部冲突'
$script:c.WorkspaceTabs.SelectedIndex=1
Assert ($script:c.CommandName.Text -eq '命令草稿') '多个页面的草稿互相覆盖'

# 编辑期间主动恢复全局计划只改变 paused，不应要求用户丢弃正在编写的任务。
$pausedConfig=Copy-Value $initialConfig; Set-Property $pausedConfig 'paused' $true
Reset-Editor $pausedConfig 50 0
$script:c.InlineScript.Text='echo task while paused'
Click 'PauseButton'
Assert ($script:c.InlineScript.IsEnabled -and -not $script:c.SaveButton.IsEnabled -and -not $script:c.PauseButton.IsEnabled) '暂停操作等待期间的编辑或动作状态不正确'
Receive-Pause
$resumedConfig=Copy-Value $pausedConfig; $resumedConfig.paused=$false
Update-State (State-For $resumedConfig 51)
Assert ($script:revision -eq 51 -and $script:dirty -and $script:c.InlineScript.Text -eq 'echo task while paused' -and $script:c.SaveButton.IsEnabled) '主动恢复计划丢失草稿或遗留版本冲突'
Reset-Editor $pausedConfig 52 4
$script:c.JsonEditor.Text+=' '
Click 'PauseButton'
Receive-Pause
Update-State (State-For $resumedConfig 53)
Assert ($script:revision -eq 52 -and $script:dirty) '恢复计划时错误推进完整 JSON 草稿版本'

# tasks 未变化时，其他模块和根字段也必须与 JSON 编辑器的基底版本一起同步。
foreach ($change in @('root','module','invalid')) {
    Reset-Editor $initialConfig 70 4
    $externalState=State-For (Copy-Value $initialConfig) 71
    $externalRoot=$externalState.configuration.text | ConvertFrom-Json
    switch ($change) {
        'root' { Set-Property $externalRoot 'custom' '外部根字段' }
        'module' { Set-Property $externalRoot.modules 'shutdown' ([PSCustomObject]@{custom='外部模块字段'}) }
    }
    $externalState.configuration.text=if ($change -eq 'invalid') { '{broken' } else { $externalRoot | ConvertTo-Json -Depth 80 }
    if ($change -eq 'invalid') { $externalState.configuration.error='配置 JSON 无效' }
    Update-State $externalState
    Assert ($script:revision -eq 71 -and $script:c.JsonEditor.Text -eq $externalState.configuration.text -and -not $script:dirty) "完整 JSON 未随版本重新载入：$change"
    $script:c.JsonEditor.Text+=' '
    Save-Current
    Assert ($script:sent.revision -eq 71 -and $script:sent.text -eq ($externalState.configuration.text + ' ')) "JSON 保存的文本与版本不对应：$change"

    Reset-Editor $initialConfig 70 4
    $jsonDraft=$script:c.JsonEditor.Text + ' '
    $script:c.JsonEditor.Text=$jsonDraft
    Update-State $externalState
    Assert ($script:revision -eq 70 -and $script:dirty -and $script:c.JsonEditor.Text -eq $jsonDraft) "外部修改错误推进 JSON 草稿版本：$change"
    Save-Current
    Assert ($script:sent.revision -eq 70 -and $script:sent.text -eq $jsonDraft) "JSON 草稿保存绕过版本冲突：$change"
}

# 自己在另一页面保存命令时，可安全刷新任务草稿的引用选项，避免回到任务页仍看到空库。
Reset-Editor $initialConfig 5 0
Click 'QuickCustom'; $script:c.InlineScript.Text='echo draft task'
$script:c.WorkspaceTabs.SelectedIndex=1
Click 'NewCommandButton'
$script:c.CommandName.Text='新建可复用命令'; $script:c.CommandScript.Text='echo library'
Save-Current; Receive-Save $true
Update-State (State-For $script:sent.config 6)
$script:c.WorkspaceTabs.SelectedIndex=0
Assert ($script:c.InlineScript.Text -eq 'echo draft task' -and $script:revision -eq 6 -and $script:cfg.commands.Count -eq 3) '自己的保存未正确推进其他页面草稿版本'

# 完整 JSON 和同一命令的另一份草稿不能接受新版本号，否则会覆盖刚保存的内容。
Reset-Editor $initialConfig 30 4
$jsonDraft=$script:c.JsonEditor.Text + ' '
$script:c.JsonEditor.Text=$jsonDraft
$script:c.WorkspaceTabs.SelectedIndex=1
Load-Editor $script:cfg.commands[0]
$script:c.CommandScript.Text='echo new library content'
Save-Current; Receive-Save $true; Update-State (State-For $script:sent.config 31)
$script:c.WorkspaceTabs.SelectedIndex=4
Assert ($script:revision -eq 30 -and $script:c.JsonEditor.Text -eq $jsonDraft) 'JSON 草稿被错误推进版本，导致可以覆盖其他页面的保存'
$sharedConfig=Copy-Value $initialConfig
$sharedConfig.plans=@([PSCustomObject]@{id='shared';name='共享命令任务';targetType='command';targetId='a';inlineCommand=$true;type='daily';time='23:00:00';enabled=$false})
Reset-Editor $sharedConfig 40 1
Load-Editor $script:cfg.commands[0]
$script:c.CommandScript.Text='echo library draft'
$script:c.WorkspaceTabs.SelectedIndex=0
Load-Editor $script:cfg.plans[0]
$script:c.InlineScript.Text='echo saved from task'
Save-Current; Receive-Save $true; Update-State (State-For $script:sent.config 41)
Assert (($script:sent.config.commands | Where-Object id -eq 'a').name -eq 'A') '修改自定义内联脚本意外重命名了已有命令'
$script:c.WorkspaceTabs.SelectedIndex=1
Assert ($script:revision -eq 40 -and $script:c.CommandScript.Text -eq 'echo library draft') '同一命令的两个编辑入口绕过版本冲突'

# 字段错误就近显示：红框和提示定位到具体输入，继续输入后自动清除。
Reset-Editor $initialConfig 75 0
$script:c.PlanModeDrill.IsChecked=$true
Click 'QuickCustom'
$rejected=$false
try { $null=Build-Config } catch { $rejected=$_.Exception.Message -match '请输入要执行的命令' }
Assert ($rejected -and $script:c.InlineScript.ToolTip -match '请输入要执行的命令' -and $script:errorField -eq $script:c.InlineScript) '命令为空时错误没有就近显示'
$script:c.InlineScript.Text='echo ok'
Assert (-not $script:c.InlineScript.ToolTip -and -not $script:errorField) '继续输入后字段错误没有清除'

# 任务列表：按下次执行排序、显示下次时间与状态点，行内开关和右键菜单可直接操作。
Assert ($script:c.PlanMenuRun -and $script:c.PlanMenuToggle -and $script:c.PlanMenuDelete) '任务列表右键菜单未加载'
$planConfig=Copy-Value $initialConfig
$planConfig.plans=@([PSCustomObject]@{id='p1';name='任务一';targetType='command';targetId='a';type='daily';time='09:00:00';enabled=$true;testMode=$true})
Reset-Editor $planConfig 100 0
$script:state.plans=@(
    Present-Plan ([PSCustomObject]@{id='late';name='后执行';enabled=$true;testMode=$true}) 200 '明天 10:00' '每天 10:00'
    Present-Plan ([PSCustomObject]@{id='soon';name='先执行';enabled=$true;testMode=$false}) 100 '今天 09:00' '每天 09:00'
    Present-Plan ([PSCustomObject]@{id='off';name='停用';enabled=$false;testMode=$true}) 50 '已停用' '每天 08:00' 'off')
Refresh-Plans
Assert ((@($script:c.PlansGrid.Items | ForEach-Object id) -join ',') -eq 'soon,late,off') '任务列表没有按下次执行排序'
$soon=$script:c.PlansGrid.Items | Where-Object id -eq 'soon' | Select-Object -First 1
Assert ($soon.displayLine -match '今天 09:00' -and $soon.displayDot -eq 'on') '任务行没有显示下次执行或状态点'
$sentBefore=$script:sent
Toggle-PlanEnabled $script:state.plans[1]
Assert ($script:sent.action -eq 'setPlanEnabled' -and $script:sent.planId -eq 'soon' -and $script:sent.enabled -eq $false -and $script:planTogglePending) '行内开关没有提交启用状态'
Receive-Result ([PSCustomObject]@{requestId=$script:sent.requestId;action='setPlanEnabled';success=$true;message='任务已停用。'})
Assert (-not $script:planTogglePending) '启停响应后开关仍被锁定'
# 正在编辑同一任务时，行内开关改的是表单里的“保存后启用”，不产生版本冲突。
Reset-Editor $planConfig 101 0
Load-Editor $script:planConfig.plans[0]
$script:c.PlanName.Text='改过的任务'
$wasEnabled=[bool]$script:c.PlanEnabled.IsChecked
$script:sent=$null
Toggle-PlanEnabled ([PSCustomObject]@{id='p1';enabled=$true;name='任务一'})
Assert ($script:c.PlanEnabled.IsChecked -ne $wasEnabled -and -not $script:sent -and $script:dirty) '编辑同一任务时的行内开关没有改到表单'

# 首次进入页面时自动选中列表首项：任务按下次执行时间，而不是配置顺序。
$autoConfig=Copy-Value $planConfig
$autoConfig.plans=@(
    [PSCustomObject]@{id='p1';name='任务一';targetType='command';targetId='a';type='daily';time='09:00:00';enabled=$true;testMode=$true},
    [PSCustomObject]@{id='p2';name='任务二';targetType='command';targetId='b';type='daily';time='08:00:00';enabled=$true;testMode=$false})
Reset-Editor $autoConfig 102 0
$script:state.plans=@(
    Present-Plan $autoConfig.plans[0] 200 '明天 09:00' '每天 09:00'
    Present-Plan $autoConfig.plans[1] 100 '今天 08:00' '每天 08:00')
$script:pageSelections=@{}; $script:editId=''; $script:cfg=$script:state.config
Restore-Page
Assert ($script:editId -eq 'p2' -and $script:c.PlanName.Text -eq '任务二') '首次进入任务页没有选中最近执行的任务'

# 新任务可在本页创建命令，任务与命令一起保存；重复构建不能产生重复命令。
Reset-Editor $initialConfig 7 0
Click 'QuickShutdown'; Click 'After30'
$rejected=$false
try { $null=Build-Config } catch { $rejected=$_.Exception.Message -match '执行方式' }
Assert $rejected '新建任务未选择执行方式仍可保存'
Assert ($script:c.PlanModeActual.ToolTip -match '执行方式' -and $script:errorField -eq $script:c.PlanModeActual) '执行方式错误没有就近显示'
$script:c.PlanModeDrill.IsChecked=$true
$built=Build-Config
Update-PlanSummary
Assert ($built.plans.Count -eq 1 -and $built.commands.Count -eq 3 -and $built.plans[0].enabled -and $built.plans[0].testMode -eq $true -and $built.plans[0].inlineCommand) '快捷任务的默认启用、演练模式或原子配置不正确'
Assert ($script:c.PlanSummary.Text -match '演练' -and $script:c.PlanModeHint.Text -match '不会执行 关机') '演练摘要没有说明关机不会执行'
$quickCommand=$built.commands | Where-Object id -eq $built.plans[0].targetId
Assert ($quickCommand.script -eq 'shutdown /s /t 60' -and $quickCommand.skipOnTest -and $built.plans[0].name -match '关机.*30') '预设、演练跳过标记或自动命名不正确'
Assert (([DateTime]::Parse($built.plans[0].at) - [DateTime]::Now).TotalMinutes -gt 29) '分钟快捷选项未正确换算为绝对时间'
Update-State (State-For $built 8)
# 模拟已成功保存后再次载入，后续编辑复用同一条命令且保留扩展字段。
$script:dirty=$false; $script:cfg=$built; $script:configToken=$built | ConvertTo-Json -Depth 80 -Compress
Load-Editor $built.plans[0]
Set-Property ($script:cfg.commands | Where-Object id -eq $quickCommand.id) 'extra' '保留'
$script:c.InlineScript.Text='echo edited'
$edited=Build-Config
Assert ($script:inlineName -eq '') '修改关机预设后仍沿用预设命令名称'
Assert ($edited.commands.Count -eq 3 -and ($edited.commands | Where-Object id -eq $quickCommand.id).extra -eq '保留' -and ($edited.commands | Where-Object id -eq $quickCommand.id).script -eq 'echo edited') '就地编辑产生重复命令或丢失扩展字段'

Reset-Editor $initialConfig 10
Load-Editor $script:cfg.commands[0]
$script:c.CommandScript.Text='echo saved'
Save-Current
foreach ($id in @('CommandScript','NewCommandButton','WorkspaceTabs','ReloadButton','CheckButton','SaveButton','DeleteButton')) {
    Assert (-not $script:c[$id].IsEnabled) "保存期间仍允许编辑或切换：$id"
}
Receive-Save $true
Assert (-not $script:c.CommandScript.IsEnabled -and -not $script:c.SaveButton.IsEnabled) '成功响应后、状态同步前提前解除编辑锁定'
Update-State (State-For $script:sent.config 11)
Assert ($script:c.CommandScript.IsEnabled -and $script:c.WorkspaceTabs.IsEnabled -and $script:c.SaveButton.IsEnabled -and -not $script:dirty) '同步保存内容后未恢复编辑'
$script:c.CommandScript.Text='echo failed-save-draft'
Save-Current; Receive-Save $false
Assert ($script:c.CommandScript.IsEnabled -and $script:dirty -and $script:c.CommandScript.Text -eq 'echo failed-save-draft') '保存失败后丢失草稿或未恢复编辑'

Reset-Editor $initialConfig 20 2
Load-Editor $script:cfg.flows[0]
$script:c.StepsGrid.SelectedIndex=0
$script:c.StepRetries.Text='5'
Click 'StepDownButton'
$built=Build-Config
Assert ($built.flows[0].steps[1].commandId -eq 'a' -and $built.flows[0].steps[1].maxRetries -eq 5 -and $script:c.StepRetries.Text -eq '5') '下移步骤丢失未应用的编辑'
$script:c.StepRetries.Text='6'
Click 'StepUpButton'
$built=Build-Config
Assert ($built.flows[0].steps[0].commandId -eq 'a' -and $built.flows[0].steps[0].maxRetries -eq 6) '上移步骤丢失未应用的编辑'
$script:c.StepTimeout.Text='无效'
Click 'StepDownButton'
Assert ($script:steps[0].commandId -eq 'a' -and $script:stepIndex -eq 0 -and $script:c.StepTimeout.Text -eq '无效' -and $script:stepDirty) '校验失败时重排了步骤或清空了输入'
$script:c.StepTimeout.Text='180'; $script:c.StepRetries.Text='7'
Click 'NewStepButton'
Assert ($script:steps.Count -eq 3 -and $script:steps[0].maxRetries -eq 7 -and $script:stepIndex -eq 2) '添加下一条命令时未自动保留前一步编辑'
$script:c.StepDelay.Text='45'
$script:c.WorkspaceTabs.SelectedIndex=1; $script:c.WorkspaceTabs.SelectedIndex=2
$built=Build-Config
Assert ($built.flows[0].steps.Count -eq 3 -and $built.flows[0].steps[2].delaySec -eq 45) '流程跨页草稿或一步保存丢失步骤编辑'
# 使用生产点击事件验证新入口、选中内容、保存状态及按任务定位结果的完整往返。
Reset-Editor $initialConfig 70 0
$script:c.PlanModeDrill.IsChecked=$true
Click 'QuickLibrary'; $script:c.TargetPicker.SelectedValue='b'; Click 'QuickLibrary'
Assert ($script:c.TargetType.SelectedIndex -eq 0 -and $script:c.TargetPicker.SelectedValue -eq 'b') '再次点击已有命令入口清空了选择'
Click 'QuickFlow'
Assert ($script:c.TargetType.SelectedIndex -eq 1 -and $script:c.InlineCommandPanel.Visibility -eq 'Collapsed') '流程入口没有切换到已有流程'
Click 'QuickShutdown'; Click 'After30'
$resultConfig=Build-Config
$resultState=State-For $resultConfig 71
$planId=$resultConfig.plans[0].id
$resultState.tasks.runs=@(
    [PSCustomObject]@{id='other';planId='other';name=$resultConfig.plans[0].name;plannedAt=1;steps=@();displayStatus='其他任务'},
    [PSCustomObject]@{id='mine';planId=$planId;name=$resultConfig.plans[0].name;plannedAt=1;steps=@();displayStatus='演练跳过，模拟成功'}
)
Reset-Editor $resultConfig 71 0; Update-State $resultState; Load-Editor $script:cfg.plans[0]
$script:c.PlanName.Text='查看结果前的草稿'
Assert ($script:c.ResultsButton.IsEnabled -and $script:c.TestButton.IsEnabled -and $script:c.SaveState.Text -eq '有未保存的修改' -and $script:c.TestButton.ToolTip -match '当前草稿') '草稿状态、草稿运行或禁用原因不明确'
Click 'ResultsButton'
Assert ($script:page -eq 3 -and $script:c.RunsGrid.SelectedItem.id -eq 'mine') '查看结果选中了同名的其他任务'
$script:c.WorkspaceTabs.SelectedIndex=0
Assert ($script:dirty -and $script:c.PlanName.Text -eq '查看结果前的草稿') '查看结果后未保留原任务草稿'
Save-Current
Assert ($script:c.SaveButton.Content -eq '正在保存…' -and -not $script:c.MoreButton.IsEnabled) '保存期间没有反馈或仍可打开更多操作'
Receive-Save $false
Set-Property $resultState.tasks.config 'paused' $true; Update-State $resultState
Assert ($script:c.SchedulerStatus.Text -eq '计划已暂停' -and $script:c.PauseButton.Content -eq '恢复计划') '全局暂停没有常驻反馈'
Click 'MoreButton'
Assert $script:c.MorePopup.IsOpen '更多操作无法打开'
$escape=New-Object Windows.Input.KeyEventArgs([Windows.Input.Keyboard]::PrimaryDevice,[Windows.PresentationSource]::FromVisual($script:window),0,[Windows.Input.Key]::Escape)
$escape.RoutedEvent=[Windows.Input.Keyboard]::PreviewKeyDownEvent
$script:c.MorePopup.RaiseEvent($escape)
Assert (-not $script:c.MorePopup.IsOpen -and $escape.Handled) 'Esc 无法关闭更多操作'
Click 'MoreButton'
Click 'CheckButton'
Assert (-not $script:c.MorePopup.IsOpen) '选择次要操作后弹层没有关闭'
$script:window.Close()
'通过：当天一次与过期编辑、完整时间组件与时长直接输入、跨页面草稿与冲突、完整 JSON 文本与版本同步、命令名称保留、原子保存、步骤编排、统一任务入口、保存/暂停状态、更多操作以及按任务定位结果并保留草稿。'
