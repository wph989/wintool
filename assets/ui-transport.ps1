function Send-Action([string]$action,$config = $null,[string]$id = '',[string]$text = '',[int]$revision=$script:revision) {
    $requestId=[Guid]::NewGuid().ToString('N')
    $message = @{ type='action'; requestId=$requestId; action=$action; revision=$revision }
    if ($null -ne $config) { $message.edit = $config }
    if ($id) { if ($action -in @('cancelRun','getRun')) { $message.runId=$id } else { $message.planId=$id } }
    if ($action -in @('saveJson','validateJson','formatJson')) { $message.configText = $text }
    # 每个响应只使用发出请求时的上下文，随后换选对象不会改变确认目标。
    $script:requests[$requestId]=@{ action=$action; id=$id; revision=$revision; baseToken=$script:configToken; editId=$(if ($action -eq 'saveEntity') { $config.id } else { '' }) }
    Write-Message $message
}
function Write-Message($message) { [Console]::WriteLine(($message | ConvertTo-Json -Depth 80 -Compress)) }
function Receive-Result($message) {
                    $request=$script:requests[$message.requestId]
                    if (-not $request -or $request.action -ne $message.action) { return }
                    $script:requests.Remove($message.requestId)
                    if ($message.action -eq 'togglePause') { $script:pausePending=[bool]$message.success; $script:pauseChanged=[bool]$message.success; Update-Buttons }
                    if ($message.action -eq 'getRun') {
                        $script:detailRequests.Remove($request.id)
                        if ($message.success) {
                            $accepted=Accept-RunDetail $script:runDetails $request.id $message.data
                            if ($accepted -and $script:c.RunsGrid.SelectedItem.id -eq $request.id) { Show-Run }
                        } else { Feedback $message.message $true }
                        return
                    }
                    if ($message.action -in @('saveEntity','deleteEntity','saveJson')) {
                        if ($message.success) { Set-SaveState 'syncing'; $script:saveBaseToken=$request.baseToken; if ($message.action -ne 'saveJson') { $script:editId=$request.editId } }
                        else { Set-SaveState 'editing' }
                        Update-Buttons
                    }
                    if ($message.action -eq 'previewRun' -and $message.success) {
                        if ($message.data.planId -ne $request.id -or $message.data.revision -ne $request.revision) { Feedback '预览响应与请求不匹配，请重新预览。' $true; return }
                        if (Confirm-RunPreview $message) {
                            # 用确认时的目标与版本启动，外部编辑后由后端拒绝，避免执行未确认的新命令。
                            Send-Action 'runNow' $null $message.data.planId '' $message.data.revision
                        }
                    } else { Feedback $message.message (-not $message.success) }
}
function Receive-Message($message) {
    switch ($message.type) {
        'state' {
            # 配置仅随版本发布；运行摘要更新时复用上一次配置快照。
            if (-not $message.state.configuration) { Set-Property $message.state 'configuration' $script:configuration }
            if (-not $message.state.tasks.config) { Set-Property $message.state.tasks 'config' $script:state.config }
            Update-State $message.state
            if ($script:c.Feedback.Text -eq '正在加载配置…') { Feedback '工具箱已就绪。' }
        }
        'show' { $script:window.Show(); $script:window.WindowState='Normal'; $interop=New-Object Windows.Interop.WindowInteropHelper($script:window); [WinToolTaskbar]::ShowButton($interop.Handle); [void]$script:window.Activate() }
        'result' { Receive-Result $message }
    }
}
