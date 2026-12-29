'use strict';

const { readSource } = require('../../node/wire.cjs');
process.on('message', async ({ tag, timeout }) => {
  try {
    const hit = await readSource(process.argv[2], tag, timeout);
    process.send(hit ? { raw: hit.raw.toString('base64'), etag: hit.etag } : {});
  } catch (e) { process.send({ error: e.message }); }
});
