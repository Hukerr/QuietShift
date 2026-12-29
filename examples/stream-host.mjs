// A small HTTP host. Replace tokens() with a model's streaming API in an application.
import { once } from 'node:events';
import { createServer } from 'node:http';

export function streamHost(updater, tokens, onError = console.error) {
  return createServer(async (req, res) => {
    if (req.method !== 'GET' || req.url !== '/reply') {
      res.writeHead(404).end();
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    res.once('close', () => controller.abort());
    try {
      const reply = updater.stream(async function* (rules, version) {
        for await (const word of tokens(signal)) {
          signal.throwIfAborted();
          yield JSON.stringify({ version, text: rules.prefix + word });
        }
      });
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-store');
      for await (const frame of reply) {
        if (!res.write('data: ' + frame + '\n\n')) await once(res, 'drain', { signal });
      }
      res.end();
    } catch (error) {
      if (!signal.aborted) {
        onError(error);
        if (!res.headersSent) res.writeHead(503).end();
        else res.destroy();
      }
    }
  });
}
