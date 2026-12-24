import * as esbuild from 'esbuild';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

const production = process.argv.includes('--production');
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['vscode'], logLevel: 'info' };

if (process.argv.includes('--tests')) {
  for (const kind of ['unit', 'integration']) {
    const dir = path.join('test', kind);
    const entryPoints = (await readdir(dir)).filter((f) => f.endsWith('.test.ts')).map((f) => path.join(dir, f));
    await esbuild.build({ ...common, entryPoints, outdir: path.join('out/test', kind), sourcemap: true });
  }
} else {
  const context = await esbuild.context({
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    minify: production,
    sourcemap: !production,
  });
  if (process.argv.includes('--watch')) {
    await context.watch();
  } else {
    await context.rebuild();
    await context.dispose();
  }
}
