import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTests } from '@vscode/test-electron';

async function main() {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'walkthrough-'));
  await runTests({
    extensionDevelopmentPath: path.resolve(__dirname, '..'),
    extensionTestsPath: path.resolve(__dirname, 'suite.js'),
    launchArgs: [workspace, '--disable-workspace-trust', '--disable-extensions'],
  });
}
main().catch((e) => { console.error(e); process.exit(1); });
