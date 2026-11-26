# WinTool 工具箱 UI 参考调研

调研日期：2026-11-04。本轮只调研产品 UI，未修改应用代码，也未替换旧程序。

## 建议

以 **DevToys 的工具组织和工作区布局**作为主参考，以 **PowerToys 的 Fluent 设置行、开关和时间选择器**作为控件参考。首页入口可以借鉴 **微软电脑管家**的图标与名称组合，让普通用户容易找到功能。

三个来源分别帮助解决导航、输入和发现工具的问题。最终需要统一的字体、间距、图标和控件样式。

![官方产品界面对比](ui-references/comparison.png)

对比图中的界面来自各产品官方展示资料，并非 WinTool 设计稿。

## 当前界面的问题

- `DESIGN.md` 主要分析 Apple 营销网站，适合展示产品。工具箱的核心是找到工具并完成操作，需要重新设定信息密度、导航与表单规则。操作蓝和中性色可以保留。
- 当前页面的品牌栏、工具导航、大标题、运行摘要叠加占用了较多高度；实际操作集中在下方，状态文字还有重复。
- 定制圆角卡片与 WPF 默认灰色下拉框的视觉风格不一致，控件的字体、边框、选中态和高度需要统一。
- 右侧长期显示编辑器，内容少时出现大块空白；后续应比较“紧凑任务列表＋编辑面板”和“任务列表＋按需打开编辑”两种流程。

## 参考产品比较

| 产品 | 可借鉴内容 | 适合 WinTool 的部分 | 使用边界 |
| --- | --- | --- | --- |
| DevToys | 搜索与工具分类、可收起导航、工具工作区、收藏入口 | 工具箱整体结构、单工具页面、输入与结果分区 | 开发者工具的信息密度较高；普通用户页面需要更直接的名称和提示 |
| PowerToys | Windows Fluent 风格、分组设置行、开关、时间选择器、条件展开 | 运行设置、重复规则、时间与时长、任务启停 | 属于设置中心，介绍区和大量配置项不适合照搬到常用操作页 |
| 微软电脑管家 | 图标配文字的简短导航、工具网格、直观入口 | 工具首页、常用工具入口、少量高频操作 | 紧凑窗口和工具入口布局不能直接承担复杂任务编辑 |
| uTools | 搜索入口、最近使用、固定工具、图标网格 | 工具变多后的快速查找与常用入口 | 搜索启动器不足以展示计划任务和运行状态；插件界面也不适合作统一控件标准 |
| IT Tools | 工具分类、搜索、工具卡片、独立工具页面 | 工具目录与工具页的信息组织 | 是 Web 工具集，截图资料有限；Windows 窗口与托盘行为需单独设计 |

## DevToys：主参考

官网：https://devtoys.app/

![DevToys 工具工作区](ui-references/devtoys-tool.png)

单工具页面将选项压缩为顶部设置行，主要空间用于实际输入和结果；导航可收起为窄图标栏。每个工具可以根据自身用途组织工作区，这比所有工具共用一个大型编辑表单更合理。

首页展示图提供工具分类和搜索入口，可作为多工具时的导航参考。现阶段只有一个工具，首页和分类应与实际功能数量匹配。

资料来源：官网的 [首页展示图](https://devtoys.app/images/hero-screenshot.png) 与 [单工具展示图](https://devtoys.app/images/screenshot-1.png)。首页图片带预览版标识，单工具图片为 macOS 外观；此处参考其结构，不将图片视为最新 Windows 版本截图。

## PowerToys：设置与时间控件参考

官方介绍：https://learn.microsoft.com/en-us/windows/powertoys/

![PowerToys 时间选择与设置行](ui-references/powertoys-light-switch-detail.png)

Light Switch 的设置用统一行结构表达“名称、说明、当前值”；固定时段通过时间选择器完成，按模式展开相关选项。这个案例与 WinTool 的时间设置直接相关，比通用配色示例更有参考价值。

可将重复规则、执行时间、启用状态和倒计时整理为一组紧凑且一致的控件；前置命令、重试和超时单独归入高级选项。具体保存行为需要按任务编辑流程设计，不能直接复制设置中心的即时生效方式。

资料来源：[Light Switch 官方说明](https://learn.microsoft.com/en-us/windows/powertoys/light-switch)、[官方设置演示 GIF](https://learn.microsoft.com/en-us/windows/powertoys/images/light-switch/settings.gif)、[Awake 官方说明](https://learn.microsoft.com/en-us/windows/powertoys/awake)。本地时间控件截图截取自官方 GIF。

## 微软电脑管家：首页入口参考

官网：https://pcmanager.microsoft.com/en-us

![微软电脑管家工具箱](ui-references/pcmanager-toolbox.webp)

工具入口用易识别的图标和短名称，导航层级少，适合以普通 Windows 用户为目标的首页。WinTool 可借鉴这种入口表达，工具页仍应留出完整的操作空间。

资料来源：[官网工具箱展示图](https://pcmimage.officeplus.cn/images/enusToolbox.webp)。图中的悬浮工具栏是该产品的展示内容，WinTool 是否需要这种入口应另外评估。

## uTools：快速查找参考

官网：https://www.u.tools/

![uTools 搜索与常用入口](ui-references/utools-search.webp)

最近使用和固定工具让重复操作更快，搜索在工具数量较多时尤其有用。WinTool 的计划任务需要持续显示时间和状态，主工作区应围绕任务管理组织。

资料来源：[官网快速开始展示图](https://www.u.tools/assets/quickstart/utools-search.webp)。

## IT Tools：工具目录补充参考

官网：https://it-tools.tech/

官方页面确认这是面向开发者和 IT 人员的工具集合；其展示图包含分组导航、搜索和工具卡片。可作为工具目录的补充参考。当前取得的是宣传图，无法据此完整评估各工具的交互细节。

资料来源：[官方展示图](https://it-tools.tech/banner.png?v=2)。本地副本为 `ui-references/it-tools.png`。

## 下一步设计讨论

建议先对比两个具体页面：工具首页和定时关机工具页。首页验证导航与功能入口，工具页验证任务状态、操作密度和时间选择流程。

已根据评审方向制作 [可交互布局稿](ui-preview/index.html)，提供工具首页、图形配置和 JSON 配置。双模式规则与实现前需要补齐的问题见 [配置与布局设计](UI-CONFIG-DESIGN.md)。此稿使用内存演示数据，尚未接入实际应用。

评审重点：首屏能否找到主要操作；每条任务是否清楚显示时间、状态和操作；编辑是否需要反复切换窗口；时间和时长能否优先通过选择完成；窗口缩小时能否保持可用。

本轮依据官方文档与官方展示截图进行比较，未安装或实际操作这些参考应用。上述推荐是面向 WinTool 需求的设计判断。
