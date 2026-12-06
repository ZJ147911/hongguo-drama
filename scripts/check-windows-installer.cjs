// Install only on disposable GitHub Windows CI; --config is safe on any host.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const semver = require('semver');
const pkg = require('../package.json');
const root = path.resolve(__dirname, '..');
const releaseVersion = pkg.version.replace(/^(\d+\.\d+)\.0$/, '$1');
const setupName = `hongguo-downloader-${releaseVersion}-win-x64-setup.exe`;

function checkConfig() {
  const lock = require('../package-lock.json');
  assert(semver.valid(pkg.version), 'Release candidate must have a valid version');
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(pkg.dependencies['electron-updater'], '6.8.9');
  assert.deepEqual(pkg.build.publish, { provider: 'github', owner: 'jackotom', repo: 'hongguo-drama' });
  assert.equal(pkg.build.nsis.artifactName.replace('${version}', pkg.version).replace('${ext}', 'exe'), setupName);
  assert.equal(pkg.build.portable.artifactName.replace('${version}', pkg.version), '${productName}-' + releaseVersion + '-便携版.${ext}');
  assert(pkg.build.mac.target.some(target => target.target === 'zip' && target.arch.includes('arm64') && target.arch.includes('x64')));
  assert(pkg.build.mac.extraResources.some(resource => resource.from === 'build/app-update.yml' && resource.to === 'app-update.yml'), 'Mac directory builds must carry updater configuration');
  assert.notEqual(pkg.build.win.verifyUpdateCodeSignature, false);
}

checkConfig();
if (process.argv.includes('--config')) console.log('Release configuration: PASS');
else runInstallerCheck().catch(error => { console.error(error.stack); process.exitCode = 1; });

function findPreviousRelease(releases, candidateVersion) {
  const candidates = [];
  for (const release of releases) {
    if (release.draft || release.prerelease) continue;
    const tag = /^v(\d+\.\d+)(\.\d+)?$/.exec(release.tag_name);
    if (!tag) continue;
    const version = semver.valid(tag[1] + (tag[2] || '.0'));
    if (version && semver.lt(version, candidateVersion)) candidates.push({ release, version });
  }
  candidates.sort((a, b) => semver.rcompare(a.version, b.version));
  const previous = candidates[0];
  if (!previous) return null;

  const { release, version } = previous;
  const publicVersion = version.replace(/^(\d+\.\d+)\.0$/, '$1');
  const names = [publicVersion, version].map(value => `hongguo-downloader-${value}-win-x64-setup.exe`);
  const assets = release.assets.filter(asset => names.includes(asset.name) && asset.state === 'uploaded');
  assert.equal(assets.length, 1, `Previous release ${release.tag_name} must have one Windows x64 NSIS installer`);
  const [asset] = assets;
  assert(Number.isSafeInteger(asset.id) && asset.id > 0 && Number.isSafeInteger(asset.size) && asset.size > 0,
    `Invalid installer size or ID for ${release.tag_name}`);
  assert.match(asset.digest || '', /^sha256:[0-9a-f]{64}$/, `Missing SHA256 for ${release.tag_name} installer`);
  return { tag: release.tag_name, version, assetId: asset.id, size: asset.size, sha256: asset.digest.slice(7) };
}

