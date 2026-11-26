$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
. (Join-Path $projectRoot 'assets/ui-state.ps1')
. (Join-Path $projectRoot 'assets/ui-transport.ps1')
function Assert($value,[string]$message) { if (-not $value) { throw $message } }
function Feedback($text,$error) {}
function Update-Buttons {}
function Show-Run { $script:shown++ }
function Confirm-RunPreview($message) { return $true }
$script:sent=New-Object Collections.ArrayList
function Write-Message($message) { [void]$script:sent.Add($message) }
$raw=@{Text='尚未输入完';TaskTimePicker=@{value=[DateTime]::Today.AddHours(9);chosen=$true}}
$cfg='{"commands":[],"plans":[],"flows":[]}' | ConvertFrom-Json
$draft=New-Draft @{fields=$raw;cfg=$cfg;token='old';revision=1;id='';draftId='new';steps=@();stepIndex=-1;stepDirty=$false}
$raw.Text='later'; $raw.TaskTimePicker.value=[DateTime]::Today
Assert ($draft.fields.Text -eq '尚未输入完' -and $draft.fields.TaskTimePicker.value.Hour -eq 9) '模型没有独立保存原始字段或本地日期'
$drafts=@{1=$draft;4=(New-Draft @{fields=@{JsonEditor='原始 JSON '};cfg=$cfg;token='old';revision=1})}
Rebase-Drafts $drafts 'old' $cfg 'new' 2
Assert ($draft.revision -eq 2 -and $drafts[4].revision -eq 1) '图形草稿或 JSON 草稿版本推进错误'
Set-SaveState 'saving'; Assert ($script:pending -and -not $script:ownSave) '保存状态未锁定'
Set-SaveState 'syncing'; Assert ($script:ownSave -and -not $script:dirty) '成功后未等待同步'
Set-SaveState 'editing'; Assert ($script:dirty -and -not $script:pending) '保存失败未恢复草稿'
Set-SaveState 'saved'; Assert (-not $script:pending -and -not $script:ownSave -and -not $script:dirty) '同步后未完成保存'
Send-Action 'previewRun' $null 'A' '' 10
$a=$script:sent[$script:sent.Count-1]
Send-Action 'previewRun' $null 'B' '' 11
$b=$script:sent[$script:sent.Count-1]
foreach ($request in @($b,$a)) {
    Receive-Result ([PSCustomObject]@{requestId=$request.requestId;action='previewRun';success=$true;message='预览';data=@{planId=$request.planId;revision=$request.revision}})
    $run=$script:sent[$script:sent.Count-1]
    Assert ($run.action -eq 'runNow' -and $run.planId -eq $request.planId -and $run.revision -eq $request.revision) '重叠预览使用了另一请求的目标或版本'
}
$script:c=@{RunsGrid=[PSCustomObject]@{SelectedItem=[PSCustomObject]@{id='B'}}}; $script:shown=0
$edit=@{kind='plan';id='draft';values=@{};schedule=@{kind='daily';time='12:00:00'}}
Send-Action 'previewDraft' $edit '' '' 12 @{mode='drill';token='draft'}
$draftPreview=$script:sent[$script:sent.Count-1]
Receive-Result ([PSCustomObject]@{requestId=$draftPreview.requestId;action='previewDraft';success=$true;message='预览';data=@{token='draft';revision=12}})
$run=$script:sent[$script:sent.Count-1]
Assert ($run.action -eq 'runDraft' -and $run.mode -eq 'drill' -and $run.edit.id -eq 'draft' -and $run.revision -eq 12) '草稿确认后没有原样重发同一份编辑'
Send-Action 'previewDirect' $null '' '' 13 @{targetType='flow';targetId='f';mode='actual';token='flow:f'}
$directPreview=$script:sent[$script:sent.Count-1]
Receive-Result ([PSCustomObject]@{requestId=$directPreview.requestId;action='previewDirect';success=$true;message='预览';data=@{token='flow:f';revision=13}})
$run=$script:sent[$script:sent.Count-1]
Assert ($run.action -eq 'runDirect' -and $run.targetType -eq 'flow' -and $run.targetId -eq 'f' -and $run.mode -eq 'actual') '命令或流程确认后没有按目标立即运行'
Send-Action 'getRun' $null 'A'; $a=$script:sent[$script:sent.Count-1]
Send-Action 'getRun' $null 'B'; $b=$script:sent[$script:sent.Count-1]
Receive-Result ([PSCustomObject]@{requestId=$b.requestId;action='getRun';success=$true;data=@{id='B';version=3}})
Receive-Result ([PSCustomObject]@{requestId=$a.requestId;action='getRun';success=$true;data=@{id='A';version=2}})
Assert ($script:shown -eq 1 -and $script:runDetails.B.version -eq 3) '迟到详情覆盖当前选择'
Assert (-not (Accept-RunDetail $script:runDetails 'B' @{id='B';version=2})) '旧版本详情覆盖新版本'
'通过：无 WPF 的草稿快照、版本推进、重叠预览乱序响应、详情选择及版本保护。'
