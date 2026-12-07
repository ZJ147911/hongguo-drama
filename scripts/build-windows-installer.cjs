const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const args = ['--win', 'nsis', '--x64', '--publish', 'never'];
const extraArgs = process.argv.slice(2);
const hasElectronDist = extraArgs.some(arg => /^--config\.electronDist(?:=|$)/.test(arg));

// Reuse npm's Electron on native Windows x64 so electron-builder can copy the
// files directly without renaming a freshly extracted Windows directory.
if (process.platform === 'win32' && process.arch === 'x64' && !hasElectronDist) {
  const electronDist = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
  if (fs.existsSync(path.join(electronDist, 'electron.exe'))) {
    args.push(`--config.electronDist=${electronDist}`);
  }
}

const builder = require.resolve('electron-builder/cli.js');
const result = spawnSync(process.execPath, [builder, ...args, ...extraArgs], { stdio: 'inherit' });
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