async function runInstallerCheck() {
  assert.equal(process.platform, 'win32', 'Installer check requires Windows');
  assert.equal(process.arch, 'x64');
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Only run on disposable GitHub Actions runners');
  const { execFileSync, spawn } = require('node:child_process');
  const repository = process.env.GITHUB_REPOSITORY || '';
  assert.match(repository, /^[\w.-]+\/[\w.-]+$/, 'GitHub Actions repository is required');
  const yaml = require('js-yaml');
  const out = path.join(root, 'dist/windows-verification');
  fs.mkdirSync(out, { recursive: true });
  const result = { version: pkg.version, sourceCommit: process.env.GITHUB_SHA, signed: false, checks: [],
    reinstallTested: false, crossVersionUpgradeTested: false, passed: false };
  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'hongguo-installer-'));
  const installDir = path.join(temp, 'installed');
  const profile = path.join(temp, 'profile');
  const mediaDir = path.join(temp, 'downloads');
  const setup = path.join(root, 'dist', setupName);
  const exe = path.join(installDir, pkg.build.productName + '.exe');
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  let child, socket, sequence = 0;
  const pending = new Map();

  function stopApp() {
    socket?.close(); socket = null;
    if (child?.pid) {
      try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
    }
    child = null;
  }

  async function quitAppNormally() {
    const appProcess = child;
    assert(appProcess && appProcess.exitCode === null && appProcess.signalCode === null, 'Application must still be running before normal quit');
    let timer, onExit;
    const exited = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Installed application did not quit normally within 15 seconds')), 15000);
      onExit = (code, signal) => code === 0 && signal === null
        ? resolve()
        : reject(new Error(`Installed application exited abnormally: code=${code}, signal=${signal}`));
      appProcess.once('exit', onExit);
    });
    try {
      // Closing destroys this context, so only process exit can reliably acknowledge the request.
      socket.send(JSON.stringify({ id: ++sequence, method: 'Runtime.evaluate', params: { expression: 'window.close()' } }));
      await exited;
      socket?.close(); socket = null;
      child = null;
    } finally {
      clearTimeout(timer);
      appProcess.removeListener('exit', onExit);
    }
  }

  function install(installer = setup) {
    // /D must be the final NSIS argument; this path belongs only to this CI run.
    execFileSync(installer, ['/S', '/currentuser', '/D=' + installDir], { timeout: 120000, windowsHide: true, stdio: 'pipe' });
    assert(fs.existsSync(exe), 'NSIS did not install the application at the isolated destination');
  }

  function installedAppSha256() {
    return createHash('sha256').update(fs.readFileSync(path.join(installDir, 'resources/app.asar'))).digest('hex');
  }

  function evaluate(expression) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('Installer renderer check timed out')); }, 15000);
      pending.set(id, message => {
        clearTimeout(timer);
        if (message.error || message.result?.exceptionDetails) reject(new Error(JSON.stringify(message.error || message.result.exceptionDetails)));
        else resolve(message.result.result.value);
      });
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });
  }

  async function launch(expectedVersion = pkg.version) {
    child = spawn(exe, ['--mute-audio', '--user-data-dir=' + profile, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=9440'], { stdio: 'ignore' });
    let launchError;
    child.once('error', error => { launchError = error; });
    let target;
    for (let i = 0; i < 150 && !target; i++) {
      if (launchError) throw launchError;
      try { target = (await (await fetch('http://127.0.0.1:9440/json')).json()).find(item => item.type === 'page' && item.url.startsWith('file:')); } catch {}
      if (!target) await delay(200);
    }
    assert(target, 'Installed application did not open its renderer');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      const callback = pending.get(message.id);
      if (callback) { pending.delete(message.id); callback(message); }
    });
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    for (let i = 0; i < 100; i++) {
      if (await evaluate('Boolean(window.electronAPI && document.querySelector("#root")?.children.length)')) break;
      await delay(100);
    }
    assert(await evaluate('document.querySelector("#root").children.length > 0'));
    const actualVersion = (await evaluate('window.electronAPI.getAppInfo()')).version;
    assert.equal(actualVersion, expectedVersion, 'Running installed application must report the expected version');
    result.checks.push(`Installed executable reports ${actualVersion}`);
    assert.equal((await evaluate('window.electronAPI.getSettings()')).root, mediaDir);
  }

  try {
    const metadata = yaml.load(fs.readFileSync(path.join(root, 'dist/latest.yml'), 'utf8'));
    assert.equal(metadata.version, pkg.version);
    assert.equal(metadata.path, setupName);
    assert.equal(metadata.files.length, 1, 'Windows updater must offer only the NSIS installer');
    const file = metadata.files[0];
    assert.equal(file.url, setupName);
    const digest = createHash('sha512').update(fs.readFileSync(setup)).digest('base64');
    assert.equal(file.sha512, digest);
    assert.equal(metadata.sha512, digest);
    assert.equal(file.size, fs.statSync(setup).size);
    result.checks.push('latest.yml points to the exact NSIS filename, version, size and SHA512');
    result.authenticode = execFileSync('pwsh.exe', ['-NoProfile', '-Command', '(Get-AuthenticodeSignature -LiteralPath $env:HONGGUO_VERIFY_EXE).Status.ToString()'], { encoding: 'utf8', env: { ...process.env, HONGGUO_VERIFY_EXE: setup } }).trim();
    assert.equal(result.authenticode, 'NotSigned');
    fs.mkdirSync(profile); fs.mkdirSync(mediaDir);
    const retainedFile = path.join(mediaDir, 'retained-download.txt');
    fs.writeFileSync(retainedFile, 'Existing download must survive installation');
    const isolatedSettings = { root: mediaDir, watch_updates_enabled: false, watch_sequels_enabled: false, app_updates_enabled: false };
    const historyId = '990000000001';
    fs.writeFileSync(path.join(profile, 'data.json'), JSON.stringify({
      settings: isolatedSettings,
      series: [{ series_id: historyId, series_title: 'Installer retention verification', total: 2, episodes: [] }],
    }));
    const releases = JSON.parse(execFileSync('gh', ['api', '--paginate', '--slurp',
      `repos/${repository}/releases?per_page=100`], { encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024 })).flat();
    const previous = findPreviousRelease(releases, pkg.version);
    let initialSetup = setup;
    if (previous) {
      initialSetup = path.join(temp, 'previous-setup.exe');
      const output = fs.openSync(initialSetup, 'wx');
      try {
        execFileSync('gh', ['api', `repos/${repository}/releases/assets/${previous.assetId}`, '-H', 'Accept: application/octet-stream'],
          { timeout: 120000, windowsHide: true, stdio: ['ignore', output, 'pipe'] });
      } finally {
        fs.closeSync(output);
      }
      assert.equal(fs.statSync(initialSetup).size, previous.size, `Installer size mismatch for ${previous.tag}`);
      const verifiedSha256 = createHash('sha256').update(fs.readFileSync(initialSetup)).digest('hex');
      assert.equal(verifiedSha256, previous.sha256, `Installer SHA256 mismatch for ${previous.tag}`);
      result.previousInstaller = { ...previous, verifiedSha256 };
    }
    const mode = previous ? `upgrade from ${previous.version}` : 'reinstall using the candidate installer';
    console.log(`Windows NSIS verification: ${mode}`);
    install(initialSetup);
    const initialAppSha256 = installedAppSha256();
    await launch(previous?.version || pkg.version);
    assert.equal((await evaluate('(async () => { const settings = await window.electronAPI.getSettings(); return window.electronAPI.saveSettings({ ...settings, download_quality: "1080p" }); })()')).success, true);
    assert.equal((await evaluate(`window.electronAPI.savePlaybackPosition(${JSON.stringify(historyId)}, 2, 37.5)`)).success, true);
    assert.equal(await evaluate('localStorage.setItem("hongguo-installer-smoke", "retained"); localStorage.getItem("hongguo-installer-smoke")'), 'retained');
    const oldHistory = (await evaluate('window.electronAPI.getWatchHistory()')).results;
    assert.equal(oldHistory.length, 1);
    assert.equal(oldHistory[0].series_id, historyId);
    assert.equal(oldHistory[0].currentTime, 37.5);
    await quitAppNormally();
    install();
    result.candidateAppSha256 = installedAppSha256();
    if (previous) {
      assert.notEqual(result.candidateAppSha256, initialAppSha256, 'The candidate must replace the previous application archive');
    } else {
      assert.equal(result.candidateAppSha256, initialAppSha256, 'Both installs must use the same candidate application archive');
    }
    const updateConfig = yaml.load(fs.readFileSync(path.join(installDir, 'resources/app-update.yml'), 'utf8'));
    for (const [key, value] of Object.entries(pkg.build.publish)) assert.equal(updateConfig[key], value);
    await launch();
    assert.equal((await evaluate('window.electronAPI.getSettings()')).download_quality, '1080p');
    assert.equal(await evaluate('localStorage.getItem("hongguo-installer-smoke")'), 'retained');
    const upgradedHistory = (await evaluate('window.electronAPI.getWatchHistory()')).results;
    assert.equal(upgradedHistory.length, oldHistory.length, 'Installation must retain every history row');
    for (const oldRecord of oldHistory) {
      const current = upgradedHistory.find(item => item.series_id === oldRecord.series_id);
      assert.ok(current, 'Installation must retain the same history series');
      for (const [key, value] of Object.entries(oldRecord)) assert.deepEqual(current[key], value, `Installation must retain history ${key}`);
      assert.equal(current.completed, false, 'An unfinished episode remains unfinished');
    }
    assert.equal(fs.readFileSync(retainedFile, 'utf8'), 'Existing download must survive installation');
    await quitAppNormally();
    result.reinstallTested = !previous;
    result.crossVersionUpgradeTested = Boolean(previous);
    result.checks.push(`Candidate NSIS ${mode} retains settings, viewing history, local storage and existing download`);
    result.passed = true;
    console.log(`Windows NSIS smoke: PASS (${mode})`);
  } catch (error) {
    result.error = error.stack;
    throw error;
  } finally {
    stopApp();
    fs.writeFileSync(path.join(out, 'installer-result.json'), JSON.stringify(result, null, 2) + '\n');
  }
}
