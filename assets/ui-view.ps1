# 界面复用现有调度模块,只发送配置和操作消息,避免 GUI 与托盘维护两套业务状态。
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms, WindowsFormsIntegration, System.Drawing
# 原生控件界面无需 GPU;软件绘制避免隐藏宿主启动时出现控件可用但窗口内容空白的问题。
[Windows.Media.RenderOptions]::ProcessRenderMode = [Windows.Interop.RenderMode]::SoftwareOnly
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Threading;
using System.Runtime.InteropServices;
public static class WinToolMessages {
    private static readonly ConcurrentQueue<string> Messages = new ConcurrentQueue<string>();
    public static volatile bool Closed;
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    public static extern int SetCurrentProcessExplicitAppUserModelID(string appId);
    [DllImport("shell32.dll")]
    private static extern int GetCurrentProcessExplicitAppUserModelID(out IntPtr appId);
    public static string AppId() {
        IntPtr value;
        Marshal.ThrowExceptionForHR(GetCurrentProcessExplicitAppUserModelID(out value));
        try { return Marshal.PtrToStringUni(value); } finally { Marshal.FreeCoTaskMem(value); }
    }
    public static void Start() {
        // 后台线程只读管道;控件更新始终回到 WPF 的 Dispatcher 线程。
        var reader = new Thread(() => {
            string line;
            while ((line = Console.ReadLine()) != null) Messages.Enqueue(line);
            Closed = true;
        });
        reader.IsBackground = true;
        reader.Start();
    }
    public static string Take() { string line; return Messages.TryDequeue(out line) ? line : null; }
}
public static class WinToolTimeClipping {
    [DllImport("gdi32.dll")] private static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr region);
    [DllImport("user32.dll")] private static extern int SetWindowRgn(IntPtr window, IntPtr region, bool redraw);
    public static void Set(IntPtr window, int left, int top, int right, int bottom) {
        var region = CreateRectRgn(left, top, Math.Max(left, right), Math.Max(top, bottom));
        // 成功后区域归系统所有；失败时自行释放，避免滚动过程中泄漏 GDI 句柄。
        if (SetWindowRgn(window, region, true) == 0) DeleteObject(region);
    }
}
public static class WinToolTaskbar {
    [ComImport, Guid("56FDF342-FD6D-11D0-958A-006097C9A090"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ITaskbarList {
        void HrInit();
        void AddTab(IntPtr window);
        void DeleteTab(IntPtr window);
        void ActivateTab(IntPtr window);
        void SetActiveAlt(IntPtr window);
    }
    public static void ShowButton(IntPtr window) {
        var type = Type.GetTypeFromCLSID(new Guid("56FDF344-FD6D-11D0-958A-006097C9A090"));
        var taskbar = (ITaskbarList)Activator.CreateInstance(type);
        try {
            // 隐藏启动的 PowerShell 宿主未必自动注册任务栏按钮;窗口显示后显式加入,使用窗口自己的图标。
            taskbar.HrInit();
            taskbar.AddTab(window);
        } finally { Marshal.ReleaseComObject(taskbar); }
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct PropertyKey { public Guid Format; public uint Id; }
    [StructLayout(LayoutKind.Explicit, Size = 16)]
    private struct PropVariant {
        [FieldOffset(0)] public ushort Type;
        [FieldOffset(8)] public IntPtr Value;
    }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int GetAt(uint index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
        [PreserveSig] int SetValue(ref PropertyKey key, ref PropVariant value);
        [PreserveSig] int Commit();
    }
    [DllImport("shell32.dll")]
    private static extern int SHGetPropertyStoreForWindow(IntPtr window, ref Guid id, out IPropertyStore store);
    private static void Set(IPropertyStore store, uint id, string text) {
        var key = new PropertyKey { Format = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Id = id };
        var value = new PropVariant { Type = 31, Value = Marshal.StringToCoTaskMemUni(text) };
        try { Marshal.ThrowExceptionForHR(store.SetValue(ref key, ref value)); }
        finally { Marshal.FreeCoTaskMem(value.Value); }
    }
    public static void Configure(IntPtr window, string launch, string icon) {
        var id = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
        IPropertyStore store;
        Marshal.ThrowExceptionForHR(SHGetPropertyStoreForWindow(window, ref id, out store));
        try {
            // 在窗口显示前给出重启命令和图标,使任务栏无需从 PowerShell 宿主推断应用信息。
            Set(store, 2, launch);
            Set(store, 3, icon + ",0");
            Set(store, 4, "WinTool 工具箱");
            Set(store, 5, "WinTool.Toolbox");
            Marshal.ThrowExceptionForHR(store.Commit());
        } finally { Marshal.ReleaseComObject(store); }
    }
}
'@
# 独立标识避免任务栏把主窗口归到 PowerShell,窗口 Icon 同时用于标题栏和任务栏。
[Runtime.InteropServices.Marshal]::ThrowExceptionForHR([WinToolMessages]::SetCurrentProcessExplicitAppUserModelID('WinTool.Toolbox'))

[xml]$markup = [IO.File]::ReadAllText($env:WINTOOL_LAYOUT,[Text.Encoding]::UTF8)
$script:window = [Windows.Markup.XamlReader]::Load((New-Object Xml.XmlNodeReader($markup)))
$workArea = [Windows.SystemParameters]::WorkArea
$script:window.MinWidth = [Math]::Min(1000,$workArea.Width)
$script:window.MinHeight = [Math]::Min(720,$workArea.Height)
$script:window.Width = [Math]::Min(1200,$workArea.Width)
$script:window.Height = [Math]::Min(820,$workArea.Height)
if ($env:WINTOOL_ICON) { $script:window.Icon = [Windows.Media.Imaging.BitmapFrame]::Create([Uri]$env:WINTOOL_ICON) }
$script:c = @{}
foreach ($element in $markup.SelectNodes('//*[@*[local-name()="Name"]]')) {
    $name = $element.GetAttribute('Name','http://schemas.microsoft.com/winfx/2006/xaml')
    if ($name) { $script:c[$name] = $script:window.FindName($name) }
}
$script:c.BrandIcon.Source = $script:window.Icon
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
$script:c.PermissionLabel.Text = if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { '管理员权限' } else { '普通权限' }
