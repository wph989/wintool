// WPF 回归直接调用生产合并逻辑，避免在测试里复制后端规则。
const { editTasks } = require('../dist/modules/tasks/editor');
const fs = require('node:fs');
const input = JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
try { process.stdout.write(JSON.stringify({ config: editTasks(input.config, input.edit) })); }
catch (error) { process.stdout.write(JSON.stringify({ error: error.message })); }
