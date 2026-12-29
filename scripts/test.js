const { buildSync } = require('esbuild');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const files = fs.readdirSync('test').filter((f) => f.endsWith('.test.ts'));
buildSync({ entryPoints: files.map((f) => `test/${f}`), bundle: true, platform: 'node', outdir: 'out-test', packages: 'external', logLevel: 'warning' });
const out = files.map((f) => `out-test/${f.replace(/ts$/, 'js')}`);
process.exit(spawnSync(process.execPath, ['--test', ...out], { stdio: 'inherit' }).status ?? 1);
