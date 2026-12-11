import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve(process.cwd(), 'dist-electron');
fs.mkdirSync(outDir, { recursive: true });

await Promise.all([
  build({
    entryPoints: ['electron/main.ts'],
    outfile: path.join(outDir, 'main.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    sourcemap: true,
    external: ['electron', 'better-sqlite3', 'playwright-core'],
    logLevel: 'info',
  }),
  build({
    entryPoints: ['electron/preload.ts'],
    outfile: path.join(outDir, 'preload.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    sourcemap: true,
    external: ['electron'],
    logLevel: 'info',
  }),
]);

console.log('Electron main and preload bundles built cleanly in dist-electron/.');
