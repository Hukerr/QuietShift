'use strict';

// Keep the inference server tied to the supervisor even if the latter
// exits abnormally. Never pass chat data, API credentials or tools on argv.
const { spawn } = require('node:child_process');
const path = require('node:path');
let server;
process.on('disconnect', () => {
  if (server) server.kill();
  else process.exit(0);
});
process.once('message', ({ home, port, key, threads }) => {
  const env = { LLAMA_API_KEY: key };
  for (const name of ['SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'PATH']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  server = spawn(path.join(home, 'llama', 'llama-server.exe'), [
    '--offline', '--no-ui', '--no-agent', '--host', '127.0.0.1', '--port', String(port),
    '--log-disable', '--parallel', '2', '--ctx-size', '16384', '--threads', String(threads),
    '--alias', 'Qwen2.5-0.5B-Instruct', '--model', path.join(home, 'qwen.gguf'),
  ], { cwd: home, stdio: 'ignore', windowsHide: true, env });
  server.once('spawn', () => { if (process.connected) process.send({ pid: server.pid }, () => {}); });
  server.once('error', () => process.exit(1));
  server.once('exit', code => process.exit(code ?? 1));
});
