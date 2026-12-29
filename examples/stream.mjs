import { fileURLToPath } from 'node:url';
import { openUpdater } from '../node/index.cjs';
import { scenario } from './stream-scenario.mjs';

await scenario(openUpdater, fileURLToPath(new URL('../node/bin.cjs', import.meta.url)));
