'use strict';

const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const sha = input => createHash('sha256').update(input).digest('hex');
function probe(pid, close = false) {
  return JSON.parse(execFileSync('python', ['-X', 'utf8', '-B', join(__dirname, '../../desktop/tests/probe.py'),
    String(pid), ...(close ? ['close'] : [])], { encoding: 'utf8', windowsHide: true }));
}
function records(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('BEGIN');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const result = {};
    for (const table of ['threads','messages','files','prefs']) {
      result[table] = db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all().map(row => {
        if (row.data) {
          assert.equal(sha(row.data), row.sha256);
          row.data = Buffer.from(row.data).toString('base64');
        }
        return { ...row };
      });
    }
    return result;
  } finally { db.close(); }
}

// Check the provider independently of the application's streaming parser.
// The test fixture is llama.cpp, which emits one JSON object per data line.
function transcript(blocks) {
  const raw = Buffer.concat(blocks);
  const lines = new TextDecoder('utf8', { fatal: true }).decode(raw).split(/\r?\n/)
    .filter(line => line.startsWith('data:')).map(line => line.slice(5).trim());
  assert.equal(lines.pop(), '[DONE]');
  const chunks = lines.map(line => JSON.parse(line));
  const ids = new Set(chunks.map(item => item.id));
  assert.equal(ids.size, 1);
  assert.ok(chunks[0].id);
  const choices = chunks.flatMap(chunk => chunk.choices);
  assert.equal(choices.at(-1).finish_reason, 'stop', 'model must finish naturally');
  const pieces = choices.map(c => c.delta?.content).filter(Boolean);
  return { id: chunks[0].id, raw, pieces, text: pieces.join('') };
}
async function until(action, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await action();
    if (value) return value;
    await delay(45);
  } while (Date.now() < deadline);
  throw Error('Timeout waiting for ' + label);
}
module.exports = { sha, probe, records, transcript, until };
