# 任务页运行当前草稿；命令库和流程页直接运行已保存内容，三种入口共用同一确认流程。
# 定义在事件注册函数外，按钮和键盘处理器才能解析到此命令。
function Start-SelectedRun([string]$mode) {
    try {
        if ($script:page -eq 0) {
            $edit=Build-Edit $mode
            Send-Action 'previewDraft' $edit '' '' $script:revision @{mode=$mode; token=$script:draftId}
        } else {
            $targetType=if ($script:page -eq 1) { 'command' } else { 'flow' }
            $token=$targetType + ':' + $script:editId
            Send-Action 'previewDirect' $null '' '' $script:revision @{targetType=$targetType; targetId=$script:editId; mode=$mode; token=$token}
        }
        Feedback '正在准备运行摘要…'
    } catch { Feedback $_.Exception.Message $true; Update-Buttons }
}
function Register-UiEvents([bool]$TestMode=$false) {
foreach ($id in @('TaskTimePicker','PlanStartTimePicker','FlowStartTimePicker')) {
    $script:c[$id].Add_ValueChanged({
        param($sender,$eventArgs)
        if (-not $script:loading) { $sender.Tag=$true }
        Dirty
    })
    $script:c[$id].Add_GotFocus({
        param($sender,$eventArgs)
        if ($script:loading) { return }
        $prefix=$sender.Name -replace 'TimePicker$',''
        # 跨 WPF 控件返回时 WinForms 不一定再次触发 Enter，使用每次获焦事件同步显露宿主。
        $script:c[$prefix + 'TimeHost'].BringIntoView()
        if (-not $sender.Tag) {
            Select-CurrentMoment $prefix ($prefix -eq 'Task' -and $script:c.ScheduleType.SelectedIndex -eq 1)
            Update-PlanSummary
        }
    })
}
$script:window.Add_LayoutUpdated({ Schedule-TimeClip })
foreach ($id in @('PlanScroll','FlowScroll')) { $script:c[$id].Add_ScrollChanged({ Schedule-TimeClip }) }
$script:window.Add_SizeChanged({ Schedule-TimeClip })
foreach ($id in @('PlanName','RelativeValue','InlineScript','InlineCwd','InlineCodes','PlanRetries','PlanRetrySeconds','PlanTimeout','CommandName','CommandScript','CommandCwd','CommandCodes','FlowName','JsonEditor')) {
    $script:c[$id].Add_TextChanged({
        param($sender,$eventArgs)
        if (-not $script:loading -and $sender.Name -eq 'InlineScript') {
            # 改掉预设脚本后不再沿用「关机/重启」名称，避免摘要与命令内容不符。
            if ($script:presetNames -contains $script:inlineName -and -not (Get-PresetEntry $sender.Text)) { $script:inlineName='' }
        }
        Dirty
    })
}
# 步骤字段统一标脏；「执行选项」标题重建是幂等的小操作，不必再维护一份字段清单。
foreach ($id in @('StepDelay','StepRetries','StepRetrySeconds','StepTimeout')) { $script:c[$id].Add_TextChanged({ if (-not $script:loading) { $script:stepDirty = $true; Dirty; Update-StepOptions } }) }
foreach ($id in @('StepCommand','StepFailure')) { $script:c[$id].Add_SelectionChanged({ if (-not $script:loading) { $script:stepDirty = $true; Dirty; Update-StepOptions } }) }
foreach ($id in @('TargetPicker','MissedPolicy','PlanFailure','CommandShell','InlineShell','RelativeUnit')) { $script:c[$id].Add_SelectionChanged({ Dirty }) }
foreach ($id in @('PlanEnabled','PlanModeActual','PlanModeDrill','CommandSkipTest','InlineSkipTest','Week0','Week1','Week2','Week3','Week4','Week5','Week6')) { $script:c[$id].Add_Click({ Dirty }) }
$script:c.TaskDate.Add_SelectedDateChanged({ if (-not $script:loading) { $script:c.TaskDate.Tag=$true }; Dirty })
$script:c.TaskDate.Add_CalendarOpened({ if (-not $script:loading) { Select-CurrentMoment 'Task' $true; Update-PlanSummary } })
foreach ($id in @('PlanStartEnabled','FlowStartEnabled')) {
    $script:c[$id].Add_Click({
        param($sender,$eventArgs)
        if ($sender.IsChecked) { Select-CurrentMoment ($sender.Name -replace 'Enabled$','') }
        Dirty
    })
}
$script:c.ScheduleType.Add_SelectionChanged({
    if (-not $script:loading -and $script:c.ScheduleType.SelectedIndex -ne 2) { Select-CurrentMoment 'Task' ($script:c.ScheduleType.SelectedIndex -eq 1) }
    Update-Schedule; Dirty
})
$script:c.TargetType.Add_SelectionChanged({ if (-not $script:loading) { Update-Targets; Dirty } })
$script:c.DateToday.Add_Click({ $script:c.TaskDate.SelectedDate = [DateTime]::Today })
$script:c.DateTomorrow.Add_Click({ $script:c.TaskDate.SelectedDate = [DateTime]::Today.AddDays(1) })
$script:searchTimer = New-Object Windows.Threading.DispatcherTimer
$script:searchTimer.Interval = [TimeSpan]::FromMilliseconds(200)
$script:searchTimer.Add_Tick({ $script:searchTimer.Stop(); if (-not $script:loading) { Refresh-Plans } })
$script:c.PlanSearch.Add_TextChanged({ if (-not $script:loading) { $script:searchTimer.Stop(); $script:searchTimer.Start() } })
foreach ($id in @('After5','After10','After30','After60')) {
    $script:c[$id].Add_Click({ param($sender,$eventArgs); $script:c.ScheduleType.SelectedIndex=2; $script:c.RelativeUnit.SelectedIndex=0; $script:c.RelativeValue.Text=[string]$sender.Tag; Dirty })
}
foreach ($id in @('QuickShutdown','QuickRestart','QuickCustom')) {
    $script:c[$id].Add_Click({
        param($sender,$eventArgs)
        $script:c.TargetType.SelectedIndex=2
        $script:inlineName=if ($sender.Name -eq 'QuickShutdown') { '关机' } elseif ($sender.Name -eq 'QuickRestart') { '重启' } else { '' }
        $script:c.InlineShell.SelectedIndex=0; $script:c.InlineSkipTest.IsChecked=$sender.Name -ne 'QuickCustom'
        $script:c.InlineScript.Text=if ($sender.Name -eq 'QuickShutdown') { 'shutdown /s /t 60' } elseif ($sender.Name -eq 'QuickRestart') { 'shutdown /r /t 60' } else { '' }
        $script:c.InlineDetails.IsExpanded=$sender.Name -eq 'QuickCustom'
        Dirty; if ($sender.Name -eq 'QuickCustom') { [void]$script:c.InlineScript.Focus() }
    })
}
foreach ($id in @('QuickLibrary','QuickFlow')) {
    $script:c[$id].Add_Click({
        param($sender,$eventArgs)
        # 已选中的入口不重建候选项，避免重复点击清掉用户刚选好的命令。
        $index=if ($sender.Name -eq 'QuickFlow') { 1 } else { 0 }
        if ($script:c.TargetType.SelectedIndex -ne $index) { $script:c.TargetType.SelectedIndex=$index }
        [void]$script:c.TargetPicker.Focus()
    })
}
$script:c.WorkspaceTabs.Add_SelectionChanged({ param($sender,$eventArgs)
    if ($eventArgs.Source -ne $script:c.WorkspaceTabs -or $script:loading) { return }
    $next = $script:c.WorkspaceTabs.SelectedIndex
    if ($next -eq $script:page) { return }
    if ($script:pending -or $script:ownSave) { $script:loading=$true; $script:c.WorkspaceTabs.SelectedIndex=$script:page; $script:loading=$false; return }
    Store-Draft
    $script:page = $next; Restore-Page
    if ($next -eq 3) { Update-History }
})
foreach ($pair in @(@('PlansGrid','plans'),@('CommandsGrid','commands'),@('FlowsGrid','flows'))) {
    $script:c[$pair[0]].Add_SelectionChanged({ param($sender,$eventArgs)
        if ($script:loading -or -not $sender.SelectedItem) { return }
        # 选中同一对象不重建表单，避免刷新列表后光标和展开状态被重置。
        if ([string]$sender.SelectedItem.id -eq $script:editId) { return }
        # 切换选择不弹窗：当前对象的输入原样存为草稿，切回时自动恢复。
        Store-Draft
        Load-Editor $sender.SelectedItem
    })
}
$script:c.PlansGrid.Add_PreviewMouseRightButtonDown({ param($sender,$eventArgs)
    # 右键先选中该行，菜单动作始终作用于用户指向的任务。
    $row=Find-VisualParent $eventArgs.OriginalSource ([Windows.Controls.DataGridRow])
    if ($row) { $row.IsSelected=$true; $script:c.PlansGrid.SelectedItem=$row.Item }
})
$script:c.PlansGrid.AddHandler([Windows.Controls.Primitives.ButtonBase]::ClickEvent,[Windows.RoutedEventHandler]{
    param($sender,$eventArgs)
    $toggle=Find-VisualParent $eventArgs.OriginalSource ([Windows.Controls.Primitives.ToggleButton])
    if ($script:loading -or -not $toggle -or -not $toggle.DataContext) { return }
    $plan=$script:state.plans | Where-Object id -eq $toggle.DataContext.id | Select-Object -First 1
    if (-not $plan) { return }
    $eventArgs.Handled=$true
    # 行内开关是状态的镜像；配置同步后再显示新值，避免看起来已生效。
    $toggle.IsChecked=[bool]$plan.enabled
    Toggle-PlanEnabled $plan
})
if ($script:c.PlanMenuRun) {
    $script:c.PlanMenuRun.Add_Click({
        $plan=Get-SelectedPlan; if (-not $plan) { return }
        Send-Action 'previewRun' $null $plan.id '' $script:revision
        Feedback '正在准备运行摘要…'
    })
    $script:c.PlanMenuToggle.Add_Click({ $plan=Get-SelectedPlan; if ($plan) { Toggle-PlanEnabled $plan } })
    $script:c.PlanMenuResult.Add_Click({
        $plan=Get-SelectedPlan; if (-not $plan) { return }
        if (-not (Show-PlanResult $plan.id)) { Feedback '这个任务还没有运行记录。' }
    })
    $script:c.PlanMenuCopy.Add_Click({
        $plan=Get-SelectedPlan; if (-not $plan) { return }
        $config=$script:state.config
        $text=if ($plan.targetType -eq 'flow') {
            $flow=$config.flows | Where-Object id -eq $plan.targetId | Select-Object -First 1
            if ($flow) { @($flow.steps | ForEach-Object { ($config.commands | Where-Object id -eq $_.commandId | Select-Object -First 1).script }) -join "`r`n" }
        } else { ($config.commands | Where-Object id -eq $plan.targetId | Select-Object -First 1).script }
        if (-not $text) { Feedback '找不到这个任务引用的命令。' $true; return }
        try { [Windows.Clipboard]::SetText([string]$text); Feedback '已复制任务引用的命令内容。' } catch { Feedback '复制失败，剪贴板暂不可用。' $true }
    })
    $script:c.PlanMenuDelete.Add_Click({
        $plan=Get-SelectedPlan; if (-not $plan -or $script:pending -or $script:ownSave) { return }
        if ([Windows.MessageBox]::Show($script:window,('删除任务「' + $plan.name + '」？'),'删除任务','YesNo','Question') -ne 'Yes') { return }
        # 删除列表中的其他任务不锁定当前编辑；只有删除当前对象才等待重载。
        Send-Action 'deleteEntity' @{kind='plan';id=$plan.id}
        Feedback '正在删除任务…'
    })
}
$script:c.StepsGrid.Add_SelectionChanged({
    if ($script:loading) { return }
    $selectedIndex = $script:c.StepsGrid.SelectedIndex
    if ($selectedIndex -lt 0) { return }
    if ($script:stepDirty) {
        try { Apply-Step } catch { $script:loading=$true; $script:c.StepsGrid.SelectedIndex=$script:stepIndex; $script:loading=$false; Feedback $_.Exception.Message $true; return }
    }
    $script:loading=$true; $script:c.StepsGrid.SelectedIndex=$selectedIndex; $script:loading=$false
    $script:stepIndex = $selectedIndex; Load-Step
})
$script:c.NewStepButton.Add_Click({
    if ($script:stepDirty) { try { Apply-Step } catch { Feedback $_.Exception.Message $true; return } }
    if (-not $script:cfg.commands.Count) { Feedback '先在命令库创建一条命令，当前流程草稿会保留。' $true; return }
    $commandId=if ($script:c.StepCommand.SelectedValue) { [string]$script:c.StepCommand.SelectedValue } else { [string]$script:cfg.commands[0].id }
    $script:steps=@($script:steps) + @([PSCustomObject]@{commandId=$commandId})
    $script:stepIndex=$script:steps.Count - 1; Refresh-Steps
    $script:loading=$true; $script:c.StepsGrid.SelectedIndex=$script:stepIndex; $script:loading=$false
    Load-Step; Dirty
})
$script:c.RemoveStepButton.Add_Click({ if ($script:stepIndex -ge 0) { $remaining=@(); for ($index=0; $index -lt $script:steps.Count; $index++) { if ($index -ne $script:stepIndex) { $remaining += $script:steps[$index] } }; $script:steps=$remaining; $script:stepIndex=-1; Refresh-Steps; Load-Step; Dirty } })
foreach ($id in @('StepUpButton','StepDownButton')) {
    $script:c[$id].Add_Click({
        param($sender,$eventArgs)
        $index=$script:stepIndex; $next=$index + $(if ($sender.Name -eq 'StepUpButton') { -1 } else { 1 })
        if ($index -lt 0 -or $next -lt 0 -or $next -ge $script:steps.Count) { return }
        # 重排会重新载入步骤表单，须先应用草稿；校验失败时保留输入及原顺序。
        if ($script:stepDirty) { try { Apply-Step } catch { Feedback $_.Exception.Message $true; return } }
        $swap=$script:steps[$index]; $script:steps[$index]=$script:steps[$next]; $script:steps[$next]=$swap
        $script:loading=$true; Refresh-Steps; $script:c.StepsGrid.SelectedIndex=$next; $script:loading=$false
        $script:stepIndex=$next; Load-Step; Dirty
    })
}
foreach ($id in @('NewPlanButton','NewCommandButton','NewFlowButton')) { $script:c[$id].Add_Click({ if (-not (Confirm-Discard)) { return }; Discard-CurrentDraft; Load-Editor }) }
foreach ($id in @('ShutdownPresetButton','RestartPresetButton')) {
    $script:c[$id].Add_Click({ param($sender,$eventArgs); if (-not (Confirm-Discard)) { return }; Discard-CurrentDraft; Load-Editor; $restart=$sender.Name -eq 'RestartPresetButton'; $script:c.CommandName.Text=$(if ($restart) { '重启（60 秒倒计时）' } else { '关机（60 秒倒计时）' }); $script:c.CommandScript.Text='shutdown ' + $(if ($restart) { '/r' } else { '/s' }) + ' /t 60'; $script:c.CommandSkipTest.IsChecked=$true; Dirty })
}
$script:c.RobocopyButton.Add_Click({ $script:c.CommandCodes.Text = '0, 1, 2, 3, 4, 5, 6, 7' })
$script:c.SaveButton.Add_Click({ Save-Current })
$script:c.FormatJsonButton.Add_Click({
    if ($script:pending -or $script:ownSave) { return }
    Send-Action 'formatJson' $null '' $script:c.JsonEditor.Text $script:revision
    Feedback '正在格式化配置…'
})
$script:c.ReloadButton.Add_Click({ if (Confirm-Discard) { Discard-CurrentDraft; $script:dirty=$false; $script:cfg=$script:state.config; $script:configToken=''; Update-State @{ tasks=$script:state; configuration=$script:configuration }; Feedback '已重新载入。' } })
$script:c.DiscardDraftButton.Add_Click({
    if ($script:pending -or $script:ownSave) { return }
    $key=Current-DraftKey
    if (-not $script:drafts.ContainsKey($key)) { return }
    if ([Windows.MessageBox]::Show($script:window,'放弃当前对象未保存的修改？已保存的内容不受影响。','放弃草稿','YesNo','Warning') -ne 'Yes') { return }
    $script:drafts.Remove($key)
    $collection=Current-Collection; $id=$script:editId
    $item=if ($collection -and $id) { $script:state.config.$collection | Where-Object id -eq $id | Select-Object -First 1 } else { $null }
    $script:dirty=$false; $script:cfg=$script:state.config; $script:configToken=''
    Load-Editor $item -DiscardDraft
    Feedback '已放弃当前草稿，恢复为已保存内容。'
})
$script:c.DeleteButton.Add_Click({
    if (-not $script:editId -or [Windows.MessageBox]::Show($script:window,'删除当前对象？被引用的命令或流程须先解除引用。','删除','YesNo','Question') -ne 'Yes') { return }
    $edit=@{kind=@('plan','command','flow')[$script:page];id=$script:editId}
    $script:saveBaseToken=$script:configToken; Set-SaveState 'saving'; Update-Buttons; Send-Action 'deleteEntity' $edit
})
$script:c.CheckButton.Add_Click({ try { Clear-FieldError; if ($script:page -eq 4) { Send-Action 'validateJson' $null '' $script:c.JsonEditor.Text } else { Send-Action 'validateEntity' (Build-Edit) } } catch { Feedback $_.Exception.Message $true } })
$script:c.TestButton.Add_Click({ Start-SelectedRun 'drill' })
$script:c.RunButton.Add_Click({ Start-SelectedRun 'actual' })
$script:c.ResultsButton.Add_Click({
    if ($script:editId) { [void](Show-PlanResult $script:editId) }
})
$script:c.MoreButton.Add_Click({
    $script:c.MorePopup.IsOpen=-not $script:c.MorePopup.IsOpen
    if ($script:c.MorePopup.IsOpen) { [void]$script:c.ReloadButton.Focus() }
})
$script:c.MorePopup.Add_PreviewKeyDown({
    param($sender,$eventArgs)
    if ($eventArgs.Key -eq 'Escape') { $script:c.MorePopup.IsOpen=$false; [void]$script:c.MoreButton.Focus(); $eventArgs.Handled=$true }
})
foreach ($id in @('ReloadButton','DiscardDraftButton','CheckButton','DeleteButton','LogsButton','HideButton','QuitButton')) {
    $script:c[$id].Add_Click({ $script:c.MorePopup.IsOpen=$false })
}
$script:c.PauseButton.Add_Click({ $script:pauseBaseToken=$script:configToken; $script:pausePending=$true; Update-Buttons; Send-Action 'togglePause' })
$script:c.AbortShutdownButton.Add_Click({ Send-Action 'abortShutdown' })
$script:c.RunsGrid.Add_SelectionChanged({ Show-Run })
$script:c.StopRunButton.Add_Click({ if ($script:c.RunsGrid.SelectedItem) { Send-Action 'cancelRun' $null $script:c.RunsGrid.SelectedItem.id } })
$script:c.LogsButton.Add_Click({ Send-Action 'openLogs' })
$script:c.HideButton.Add_Click({ $script:window.Hide() })
$script:c.QuitButton.Add_Click({
    if ($script:pending -or $script:ownSave) { return }
    $hasDraft=$script:dirty -or $script:drafts.Count -gt 0
    if (-not $hasDraft -or [Windows.MessageBox]::Show($script:window,'退出将放弃各页面未保存的草稿，是否退出？','未保存的修改','YesNo','Warning') -eq 'Yes') { $script:quitting=$true; $script:window.Close() }
})
# 键盘快捷键只覆盖高频动作；Delete 在输入框中仍由文本控件处理。
$script:window.Add_PreviewKeyDown({
    param($sender,$eventArgs)
    $modifiers=[Windows.Input.Keyboard]::Modifiers
    $ctrl=($modifiers -band [Windows.Input.ModifierKeys]::Control) -ne 0
    $shift=($modifiers -band [Windows.Input.ModifierKeys]::Shift) -ne 0
    $key=$eventArgs.Key
    if ($ctrl -and $key -eq [Windows.Input.Key]::S) {
        if (-not $script:pending -and -not $script:ownSave -and $script:page -ne 3) { Save-Current }
        $eventArgs.Handled=$true; return
    }
    if ($ctrl -and $key -eq [Windows.Input.Key]::N) { New-Current; $eventArgs.Handled=$true; return }
    if ($key -eq [Windows.Input.Key]::F5) {
        if ($script:c.ReloadButton.IsEnabled) { $script:c.ReloadButton.RaiseEvent((New-Object Windows.RoutedEventArgs([Windows.Controls.Button]::ClickEvent))) }
        $eventArgs.Handled=$true; return
    }
    if ($ctrl -and $key -eq [Windows.Input.Key]::Enter) {
        if ($script:page -le 2 -and $script:c.RunButton.IsEnabled) { Start-SelectedRun $(if ($shift) { 'drill' } else { 'actual' }) }
        $eventArgs.Handled=$true; return
    }
    if ($key -eq [Windows.Input.Key]::Delete -and $script:page -eq 2 -and $script:stepIndex -ge 0) {
        if ([Windows.Input.Keyboard]::FocusedElement -is [Windows.Controls.Primitives.TextBoxBase]) { return }
        $script:c.RemoveStepButton.RaiseEvent((New-Object Windows.RoutedEventArgs([Windows.Controls.Button]::ClickEvent)))
        $eventArgs.Handled=$true
    }
})
# 时长控件统一使用“天 + 完整时刻”的弹层；模板内的原生时间控件负责秒级范围。
foreach ($id in @('RelativeValue','PlanRetrySeconds','PlanTimeout','StepDelay','StepRetrySeconds','StepTimeout')) {
    $control=$script:c[$id]; [void]$control.ApplyTemplate()
    $picker=$control.Template.FindName('DurationDay',$control); $picker.ItemsSource=@(0..24 | ForEach-Object { $_.ToString('00') })
    [Windows.Automation.AutomationProperties]::SetAutomationId($picker,$id + 'Day')
    $control.Template.FindName('DurationTime',$control).Name=$id + 'TimePicker'
    $popup=$control.Template.FindName('DurationPopup',$control); $popup.Tag=$control
    $popup.Add_Opened({ param($sender,$eventArgs); Open-Duration $sender.Tag })
    $popup.Add_PreviewKeyDown({
        param($sender,$eventArgs)
        if ($eventArgs.Key -eq 'Escape') { $sender.IsOpen=$false; [void]$sender.Tag.Focus(); $eventArgs.Handled=$true }
    })
    $apply=$control.Template.FindName('DurationApply',$control); $apply.Tag=$control
    [Windows.Automation.AutomationProperties]::SetAutomationId($apply,$id + 'Apply')
    $apply.Add_Click({ param($sender,$eventArgs); Apply-Duration $sender.Tag; $eventArgs.Handled=$true })
    $cancel=$control.Template.FindName('DurationCancel',$control); $cancel.Tag=$control
    $cancel.Add_Click({ param($sender,$eventArgs); $sender.Tag.Template.FindName('DurationPopup',$sender.Tag).IsOpen=$false; [void]$sender.Tag.Focus(); $eventArgs.Handled=$true })
    [Windows.Automation.AutomationProperties]::SetAutomationId($control.Template.FindName('DurationToggle',$control),$id + 'Picker')
    $control.Add_PreviewKeyDown({
        param($sender,$eventArgs)
        if ($eventArgs.Key -in @('Enter','Space','Down')) { $sender.Template.FindName('DurationPopup',$sender).IsOpen=$true; $eventArgs.Handled=$true }
    })
    $control.Add_TextChanged({ param($sender,$eventArgs); Update-DurationDisplay $sender })
    $control.Add_IsVisibleChanged({ param($sender,$eventArgs); if (-not $sender.IsVisible) { $sender.Template.FindName('DurationPopup',$sender).IsOpen=$false } })
    Update-DurationDisplay $control
}
$script:window.Add_PreviewMouseDown({
    # 下拉框本身会创建弹出窗口；父弹层不能仅依赖鼠标捕获自动关闭，否则会选择后无法继续操作。
    foreach ($id in @('RelativeValue','PlanRetrySeconds','PlanTimeout','StepDelay','StepRetrySeconds','StepTimeout')) {
        $control=$script:c[$id]; $popup=$control.Template.FindName('DurationPopup',$control)
        if (-not $popup.IsOpen -or $control.IsMouseOver -or $popup.Child.IsMouseOver) { continue }
        if (-not $control.Template.FindName('DurationDay',$control).IsDropDownOpen) { $popup.IsOpen=$false }
    }
})
$script:window.Add_Deactivated({
    foreach ($id in @('RelativeValue','PlanRetrySeconds','PlanTimeout','StepDelay','StepRetrySeconds','StepTimeout')) {
        $control=$script:c[$id]; $control.Template.FindName('DurationPopup',$control).IsOpen=$false
    }
})
if ($TestMode) { return }
$script:window.Add_Closing({ param($sender,$eventArgs); if (-not $script:quitting) { $eventArgs.Cancel=$true; $script:window.Hide(); return }; Send-Action 'quit' })
$script:window.Add_SourceInitialized({ $interop=New-Object Windows.Interop.WindowInteropHelper($script:window); [WinToolTaskbar]::Configure($interop.Handle,$env:WINTOOL_LAUNCH,$env:WINTOOL_ICON) })
$script:window.Add_ContentRendered({ $interop=New-Object Windows.Interop.WindowInteropHelper($script:window); [WinToolTaskbar]::ShowButton($interop.Handle); Write-Message @{ type='ready'; appId=[WinToolMessages]::AppId() } })
}
