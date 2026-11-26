const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const compiler = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
if (!fs.existsSync(compiler)) throw new Error('缺少 Windows .NET Framework C# 编译器，请先准备构建环境。');
const target = path.join(root, 'dist', 'native', 'command-host.exe');
fs.mkdirSync(path.dirname(target), { recursive: true });
// 使用系统已有编译器，宿主不引入 NuGet 或其他运行时依赖。
execFileSync(compiler, ['/nologo', '/optimize+', '/platform:x64', '/target:exe', '/codepage:65001', '/r:System.Web.Extensions.dll', '/out:' + target, path.join(root, 'assets', 'command-host.cs')], { stdio: 'inherit', windowsHide: true });
