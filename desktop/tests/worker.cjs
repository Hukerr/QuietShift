'use strict';

// Real stdio child for deterministic race and failure injection.
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { version, fault } = module.config;
let state = { text: '一', cursor: 1 }, bounds = [123, 234, 900, 640];
let visible = false, editable = false, busy = false, late = false;
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const edit = text => {
  if (!editable || !visible) throw Error('not editable');
  state = { text, cursor: text.length };
  send({ event: 'state', data: state });
  return state;
};

async function call(method, params) {
  switch (method) {
    case 'hello':
      if (fault === 'exit') process.exit(55);
      if (fault === 'hang') { await delay(10000); return; }
      if (fault === 'oversize') { process.stdout.write('x'.repeat(1048577)); return; }
      if (fault === 'bad') { process.stdout.write('{bad json}\n'); return; }
      if (fault === 'encoding') { process.stdout.write(Buffer.from([0xff, 10])); return; }
      if (fault === 'slow') await delay(180);
      return { protocol: params.protocol, version, pid: process.pid };
    case 'snapshot':
      if (late && params?.afterFocus) {
        late = false;
        edit('最后一笔🚀');
      }
      if (params?.afterFocus) editable = false;
      return busy ? { busy: true } : { state, bounds };
    case 'freeze': editable = false; return { state, bounds };
    case 'restore':
      if (fault === 'reject' && params) throw Error('incompatible state');
      if (params) ({ state, bounds } = params);
      return true;
    case 'show': visible = true; return fault !== 'no-show' && !process.env.QS_TEST_SHOW_FAIL;
    case 'hide': visible = false; editable = false; return true;
    case 'engage': editable = true; return true;
    case 'health': return visible && editable && fault !== 'unhealthy';
    case 'job':
      switch (params.op) {
        case 'busy': busy = params.value; break;
        case 'late': late = true; break;
        case 'edit': return edit(params.text);
        case 'sleep': await delay(params.ms); return process.pid;
        case 'crash': process.exit(56); break;
        case 'error': throw Error('job failure');
        case 'inspect': return { visible, editable, state, bounds };
        default: return params;
      }
      return true;
    default: throw Error('unknown request');
  }
}

createInterface({ input: process.stdin }).on('line', async line => {
  const { id, method, params } = JSON.parse(line);
  try { send({ id, result: await call(method, params) }); }
  catch (error) { send({ id, error: error.message }); }
}).on('close', () => process.exit());
