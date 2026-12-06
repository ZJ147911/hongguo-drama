// Resolve one real episode directly through the packaged Windows SDK helper.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const root = path.resolve(__dirname, '..');
const cliArgs = process.argv.slice(2);
const allowUnavailable = cliArgs.includes('--allow-material-unavailable');
const executable = path.resolve(cliArgs.find(arg => !arg.startsWith('--')) || path.join(root,
  'build/sdk-playback/win32-x64/hongguo-sdk-playback.exe'));
const rangeRetryDelays = [2000, 5000];

async function main() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  assert(fs.statSync(executable).isFile());
  const native = require('../src/native/hongguo');
  const seriesId = process.env.HONGGUO_SDK_ACCEPTANCE_SERIES_ID || '7690112243203050521';
  const series = await native.fetchEpisodeList(seriesId);
  const episode = series.episodes.find(item => !item.locked);
  assert(episode, 'No unlocked real episode for Windows SDK verification');
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'hongguo-sdk-verify-'));
  try {
    const contentType = ['1001', '1004'].includes(String(episode.content_type || series.content_type))
      ? String(episode.content_type || series.content_type) : '1004';
    const args = ['--video', String(episode.vid), '--cache', cache];
    if (contentType !== '1004') args.push('--content-type', contentType);
    for (let attempt = 0; ; attempt++) {
      const result = spawnSync(executable, args, {
        encoding: 'utf8', timeout: 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
      });
      let payload;
      try { payload = JSON.parse(result.stdout); } catch {}
      if (result.status === 0 && payload?.ok === true && payload.model && typeof payload.userAgent === 'string') {
        console.log(JSON.stringify({
          passed: true, seriesId: String(series.series_id), episode: episode.vid_index,
          vid: String(episode.vid), contentType, hasVideoList: !!payload.model.video_list, attempts: attempt + 1,
        }));
        return;
      }
      // Retry only the CDN range response. The helper still verifies each input's digest.
      const retryDelay = rangeRetryDelays[attempt];
      const rangeUnavailable = result.status === 1 && payload?.ok === false && payload.stage === 'assets'
        && payload.error === 'SdkAssetsError: sdk-material-range-unavailable';
      if (rangeUnavailable) {
        if (retryDelay) {
          console.warn(`SDK material range unavailable on attempt ${attempt + 1}; retrying in ${retryDelay / 1000}s`);
          await delay(retryDelay);
          continue;
        }
        if (allowUnavailable) {
          console.log(JSON.stringify({ passed: false, skipped: true, stage: 'assets', attempts: attempt + 1,
            reason: 'sdk-material-range-unavailable' }));
          console.warn('SDK resolution was not verified because the material CDN did not serve the required ranges. Real packaged App download and playback must still pass.');
          return;
        }
      }
      throw new Error(JSON.stringify({
        seriesId: String(series.series_id), episode: episode.vid_index, contentType, attempts: attempt + 1,
        status: result.status, signal: result.signal || null, stage: payload?.stage || '',
        error: payload?.error || result.error?.code || String(result.stderr || '').replace(/\s+/g, ' ').trim().slice(0, 1200),
      }));
    }
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
