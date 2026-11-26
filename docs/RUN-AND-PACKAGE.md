# 运行 UI 与打包 exe

本文命令在 Windows PowerShell 中执行，项目使用 pnpm。

## 先区分运行入口

| 目的 | 入口 | 显示内容 |
| --- | --- | --- |
| 从源码运行真实功能 | `pnpm run dev` | 当前 WPF 桌面界面，可管理任务和运行定时关机功能 |
| 查看旧版设计原型 | 浏览器打开 `docs/ui-preview/index.html` | 历史 HTML 原型，使用演示数据 |
| 运行打包后的程序 | 双击 `dist/WinTool.exe` | 打包时的真实 WPF 界面和功能 |

**当前新版界面和内置 JSON 编辑器已接入真实程序。** `pnpm run dev` 和重新打包的 exe 使用 `assets/workspace.xaml` 与 `assets/ui-*.ps1`，展示任务、命令库、执行流程、运行历史和 JSON 配置五个页签；任务页左侧为计划列表，右侧为当前任务编辑区。真实窗口截图见 [界面设计与配置规则](UI-CONFIG-DESIGN.md)。

## 1. 准备开发环境

开发及打包需要：

- Windows 10 / 11 x64，目标 exe 为 Windows x64。
- Node.js 24.x，运行存储使用内置 `node:sqlite`。项目打包目标为 `node24-win-x64`。
- pnpm，当前项目验证环境使用 11.x。
- Windows 自带的 Windows PowerShell 和 WPF。启动器调用的是 `powershell.exe`。
- Windows 自带的 .NET Framework C# 编译器，构建时生成 Job Object 命令宿主，目标机器直接运行包内宿主。

当前验证过的本机版本是 Node.js `v24.16.0`、pnpm `11.5.2`，无需严格使用相同补丁版本。

打开 PowerShell，进入项目目录：

```powershell
Set-Location -LiteralPath 'G:\脚本\windows\wintool'
```

如果项目放在其他位置，请替换为自己的路径。检查命令是否可用：

```powershell
node --version
pnpm --version
```

