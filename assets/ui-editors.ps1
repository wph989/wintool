function Feedback([string]$text,[bool]$error = $false) {
    $script:c.Feedback.Text = $text
    $script:c.Feedback.Foreground = $script:window.Resources[$(if ($error) { 'Error' } else { 'Muted' })]
}
function Confirm-RunPreview($message) {
    return [Windows.MessageBox]::Show($script:window,$message.message,'确认立即执行','YesNo','Warning') -eq 'Yes'
}
# 载入期间屏蔽表单事件；finally 保证异常时不会把 loading 永久留在 true。
function With-Loading([scriptblock]$body) {
    $wasLoading=$script:loading; $script:loading=$true
    try { & $body } finally { $script:loading=$wasLoading }
}
function Dirty {
    if ($script:loading) { return }
    Clear-FieldError
    Set-SaveState 'editing'; Feedback '有未保存的修改，切换页面会保留草稿。'; Update-PlanSummary; Update-Buttons
}
function Clear-FieldError {
    if (-not $script:errorField) { return }
    $script:errorField.ClearValue([Windows.Controls.Control]::BorderBrushProperty)
    $script:errorField.ClearValue([Windows.Controls.Control]::ToolTipProperty)
    $script:errorField=$null
}
function Show-FieldError($control,[string]$message) {
    # 错误就近显示：红框、提示并在可滚动页面中把字段带入视野。
    Clear-FieldError
    if (-not $control) { return }
    $script:errorField=$control
    $control.BorderBrush=$script:window.Resources['Error']; $control.ToolTip=$message
    [Windows.Controls.ToolTipService]::SetShowOnDisabled($control,$true)
    [void]$control.Focus(); $control.BringIntoView()
}
function Find-VisualParent($source,[type]$type) {
    # 模板内控件没有 x:Name，只能从点击源向上找到行或开关。
    while ($source -and -not ($source -is $type)) {
        if ($source -is [Windows.Media.Visual] -or $source -is [Windows.Media.Media3D.Visual3D]) { $source=[Windows.Media.VisualTreeHelper]::GetParent($source) }
        else { return $null }
    }
    return $source
}
function Confirm-Discard {
    if ($script:pending -or $script:ownSave) { return $false }
    if (-not $script:dirty) { return $true }
    return [Windows.MessageBox]::Show($script:window,'放弃未保存的修改？','未保存的修改','YesNo','Warning') -eq 'Yes'
}
function Discard-CurrentDraft {
    # 新建对象或显式放弃时只清当前对象；其他对象的草稿继续保留。
    $script:drafts.Remove((Current-DraftKey))
    $script:dirty=$false
}
function Page-Fields([int]$page) {
    switch ($page) {
        0 { @('PlanName','TargetType','TargetPicker','InlineScript','InlineShell','InlineSkipTest','InlineCwd','InlineCodes','InlineDetails','ScheduleType','TaskTimePicker','TaskDate','RelativeValue','RelativeUnit','PlanEnabled','PlanModeActual','PlanModeDrill','MissedPolicy','PlanStartEnabled','PlanStartTimePicker','PlanRetries','PlanRetrySeconds','PlanTimeout','PlanFailure','PlanAdvanced') + @(0..6 | ForEach-Object { "Week$_" }) }
        1 { @('CommandName','CommandScript','CommandShell','CommandCwd','CommandCodes','CommandSkipTest') }
        2 { @('FlowName','FlowStartEnabled','FlowStartTimePicker','StepCommand','StepDelay','StepRetries','StepRetrySeconds','StepTimeout','StepFailure') }
        4 { @('JsonEditor') }
    }
}
function Current-DraftKey { Draft-Key $script:page $script:editId $script:draftId }
function Has-ObjectDraft([int]$page,[string]$id) {
    if (-not $id) { return $false }
    return $script:drafts.ContainsKey((Draft-Key $page $id '')) -or $script:drafts.ContainsKey((Draft-Key $page '' $id))
}
function Page-HasDraft([int]$page) {
    foreach ($key in $script:drafts.Keys) { if ((Draft-Page $key) -eq $page) { return $true } }
    return $false
}
function Store-Draft {
    $script:pageSelections[$script:page] = @{ id=$script:editId; draftId=$script:draftId }
    $key = Current-DraftKey
    if (-not $script:dirty) { $script:drafts.Remove($key); return }
    $fields = @{}
    foreach ($id in (Page-Fields $script:page)) {
        $control = $script:c[$id]
        # 时间控件连「用户是否选过」的 Tag 一起保存，恢复后不再重新取当前值。
        $fields[$id] = if ($control -is [Windows.Controls.TextBox]) { $control.Text }
            elseif ($control -is [Windows.Forms.DateTimePicker]) { @{ value=$control.Value; chosen=$control.Tag } }
            elseif ($control -is [Windows.Controls.ComboBox]) { if ($id -in @('TargetPicker','StepCommand')) { $control.SelectedValue } else { $control.SelectedIndex } }
            elseif ($control -is [Windows.Controls.Primitives.ToggleButton]) { $control.IsChecked }
            elseif ($control -is [Windows.Controls.DatePicker]) { @{ value=$control.SelectedDate; chosen=$control.Tag } }
            elseif ($control -is [Windows.Controls.Expander]) { $control.IsExpanded }
    }
    # 保存原始输入而非尝试构建配置，非法或尚未输完的值也能跨页面完整保留。
    $script:drafts[$key] = New-Draft @{ fields=$fields; cfg=$script:cfg; token=$script:configToken; revision=$script:revision; id=$script:editId; draftId=$script:draftId
        steps=@($script:steps | ForEach-Object { Copy-Value $_ }); stepIndex=$script:stepIndex; stepDirty=$script:stepDirty
        inlineName=$script:inlineName; planCommandId=$script:planCommandId; scroll=$(if ($script:page -le 2) { $script:c[@('PlanScroll','CommandScroll','FlowScroll')[$script:page]].VerticalOffset } else { 0 }) }
}
function State-Token {
    # 配置只在内容变化时下发；同一对象的序列化结果可以复用，避免每秒重算整份配置。
    if ($script:stateToken -and [object]::ReferenceEquals($script:stateTokenSource,$script:state.config)) { return $script:stateToken }
    return $script:state.config | ConvertTo-Json -Depth 80 -Compress
}
function Apply-Draft([string]$key,$draft) {
    $script:loading=$true
    $script:cfg=$draft.cfg; $script:configToken=$draft.token; $script:revision=$draft.revision
    $script:editId=$draft.id; $script:draftId=$draft.draftId; $script:inlineName=$draft.inlineName; $script:planCommandId=$draft.planCommandId
    Refresh-Lists; $script:loading=$true
    # 下拉项先重建，再恢复各字段，避免依赖关系的选择事件清空其他草稿内容。
    if ($script:page -eq 0) { $script:c.TargetType.SelectedIndex=$draft.fields.TargetType; Update-Targets }
    foreach ($id in (Page-Fields $script:page)) {
        $control=$script:c[$id]; $value=$draft.fields[$id]
        if ($control -is [Windows.Controls.TextBox]) { $control.Text=[string]$value }
        elseif ($control -is [Windows.Forms.DateTimePicker]) { $control.Value=[DateTime]$value.value; $control.Tag=$value.chosen }
        elseif ($control -is [Windows.Controls.ComboBox]) { if ($id -in @('TargetPicker','StepCommand')) { $control.SelectedValue=$value } else { $control.SelectedIndex=[int]$value } }
        elseif ($control -is [Windows.Controls.Primitives.ToggleButton]) { $control.IsChecked=$value }
        elseif ($control -is [Windows.Controls.DatePicker]) { $control.SelectedDate=$value.value; $control.Tag=$value.chosen }
        elseif ($control -is [Windows.Controls.Expander]) { $control.IsExpanded=$value }
    }
    if ($script:page -eq 2) {
        $script:steps=@($draft.steps | ForEach-Object { Copy-Value $_ }); $script:stepIndex=$draft.stepIndex
        Refresh-Steps; $script:c.StepsGrid.SelectedIndex=$script:stepIndex; Sync-StepEditor
    }
    $script:stepDirty=$draft.stepDirty; $script:dirty=$true; $script:loading=$false
    $script:pageSelections[$script:page]=@{ id=$script:editId; draftId=$script:draftId }
    Update-Schedule; Update-PlanSummary; Update-Buttons
    if ($script:page -le 2) { $script:c[@('PlanScroll','CommandScroll','FlowScroll')[$script:page]].ScrollToVerticalOffset($draft.scroll) }
    if ((State-Token) -ne $script:configToken) {
        $script:c.ConfigNotice.Visibility='Visible'; $script:c.ConfigNoticeText.Text='配置已在其他位置修改，当前草稿已保留；重新载入后可继续编辑。'
    }
    Feedback '已恢复此对象的草稿；可继续编辑，或从“更多操作”放弃草稿。'
}
function Sort-Plans($items) {
    # 已启用且未过期的任务按最近一次执行时间升序；停用、过期任务排在后面。
    return @($items | Sort-Object @{Expression={ if ($_.enabled -and -not $_.expired) { 0 } else { 1 } }},
        @{Expression={ if ($_.nextAt -gt 0) { [long]$_.nextAt } else { [long]::MaxValue } }}, @{Expression={ $_.name }})
}
function First-Item {
    # 进入页面时与列表首行保持同一对象：任务按执行顺序，其余按配置顺序。
    $collection=Current-Collection
    if (-not $collection) { return $null }
    if ($collection -eq 'plans') { return (Sort-Plans $script:state.plans | Select-Object -First 1) }
    return ($script:state.config.$collection | Select-Object -First 1)
}
function Restore-Page {
    $script:dirty=$false; $script:cfg=$script:state.config; $script:configToken=''
    $selection=$script:pageSelections[$script:page]
    if (-not $selection) {
        # 首次进入页面时直接选中最近的列表项；没有内容才显示新建表单。
        Load-Editor (First-Item)
        return
    }
    $key=Draft-Key $script:page $selection.id $selection.draftId
    if ($script:drafts.ContainsKey($key)) { Apply-Draft $key $script:drafts[$key]; return }
    $collection=Current-Collection
    $item=if ($collection -and $selection.id) { $script:cfg.$collection | Where-Object id -eq $selection.id | Select-Object -First 1 } else { $null }
    Load-Editor $item
}
function Read-Number([string]$id,[int]$minimum = 0,[int]$maximum = 2147483) {
    $number = 0
    if (-not [int]::TryParse($script:c[$id].Text.Trim(),[ref]$number) -or $number -lt $minimum -or $number -gt $maximum) {
        $labels=@{RelativeValue='等待时长';PlanRetries='最大重试次数';StepRetries='最大重试次数'
            PlanRetrySeconds='重试间隔';StepRetrySeconds='重试间隔';PlanTimeout='超时时间';StepTimeout='超时时间';StepDelay='步骤间隔'}
        $label=if ($labels.ContainsKey($id)) { $labels[$id] } else { $id }
        $message="$label 请填写 $minimum ～ $maximum 的整数。"
        Show-FieldError $script:c[$id] $message
        throw $message
    }
    if ($script:errorField -eq $script:c[$id]) { Clear-FieldError }
    return $number
}
function Set-Clock([string]$prefix,[string]$text) {
    $picker=$script:c[$prefix + 'TimePicker']
    $picker.Value=if ($text) { [DateTime]::Today.Add([TimeSpan]::Parse($text,[Globalization.CultureInfo]::InvariantCulture)) } else { [DateTime]::Now }
}
function Select-CurrentMoment([string]$prefix='Task',[bool]$withDate=$false) {
    # 首次启用时才取当前值；已经选过的时刻和从配置载入的值都保留。
    $now=[DateTime]::Now
    With-Loading {
        if (-not $script:c[$prefix + 'TimePicker'].Tag) { $script:c[$prefix + 'TimePicker'].Value=$now }
        if ($withDate -and -not $script:c.TaskDate.Tag) { $script:c.TaskDate.SelectedDate=$now.Date }
    }
}
function Read-Clock([string]$prefix='Task') {
    return $script:c[$prefix + 'TimePicker'].Value.ToString('HH:mm:ss')
}
function Update-TimeClip($hostControl,$scroll) {
    if (-not $hostControl.IsVisible -or $hostControl.Handle -eq [IntPtr]::Zero) { return }
    $viewport=$scroll.Template.FindName('PART_ScrollContentPresenter',$scroll)
    if (-not $viewport) { return }
    $source=[Windows.PresentationSource]::FromVisual($hostControl)
    if (-not $source -or -not $source.CompositionTarget) { return }
    $position=$hostControl.TranslatePoint((New-Object Windows.Point(0,0)),$viewport)
    $scale=$source.CompositionTarget.TransformToDevice
    $clip=@([int][Math]::Ceiling([Math]::Max(0,-$position.X) * $scale.M11),[int][Math]::Ceiling([Math]::Max(0,-$position.Y) * $scale.M22),
        [int][Math]::Floor([Math]::Min($hostControl.ActualWidth,$viewport.ActualWidth - $position.X) * $scale.M11),
        [int][Math]::Floor([Math]::Min($hostControl.ActualHeight,$viewport.ActualHeight - $position.Y) * $scale.M22))
    $key=$clip -join ','
    if ($hostControl.Tag -eq $key) { return }
    # WPF 的滚动裁切不作用于独立 HWND，需要把视口边界同步到原生宿主。
    [WinToolTimeClipping]::Set($hostControl.Handle,$clip[0],$clip[1],$clip[2],$clip[3])
    $hostControl.Tag=$key
}
function Invoke-TimeClips {
    Update-TimeClip $script:c.TaskTimeHost $script:c.PlanScroll
    Update-TimeClip $script:c.PlanStartTimeHost $script:c.PlanScroll
    Update-TimeClip $script:c.FlowStartTimeHost $script:c.FlowScroll
}
function Schedule-TimeClip {
    # LayoutUpdated 在滚动时连续触发；合并到一次渲染，避免每个布局事件都做三次 P/Invoke。
    if ($script:clipPending) { return }
    $script:clipPending=$true
    [void]$script:window.Dispatcher.BeginInvoke([Windows.Threading.DispatcherPriority]::Render,[Action]{
        $script:clipPending=$false
        Invoke-TimeClips
    })
}
function Once-Day {
    $item=$script:cfg.plans | Where-Object id -eq $script:editId | Select-Object -First 1
    # 已保存的当天任务继续绑定原日期，编辑名称或重开窗口不能使过期任务复活。
    if ($item.sameDayOnly) { return [DateTime]::Parse($item.at,[Globalization.CultureInfo]::InvariantCulture).Date }
    return [DateTime]::Today
}
function Update-Schedule {
    $index = $script:c.ScheduleType.SelectedIndex
    $script:c.ClockRow.Visibility = if ($index -eq 2) { 'Collapsed' } else { 'Visible' }
    $script:c.DateRow.Visibility = if ($index -eq 1) { 'Visible' } else { 'Collapsed' }
    $script:c.RelativeRow.Visibility = if ($index -eq 2) { 'Visible' } else { 'Collapsed' }
    $script:c.WeekRow.Visibility = if ($index -eq 3) { 'Visible' } else { 'Collapsed' }
    $script:c.OnceHint.Visibility = if ($index -eq 4) { 'Visible' } else { 'Collapsed' }
    if ($index -eq 4) {
        $day=Once-Day
        $script:c.OnceHint.Text=if ($day -lt [DateTime]::Today) { $day.ToString('yyyy-MM-dd') + ' 的一次性任务已过期，请新建任务重新安排。' }
            elseif ($day -eq [DateTime]::Today) { '仅在今天（' + $day.ToString('yyyy-MM-dd') + '）执行一次，跨日后自动过期。' }
            else { '仅在 ' + $day.ToString('yyyy-MM-dd') + ' 执行一次，跨日后自动过期。' }
    }
}
function Update-Targets([string]$selected = '') {
    $items = @(if ($script:c.TargetType.SelectedIndex -eq 1) { $script:cfg.flows } else { $script:cfg.commands })
    Set-Choices 'TargetPicker' $items $selected
    $script:c.PlanOptions.IsEnabled = $script:c.TargetType.SelectedIndex -ne 1
    $script:c.PlanStartTime.IsEnabled = $script:c.TargetType.SelectedIndex -ne 1
    $inline = $script:c.TargetType.SelectedIndex -eq 2
    $script:c.InlineCommandPanel.Visibility = $script:c.InlineHint.Visibility = if ($inline) { 'Visible' } else { 'Collapsed' }
    $script:c.TargetPicker.Visibility = if ($inline) { 'Collapsed' } else { 'Visible' }
    Update-PlanSummary
}
function Compact-Clock([string]$text) {
    # 秒为 00 时只在摘要里省略；原生选择器和保存内容仍保留完整秒精度。
    if ($text -match '^(\d{2}:\d{2}):00$') { return $Matches[1] }
    return $text
}
function Schedule-Label {
    $clock = Compact-Clock (Read-Clock)
    switch ($script:c.ScheduleType.SelectedIndex) {
        0 { "每天 $clock" }
        1 { if ($script:c.TaskDate.SelectedDate) { $script:c.TaskDate.SelectedDate.ToString('yyyy-MM-dd') + ' ' + $clock } else { '选择日期与时间' } }
        2 { (Format-Duration (Duration-Seconds $script:c.RelativeValue)) + '后' }
        3 { $days=@(0..6 | Where-Object { $script:c["Week$_"].IsChecked } | ForEach-Object { '日一二三四五六'[$_] }); '每周' + ($days -join '、') + " $clock" }
        4 { $day=Once-Day; if ($day -lt [DateTime]::Today) { $day.ToString('yyyy-MM-dd') + " $clock · 已过期" } elseif ($day -eq [DateTime]::Today) { "今天 $clock · 仅一次" } else { $day.ToString('yyyy-MM-dd') + " $clock · 仅一次" } }
    }
}
function Action-Label {
    if ($script:c.TargetType.SelectedIndex -eq 2) {
        if ($script:inlineName) { return $script:inlineName }
        return $(if ($script:c.InlineShell.SelectedIndex -eq 1) { 'PowerShell 命令' } else { '自定义命令' })
    }
    if ($script:c.TargetPicker.SelectedItem) { return [string]$script:c.TargetPicker.SelectedItem.Content }
    return '选择执行内容'
}
function Get-PlanMode {
    if ($script:c.PlanModeActual.IsChecked) { return 'actual' }
    if ($script:c.PlanModeDrill.IsChecked) { return 'drill' }
    return ''
}
function Set-PlanMode([string]$mode) {
    # 同一组单选在草稿恢复时可能相互取消，统一通过此入口赋值。
    $script:c.PlanModeActual.IsChecked = $mode -eq 'actual'
    $script:c.PlanModeDrill.IsChecked = $mode -eq 'drill'
}
function Plan-Commands {
    # 返回当前任务真正会执行到的命令，用于说明哪些步骤会被演练模拟。
    if ($script:c.TargetType.SelectedIndex -eq 1) {
        $flow=$script:cfg.flows | Where-Object id -eq ([string]$script:c.TargetPicker.SelectedValue) | Select-Object -First 1
        if (-not $flow) { return @() }
        return @($flow.steps | ForEach-Object { $id=$_.commandId; $script:cfg.commands | Where-Object id -eq $id | Select-Object -First 1 } | Where-Object { $_ })
    }
    if ($script:c.TargetType.SelectedIndex -eq 0) {
        $command=$script:cfg.commands | Where-Object id -eq ([string]$script:c.TargetPicker.SelectedValue) | Select-Object -First 1
        return @(if ($command) { $command })
    }
    return @([PSCustomObject]@{ name=$(if ($script:inlineName) { $script:inlineName } else { '当前命令' }); script=$script:c.InlineScript.Text; skipOnTest=[bool]$script:c.InlineSkipTest.IsChecked })
}
function Plan-Hint([string]$mode,$commands) {
    $commands=@($commands)
    if ($mode -eq 'actual') {
        $shutdown=@($commands | Where-Object { $_.script -match '(?i)shutdown(?:\.exe)?\s+/[sr]' })
        if ($shutdown.Count) { return '实际执行：到点会真正运行；关机或重启会开始 60 秒系统倒计时，可在顶部“取消系统关机”撤回。' }
        return '实际执行：到达设定时间后会真正运行所选命令或流程。'
    }
    if ($mode -eq 'drill') {
        $skipped=@($commands | Where-Object { $_.skipOnTest } | ForEach-Object name | Select-Object -Unique)
        if ($skipped.Count) { return '演练：到点不会执行 ' + ($skipped -join '、') + '，只会记录模拟成功；其余命令仍会真实运行。' }
        return '演练：当前内容没有标记“演练时跳过”的命令，到点仍会真实运行；需要模拟成功请在命令中勾选该标记。'
    }
    return '请先选择执行方式：实际执行会真正运行命令；演练只记录模拟成功，跳过已标记的命令。'
}
function Update-PlanSummary {
    if ($script:page -ne 0 -or $script:loading) { return }
    $action = Action-Label
    $mode = Get-PlanMode
    $commands = @(Plan-Commands)
    $script:c.PlanHeading.Text = if ($script:c.PlanName.Text.Trim()) { $script:c.PlanName.Text.Trim() } elseif ($script:editId) { $action } else { '新建任务' }
    $script:c.PlanSummary.Text = (Schedule-Label) + ' · ' + $action + ' · ' + $(switch ($mode) { 'actual' { '实际执行' } 'drill' { '演练' } default { '未选择执行方式' } })
    if (-not $script:c.PlanEnabled.IsChecked) { $script:c.PlanSummary.Text += ' · 已停用' }
    $script:c.PlanModeHint.Text = Plan-Hint $mode $commands
    $script:c.PlanModeHint.Foreground=$script:window.Resources[$(if ($mode -eq 'actual' -or -not $mode) { 'Warning' } else { 'Muted' })]
    Update-ActionChoice
    $id = [string]$script:c.TargetPicker.SelectedValue
    $script:c.TargetDescription.Text = if ($script:c.TargetType.SelectedIndex -eq 1) {
        $flow=$script:cfg.flows | Where-Object id -eq $id | Select-Object -First 1
        if ($flow) { $names=Flow-Names $flow (Command-Map); '依次执行 ' + $flow.steps.Count + ' 条命令 · ' + ($names -join ' → ') } else { '先在“执行流程”中创建流程，再来安排时间；当前草稿会保留。' }
    } elseif ($script:c.TargetType.SelectedIndex -eq 0) {
        $command=$commands | Select-Object -First 1
        if ($command) { Command-Summary $command } else { '命令库为空，可选择“自定义命令”直接创建。' }
    } else {
        $references=@($script:cfg.flows | Where-Object { @($_.steps.commandId) -contains $script:planCommandId } | ForEach-Object name)
        $references+=@($script:cfg.plans | Where-Object { $_.id -ne $script:editId -and $_.targetType -eq 'command' -and $_.targetId -eq $script:planCommandId } | ForEach-Object name)
        if ($references.Count) { '此命令也用于：' + ($references -join '、') + '。修改将影响后续运行。' } else { '' }
    }
    $script:c.TargetDescription.Visibility=if ($script:c.TargetDescription.Text) { 'Visible' } else { 'Collapsed' }
}
function Get-PresetEntry([string]$script) {
    # cmd 预设按脚本匹配；已改过参数或换成 PowerShell 时视为自定义命令。
    if ($script -and $script:presetScripts -contains $script) { return ($script:presets.Keys | Where-Object { $script:presets[$_].script -eq $script } | Select-Object -First 1) }
    return ''
}
function Update-ActionChoice {
    # 从现有字段推导选中入口，载入旧任务、恢复草稿和手改脚本时均使用同一份状态。
    $selected=if ($script:c.TargetType.SelectedIndex -eq 0) { 'QuickLibrary' }
        elseif ($script:c.TargetType.SelectedIndex -eq 1) { 'QuickFlow' }
        elseif ($script:c.InlineShell.SelectedIndex -eq 0) { $preset=Get-PresetEntry $script:c.InlineScript.Text; if ($preset) { $preset } else { 'QuickCustom' } }
        else { 'QuickCustom' }
    if ($selected -eq $script:actionChoice) { return }
    $script:actionChoice=$selected
    foreach ($id in @('QuickShutdown','QuickRestart','QuickCustom','QuickLibrary','QuickFlow')) {
        $button=$script:c[$id]
        if ($id -eq $selected) {
            $button.BorderBrush=$script:window.Resources['Action']; $button.Background=$script:window.Resources['Selected']
        } else {
            $button.ClearValue([Windows.Controls.Control]::BorderBrushProperty)
            $button.ClearValue([Windows.Controls.Control]::BackgroundProperty)
        }
    }
}
function Refresh-Plans {
    $query=$script:c.PlanSearch.Text.Trim()
    $ordered=Sort-Plans ($script:state.plans | Where-Object { -not $query -or (($_.name + ' ' + $_.displayTarget + ' ' + $_.displayType + ' ' + $_.displayNext + ' ' + $_.at + ' ' + $_.time).IndexOf($query,[StringComparison]::OrdinalIgnoreCase) -ge 0) })
    # 在副本上补充显示字段：状态行末尾标记当前对象是否有未保存草稿。
    $items=@($ordered | ForEach-Object {
        $item=Copy-Row $_
        # 未运行过的任务不显示占位横线，把宽度留给下次执行时间和模式。
        $line=(@($item.displayNext,$item.displayMode,$item.displayResult) | Where-Object { $_ }) -join ' · '
        Set-Property $item 'displayLine' ($line + $(if (Has-ObjectDraft 0 $item.id) { ' · 草稿' } else { '' }))
        $item
    })
    $token=$items | ConvertTo-Json -Depth 80 -Compress
    if ($token -ne $script:plansToken) {
        $wasLoading=$script:loading; $script:loading=$true
        $script:c.PlansGrid.ItemsSource=$items
        $script:c.PlansGrid.SelectedItem=$items | Where-Object id -eq $script:editId | Select-Object -First 1
        $script:loading=$wasLoading; $script:plansToken=$token
    }
    $script:c.PlansEmpty.Visibility=if ($items.Count) { 'Collapsed' } else { 'Visible' }
    $script:c.PlansEmpty.Text=if ($query) { '没有匹配的任务，换个词试试。' } else { "还没有任务。`n在右侧选择内容和时间，`n保存即可安排执行。" }
    $script:c.PlanCount.Text="$($items.Count) / $($script:state.plans.Count) 个任务"
}
function Set-Choices([string]$id,$items,[string]$selected = '') {
    # 原生 ComboBoxItem 同时提供可见名称和自动化名称，避免 PSCustomObject 被显示为对象文本。
    $picker = $script:c[$id]
    $picker.Items.Clear()
    foreach ($item in $items) {
        $choice = New-Object Windows.Controls.ComboBoxItem
        $choice.Content = [string]$item.name; $choice.Tag = [string]$item.id
        [Windows.Automation.AutomationProperties]::SetName($choice,[string]$item.name)
        [void]$picker.Items.Add($choice)
    }
    if ($selected) { $picker.SelectedValue = $selected } elseif ($picker.Items.Count) { $picker.SelectedIndex = 0 }
}
function First-Line([string]$text) {
    # 只取脚本首行：换行后的内容不进入摘要，宽度交给控件截断或换行。
    $break=$text.IndexOfAny([char[]]@("`r","`n"))
    if ($break -lt 0) { return $text.Trim() }
    return $text.Substring(0,$break).Trim()
}
function Command-Map {
    # 一次建立 id→命令 索引，流程摘要、列表副行和步骤表格共用。
    $map=@{}; foreach ($command in $script:cfg.commands) { $map[[string]$command.id]=$command }
    return $map
}
function Flow-Names($flow,$commands) {
    # 按步骤顺序返回命令名；引用已不存在的步骤不参与摘要。
    return @($flow.steps | ForEach-Object { $commands[[string]$_.commandId] } | Where-Object { $_ } | ForEach-Object { $_.name })
}
function Command-Summary($command) {
    # 任务摘要与命令列表共用「执行环境 · 脚本首行」，空字段不留下分隔符。
    return (@(([string]$command.shell).ToUpper(),(First-Line ([string]$command.script))) | Where-Object { $_ }) -join ' · '
}
function Refresh-Lists {
    $script:loading = $true
    Refresh-Plans
    $script:c.CommandsGrid.ItemsSource = @($script:cfg.commands | ForEach-Object {
        $item=Copy-Row $_
        # 列表直接给出执行环境与脚本首行，选择前无需逐条点开。
        $summary=Command-Summary $item
        Set-Property $item 'displayName' ([string]$item.name)
        Set-Property $item 'displaySubline' ($summary + $(if (Has-ObjectDraft 1 $item.id) { ' · 草稿' } else { '' })); $item })
    $commands=Command-Map
    $script:c.FlowsGrid.ItemsSource = @($script:cfg.flows | ForEach-Object {
        $item=Copy-Row $_
        $names=Flow-Names $_ $commands
        $summary="$( @($_.steps).Count ) 步" + $(if ($names.Count) { ' · ' + ($names -join ' → ') } else { '' })
        Set-Property $item 'displayName' (([string]$item.name) + $(if (Has-ObjectDraft 2 $item.id) { ' · 草稿' } else { '' }))
        Set-Property $item 'displaySubline' $summary; $item })
    $script:c.CommandsEmpty.Visibility=if ($script:cfg.commands.Count) { 'Collapsed' } else { 'Visible' }
    $script:c.FlowsEmpty.Visibility=if ($script:cfg.flows.Count) { 'Collapsed' } else { 'Visible' }
    Set-Choices 'StepCommand' @($script:cfg.commands)
    $script:c.CommandsGrid.SelectedItem=$script:c.CommandsGrid.Items | Where-Object id -eq $script:editId | Select-Object -First 1
    $script:c.FlowsGrid.SelectedItem=$script:c.FlowsGrid.Items | Where-Object id -eq $script:editId | Select-Object -First 1
    $script:loading = $false
}
function Load-Editor($item = $null,[switch]$DiscardDraft) {
    $targetId = if ($item) { [string]$item.id } else { '' }
    $targetDraftId = if ($item) { $targetId } else { [Guid]::NewGuid().ToString('N') }
    $key = Draft-Key $script:page $targetId $targetDraftId
    if ($DiscardDraft) {
        # 保存或显式放弃后清掉该对象的草稿；新建对象按「page/new/ID」存放。
        $script:drafts.Remove($key)
        if ($targetId) { $script:drafts.Remove((Draft-Key $script:page '' $targetId)) }
    } elseif ($script:drafts.ContainsKey($key)) {
        # 切回同一对象时直接恢复草稿，不重建表单。
        Apply-Draft $key $script:drafts[$key]
        return
    }
    $script:loading = $true; $script:dirty = $false; $script:stepDirty = $false
    $token = State-Token
    if ($token -ne $script:configToken) {
        # 放弃冲突草稿后按 ID 重新取最新对象，防止旧配置搭配新版本号覆盖外部修改。
        $script:cfg = $script:state.config; $script:configToken = $token
        $collection = Current-Collection
        $item = if ($collection -and $targetId) { $script:cfg.$collection | Where-Object id -eq $targetId | Select-Object -First 1 } else { $null }
    }
    # 列表重绑会带上「草稿」标记；必须在设置选中项之前完成。
    Refresh-Lists; $script:loading = $true
    $script:revision = $script:configuration.revision
    $script:editId = if ($item) { $targetId } else { '' }
    $script:draftId = if ($item) { $targetId } else { $targetDraftId }
    switch ($script:page) {
        0 {
            $script:c.PlanName.Text = if ($item) { $item.name } else { '' }
            $script:c.TargetType.SelectedIndex = if ($item -and $item.targetType -eq 'flow') { 1 } elseif (-not $item -or $item.inlineCommand) { 2 } else { 0 }
            Update-Targets $(if ($item) { $item.targetId } else { '' })
            $script:planCommandId = if ($item -and $item.inlineCommand) { [string]$item.targetId } else { 'command-' + $script:draftId }
            $command = if ($item -and $item.inlineCommand) { $script:cfg.commands | Where-Object id -eq $item.targetId | Select-Object -First 1 } else { $null }
            $script:inlineName = if ($command) { $command.name } else { '' }
            $script:c.InlineScript.Text = if ($command) { $command.script } else { '' }
            $script:c.InlineShell.SelectedIndex = if ($command -and $command.shell -eq 'powershell') { 1 } else { 0 }
            $script:c.InlineSkipTest.IsChecked = $command -and [bool]$command.skipOnTest
            $script:c.InlineCwd.Text = if ($command) { [string]$command.cwd } else { '' }
            $script:c.InlineCodes.Text = if ($command -and $command.successExitCodes) { $command.successExitCodes -join ', ' } else { '0' }
            $script:c.InlineDetails.IsExpanded = -not $command -or -not (Get-PresetEntry $command.script)
            $script:c.ScheduleType.SelectedIndex = if (-not $item) { 2 } elseif ($item.sameDayOnly) { 4 } elseif ($item.type -eq 'once') { 1 } elseif ($item.type -eq 'weekly') { 3 } else { 0 }
            $date = [DateTime]::Now
            if ($item -and $item.type -eq 'once') { $date = [DateTime]::Parse($item.at,[Globalization.CultureInfo]::InvariantCulture) }
            elseif ($item -and $item.time) { $clock = $item.time -split ':'; $date = [DateTime]::Today.AddHours([int]$clock[0]).AddMinutes([int]$clock[1]); if ($clock.Count -gt 2) { $date = $date.AddSeconds([int]$clock[2]) } }
            Set-Clock 'Task' $date.ToString('HH:mm:ss')
            $script:c.TaskDate.SelectedDate = $date.Date
            $script:c.TaskTimePicker.Tag=[bool]$item; $script:c.TaskDate.Tag=[bool]($item -and $item.type -eq 'once')
            $script:c.RelativeValue.Text = '10'; $script:c.RelativeUnit.SelectedIndex=0; Update-DurationDisplay $script:c.RelativeValue
            $script:c.PlanEnabled.IsChecked = if ($item) { $item.enabled } else { $true }
            $script:c.PlanEnabled.Content = if ($item) { '启用此任务' } else { '保存后启用' }
            # 新任务不预选执行方式；旧配置省略 testMode 时沿用原语义（演练）。
            Set-PlanMode $(if (-not $item) { '' } elseif ($item.testMode -eq $false) { 'actual' } else { 'drill' })
            $script:c.MissedPolicy.SelectedIndex = if ($item -and $item.missed -eq 'once') { 1 } else { 0 }
            $script:c.PlanStartEnabled.IsChecked=[bool]$item.startTime; Set-Clock 'PlanStart' ([string]$item.startTime)
            $script:c.PlanStartTimePicker.Tag=[bool]$item.startTime
            foreach ($day in 0..6) { $script:c["Week$day"].IsChecked = $item -and $item.weekdays -contains $day }
            $step = if ($item) { $item.step } else { $null }
            $script:c.PlanRetries.Text = if ($null -ne $step.maxRetries) { [string]$step.maxRetries } else { '0' }
            $script:c.PlanRetrySeconds.Text = if ($null -ne $step.retryIntervalSec) { [string]$step.retryIntervalSec } else { '30' }
            $script:c.PlanTimeout.Text = if ($null -ne $step.timeoutSec) { [string]$step.timeoutSec } else { '180' }
            $script:c.PlanFailure.SelectedIndex = if ($step.onFailure -eq 'continue') { 1 } else { 0 }
            Update-Schedule
            $script:c.PlanAdvanced.IsExpanded=$false
            $script:c.PlanScroll.ScrollToTop()
            $script:c.PlansGrid.SelectedItem=$script:c.PlansGrid.Items | Where-Object id -eq $script:editId | Select-Object -First 1
        }
        1 {
            $script:c.CommandsGrid.SelectedItem=$script:c.CommandsGrid.Items | Where-Object id -eq $script:editId | Select-Object -First 1
            $script:c.CommandName.Text = if ($item) { $item.name } else { '' }
            $script:c.CommandScript.Text = if ($item) { $item.script } else { '' }
            $script:c.CommandShell.SelectedIndex = if ($item -and $item.shell -eq 'powershell') { 1 } else { 0 }
            $script:c.CommandCwd.Text = if ($item) { [string]$item.cwd } else { '' }
            $script:c.CommandCodes.Text = if ($item -and $item.successExitCodes) { $item.successExitCodes -join ', ' } else { '0' }
            $script:c.CommandSkipTest.IsChecked = $item -and [bool]$item.skipOnTest
            $references = @($script:cfg.flows | Where-Object { @($_.steps.commandId) -contains $script:editId } | ForEach-Object name)
            $references += @($script:cfg.plans | Where-Object { $_.targetType -eq 'command' -and $_.targetId -eq $script:editId } | ForEach-Object name)
            $script:c.CommandReferences.Text = if ($item -and $references.Count) { '修改将影响后续运行：' + ($references -join '、') } else { '可在多个流程和计划中引用。' }
            $script:c.CommandScroll.ScrollToTop()
        }
        2 {
            $script:c.FlowsGrid.SelectedItem=$script:c.FlowsGrid.Items | Where-Object id -eq $script:editId | Select-Object -First 1
            $script:c.FlowName.Text = if ($item) { $item.name } else { '' }
            $script:c.FlowStartEnabled.IsChecked=[bool]$item.startTime; Set-Clock 'FlowStart' ([string]$item.startTime)
            $script:c.FlowStartTimePicker.Tag=[bool]$item.startTime
            # PowerShell 会展开单元素结果，外层数组确保添加第二步时仍使用数组运算。
            $script:steps = @(if ($item) { $item.steps | ForEach-Object { Copy-Value $_ } })
            $script:stepIndex = if ($script:steps.Count) { 0 } else { -1 }; Refresh-Steps; $script:c.StepsGrid.SelectedIndex=$script:stepIndex; Load-Step
            $script:c.FlowScroll.ScrollToTop()
        }
        4 { $script:c.JsonEditor.Text = $script:configuration.text }
    }
    $script:pageSelections[$script:page] = @{ id=$script:editId; draftId=$script:draftId }
    $script:loading = $false
    Update-PlanSummary; Update-Buttons
}
function Refresh-Steps {
    $views = @(); $index = 0; $commands=Command-Map
    foreach ($step in $script:steps) {
        $command = $commands[[string]$step.commandId]
        $views += [PSCustomObject]@{ order=++$index; name=$command.name; delaySec=$(if ($null -ne $step.delaySec) { $step.delaySec } else { 0 }); maxRetries=$(if ($null -ne $step.maxRetries) { $step.maxRetries } else { 0 }); timeoutSec=$(if ($null -ne $step.timeoutSec) { $step.timeoutSec } else { 180 }); displayFailure=$(if ($step.onFailure -eq 'continue') { '跳过继续' } else { '终止' }) }
    }
    $wasLoading = $script:loading; $script:loading = $true
    $script:c.StepsGrid.ItemsSource = $views
    $script:loading = $wasLoading
}
function Update-StepOptions {
    # 折叠后仍在标题里给出本次步骤的执行参数，避免必须展开才知道默认值。
    $retries=0; [void][int]::TryParse($script:c.StepRetries.Text,[ref]$retries)
    $timeout=180; [void][int]::TryParse($script:c.StepTimeout.Text,[ref]$timeout)
    $retryText=if ($retries -gt 0) { "重试 $retries 次" } else { '不重试' }
    $timeoutText=if ($timeout -eq 0) { '不限时' } else { '超时 ' + (Format-Duration $timeout) }
    $failure=if ($script:c.StepFailure.SelectedIndex -eq 1) { '失败后跳过继续' } else { '失败后终止' }
    $script:c.StepAdvanced.Header='执行选项 · ' + $retryText + ' · ' + $timeoutText + ' · ' + $failure
}
function Current-Step {
    if ($script:stepIndex -ge 0 -and $script:stepIndex -lt $script:steps.Count) { return $script:steps[$script:stepIndex] }
    return $null
}
function Sync-StepEditor {
    # 标题、可见性与执行选项摘要都取决于当前步骤；载入步骤和恢复草稿共用。
    $step = Current-Step
    # 没有步骤时不展示六个空字段，先让流程表格和添加按钮成为焦点。
    $script:c.StepEditor.Visibility = if ($step) { 'Visible' } else { 'Collapsed' }
    Update-StepOptions
    $script:c.StepHeading.Text = if ($step) { "步骤 $($script:stepIndex + 1) · 修改随流程一起保存" } else { '点击“添加命令”开始编排流程' }
}
function Load-Step {
    $wasLoading = $script:loading; $script:loading = $true
    $step = Current-Step
    if ($step) { $script:c.StepCommand.SelectedValue = $step.commandId } elseif ($script:cfg.commands.Count) { $script:c.StepCommand.SelectedIndex = 0 }
    $script:c.StepDelay.Text = if ($null -ne $step.delaySec) { [string]$step.delaySec } else { '0' }
    $script:c.StepRetries.Text = if ($null -ne $step.maxRetries) { [string]$step.maxRetries } else { '0' }
    $script:c.StepRetrySeconds.Text = if ($null -ne $step.retryIntervalSec) { [string]$step.retryIntervalSec } else { '30' }
    $script:c.StepTimeout.Text = if ($null -ne $step.timeoutSec) { [string]$step.timeoutSec } else { '180' }
    $script:c.StepFailure.SelectedIndex = if ($step.onFailure -eq 'continue') { 1 } else { 0 }
    Sync-StepEditor
    $script:stepDirty = $false; $script:loading = $wasLoading
}
function Apply-Step {
    if (-not $script:c.StepCommand.SelectedValue) { Show-FieldError $script:c.StepCommand '请先在命令库保存命令，再选择流程步骤。'; throw '请先在命令库保存命令，再选择流程步骤。' }
    $step = [PSCustomObject]@{ commandId=[string]$script:c.StepCommand.SelectedValue; delaySec=(Read-Number 'StepDelay'); maxRetries=(Read-Number 'StepRetries' 0 100)
        retryIntervalSec=(Read-Number 'StepRetrySeconds' 1); timeoutSec=(Read-Number 'StepTimeout'); onFailure=$(if ($script:c.StepFailure.SelectedIndex -eq 1) { 'continue' } else { 'stop' }) }
    if ($script:stepIndex -ge 0 -and $script:stepIndex -lt $script:steps.Count) {
        $original = $script:steps[$script:stepIndex]
        foreach ($property in $step.PSObject.Properties) { Set-Property $original $property.Name $property.Value }
    } else { $script:steps = @($script:steps) + @($step); $script:stepIndex = $script:steps.Count - 1 }
    $script:stepDirty = $false; Refresh-Steps; Dirty
}
function Current-Collection {
    switch ($script:page) { 0 { 'plans' }; 1 { 'commands' }; 2 { 'flows' }; default { '' } }
}
function Build-Edit([string]$runMode = '') {
    $kind=@('plan','command','flow')[$script:page]
    $edit=@{kind=$kind;id=$script:draftId}
    switch ($script:page) {
        0 {
            $index=$script:c.ScheduleType.SelectedIndex
            # 运行按钮本身就是执行方式，无需先选任务模式；保存仍要求显式选择。
            $mode=if ($runMode) { $runMode } else { Get-PlanMode }
            if (-not $mode) { Show-FieldError $script:c.PlanModeActual '请选择执行方式：实际执行，或演练（跳过标记命令）。'; throw '请选择执行方式：实际执行，或演练（跳过标记命令）。' }
            $schedule=@{kind=@('daily','once','relative','weekly','today')[$index];time=(Read-Clock)}
            if ($index -eq 2) { $schedule.seconds=[long](Read-Number 'RelativeValue' 1) * @(60,3600,1)[$script:c.RelativeUnit.SelectedIndex] }
            if ($index -eq 1) { if (-not $script:c.TaskDate.SelectedDate) { Show-FieldError $script:c.TaskDate '请选择执行日期。'; throw '请选择执行日期。' }; $schedule.date=$script:c.TaskDate.SelectedDate.ToString('yyyy-MM-dd') }
            if ($index -eq 3) { $schedule.weekdays=@(0..6 | Where-Object { $script:c["Week$_"].IsChecked }) }
            $edit.schedule=$schedule
            $values=@{name=$script:c.PlanName.Text.Trim();targetType=$(if ($script:c.TargetType.SelectedIndex -eq 1) { 'flow' } else { 'command' });targetId=[string]$script:c.TargetPicker.SelectedValue
                enabled=[bool]$script:c.PlanEnabled.IsChecked;testMode=$mode -eq 'drill';inlineCommand=$null;startTime=$null
                missed=$(if ($script:c.MissedPolicy.SelectedIndex -eq 1) { 'once' } else { 'skip' })}
            if ($script:c.TargetType.SelectedIndex -eq 2) {
                if (-not $script:c.InlineScript.Text.Trim()) { Show-FieldError $script:c.InlineScript '请输入要执行的命令，或点击关机、重启预设。'; throw '请输入要执行的命令，或点击关机、重启预设。' }
                if ($script:c.InlineCodes.Text -notmatch '^\s*\d+(\s*,\s*\d+)*\s*$') { Show-FieldError $script:c.InlineCodes '成功退出码请填写非负整数，用英文逗号分隔。'; throw '成功退出码请填写非负整数，用英文逗号分隔。' }
                $edit.inlineCommand=@{id=$script:planCommandId;values=@{name=$script:inlineName;script=$script:c.InlineScript.Text;shell=$(if ($script:c.InlineShell.SelectedIndex -eq 1) { 'powershell' } else { 'cmd' })
                    cwd=$(if ($script:c.InlineCwd.Text.Trim()) { $script:c.InlineCwd.Text.Trim() } else { $null });skipOnTest=[bool]$script:c.InlineSkipTest.IsChecked;successExitCodes=@($script:c.InlineCodes.Text -split ',' | ForEach-Object { [int]$_.Trim() } | Select-Object -Unique)}}
            }
            if ($values.targetType -eq 'command') {
                $values.step=@{maxRetries=(Read-Number 'PlanRetries' 0 100);retryIntervalSec=(Read-Number 'PlanRetrySeconds' 1);timeoutSec=(Read-Number 'PlanTimeout');onFailure=$(if ($script:c.PlanFailure.SelectedIndex -eq 1) { 'continue' } else { 'stop' })}
                if ($script:c.PlanStartEnabled.IsChecked) { $values.startTime=Read-Clock 'PlanStart' }
            }
        }
        1 {
            if ($script:c.CommandCodes.Text -notmatch '^\s*\d+(\s*,\s*\d+)*\s*$') { Show-FieldError $script:c.CommandCodes '成功退出码请填写非负整数，用英文逗号分隔。'; throw '成功退出码请填写非负整数，用英文逗号分隔。' }
            $values=@{name=$script:c.CommandName.Text.Trim();script=$script:c.CommandScript.Text;shell=$(if ($script:c.CommandShell.SelectedIndex -eq 1) { 'powershell' } else { 'cmd' })
                cwd=$(if ($script:c.CommandCwd.Text.Trim()) { $script:c.CommandCwd.Text.Trim() } else { $null });skipOnTest=[bool]$script:c.CommandSkipTest.IsChecked;successExitCodes=@($script:c.CommandCodes.Text -split ',' | ForEach-Object { [int]$_.Trim() } | Select-Object -Unique)}
        }
        2 {
            if ($script:stepDirty) { Apply-Step }
            $values=@{name=$script:c.FlowName.Text.Trim();steps=@($script:steps);startTime=$(if ($script:c.FlowStartEnabled.IsChecked) { Read-Clock 'FlowStart' } else { $null })}
        }
        default { throw '当前页面没有可保存对象。' }
    }
    $edit.values=$values
    return $edit
}
function Get-SelectedPlan {
    $row=$script:c.PlansGrid.SelectedItem
    if (-not $row) { return $null }
    return $script:state.plans | Where-Object id -eq $row.id | Select-Object -First 1
}
function Toggle-PlanEnabled($plan) {
    if (-not $plan -or $script:planTogglePending -or $script:pending -or $script:ownSave) { return }
    # 正在编辑的就是这个任务：直接切换表单里的“保存后启用”，随任务一起保存。
    if ($script:page -eq 0 -and $script:editId -eq $plan.id -and $script:dirty) {
        $script:c.PlanEnabled.IsChecked = -not [bool]$script:c.PlanEnabled.IsChecked
        Dirty; Feedback '已修改“保存后启用”；保存任务后生效。'
        return
    }
    if ($script:dirty) { Store-Draft }
    $script:planTogglePending=$true
    $script:rebaseBaseToken=$script:configToken
    Send-Action 'setPlanEnabled' $null $plan.id '' $script:revision @{enabled=(-not $plan.enabled)}
    Feedback $(if ($plan.enabled) { '正在停用任务…' } else { '正在启用任务…' })
}
function New-Current {
    # 与页签对应的“新建”按钮共用同一路径，快捷键不会绕过确认或草稿清理。
    if ($script:page -gt 2) { return }
    $id=@('NewPlanButton','NewCommandButton','NewFlowButton')[$script:page]
    if ($id -and $script:c[$id]) { $script:c[$id].RaiseEvent((New-Object Windows.RoutedEventArgs([Windows.Controls.Button]::ClickEvent))) }
}
function Save-Current {
    try {
        Clear-FieldError
        $script:saveBaseToken=$script:configToken
        if ($script:page -eq 4) { Send-Action 'saveJson' $null '' $script:c.JsonEditor.Text }
        else { Send-Action 'saveEntity' (Build-Edit) }
        Set-SaveState 'saving'; Feedback '正在保存，请稍候…'; Update-Buttons
    } catch { Feedback $_.Exception.Message $true }
}
function Update-Buttons {
    $page = $script:page
    # 成功响应后仍要等状态同步，期间禁止新输入或换页，避免重新载入时丢失新草稿。
    $saving = $script:pending -or $script:ownSave
    $script:c.WorkspaceTabs.IsEnabled = -not $saving
    $script:c.ReloadButton.IsEnabled = $script:c.CheckButton.IsEnabled = $script:c.FormatJsonButton.IsEnabled = -not $saving
    $script:c.PauseButton.IsEnabled = -not $saving -and -not $script:pausePending
    $script:c.SaveButton.Content = if ($saving) { '正在保存…' } elseif ($page -eq 0) { if ($script:editId) { '保存任务(_S)' } else { '创建任务(_S)' } } else { @('','保存命令(_S)','保存流程(_S)','保存(_S)','保存并应用(_S)')[$page] }
    $script:c.SaveButton.Visibility = if ($page -eq 3) { 'Collapsed' } else { 'Visible' }
    $script:c.DeleteButton.Visibility = if ($page -le 2) { 'Visible' } else { 'Collapsed' }
    $script:c.CheckButton.Visibility = if ($page -eq 3) { 'Collapsed' } else { 'Visible' }
    $script:c.TestButton.Visibility = $script:c.RunButton.Visibility = if ($page -le 2) { 'Visible' } else { 'Collapsed' }
    $script:c.ResultsButton.Visibility = if ($page -eq 0) { 'Visible' } else { 'Collapsed' }
    $script:c.MoreButton.IsEnabled = -not $saving
    $script:c.SaveState.Text = if ($saving) { '正在保存…' } elseif ($script:dirty) { '有未保存的修改' } elseif ($page -eq 3) { '运行记录自动更新' } elseif ($script:editId -or $page -eq 4) { '已保存' } else { '尚未创建' }
    $script:c.SaveState.Foreground=$script:window.Resources[$(if ($script:dirty -or $saving) { 'Action' } else { 'Muted' })]
    $script:c.SaveButton.IsEnabled = -not $saving -and -not $script:pausePending
    $script:c.DeleteButton.IsEnabled = [bool]$script:editId -and -not $saving -and -not $script:pausePending
    $storageBlocked=[bool]$script:state.storageError
    # 任务页可直接运行当前草稿；命令库和流程页运行已保存内容，修改后先保存再运行。
    $canRun = (-not $saving) -and (-not $script:pausePending) -and (-not $storageBlocked) -and
        ($page -eq 0 -or ([bool]$script:editId -and -not $script:dirty))
    $script:c.TestButton.IsEnabled = $script:c.RunButton.IsEnabled = $canRun
    $reason=if ($storageBlocked) { '运行存储不可用：' + $script:state.storageError } elseif ($saving) { '保存完成后可运行' } elseif ($script:pausePending) { '正在更新计划状态，请稍候' } elseif ($page -ne 0 -and -not $script:editId) { '先创建并保存，再直接运行' } elseif ($page -ne 0 -and $script:dirty) { '先保存修改，再直接运行' } else { '' }
    $script:c.TestButton.ToolTip=if ($reason) { $reason } elseif ($page -eq 0) { '用当前草稿做一次演练（Ctrl+Shift+Enter）：标记“演练时跳过”的命令只记录模拟成功，其余命令仍会真实运行' } else { '演练运行当前命令或流程（Ctrl+Shift+Enter）：跳过标记的命令只记录模拟成功' }
    $script:c.RunButton.ToolTip=if ($reason) { $reason } elseif ($page -eq 0) { '用当前草稿立即实际运行（Ctrl+Enter），确认摘要后才开始' } else { '立即实际运行当前命令或流程（Ctrl+Enter），确认摘要后才开始' }
    [Windows.Controls.ToolTipService]::SetShowOnDisabled($script:c.TestButton,$true)
    [Windows.Controls.ToolTipService]::SetShowOnDisabled($script:c.RunButton,$true)
    $hasResult=@($script:state.runs | Where-Object { $_.planId -eq $script:editId }).Count -gt 0
    $script:c.ResultsButton.IsEnabled=[bool]$script:editId -and $hasResult -and -not $saving
    $script:c.ResultsButton.ToolTip=if ($hasResult) { '打开本任务最近一次运行；当前草稿会保留' } else { '本任务还没有运行记录' }
    [Windows.Controls.ToolTipService]::SetShowOnDisabled($script:c.ResultsButton,$true)
    $paused=[bool]$script:state.config.paused
    $script:c.SchedulerStatus.Text=if ($script:pausePending) { '正在更新…' } elseif ($paused) { '计划已暂停' } else { '计划运行中' }
    $script:c.SchedulerStatus.Foreground=$script:window.Resources[$(if ($paused) { 'Warning' } else { 'Success' })]
    $script:c.SchedulerBadge.Background=$script:window.Resources[$(if ($paused) { 'WarningSurface' } else { 'CanvasAlt' })]
    $script:c.SchedulerBadge.ToolTip=if ($paused) { '所有定时触发已暂停，测试和立即执行仍可使用' } else { '已启用的任务会按设定时间触发' }
    $script:c.PauseButton.Content=if ($script:pausePending) { '正在更新…' } elseif ($paused) { '恢复计划' } else { '暂停计划' }
    foreach ($index in @(0,1,2,4)) {
        $name=@('PlansTab','CommandsTab','FlowsTab','HistoryTab','JsonTab')[$index]
        $hasDraft=($index -eq $page -and $script:dirty) -or (Page-HasDraft $index)
        $script:c[$name].Header=@('任务','命令库','执行流程','运行历史','JSON 配置')[$index] + $(if ($hasDraft) { ' · 草稿' } else { '' })
    }
    $script:c.DiscardDraftButton.IsEnabled = $script:drafts.ContainsKey((Current-DraftKey)) -and -not $saving
}
function Update-History {
    $byId=@{}
    foreach ($summary in $script:state.runs) { $byId[$summary.id]=$summary }
    foreach ($id in @($script:runDetails.Keys)) {
        $summary=$byId[$id]
        if (-not $summary -or $summary.version -gt $script:runDetails[$id].version) { $script:runDetails.Remove($id); $script:runDetailKey='' }
    }
    foreach ($id in @($script:detailRequests.Keys)) { if (-not $byId.ContainsKey($id)) { $script:detailRequests.Remove($id) } }
    $selected = if ($script:c.RunsGrid.SelectedItem) { $script:c.RunsGrid.SelectedItem.id } else { '' }
    $script:c.RunsGrid.ItemsSource = @($script:state.runs)
    if ($selected) { $script:c.RunsGrid.SelectedItem = $byId[$selected] }
    if (-not $script:c.RunsGrid.SelectedItem -and $script:state.runs.Count) { $script:c.RunsGrid.SelectedIndex = 0 }
    Show-Run
}
function Show-Run {
    $run = $script:c.RunsGrid.SelectedItem
    $script:c.StopRunButton.IsEnabled = $run -and $run.active
    if (-not $run) {
        if ($script:runDetailKey) { $script:c.RunDetails.Text = '尚无运行记录。'; $script:runDetailKey='' }
        return
    }
    $detail=$script:runDetails[$run.id]
    if (-not $detail -or $detail.version -lt $run.version) {
        # 详情请求丢失时允许重发，不能永远停在「正在读取」。
        $sentAt=$script:detailRequests[$run.id]
        if (-not $sentAt -or ([DateTime]::UtcNow - $sentAt).TotalSeconds -gt 30) {
            $script:detailRequests[$run.id]=[DateTime]::UtcNow; Send-Action 'getRun' $null $run.id
        }
        $loadingKey=$run.id + ':loading:' + $run.version
        if ($script:runDetailKey -ne $loadingKey) { $script:c.RunDetails.Text='正在读取运行详情…'; $script:runDetailKey=$loadingKey }
        return
    }
    $displayKey=$run.id + ':' + $detail.version
    # 状态每秒刷新；同一版本的详情文本只构建一次，避免把大量输出反复写回界面。
    if ($script:runDetailKey -eq $displayKey -and $script:c.RunDetails.Text) { return }
    $run=$detail
    $statusLabels = @{ waiting='等待中'; queued='排队中'; running='执行中'; retrying='等待重试'; succeeded='成功'; failed='失败'; simulated='演练跳过，模拟成功'; canceled='已取消'; interrupted='已中断'; skipped='前置步骤失败，未执行' }
    $lines = @("名称：$($run.name)","模式：$($run.displayMode)","状态：$($run.displayStatus)","计划时间：$([DateTimeOffset]::FromUnixTimeMilliseconds($run.plannedAt).LocalDateTime)","说明：$($run.message)")
    $index = 0
    foreach ($step in $run.steps) {
        $stepNumber = ++$index
        $lines += ''; $lines += "步骤 ${stepNumber}：$($step.command.name) · $($statusLabels[$step.status])"; $lines += "命令：$($step.command.script)"
        if ($step.startedAt) { $lines += "开始：$([DateTimeOffset]::FromUnixTimeMilliseconds($step.startedAt).LocalDateTime)" }
        if ($step.endedAt) { $lines += "结束：$([DateTimeOffset]::FromUnixTimeMilliseconds($step.endedAt).LocalDateTime)" }
        $lines += "重试次数：$([Math]::Max(0,$step.attempts.Count - 1))"
        $lines += "执行环境：$($step.command.shell)　工作目录：$($step.command.cwd)"
        $timeout = if ($null -ne $step.settings.timeoutSec) { $step.settings.timeoutSec } else { 180 }
        $lines += "间隔：$([int]$step.settings.delaySec) 秒　最大重试：$([int]$step.settings.maxRetries) 次　超时：$timeout 秒"
        $lines += '最终失败后：' + $(if ($step.settings.onFailure -eq 'continue') { '跳过继续' } else { '终止流程' })
        foreach ($attempt in $step.attempts) {
            $code=if ($null -ne $attempt.exitCode) { [string]$attempt.exitCode } else { '—' }
            $lines += "尝试开始：$([DateTimeOffset]::FromUnixTimeMilliseconds($attempt.startedAt).LocalDateTime)　退出码：$code　超时：$([bool]$attempt.timedOut)"
            if ($attempt.endedAt) { $lines += "尝试结束：$([DateTimeOffset]::FromUnixTimeMilliseconds($attempt.endedAt).LocalDateTime)" }
            if ($attempt.outputPruned) { $lines += '输出已按容量策略清理。' } else { $lines += [string]$attempt.outputTail }; if ($attempt.error) { $lines += $attempt.error }
        }
    }
    $script:c.RunDetails.Text = $lines -join "`r`n"
    $script:runDetailKey=$displayKey
}
function Show-PlanResult([string]$planId) {
    # 按计划 ID 定位最近一次运行；重命名或同名任务都不会选错记录。
    $run=$script:state.runs | Where-Object planId -eq $planId | Select-Object -First 1
    if (-not $run) { return $false }
    $script:c.WorkspaceTabs.SelectedIndex=3
    $script:c.RunsGrid.SelectedItem=$run; $script:c.RunsGrid.ScrollIntoView($run); Show-Run
    return $true
}
function Update-State($state) {
    $script:state = $state.tasks; $script:configuration = $state.configuration
    # 只在确实有活动运行时占用标题行；空闲时不重复计划总数（列表底部已有）。
    $active=[int]$script:state.activeCount; $running=[int]$script:state.runningCommands
    $script:c.StatusLabel.Text = if ($active -or $running) { "$active 个运行 · $running 条命令执行中" } else { '当前没有运行中的任务' }
    $script:c.ConfigNotice.Visibility = if ($script:configuration.error) { 'Visible' } else { 'Collapsed' }
    if ($script:configuration.error) { $script:c.ConfigNoticeText.Text = $script:configuration.error }
    if ($script:state.storageError) { $script:c.ConfigNotice.Visibility='Visible'; $script:c.ConfigNoticeText.Text='运行存储不可用：' + $script:state.storageError }
    $token = if ($script:stateToken -and [object]::ReferenceEquals($script:stateTokenSource,$script:state.config)) {
        $script:stateToken
    } else {
        $script:state.config | ConvertTo-Json -Depth 80 -Compress
    }
    $script:stateToken = $token; $script:stateTokenSource = $script:state.config
    if ($script:pauseChanged) {
        # 只改顶层 paused，浅拷贝足够；避免每次暂停/恢复都序列化整份配置。
        $withoutPause=$script:state.config.PSObject.Copy()
        if ($script:cfg.PSObject.Properties['paused']) { Set-Property $withoutPause 'paused' $script:cfg.paused } else { $withoutPause.PSObject.Properties.Remove('paused') }
        # 自己暂停/恢复只修改全局开关时直接推进基底，避免为保存正在输入的任务而丢弃草稿。
        if ($script:page -ne 4 -and ($withoutPause | ConvertTo-Json -Depth 80 -Compress) -eq $script:pauseBaseToken -and $script:configToken -eq $script:pauseBaseToken) {
            $script:cfg=$script:state.config; $script:configToken=$token; $script:revision=$script:configuration.revision
            foreach ($draftKey in @($script:drafts.Keys)) {
                $draft=$script:drafts[$draftKey]
                $draftPage=Draft-Page $draftKey
                if ($draftPage -ne 4 -and $draft.token -eq $script:pauseBaseToken) { $draft.cfg=$script:cfg; $draft.token=$token; $draft.revision=$script:revision }
            }
        }
        $script:pauseChanged=$false; $script:pausePending=$false
    }
    if ($script:ownSave) {
        Rebase-Drafts $script:drafts $script:saveBaseToken $script:state.config $token $script:configuration.revision
    }
    if ($script:rebaseBaseToken -and $token -ne $script:configToken) {
        # 列表内启停只改一个布尔值：其他对象的草稿可安全推进，当前表单无需重载。
        Rebase-Drafts $script:drafts $script:rebaseBaseToken $script:state.config $token $script:configuration.revision
        $current=$script:drafts[(Current-DraftKey)]
        if ($script:page -ne 4 -and (-not $current -or $current.token -eq $token)) {
            $script:cfg=$script:state.config; $script:configToken=$token; $script:revision=$script:configuration.revision
            Refresh-Plans
        } else {
            $script:c.ConfigNotice.Visibility='Visible'; $script:c.ConfigNoticeText.Text='配置已在其他位置修改，当前草稿已保留；重新载入后可继续编辑。'
        }
        $script:rebaseBaseToken=''
    }

    # JSON 包含根字段和其他模块，必须按完整配置版本同步文本，不能只比较 tasks。
    $jsonChanged=$script:page -eq 4 -and $script:configuration.revision -ne $script:revision
    if ($token -ne $script:configToken -or $jsonChanged -or $script:ownSave) {
        if ($script:dirty -and -not $script:ownSave) {
            $script:c.ConfigNotice.Visibility = 'Visible'; $script:c.ConfigNoticeText.Text = '配置已在外部修改，草稿已保留；重新载入后可继续编辑。'
        } else {
            $id = $script:editId; $script:cfg = $script:state.config; $script:configToken = $token
            $collection = Current-Collection
            # 首次载入时选中列表首项，避免带着“未选择执行方式”的空白表单进入页面。
            if (-not $id -and $collection -and -not $script:ownSave -and -not $script:pageSelections[$script:page]) {
                $first = First-Item
                if ($first) { $id = [string]$first.id }
            }
            $item = if ($collection -and $id) { $script:cfg.$collection | Where-Object id -eq $id | Select-Object -First 1 } else { $null }
            Load-Editor $item -DiscardDraft:([bool]$script:ownSave); Set-SaveState 'saved'
        }
    }
    if ($script:page -ne 4 -and -not $script:dirty -and $token -eq $script:configToken) { $script:revision=$script:configuration.revision }
    # 只有列表内容变化时才重绑，后台刷新不打断选择和滚动；编辑草稿始终保持独立。
    Refresh-Plans; Update-Schedule; Update-PlanSummary; Update-Buttons
    # 运行历史页不显示时无需每秒重建表格和详情文本。
    if ($script:page -eq 3) { Update-History }
}

