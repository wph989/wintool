function Send-Action([string]$action,$config = $null,[string]$id = '',[string]$text = '',[int]$revision=$script:revision,[hashtable]$extra = $null) {
    $requestId=[Guid]::NewGuid().ToString('N')
    $message = @{ type='action'; requestId=$requestId; action=$action; revision=$revision }
    if ($null -ne $config) { $message.edit = $config }
    if ($id) { if ($action -in @('cancelRun','getRun')) { $message.runId=$id } else { $message.planId=$id } }
    if ($action -in @('saveJson','validateJson','formatJson')) { $message.configText = $text }
    if ($extra) { foreach ($key in $extra.Keys) { $message[$key]=$extra[$key] } }
    # 每个响应只使用发出请求时的上下文，随后换选对象不会改变确认目标。
    $script:requests[$requestId]=@{ action=$action; id=$id; revision=$revision; baseToken=$script:configToken; editId=$(if ($action -eq 'saveEntity') { $config.id } else { '' })
        text=$text
        isCurrent=$(if ($action -eq 'deleteEntity' -and $null -ne $config) { [string]$config.kind -eq @('plan','command','flow')[$script:page] -and [string]$config.id -eq $script:editId } else { $false })
        edit=$(if ($action -in @('saveEntity','previewDraft','runDraft','deleteEntity')) { $config } else { $null }); extra=$extra }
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
                    if ($message.action -eq 'setPlanEnabled') { $script:planTogglePending=$false }
                    if ($message.action -eq 'deleteEntity') {
                        # 删除成功后对象已不存在，连同其草稿一起清理。
                        $deletedPage=@{plan=0;command=1;flow=2}[$request.edit.kind]
                        if ($null -ne $deletedPage) {
                            $script:drafts.Remove((Draft-Key $deletedPage $request.edit.id ''))
                            $script:drafts.Remove((Draft-Key $deletedPage '' $request.edit.id))
                        }
                        # 只有删除正在编辑的对象才需要等待重载；删除列表中的其他任务不能影响当前草稿。
                        if ($request.isCurrent) {
                            if ($message.success) { Set-SaveState 'syncing'; $script:saveBaseToken=$request.baseToken; $script:editId='' }
                            else { Set-SaveState 'editing' }
                        }
                        Update-Buttons
                    } elseif ($message.action -in @('saveEntity','saveJson')) {
                        if ($message.success) { Set-SaveState 'syncing'; $script:saveBaseToken=$request.baseToken; if ($message.action -ne 'saveJson') { $script:editId=$request.editId } }
                        else { Set-SaveState 'editing' }
                        Update-Buttons
                    }
                    if ($message.action -eq 'formatJson' -and $message.success) {
                        # 只在 JSON 文本未被继续修改时替换；格式化结果仍是草稿，保存后才生效。
                        if ($script:page -eq 4 -and $script:c.JsonEditor.Text -eq [string]$request.text) {
                            $script:c.JsonEditor.Text=[string]$message.data
                        }
                    }
                    if ($message.action -in @('previewRun','previewDraft','previewDirect') -and $message.success) {
                        if ($message.action -eq 'previewRun') {
                            if ($message.data.planId -ne $request.id -or $message.data.revision -ne $request.revision) { Feedback '预览响应与请求不匹配，请重新预览。' $true; return }
                        } elseif (-not $request.extra -or $message.data.token -ne $request.extra.token -or $message.data.revision -ne $request.revision) {
                            Feedback '预览响应与请求不匹配，请重新预览。' $true; return
                        }
                        if (Confirm-RunPreview $message) {
                            if ($message.action -eq 'previewRun') {
                                # 用确认时的目标与版本启动，外部编辑后由后端拒绝，避免执行未确认的新命令。
                                Send-Action 'runNow' $null $message.data.planId '' $message.data.revision
                            } elseif ($message.action -eq 'previewDraft') {
                                # 确认后原样重发草稿；保存与运行使用同一份编辑内容。
                                Send-Action 'runDraft' $request.edit '' '' $request.revision $request.extra
                            } else {
                                Send-Action 'runDirect' $null '' '' $request.revision $request.extra
                            }
                        }
                    } else { Feedback $message.message (-not $message.success) }
                    if ($message.action -eq 'saveEntity' -and $message.success -and $script:page -eq 0) {
                        # 保存后的模式比“设置已保存”更重要，直接说明到点会发生什么。
                        Feedback $(if ((Get-PlanMode) -eq 'drill') { '已保存为演练：到点只记录模拟成功，不会执行标记“演练时跳过”的命令。' } else { '已保存为实际执行。' })
                    }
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
