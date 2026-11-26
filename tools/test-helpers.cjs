const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

/** 测试共享目录与清理规则，保证不会写入日常配置或删除工作区之外的文件。 */
function createTestEnvironment(prefix) {
  const workspace = path.resolve(__dirname, '..');
  const root = fs.mkdtempSync(path.join(workspace, `.${prefix}-`));
  const original = process.env.APPDATA;
  process.env.APPDATA = root;
  return { root, cleanup() {
    if (original === undefined) delete process.env.APPDATA; else process.env.APPDATA = original;
    assert.equal(path.dirname(path.resolve(root)), workspace);
    assert.ok(path.basename(root).startsWith(`.${prefix}-`));
    fs.rmSync(root, { recursive: true, force: true });
  } };
}

async function waitUntil(predicate, description, timeout = 5000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await predicate();
    if (value) return value;
    await delay(25);
  } while (Date.now() < deadline);
  throw new Error(`验证超时: ${description}`);
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

module.exports = { createTestEnvironment, waitUntil, isAlive };
