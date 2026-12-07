const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { publishMergedOutputAsync } = require('./merge-runner');

const TEXT_KINDS = ['comments', 'danmaku', 'reviews'];

function availableMergeOutput(directory, basename) {
  for (let number = 1; ; number++) {
    const stem = path.join(directory, number === 1 ? basename : `${basename} (${number})`);
    const paths = [`${stem}.mp4`, ...TEXT_KINDS.map(kind => `${stem}.${kind}.json`)];
    if (paths.every(file => !fs.lstatSync(file, { throwIfNoEntry: false }))) return paths[0];
  }
}

async function readText(file, kind, seriesId, index) {
  try {
    const stat = await fsp.lstat(file);
    if (!stat.isFile()) return null;
    const doc = JSON.parse(await fsp.readFile(file, 'utf8'));
    if (doc?.kind !== kind || String(doc.series_id) !== seriesId || !Array.isArray(doc.items)
      || (index != null && Number(doc.episode_index) !== index)) return null;
    return doc;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function publishJson(file, document, checkOutput) {
  const temporary = path.join(path.dirname(file), `.merge-text-${randomUUID()}.tmp`);
  checkOutput();
  const handle = await fsp.open(temporary, 'wx', 0o600);
  try {
    try { await handle.writeFile(JSON.stringify(document, null, 2) + '\n'); }
    finally { await handle.close(); }
    checkOutput();
    await publishMergedOutputAsync(temporary, file);
  } finally {
    await fsp.unlink(temporary).catch(() => {});
  }
}

async function mergeTextExports({ output, ordered, durations = [], seriesId, seriesTitle, reviewPaths, checkOutput }) {
  const stem = output.slice(0, -4);
  const common = { series_id: seriesId, series_title: seriesTitle };
  const offsets = [];
  let offset = 0;
  for (const duration of durations) {
    offsets.push(offset);
    offset += Math.round(duration * 1e6);
  }
  let failures = 0;
  const load = async (file, kind, index) => {
    try { return await readText(file, kind, seriesId, index); }
    catch (_) { failures++; return null; }
  };
  const documents = {};
  for (const kind of ['comments', 'danmaku']) {
    const items = [], episodes = [];
    for (const [i, episode] of ordered.entries()) {
      const index = episode.vid_index;
      const source = episode.path.replace(/\.mp4$/i, `.${kind}.json`);
      if (source === episode.path) continue;
      const doc = await load(source, kind, index);
      if (!doc) continue;
      if (kind === 'danmaku' && !Number.isFinite(offsets[i])) { failures++; continue; }
      episodes.push({ episode_index: index, episode_id: doc.episode_id, partial: doc.partial === true });
      for (const entry of doc.items) {
        if (!entry || typeof entry !== 'object') continue;
        const item = { ...entry, episode_index: index, episode_id: doc.episode_id };
        if (kind === 'danmaku') {
          if (!Number.isFinite(entry.time) || entry.time < 0) continue;
          item.episode_time = entry.time;
          item.time = (offsets[i] + Math.round(entry.time * 1e6)) / 1e6;
        }
        items.push(item);
      }
    }
    if (episodes.length) {
      if (kind === 'danmaku') items.sort((a, b) => a.time - b.time);
      documents[kind] = { kind, ...common, episodes,
        partial: episodes.length < ordered.length || episodes.some(episode => episode.partial), items };
    }
  }
  for (const file of reviewPaths) {
    const doc = await load(file, 'reviews');
    if (doc) { documents.reviews = doc; break; }
  }
  let written = 0;
  for (const [kind, document] of Object.entries(documents)) {
    try { await publishJson(`${stem}.${kind}.json`, document, checkOutput); written++; }
    catch (_) { failures++; }
  }
  return { written, failures };
}

module.exports = { availableMergeOutput, mergeTextExports };