function Duration-Seconds($control) {
    # 配置统一按秒存储；相对任务的旧草稿仍可能带分钟或小时单位，读取时先换算。
    $number=0L
    if (-not [long]::TryParse($control.Text,[ref]$number)) { return 0L }
    if ($control.Name -eq 'RelativeValue') { $number*=@(60,3600,1)[[Math]::Max(0,$script:c.RelativeUnit.SelectedIndex)] }
    return $number
}
function Format-Duration([long]$seconds) {
    if ($seconds -eq 0) { return '0 秒' }
    $parts=@()
    foreach ($unit in @(@(86400,'天'),@(3600,'小时'),@(60,'分钟'),@(1,'秒'))) {
        $count=[long][Math]::Floor($seconds / $unit[0]); $seconds%=$unit[0]
        if ($count) { $parts+="$count $($unit[1])" }
    }
    return $parts -join ' '
}
function Update-DurationDisplay($control) {
    [void]$control.ApplyTemplate()
    $display=$control.Template.FindName('DurationDisplay',$control)
    if ($display) { $display.Text=Format-Duration (Duration-Seconds $control) }
}
function Open-Duration($control) {
    $seconds=Duration-Seconds $control
    # 天数和一天内的完整时刻分开选择，避免把 1 天 2 小时误当成 02:03:04。
    $control.Template.FindName('DurationDay',$control).SelectedIndex=[int][Math]::Floor($seconds / 86400)
    $control.Template.FindName('DurationTime',$control).Value=[DateTime]::Today.AddSeconds($seconds % 86400)
    $control.Template.FindName('DurationError',$control).Visibility='Collapsed'
    [void]$control.Template.FindName('DurationDay',$control).Focus()
}
function Apply-Duration($control) {
    $seconds=[long]($control.Template.FindName('DurationDay',$control).SelectedIndex * 86400 + $control.Template.FindName('DurationTime',$control).Value.TimeOfDay.TotalSeconds)
    $minimum=if ($control.Name -in @('RelativeValue','PlanRetrySeconds','StepRetrySeconds')) { 1 } else { 0 }
    if ($seconds -lt $minimum -or $seconds -gt 2147483) {
        $errorText=$control.Template.FindName('DurationError',$control)
        $errorText.Text=if ($seconds -lt $minimum) { '请选择至少 1 秒。' } else { '时长不能超过 24 天 20 小时 31 分钟 23 秒。' }
        $errorText.Visibility='Visible'; return
    }
    # 统一保存秒数；相对任务的单位仅用于兼容旧草稿，界面显示完整时长。
    if ($control.Name -eq 'RelativeValue') { $script:c.RelativeUnit.SelectedIndex=2 }
    $control.Text=[string]$seconds
    $control.Template.FindName('DurationPopup',$control).IsOpen=$false
    [void]$control.Focus()
}
