$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms, WindowsFormsIntegration
$projectRoot = Split-Path -Parent $PSScriptRoot
$env:WINTOOL_LAYOUT = Join-Path $projectRoot 'assets/workspace.xaml'
# 直接加载生产视图和编辑器，确保尺寸变化、原生时间控件裁切与正式窗口使用同一套实现。
foreach ($module in @('view', 'editors')) { . (Join-Path $projectRoot "assets/ui-$module.ps1") }

function Update-Layout {
    $script:window.Dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::ApplicationIdle)
    $script:window.UpdateLayout()
}
function Get-Bounds($control) {
    $point = $control.TranslatePoint((New-Object Windows.Point(0,0)), $script:window.Content)
    New-Object Windows.Rect($point.X, $point.Y, $control.ActualWidth, $control.ActualHeight)
}
function Assert-Visible([string]$id, [string]$scenario, [int]$minimumWidth = 1, [int]$minimumHeight = 1) {
    $bounds = Get-Bounds $script:c[$id]
    $root = Get-Bounds $script:window.Content
    if ($bounds.Width -lt $minimumWidth -or $bounds.Height -lt $minimumHeight -or
        $bounds.Left -lt $root.Left - 1 -or $bounds.Top -lt $root.Top - 1 -or
        $bounds.Right -gt $root.Right + 1 -or $bounds.Bottom -gt $root.Bottom + 1) {
        throw "控件不可见或被裁切：$id（$scenario），bounds=$bounds，root=$root"
    }
}
function Assert-FixedActions([string]$scenario) {
    foreach ($id in @('Feedback', 'MoreButton', 'ResultsButton', 'TestButton', 'RunButton', 'SaveButton')) {
        Assert-Visible $id $scenario 1 20
    }
    $feedback = Get-Bounds $script:c.Feedback
    $save = Get-Bounds $script:c.SaveButton
    $more = Get-Bounds $script:c.MoreButton
    # 底栏独立于页面滚动区，反馈和主操作不能被内容挤出窗口或互相覆盖。
    if ($save.Top -lt $feedback.Bottom - 1 -or $more.Top -lt $feedback.Bottom - 1) {
        throw "固定操作栏与反馈区重叠：$scenario"
    }
}

# 只在测试窗口取消产品的最小高度限制，模拟小屏工作区；窗口移到桌面外，避免干扰其它程序。
$script:window.MinWidth = 0
$script:window.MinHeight = 0
$script:window.WindowStartupLocation = 'Manual'
$script:window.Left = -10000
$script:window.ShowInTaskbar = $false
$script:window.ShowActivated = $false
$script:c.PlansGrid.ItemsSource = @(1..250 | ForEach-Object { [PSCustomObject]@{ name = "计划任务 $_" } })

