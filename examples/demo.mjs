// 安装 npm 包后，可以把下一行的路径换成 'quietshift'。
import { openUpdater } from '../node/index.cjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const id = 'example.checkout.price.v1';
const dir = await mkdtemp(join(tmpdir(), 'quietshift-node-'));
const local = file => fileURLToPath(new URL(file, import.meta.url));

// 演示时才在临时目录生成密钥。实际发布由 CI 签名，应用内仅放公钥。
function demoFeed() {
  const cli = (...args) => execFileSync(process.execPath, [local('../node/bin.cjs'), ...args]);
  const secret = join(dir, 'secret.pem');
  const pub = join(dir, 'public.pem');
  const source = join(dir, 'latest.qsu');
  cli('keygen', secret, pub);
  cli('sign', secret, id, '2', local('price.wasm'), source);
  return [source, pub];
}

async function loadPlugin(bytes) {
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const { price } = instance.exports;
  if (typeof price !== 'function' || price(0) !== 0) throw new Error('Incompatible price plugin');
  return price;
}

try {
  const [source, publicFile] = process.argv.length === 4 ? process.argv.slice(2) : demoFeed();
  const prices = await openUpdater({
    id, source, publicKey: await readFile(publicFile, 'utf8'), cacheDir: join(dir, 'cache'),
    fallback: count => count * 100, baseVersion: 1, prepare: loadPlugin,
    onError: error => console.warn(error.message),
  });
  try {
    let resume;
    const wait = new Promise(resolve => { resume = resolve; });
    const oldOrder = prices.run(async (price, version) => {
      assert.equal(price(3), 300);
      await wait;
      return [version, price(3)];
    });
    try {
      // SDK 在后台自行检查。这里只等待演示结果，正常业务可随时开始下个任务。
      const deadline = Date.now() + 5000;
      while (prices.version === 1 && Date.now() < deadline) await delay(20);
      assert.equal(prices.version, 2, 'Timed out waiting for the background update');
      const fresh = await prices.run((price, version) => [version, price(3)]);
      assert.deepEqual(fresh, [2, 240]);
      console.log('Node.js | new order | v2 =', fresh[1]);
    } finally {
      resume();
    }
    const previous = await oldOrder;
    assert.deepEqual(previous, [1, 300]);
    console.log('Node.js | old order | v1 =', previous[1]);
  } finally {
    await prices.close();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
