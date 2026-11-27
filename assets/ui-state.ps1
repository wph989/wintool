# 纯状态模块：保存原始输入和版本，不依赖 WPF，供生产和测试直接调用。
$script:cfg = $null; $script:state = $null; $script:configuration = $null
$script:loading = $true; $script:dirty = $false; $script:pending = $false; $script:ownSave = $false
$script:revision = 0; $script:configToken = ''; $script:editId = ''; $script:page = 0
$script:steps = @(); $script:stepIndex = -1; $script:stepDirty = $false; $script:quitting = $false
$script:drafts = @{}; $script:pageSelections = @{}; $script:draftId = ''; $script:inlineName = ''; $script:planCommandId = ''; $script:plansToken = ''; $script:stateToken = ''; $script:stateTokenSource = $null; $script:errorField = $null; $script:planTogglePending = $false; $script:rebaseBaseToken = ''
$script:pausePending=$false; $script:pauseChanged=$false; $script:pauseBaseToken=''
$script:requests=@{}
$script:runDetails=@{}; $script:detailRequests=@{}; $script:runDetailKey=''; $script:clipPending=$false
# 关机/重启预设只在此处定义，入口高亮、细节折叠、预设按钮和自动命名共用同一份脚本。
$script:presets=@{ QuickShutdown=@{name='关机';script='shutdown /s /t 60'}; QuickRestart=@{name='重启';script='shutdown /r /t 60'} }
$script:presetScripts=[string[]]@($script:presets.Values | ForEach-Object { $_.script })
$script:presetNames=[string[]]@($script:presets.Values | ForEach-Object { $_.name })
$script:actionChoice=''

function Copy-Value($value) { $value | ConvertTo-Json -Depth 80 | ConvertFrom-Json }
function Copy-Row($value) { $value | Select-Object * }
function Set-Property($value,[string]$name,$data) { $value | Add-Member -MemberType NoteProperty -Name $name -Value $data -Force }
function Copy-DraftValue($value) {
    # 日期控件保存的是本地墙上时间；JSON 往返会在 PowerShell 5.1 中将它转成 UTC。
    if ($value -is [Collections.IDictionary]) {
        $copy=@{}
        foreach ($key in $value.Keys) { $copy[$key]=Copy-DraftValue $value[$key] }
        return $copy
    }
    return $value
}
function New-Draft($values) {
    # 原始输入独立于控件；配置基底按引用共享，外部状态已保证其不可变。
    $copy=@{}
    foreach ($key in $values.Keys) { if ($key -ne 'cfg' -and $key -ne 'fields') { $copy[$key]=Copy-Value $values[$key] } }
    $copy.cfg=$values.cfg
    $copy.fields=@{}
    foreach ($key in $values.fields.Keys) { $copy.fields[$key]=Copy-DraftValue $values.fields[$key] }
    $copy.saveState='editing'
    return $copy
}
function Set-SaveState([ValidateSet('editing','saving','syncing','saved')][string]$value) {
    # 保存成功后仍锁定编辑，直到对应状态同步完成，避免新输入被重载覆盖。
    $script:saveState=$value
    $script:pending=$value -eq 'saving'; $script:ownSave=$value -eq 'syncing'
    $script:dirty=$value -eq 'editing'
}
function Draft-Page([string]$key) { [int](([string]$key -split '/')[0]) }
function Draft-Key([int]$page,[string]$id,[string]$draftId) {
    # 草稿按「页面 + 对象」保存：切换列表选择不再要求放弃正在编辑的内容。
    if ($id) { return [string]$page + '/' + $id }
    return [string]$page + '/new/' + $draftId
}
function Rebase-Drafts($drafts,[string]$baseToken,$config,[string]$token,[int]$revision) {
    foreach ($key in @($drafts.Keys)) {
        $draft=$drafts[$key]
        # 草稿键为「页面/对象 ID」；JSON 页（4）不参与图形配置的版本推进。
        $page=Draft-Page $key
        if ($page -eq 4 -or $draft.token -ne $baseToken) { continue }
        $collection=@('plans','commands','flows')[$page]
        $before=@($draft.cfg.$collection | Where-Object id -eq $draft.id) | ConvertTo-Json -Depth 80 -Compress
        $after=@($config.$collection | Where-Object id -eq $draft.id) | ConvertTo-Json -Depth 80 -Compress
        if ($before -ne $after) { continue }
        if ($page -eq 0 -and $draft.fields.TargetType -eq 2) {
            $before=@($draft.cfg.commands | Where-Object id -eq $draft.planCommandId) | ConvertTo-Json -Depth 80 -Compress
            $after=@($config.commands | Where-Object id -eq $draft.planCommandId) | ConvertTo-Json -Depth 80 -Compress
            if ($before -ne $after) { continue }
        }
        # 同一版本的配置对象不可变，草稿只保存引用，避免为每个草稿深拷贝整份配置。
        $draft.cfg=$config; $draft.token=$token; $draft.revision=$revision
    }
}
function Accept-RunDetail($cache,[string]$requestedId,$detail) {
    if (-not $detail -or $detail.id -ne $requestedId -or $detail.version -lt 1) { return $false }
    $previous=$cache[$requestedId]
    if ($previous -and $previous.version -gt $detail.version) { return $false }
    $cache[$requestedId]=$detail
    return $true
}
