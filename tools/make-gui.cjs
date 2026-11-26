// pkg 默认生成控制台子系统；将 PE 子系统改为 Windows GUI，双击时不弹控制台。
const fs = require('node:fs');
const path = require('node:path');

const filename = process.argv[2];
if (!filename) throw new Error('用法: node tools/make-gui.cjs <exe路径>');
const target = path.resolve(filename);
const executable = fs.readFileSync(target);
if (executable.length < 0x40 || executable.toString('ascii', 0, 2) !== 'MZ') {
  throw new Error(`不是有效的 Windows PE 文件: ${target}`);
}

const peOffset = executable.readUInt32LE(0x3c);
if (peOffset + 24 > executable.length || executable.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') {
  throw new Error(`PE 文件头无效: ${target}`);
}
const optionalHeader = peOffset + 24;
const magic = executable.readUInt16LE(optionalHeader);
if (magic !== 0x10b && magic !== 0x20b) throw new Error(`不支持的 PE Optional Header: 0x${magic.toString(16)}`);
const subsystemOffset = optionalHeader + 68;
const subsystem = executable.readUInt16LE(subsystemOffset);
if (subsystem === 2) {
  console.log(`${target} 已是 Windows GUI 子系统`);
} else if (subsystem === 3) {
  executable.writeUInt16LE(2, subsystemOffset);
  fs.writeFileSync(target, executable);
  console.log(`${target} 已切换到 Windows GUI 子系统`);
} else {
  throw new Error(`无法从子系统 ${subsystem} 切换为 GUI: ${target}`);
}