未安装时可参考 [Node.js 官网](https://nodejs.org/) 和 [pnpm 安装说明](https://pnpm.io/installation)。

首次运行或拉取依赖更新后，安装依赖：

```powershell
pnpm install --frozen-lockfile
```

该命令按项目的 `pnpm-lock.yaml` 安装依赖。项目已在 `pnpm-workspace.yaml` 中允许 esbuild 的安装脚本。

## 2. 从源码启动桌面 UI

### 先退出旧实例

源码版和新版 exe 共用 `%APPDATA%\wintool` 数据目录，按命名管道竞争结果保持单实例。升级前先退出旧版程序，新版不再协调旧 PID 锁与文件唤回协议。

如果已有 WinTool 在运行，先保存界面里的修改，再关闭主窗口或在托盘菜单选择“退出”。“收起到托盘”只是隐藏窗口，程序仍然运行。

否则执行开发命令时，会唤回已经运行的旧窗口，新的开发进程随后退出。此时看见的界面不是刚修改的源码版本。

### 启动命令

```powershell
pnpm run dev
```

这个命令依次完成：

1. 生成工具箱图标。
2. 编译 TypeScript 到 `dist`。
3. 使用 Windows 自带 C# 编译器生成命令宿主。
4. 通过 Node.js 运行 `dist/index.js`，打开存储 Worker。
5. 启动托盘和隐藏的 PowerShell 窗口进程，显示 WPF 主窗口。

主窗口出现后，左侧选择或新建任务，右侧选择关机、重启或填写自定义命令，设置时间后点击「创建任务」。名称可留空自动生成；运行按钮旁选择「实际执行」或「演练」，顶部摘要内切换启用。命令库与执行流程用于复用，切换页面或换选对象保留草稿；JSON 配置在独立页面检查、保存并应用。

新建任务不预选执行方式，示例任务默认停用。“演练运行”会跳过标记「演练时跳过」的命令（关机、重启预设默认标记），未标记的普通命令仍会真实执行。

### 修改代码后如何查看

`dev` 命令目前没有源码热更新。修改代码后：

1. 保存源码和界面中的修改。
2. 退出正在运行的 WinTool。
3. 再次运行 `pnpm run dev`。

主要文件：

| 文件 | 修改内容 |
| --- | --- |
| `assets/workspace.xaml` | 真实桌面 UI 的布局、样式和控件 |
| `assets/ui.ps1`、`ui-*.ps1` | 启动装配、纯草稿状态、编辑器适配、事件和通信 |
| `assets/command-host.cs` | Windows Job Object 命令进程宿主 |
| `src/core/window.ts` | 窗口启动及前后端消息通信 |
| `src/index.ts` | 程序入口、托盘与窗口生命周期 |
| `src/modules/tasks/` | 任务模型、调度、执行、运行历史和 SQLite 存储 |
| `docs/ui-preview/index.html`、`workspace.css` | 浏览器中的设计稿，不属于真实桌面 UI |

不要直接运行 `assets/ui.ps1` 来启动完整程序。窗口依赖后端发送的配置、消息管道和图标环境变量，需要从 `src/index.ts` 对应的编译入口启动。

也可以分开编译和启动：

```powershell
pnpm run build
node .\dist\index.js
```

`pnpm run build` 生成图标、编译 TypeScript 和 C# 命令宿主，不会打开 UI。

### 在终端显示日志

```powershell
$env:WINTOOL_VERBOSE = '1'
pnpm run dev
```

退出程序后，如需关闭终端日志输出：

```powershell
$env:WINTOOL_VERBOSE = $null
```

程序也会将日志写入 `%APPDATA%\wintool\logs`。

## 3. 查看历史 HTML 原型

历史原型用于保留此前的设计探索，与当前真实 WPF 布局不同。浏览器打开 [交互原型](ui-preview/index.html)，或在 PowerShell 中执行：

```powershell
Start-Process -FilePath (Resolve-Path -LiteralPath '.\docs\ui-preview\index.html').Path
```

该命令使用 HTML 文件的默认关联程序。如果打开的是编辑器，请把文件拖入浏览器，或使用浏览器打开该文件。

预览中可查看：

- 工具首页和工具搜索。
- 全宽任务配置工作区、时间选择和高级选项。
- 图形 / JSON 配置切换、格式化、校验和保存反馈。

原型仅使用当前页面内存中的演示数据，不读写实际配置，不执行命令。刷新页面后还原演示数据。修改 HTML 或 CSS 后，保存并刷新浏览器即可查看变化，无需 pnpm 编译。

[官方参考与新稿对照](ui-preview/reference-board.html) 用于比较设计方向。

## 4. 打包成独立 exe

打包前先退出正在运行的目标 exe，避免输出文件被占用。安装依赖后执行：

```powershell
pnpm run package
```

打包脚本自动完成：

| 步骤 | 对应命令 | 作用 |
| --- | --- | --- |
| 图标和编译 | `pnpm run build` | 生成图标，编译 TypeScript 和 C# 命令宿主 |
| exe 打包 | `pkg . -t node24-win-x64 -o dist/WinTool.exe` | 打包 Node.js 运行时、代码和所需资源 |
| GUI 子系统修补 | `node tools/make-gui.cjs dist/WinTool.exe` | 双击 exe 时不额外显示控制台窗口 |

首次打包可能需要联网下载目标 Node.js 运行时。

产物：

```text
dist\WinTool.exe
```

启动打包后的程序：

```powershell
.\dist\WinTool.exe
```

也可以在文件管理器中双击运行。每次打包都会从当前源码生成产物；修改源码后需要重新打包。

### 使用一键构建脚本

安装依赖后，也可以执行：

```powershell
.\build.cmd
```

`build.cmd` 内部调用同一个 `pnpm run package` 流程，输出位置相同。

### 输出候选 exe，保留原文件

需要先验证新包时，可以使用不同输出名称：

```powershell
pnpm run build
pnpm exec pkg . -t node24-win-x64 -o dist/WinTool.next.exe
node .\tools\make-gui.cjs .\dist\WinTool.next.exe
```

运行候选包：

```powershell
.\dist\WinTool.next.exe
```

`WinTool.next.exe` 是手动指定的候选名称，默认 `package` 命令仍生成 `WinTool.exe`。候选包也参与同数据目录的命名管道竞争，运行前需退出旧实例。

## 5. 发给其他电脑运行

将生成的 `WinTool.exe` 复制到目标 Windows 10 / 11 x64 电脑，双击启动。

目标电脑无需安装 Node.js 或 pnpm。程序使用 Windows 自带的 PowerShell、WPF 与 .NET Framework；窗口模块、图标、托盘程序和 Job 命令宿主会释放到当前用户的数据目录。

配置和日志不会打包进 exe。首次运行创建默认配置，之后读写：

```text
%APPDATA%\wintool\config.json
%APPDATA%\wintool\runtime.sqlite
%APPDATA%\wintool\runtime.sqlite-wal
%APPDATA%\wintool\runtime.sqlite-shm
%APPDATA%\wintool\logs\
```

更新 exe 不会清空该目录中的现有配置。

首次升级在取得单实例后备份 `task-history.json` 和 `task-schedule-state.json` 为 `.before-sqlite.bak`，再事务导入有效历史、游标和迁移标记。原活动记录标记中断，不自动续跑。旧文件之后仅作备份，运行记录以 SQLite 为准。

运行数据损坏会在窗口提示原因并阻止启动命令，配置仍可编辑。坏历史另存到 `runtime.sqlite.quarantine-*.json`；坏游标保留原文件，修复后退出并重启。手动备份数据库时先退出程序，再复制数据目录，避免遗漏尚在 WAL 中的事务。

## 6. 验证 UI 与打包产物

项目提供源码自动回归和真实 WPF 回归。两类测试均使用独立数据目录，不修改日常配置，不真正关机；UI 测试会打开可见窗口并通过控件执行检查。

先运行源码自动回归：

```powershell
pnpm test
```

该命令自动编译，运行 9 个回归文件，覆盖配置冲突、实体合并、真实 Job 进程树、SQLite 事务与迁移、进程中断、慢存储响应、活动记录保留和终态 100 条、64 MiB 正文预算、日期与双时钟、稳定游标、状态通信、通知队列和命名管道。真实系统关机命令仅调用 `shutdown /?`；执行场景使用替身或演练跳过。此步骤不会生成 exe。

验证当前编译代码：

```powershell
pnpm run build
pnpm run test:ui
```

验证默认打包产物：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\test-ui.ps1 -Packaged
```

脚本检查五页签、五类计划、原生秒级时间、任务增删改、图形 / JSON 同步、错误配置拦截、扩展字段保留、外部热重载与草稿冲突、小窗口布局、强制测试、收起唤回及退出清理，并保留隔离数据目录用于复盘。当前真实界面截图位于 `docs/ui-current/`。

单独运行配置存取和失败保护回归（先编译）：

```powershell
node .\tools\test-config.cjs
```

## 7. 常见问题

### 执行开发命令后仍是旧界面

先确认旧实例已退出。只收起窗口仍会占用单实例命名管道。

当前新版应显示任务、命令库、执行流程、运行历史和 JSON 配置五个页签，任务页为左侧计划列表与右侧编辑区。退出旧实例后，运行 `pnpm run dev` 或新打包的 `dist\WinTool.exe`。历史 HTML 原型不属于当前桌面界面。

### 编译成功，但没有弹出窗口

`pnpm run build` 只编译。请继续执行 `node .\dist\index.js`，或直接使用 `pnpm run dev`。

如果窗口被收起，可从托盘菜单“打开工具箱”唤回。

### 打包出现 EBUSY、EPERM 或无法写入 exe

先保存修改并正常退出目标程序，再重新打包。如果刚生成的文件仍被短暂占用，等待后重试；也可以使用候选包输出名称。

### 启动失败或窗口没有显示

打开日志目录查看最新日志：

```powershell
Invoke-Item -LiteralPath (Join-Path $env:APPDATA 'wintool\logs')
```

`启动失败` 后的错误用于定位问题；`已有实例` 表示本次启动唤回了现有程序。开发时设置 `WINTOOL_VERBOSE` 可以直接在终端看到日志。
