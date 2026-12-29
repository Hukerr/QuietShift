'use strict';

const assert = require('node:assert/strict');
const { records, transcript, sha } = require('./check.cjs');

function proof({ app, events, raw, before, snapshots, crash, spaced, spacingMs, initialPid, candidatePid, providerPid }) {
  const after = records(app.file);
  const timeline = events.filter(e => e.type !== 'answer');
  const only = type => timeline.filter(e => e.type === type);
  const versions = type => only(type).map(e => e.version);
  for (const type of ['published','verified']) assert.deepEqual(versions(type), [2, 3, 4]);
  const candidates = spaced ? [2, 3, 4] : [4];
  assert.deepEqual(versions('selected'), candidates);
  assert.deepEqual(versions('launch'), [1, ...candidates]);
  assert.deepEqual(versions('hidden'), candidates);
  assert.deepEqual(versions('superseded'), spaced ? [2, 3] : []);
  assert.deepEqual(only('phase').filter(e => e.phase === 'switching').map(e => e.trial), [4]);
  assert.deepEqual(only('phase').filter(e => e.phase === 'observing').map(e => e.version), [4]);
  assert.ok(only('hidden').every(e => e.foreground === initialPid));
  if (spaced) {
    for (const version of [2, 3]) {
      const where = (type, v) => timeline.findIndex(e => e.type === type && e.version === v);
      const seen = only('hidden').find(e => e.version === version);
      const gone = only('exit').find(e => e.version === version);
      assert.equal(gone.pid, seen.pid);
      assert.ok(where('hidden', version) < where('verified', version + 1));
      assert.ok(where('verified', version + 1) < where('superseded', version));
      assert.ok(where('exit', version) < where('launch', version + 1));
      assert.ok(only('published')[version - 1].at - only('published')[version - 2].at > 850);
    }
  }
  assert.deepEqual(versions('committed'), crash ? [] : [4]);
  assert.notEqual(initialPid, candidatePid);
  assert.equal(only('engine').length, 1);
  assert.equal(only('engine')[0].pid, providerPid);
  assert.ok(events.every(e => e.supervisor === process.pid));
  assert.equal(new Set(only('published').map(e => e.pid)).size, 1);
  assert.notEqual(only('published')[0].pid, process.pid);
  assert.equal(raw.size, 2);
  const streams = [...raw.entries()].map(([id, info]) => {
    assert.equal(info.requests.length, 1);
    const source = transcript(info.blocks);
    const row = after.messages.find(m => m.id === id);
    assert.equal(row.status, 'complete');
    assert.equal(row.seq, source.pieces.length);
    assert.equal(row.body, source.text);
    const frames = events.filter(e => e.type === 'answer' && e.answer === id);
    assert.deepEqual(frames.slice(0,-1).map(x => x.seq), source.pieces.map((_, i) => i + 1));
    assert.equal(frames.at(-1).status, 'complete');
    return { id, source, row, frames };
  });
  const target = streams[1];
  const { frames, source } = target;
  const observing = only('phase').find(p => p.phase === 'observing');
  assert.ok(observing);
  for (const { at } of [...only('published'), ...only('verified'), observing, ...only('committed')]) {
    assert.ok(at > frames[0].at && at < frames.at(-2).at, 'must overlap the same answer');
  }
  assert.ok(frames.every(e => [1, 4].includes(e.version)));
  assert.ok(frames.some(e => e.version === 1 && e.units));
  assert.ok(frames.some(e => e.version === 4 && e.units));
  const transition = only('phase').find(e => e.phase === 'switching');
  assert.ok(only('phase').find(e => e.phase === 'waiting').at < transition.at);
  const retirement = only('exit').find(e => e.version === (crash ? 4 : 1));
  assert.ok(retirement.at < frames.at(-2).at, 'retired window must exit before generation ends');
  assert.ok(frames.some(e => e.at > retirement.at && e.version === (crash ? 1 : 4) && e.units));
  for (const sample of snapshots) {
    assert.equal(sample.id, target.id);
    assert.equal(sample.text, source.pieces.slice(0, sample.seq).join(''));
  }
  assert.ok(snapshots.some(x => x.version === 1 && x.seq > 0));
  assert.ok(snapshots.some(x => x.version === 4 && x.seq < source.pieces.length));
  for (let i = 1; i < snapshots.length; i++) assert.ok(snapshots[i].seq >= snapshots[i - 1].seq);
  assert.deepEqual(after.files, before.files);
  assert.deepEqual(after.messages.slice(0, -1), before.messages.slice(0, -1));
  assert.deepEqual(after.threads[0], before.threads[0]);
  assert.equal(after.messages.length, 4);
  assert.equal(after.files.length, 2);
  assert.equal(after.threads.length, 2);
  assert.equal(after.threads[1].draft, crash ? '回退也要保留这句' : before.threads[1].draft);
  assert.equal(after.messages.at(-1).id, before.messages.at(-1).id);
  assert.equal(before.messages.at(-1).status, 'sending');
  assert.ok(source.text.startsWith(before.messages.at(-1).body));
  return {
    mode: spaced ? (crash ? 'spaced-crash' : 'spaced') : (crash ? 'crash' : 'upgrade'),
    spacingMs, timeline, first: frames[0].at, last: frames.at(-1).at,
    publisherPid: only('published')[0].pid, initialPid, candidatePid, providerPid, supervisor: process.pid,
    switchMs: observing.at - transition.at, finishReason: 'stop',
    requests: 1, response: source.id, chunks: source.pieces.length, characters: [...source.text].length,
    modelSha256: sha(source.text), sqliteSha256: sha(target.row.body), rawSha256: sha(source.raw),
    snapshots: snapshots.map(({ text, ...s }) => ({ ...s, sha256: sha(text) })),
    frames: frames.map(e => [e.at, e.version, e.seq, e.units]),
    history: sha(JSON.stringify(after)), counts: { threads: 2, files: 2, messages: 4 },
  };
}
module.exports = { proof };
