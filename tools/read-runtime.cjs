// 测试以只读连接检查真实落盘结果，不向产品添加测试接口。
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[2], { readOnly: true, timeout: 1000 });
try {
  const runs = db.prepare('SELECT id,record,version FROM runs ORDER BY created_at DESC,rowid DESC').all().map(row => {
    const run = JSON.parse(row.record); run.version = row.version;
    for (const attempt of db.prepare('SELECT step_index,metadata,output,pruned FROM attempts WHERE run_id=? ORDER BY step_index,attempt_index').all(row.id)) {
      run.steps[attempt.step_index].attempts.push({ ...JSON.parse(attempt.metadata), outputTail: attempt.output, outputPruned: !!attempt.pruned });
    }
    return run;
  });
  process.stdout.write(JSON.stringify(runs));
} finally { db.close(); }