try {
    $script:window.Show()
    if ($script:c.WorkspaceTabs.Items.Count -ne 5 -or
        (@('任务','命令库','执行流程','运行历史','JSON 配置') | Where-Object { $_ -notin @($script:c.WorkspaceTabs.Items | ForEach-Object Header) })) {
        throw '五个工作页签未完整装载'
    }

    foreach ($height in @(820, 720, 600, 500)) {
        $script:window.Width = if ($height -eq 820) { 1200 } else { 1000 }
        $script:window.Height = $height
        foreach ($notice in @($false, $true)) {
            $script:c.ConfigNotice.Visibility = if ($notice) { 'Visible' } else { 'Collapsed' }
            $script:c.ConfigNoticeText.Text = '配置文件已在外部修改，草稿已保留；重新载入后可继续编辑。'
            foreach ($advanced in @($false, $true)) {
                $script:c.PlanAdvanced.IsExpanded = $advanced
                $script:c.WorkspaceTabs.SelectedIndex = 0
                Update-Layout
                $scenario = "$height px，提示条=$notice，高级选项=$advanced"
                Assert-FixedActions $scenario
                Assert-Visible 'PlanScroll' $scenario 320 80
                Assert-Visible 'PlanSearch' $scenario 120 20
                Assert-Visible 'PlanCount' $scenario 1 10
                if ($height -le 600 -and $script:c.PlanScroll.ScrollableHeight -le 0) {
                    throw "较矮窗口缺少编辑区滚动：$scenario"
                }
                # 左侧任务表只能占用分配到的空间，且大列表仍保持行虚拟化。
                $planScroll = Get-Bounds $script:c.PlanScroll
                $plansGrid = Get-Bounds $script:c.PlansGrid
                if ($plansGrid.Height -gt ($script:window.ActualHeight - 150) -or
                    $null -ne $script:c.PlansGrid.ItemContainerGenerator.ContainerFromIndex(249)) {
                    throw "任务表失去有限视口或虚拟化：$scenario"
                }
                if ($planScroll.Width -lt 320 -or $plansGrid.Width -lt 120) { throw "两栏编辑布局被压扁：$scenario" }
            }
        }
    }

    # 五个页签共用固定底栏；切换页面不能把保存入口挤出可视区。
    $script:window.Width = 1000
    $script:window.Height = 600
    $script:c.ConfigNotice.Visibility = 'Collapsed'
    $script:c.PlanAdvanced.IsExpanded = $false
    foreach ($index in 0..4) {
        $script:c.WorkspaceTabs.SelectedIndex = $index
        Update-Layout
        Assert-FixedActions "页签 $index"
        $main = @('PlanScroll','CommandScroll','FlowScroll','RunsGrid','JsonEditor')[$index]
        $support = @('PlanSearch','CommandName','FlowName','RunDetails',$null)[$index]
        Assert-Visible $main "页签 $index" 300 80
        if ($support) { Assert-Visible $support "页签 $index" 120 20 }
    }

    # 原生时间控件不在 WPF 裁剪区内，滚动时必须由生产函数更新独立窗口区域。
    $script:c.WorkspaceTabs.SelectedIndex = 0
    $script:c.PlanAdvanced.IsExpanded = $true
    Update-Layout
    $script:c.PlanScroll.ScrollToTop()
    Update-Layout
    $viewport = $script:c.PlanScroll.Template.FindName('PART_ScrollContentPresenter', $script:c.PlanScroll)
    $hostPosition = $script:c.TaskTimeHost.TranslatePoint((New-Object Windows.Point(0,0)), $viewport)
    # 先把原生宿主滚到视口内，取得一个可见区域；再滚到末尾确认区域随滚动更新为空。
    $script:c.PlanScroll.ScrollToVerticalOffset([Math]::Max(0, $script:c.PlanScroll.VerticalOffset + $hostPosition.Y - 10))
    Update-Layout
    Update-TimeClip $script:c.TaskTimeHost $script:c.PlanScroll
    $visibleClip = [string]$script:c.TaskTimeHost.Tag
    $visibleParts = @($visibleClip -split ',' | ForEach-Object { [int]$_ })
    if ($visibleClip -notmatch '^-?\d+,-?\d+,-?\d+,-?\d+$' -or
        $visibleParts[2] -le $visibleParts[0] -or $visibleParts[3] -le $visibleParts[1]) {
        throw "原生时间控件没有可见裁切区域：$visibleClip"
    }
    $script:c.PlanScroll.ScrollToEnd()
    Update-Layout
    Update-TimeClip $script:c.TaskTimeHost $script:c.PlanScroll
    $bottomClip = [string]$script:c.TaskTimeHost.Tag
    if ($visibleClip -eq $bottomClip) {
        throw "滚动时原生时间控件裁切未更新：visible=$visibleClip，bottom=$bottomClip"
    }

    [Windows.Documents.TextElement]::SetFontSize($script:c.StatusLabel, 22)
    Update-Layout
    Assert-FixedActions '较大状态字体'
    $script:c.StatusLabel.ClearValue([Windows.Documents.TextElement]::FontSizeProperty)
    $script:c.PlanAdvanced.IsExpanded = $false
    $script:window.Width = 1200
    $script:window.Height = 820
    Update-Layout
    Assert-FixedActions '恢复正常窗口'
    '通过：500/600/720/820px 两栏布局、五页签、提示条、高级选项、任务表虚拟化、原生时间裁切和固定操作栏。'
} finally {
    $script:window.Close()
}
