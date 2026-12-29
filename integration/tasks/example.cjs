'use strict';

const { openTasks } = require('quietshift');
const path = require('node:path');

async function main() {
  const client = openTasks({
    directory: path.resolve('.quietshift-example'),
    worker: require.resolve('./worker.cjs'),
  });
  try {
    const key = 'example:1';
    const { created } = client.submit({ key, type: 'digest', input: { source: 'example' } });
    console.log(created ? '新任务' : '已接回', key);
    const after = Number(process.argv[2] ?? 0);
    for await (const { task, events, done } of client.watch(key, { after })) {
      for (const { seq, data } of events) console.log(seq, data.bytes, '/', data.total, 'PID', task.workerPid);
      if (done) {
        if (task.state !== 'completed') throw Error(task.error ?? task.state);
        console.log(task.result);
      }
    }
  } finally { client.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
