// No network, browser, media or real timers. Run: node scripts/check-download-manager.cjs [name].
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

function mount(api = {}, props = {}) {
  const slots = [], effects = [], cleanups = [], events = new Map(), timers = new Map();
  let cursor = 0, tree, timerId = 0, writes = 0, dialogOpen;
  const changed = (old, deps) => !old || deps.some((d, i) => !Object.is(d, old[i]));
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState: initial => { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { writes++; slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; },
    useRef: initial => { const i = cursor++; return slots[i] ||= { current: initial }; },
    useMemo: (fn, deps) => { const i = cursor++; if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { deps, value: fn() }; return slots[i].value; },
    useCallback: (fn, deps) => react.useMemo(() => fn, deps),
    useEffect: (fn, deps) => { const i = cursor++; if (changed(slots[i], deps)) { slots[i] = deps; effects.push(() => { cleanups[i]?.(); cleanups[i] = fn(); }); } },
  };
  const defaults = { getDownloadTasks: async () => [], getSeriesList: async () => [], getMergeTasks: async () => [], getQueueStatus: async () => ({ active: 0, queued: 0, maxConcurrent: 3 }) };
  const window = { electronAPI: new Proxy({ ...defaults, ...api }, { get: (obj, key) => obj[key] || (key.startsWith('on') ? fn => { events.set(key, fn); return () => events.delete(key); } : async () => ({ success: true })) }) };
  const setTimer = (fn, delay, interval = false) => { const id = ++timerId; timers.set(id, { fn, delay, interval }); return id; };
  const module = { exports: {} };
  vm.runInNewContext(transformSync(fs.readFileSync(`${__dirname}/../src/components/DownloadManager.jsx`, 'utf8'), { loader: 'jsx', format: 'cjs' }).code, {
    module, exports: module.exports, require: name => name === '../i18n' ? { t: require('../src/i18n/translator.mjs').formatMessage, useLanguage() {}, getLanguage: () => 'zh-CN' } : name === 'react' ? react : name === './useDialogKeyboard' ? open => { dialogOpen = open; } : name === '../native/season-title.mjs' ? require('../src/native/season-title.mjs') : {}, window,
    document: { querySelector: () => null }, console, setTimeout: (fn, delay) => setTimer(fn, delay), clearTimeout: id => timers.delete(id), setInterval: (fn, delay) => setTimer(fn, delay, true), clearInterval: id => timers.delete(id),
  });
  const render = () => { cursor = 0; tree = module.exports.default(props); effects.splice(0).forEach(fn => fn()); };
  const nodes = () => { const out = []; const walk = n => { if (!n || typeof n !== 'object') return; out.push(n); n.children?.forEach(walk); }; walk(tree); return out; };
  const textOf = n => typeof n === 'string' || typeof n === 'number' ? String(n) : n?.children?.map(textOf).join('') || '';
  const find = predicate => nodes().find(predicate);
  render();
  return {
    render, find, nodes, text: () => textOf(tree), button: label => find(n => n.type === 'button' && textOf(n).includes(label)),
    flush: async () => { for (let i = 0; i < 25; i++) { await Promise.resolve(); render(); } },
    advance: ms => { for (const [id, timer] of [...timers]) if (timer.delay <= ms && timers.has(id)) { if (!timer.interval) timers.delete(id); timer.fn(); } },
    emit: (name, data) => events.get(name)?.(data), setProps: next => { props = { ...props, ...next }; render(); },
    writes: () => writes, dialogOpen: () => dialogOpen, intervals: () => [...timers.values()].filter(t => t.interval).length,
    unmount: () => cleanups.forEach(fn => fn?.()),
  };
}
const task = (i, status = 'downloading') => ({ id: `t${i}`, title: `第${i}集`, status, progress: 0, startTime: i, hongguoInfo: { series_id: 'A', vid_index: i } });
const rows = ui => ui.nodes().filter(n => n.type === 'button' && n.props.className?.startsWith('ep-chip '));
const runningMerge = () => ({ id: 'm', status: 'running', total: 2, done: 0, progress: 0, seriesTitle: 'A', startTime: Date.now() });

(async () => {
  let failures = 0, passed = 0;
  const test = async (name, fn) => { if (process.argv[2] && !new RegExp(process.argv[2]).test(name)) return; try { await fn(); passed++; } catch (error) { failures++; console.error(`FAIL ${name}: ${error.stack}`); } };
  await test('project sort uses numeric seasons and whole-project selection stays with task IDs', async () => {
    const taskOf = (season, title, episode, status, startTime) => ({
      ...task(episode, status), id: `${season}-${episode}`, title: `${title} 第${episode}集`, startTime,
      hongguoInfo: { series_id: season, series_title: title, vid_index: episode },
    });
    const ui = mount({ getDownloadTasks: async () => [
      taskOf('33', '太玄胎珠传第三十三季', 1, 'stopped', 50),
      taskOf('2', '太玄胎珠传第贰季', 2, 'stopped', 10),
      taskOf('6', '太玄胎珠传第六季', 1, 'downloading', 30),
      taskOf('2', '太玄胎珠传第贰季', 1, 'stopped', 20),
    ] });
    await ui.flush();
    const titles = () => ui.nodes().filter(node => node.props.className === 'dm-episode-title').map(node => node.props.title);
    const order = ['太玄胎珠传第贰季', '太玄胎珠传第六季', '太玄胎珠传第三十三季'];
    const selectProject = title => ui.find(node => node.props['aria-label'] === `选择《${title}》的全部未下载任务`);
    const sort = value => {
      ui.find(node => node.props.className?.includes('dm-project-sort-select')).props.onChange({ target: { value } });
      ui.render();
    };
    const checkedRows = () => rows(ui).filter(node => node.props['aria-pressed']).map(node => node.props['aria-label']);
    assert.deepEqual(titles(), order);
    assert.match(rows(ui)[0].props['aria-label'], /第贰季 第1集/);
    assert.ok(ui.nodes().filter(node => node.props.className === 'dm-project-episodes').every(node => node.props.hidden));
    selectProject(order[0]).props.onChange({ target: { checked: true } });
    selectProject(order[2]).props.onChange({ target: { checked: true } });
    ui.render();
    assert.equal(checkedRows().length, 3);
    sort('title-desc');
    assert.deepEqual(titles(), [...order].reverse());
    assert.equal(checkedRows().length, 3);
    sort('recent');
    assert.deepEqual(titles(), [order[2], order[1], order[0]]);
    sort('status');
    assert.deepEqual(titles(), [order[1], order[2], order[0]]);

    rows(ui).find(node => node.props['aria-label'].includes('第贰季 第1集')).props.onClick();
    ui.render();
    const partlySelected = {};
    selectProject(order[0]).props.ref(partlySelected);
    assert.equal(partlySelected.indeterminate, true);
    assert.equal(checkedRows().length, 2);
    selectProject(order[0]).props.onChange({ target: { checked: false } });
    ui.render();
    assert.equal(checkedRows().length, 1);
    assert.match(checkedRows()[0], /第三十三季/);
    ui.unmount();
  });
  await test('download management actions are visible in the toolbar', async () => {
    const ui = mount(); await ui.flush();
    const toolbar = ui.find(node => node.props.className === 'dm-toolbar');
    for (const label of ['选中失败项', '清空已完成', '取消选择', '扫描下载目录']) {
      assert.ok(toolbar.children.includes(ui.button(label)), label);
    }
    ui.unmount();
  });
  await test('automatic retry is visible, stoppable and separate from terminal failures', async () => {
    let stopped, retried;
    const ui = mount({getDownloadTasks: async () => [task(1)],
      stopDownload: async id => { stopped = id; return {success:true}; },
      retryTask: async id => { retried = id; return {success:true}; }});
    await ui.flush();
    ui.emit('onDownloadFailed', {id:'t1', error:'网络断开', retryAt:Date.now()+30000, sourceRetries:1});
    ui.advance(250); await ui.flush();
    assert.ok(ui.text().includes('等待重试 1'));
    assert.ok(ui.text().includes('失败/停止 0'));
    assert.equal(ui.button('重试失败').props.disabled, true);
    rows(ui)[0].props.onClick(); ui.render();
    assert.ok(ui.text().includes('自动重试 1/3'));
    const guidance = ui.text();
    assert.match(guidance, /普通故障最多追加 3 次重试，分别等待 10、30、60 秒/);
    assert.match(guidance, /注册拒绝或空响应最多追加 6 轮重试，分别等待 15、30、60、120、300、600 秒/);
    assert.match(guidance, /来源暂不可用时等待 3、8、15 分钟/);
    assert.match(guidance, /等待期间可停止或手动重试/);
    assert.match(guidance, /共享冷却可能让手动重试延后开始/);
    assert.doesNotMatch(guidance, /等待期间可停止或立即重试/);
    const retry = ui.find(n => n.type === 'button' && n.props.title?.includes('手动重试'));
    assert.ok(retry, 'waiting retries should offer a manual retry without promising immediate start');
    assert.ok(!retry.props.title.includes('立即'));
    await retry.props.onClick(); assert.equal(retried, 't1');
    const stop = ui.find(n => n.type === 'button' && n.props.title === '停止自动重试');
    assert.ok(stop); await stop.props.onClick(); assert.equal(stopped, 't1');
    ui.emit('onDownloadFailed', {id:'t1',error:'重试耗尽',retryAt:null,sourceRetries:3});
    ui.advance(250); await ui.flush();
    assert.ok(!ui.text().includes('等待重试 1'));
    assert.ok(ui.text().includes('失败/停止 1'));
    ui.unmount();
  });
  await test('merge selector requests downloaded files and refreshes after completion and deletion', async () => {
    let list = [], options;
    const ui = mount({ getSeriesList: async value => { options = value; return list; }, getDownloadTasks: async () => [task(1, 'completed')], deleteTasksWithFiles: async () => { list = []; return { success: true, count: 1, freed: 120000 }; } });
    await ui.flush(); assert.equal(options?.downloadedOnly, true, 'merge selector must request real local episodes');
    assert.equal(ui.button('合并整部剧'), undefined);
    list = [{ series_id: 'A', series_title: 'Downloaded' }];
    ui.emit('onDownloadCompleted', { id: 't1' }); ui.advance(250); await ui.flush();
    assert.ok(ui.button('合并整部剧'), 'completed downloads must appear immediately');
    rows(ui)[0].props.onClick(); ui.render(); ui.button('删除已选').props.onClick(); ui.render();
    ui.find(n => n.props.className === 'dm-confirm-check').children.find(n => n.type === 'input').props.onChange({ target: { checked: true } }); ui.render();
    await ui.button('删除任务和文件').props.onClick(); await ui.flush();
    assert.equal(ui.button('合并整部剧'), undefined, 'last deleted episode must remove its merge option');
    ui.unmount();
  });
  await test('periodic and task events avoid disk scans; reactivating the page revalidates files', async () => {
    let list = [{ series_id: 'A', series_title: 'A' }, { series_id: 'B', series_title: 'B' }];
    let scans = 0;
    const ui = mount({ getSeriesList: async options => { if (options?.downloadedOnly) scans++; return list; } }); await ui.flush();
    ui.button('合并整部剧').props.onClick(); ui.render(); assert.ok(ui.button('智能快速合并'));
    ui.advance(15000); await ui.flush();
    ui.emit('onDownloadTaskAdded', {}); ui.emit('onDownloadQueueChanged', {}); ui.emit('onDownloadCompleted', { id: 'new' }); ui.advance(250); await ui.flush();
    assert.equal(scans, 1, 'background status changes must not scan the whole library');
    list = [list[1]];
    ui.setProps({ active: false }); ui.setProps({ active: true }); await ui.flush();
    assert.equal(ui.button('智能快速合并'), undefined, 'changed target must close the existing confirmation');
    assert.equal(ui.find(n => n.type === 'h3' && n.props.title === 'B').children[0], 'B'); ui.unmount();
  });
  await test('merge can delete merged source episodes after successful output', async () => {
    let request;
    const ui = mount({
      getSeriesList: async () => [{ series_id: 'A', series_title: 'A' }],
      mergeSeries: async (...args) => {
        request = args;
        return { success: true, count: 2, totalBytes: 240000, totalDuration: 40 };
      },
    });
    await ui.flush();
    ui.button('合并整部剧').props.onClick();
    ui.render();
    const checkbox = ui.find(n => n.type === 'input' && n.props.type === 'checkbox');
    assert.ok(checkbox, 'merge dialog must expose source deletion');
    checkbox.props.onChange({ target: { checked: true } });
    ui.render();
    await ui.button('智能快速合并').props.onClick();
    await ui.flush();
    assert.equal(request[0], 'A');
    assert.equal(request[2].deleteSources, true);
    ui.emit('onMergeCompleted', { cleanedCount: 2, cleanedBytes: 240000, path: '/tmp/A.mp4' });
    ui.render();
    assert.match(ui.text(), /已删除 2 个分集文件/);
    ui.unmount();
  });
  await test('merge source deletion requires a fresh check after cancel', async () => {
    const ui = mount({ getSeriesList: async () => [{ series_id: 'A', series_title: 'A' }] });
    await ui.flush();
    ui.button('合并整部剧').props.onClick();
    ui.render();
    ui.find(n => n.type === 'input' && n.props.type === 'checkbox').props.onChange({ target: { checked: true } });
    ui.render();
    ui.button('取消').props.onClick();
    ui.render();
    ui.button('合并整部剧').props.onClick();
    ui.render();
    assert.equal(ui.find(n => n.type === 'input' && n.props.type === 'checkbox').props.checked, false);
    ui.unmount();
  });
  await test('merge dialog cannot be dismissed while the submission is pending', async () => {
    let finish;
    const ui = mount({
      getSeriesList: async () => [{ series_id: 'A', series_title: 'A' }],
      mergeSeries: () => new Promise(resolve => { finish = resolve; }),
    });
    await ui.flush();
    ui.button('合并整部剧').props.onClick();
    ui.render();
    const pending = ui.button('智能快速合并').props.onClick();
    ui.render();
    ui.find(n => n.props.className === 'player-confirm-mask').props.onClick();
    assert.equal(ui.dialogOpen(), true, 'pending submission must keep the dialog blocking');
    assert.equal(ui.button('取消').props.disabled, true);
    finish({ success: true, count: 1, totalBytes: 120000, totalDuration: 20 });
    await pending;
    await ui.flush();
    assert.equal(ui.dialogOpen(), false);
    ui.unmount();
  });
  await test('merge cleanup removes the emptied series from the selector without reopening it', async () => {
    let list = [{ series_id: 'A', series_title: 'A' }];
    const ui = mount({
      getSeriesList: async options => options?.downloadedOnly ? list : [],
      getDownloadTasks: async () => [],
    });
    await ui.flush();
    assert.ok(ui.button('合并整部剧'));
    list = [];
    ui.emit('onMergeCompleted', { cleanedCount: 2, path: '/tmp/A.mp4' });
    await ui.flush();
    assert.equal(ui.button('合并整部剧'), undefined);
    ui.unmount();
  });
  await test('initial fast snapshot and one deferred file verification stop while hidden', async () => {
    const calls = [];
    let finishVerify;
    const ui = mount({ getDownloadTasks: async options => {
      const verify = options?.verifyFiles === true;
      calls.push(verify);
      if (verify) return new Promise(resolve => { finishVerify = () => resolve([task(1)]); });
      return [task(1)];
    } });
    await ui.flush(); assert.deepEqual(calls, [false], 'the list must render before disk verification');
    ui.advance(1000); await ui.flush(); assert.deepEqual(calls, [false, true], 'file verification must run once after the fast snapshot');
    ui.advance(15000); await ui.flush(); assert.deepEqual(calls, [false, true], 'periodic polling must not supersede an in-flight verification');
    finishVerify(); await ui.flush();
    rows(ui)[0].props.onClick(); ui.render();
    ui.find(n => n.props.title?.startsWith('删除任务')).props.onClick(); ui.render(); assert.equal(ui.dialogOpen(), true);
    ui.setProps({ active: false }); const before = calls.length; ui.advance(20000); await ui.flush();
    assert.equal(ui.intervals(), 0); assert.equal(calls.length, before); assert.equal(ui.dialogOpen(), false);
    const writes = ui.writes(); ui.emit('onDownloadProgress', { id: 't1', progress: 98 }); ui.advance(250); await ui.flush();
    assert.equal(ui.writes(), writes, 'hidden page must ignore high frequency task events'); ui.unmount();
  });
  await test('reactivation refreshes newly registered series and removes stale selection', async () => {
    let list = [{ series_id: 'A', series_title: 'Old' }];
    const ui = mount({ getSeriesList: async () => list }); await ui.flush();
    ui.setProps({ active: false }); list = [{ series_id: 'B', series_title: 'New' }]; ui.setProps({ active: true }); await ui.flush();
    assert.equal(ui.find(n => n.type === 'h3' && n.props.title === 'New').children[0], 'New');
    assert.ok(!ui.text().includes('Old')); ui.unmount();
  });
  await test('progress events coalesce into one task update and keep the latest value', async () => {
    const ui = mount({ getDownloadTasks: async () => [task(1)] }); await ui.flush(); const before = ui.writes();
    for (let progress = 1; progress <= 80; progress++) ui.emit('onDownloadProgress', { id: 't1', progress });
    assert.equal(ui.writes(), before, 'progress must wait for one short batch'); ui.advance(250); await ui.flush();
    assert.equal(ui.writes() - before, 1);
    assert.equal(rows(ui)[0].children.find(n => n?.props?.className === 'ep-progress').props.style.width, '80%');
    ui.unmount();
  });
  await test('select-all covers the full grid and clears every selection', async () => {
    const ui = mount({ getDownloadTasks: async () => Array.from({ length: 205 }, (_, i) => task(i + 1, 'completed')) }); await ui.flush();
    const all = ui.button('全选'); assert.ok(all, 'select-all must be visible beside task counts'); all.props.onClick(); ui.render();
    assert.ok(ui.text().includes('已选 205 项'));
    assert.equal(rows(ui).length, 205); assert.ok(rows(ui).every(r => r.props['aria-pressed']));
    ui.button('取消全选').props.onClick(); ui.render(); assert.ok(rows(ui).every(r => !r.props['aria-pressed'])); assert.equal(ui.button('删除已选').props.disabled, true);
    rows(ui)[0].props.onClick(); ui.render(); ui.button('全选').props.onClick(); ui.render(); assert.ok(ui.text().includes('已选 205 项')); ui.unmount();
  });
  await test('series filter scopes rows, counts, selection and batch retry', async () => {
    let retried = [];
    const item = (series, title, index, status) => ({
      id:`${series}-${index}`, title:`${title} 第${index}集`, status, progress:0, startTime:index,
      hongguoInfo:{ series_id:series, series_title:title, vid_index:index },
    });
    const list = [
      ...Array.from({ length:105 }, (_, i) => item('A', '长剧 A', i + 1, i < 2 ? 'failed' : 'completed')),
      item('B', '短剧 B', 1, 'failed'),
      item('B', '短剧 B', 2, 'stopped'),
    ];
    const ui = mount({
      getDownloadTasks: async () => list,
      retryTasks: async ids => { retried = ids; return { success:true, count:ids.length }; },
    });
    await ui.flush();
    const filter = ui.find(n => n.type === 'select' && n.props.className?.includes('dm-series-select'));
    assert.ok(filter, 'multi-series downloads must expose a series filter');
    filter.props.onChange({ target:{ value:'series:A' } }); ui.render();
    assert.ok(rows(ui).some(node => node.props['aria-label'].startsWith('长剧 A 第1集 ·')));
    assert.equal(rows(ui).length, 105);
    assert.ok(ui.text().includes('共 105 项'));
    assert.equal(ui.button('重试失败 (2)').props.disabled, false);
    await ui.button('重试失败 (2)').props.onClick(); await ui.flush();
    assert.deepEqual(retried.sort(), ['A-1', 'A-2']);

    ui.setProps({}); ui.render();
    const scoped = ui.find(n => n.type === 'select' && n.props.className?.includes('dm-series-select'));
    scoped.props.onChange({ target:{ value:'series:B' } }); ui.render();
    assert.ok(rows(ui).some(node => node.props['aria-label'].startsWith('短剧 B 第1集 ·')));
    assert.equal(rows(ui).length, 2);
    assert.ok(ui.text().includes('共 2 项'));
    assert.equal(ui.button('重试失败 (2)').props.disabled, false);
    ui.unmount();
  });
  await test('all-drama pause remains available and global when the selected series is complete', async () => {
    let paused = 0;
    const stopped = [];
    const item = (series, title, index, status, extra = {}) => ({
      id:`${series}-${index}`, title:`${title} 第${index}集`, status, progress:0, startTime:index,
      hongguoInfo:{ series_id:series, series_title:title, vid_index:index }, ...extra,
    });
    const ui = mount({
      getDownloadTasks: async () => [
        item('A', '已完成剧 A', 1, 'completed'),
        item('B', '下载中剧 B', 1, 'downloading'),
        item('B', '下载中剧 B', 2, 'failed', { retryAt:Date.now() + 30000 }),
      ],
      pauseAll: async () => { paused++; return { success:true, count:2 }; },
      stopDownload: async id => { stopped.push(id); return { success:true }; },
    });
    await ui.flush();
    const filter = ui.find(n => n.type === 'select' && n.props.className?.includes('dm-series-select'));
    filter.props.onChange({ target:{ value:'series:A' } }); ui.render();
    const pause = ui.button('全部暂停');
    const start = ui.button('全部开始');
    assert.ok(!pause.props.disabled, 'a complete selected series must not disable the all-drama pause button');
    assert.match(start.props.title, /所有剧/);
    assert.match(pause.props.title, /所有剧/);
    await pause.props.onClick(); await ui.flush();
    assert.equal(paused, 1, 'pause must use the global pauseAll IPC');
    assert.deepEqual(stopped, [], 'pause must not target only the filtered tasks');
    ui.unmount();
  });
  await test('merge task list submits multiple seasons independently of download selection', async () => {
    let submitted, queued = [], staleMain = true;
    const history = [
      { id: 'done', seriesId: 'D', status: 'completed', outputAvailable: true, total: 10, seriesTotal: 10 },
      { id: 'partial', seriesId: 'A', status: 'completed', outputAvailable: true, total: 8, seriesTotal: 10 },
      { id: 'missing', seriesId: 'B', status: 'completed', outputAvailable: false, total: 10, seriesTotal: 10 },
    ];
    const ui = mount({
      getSeriesList: async () => [
        { series_id: 'B', series_title: '太玄第十季' },
        { series_id: 'A', series_title: '太玄第二季' },
        { series_id: 'C', series_title: '太玄第十一季', hasDownloadedEpisodes: false },
        { series_id: 'D', series_title: '太玄第十二季', total: 10 },
      ],
      getMergeTasks: async () => [...queued, ...history],
      enqueueMergeSeries: async (ids, options) => {
        if (staleMain) throw new Error("No handler registered for 'enqueue-merge-series'");
        submitted = { ids: Array.from(ids), options };
        queued = [{ id: 'q', seriesId: 'B', seriesTitle: '太玄第十季', status: 'queued' },
          { id: 'r', seriesId: 'A', seriesTitle: '太玄第二季', status: 'running' }];
        return { success: true, count: 2 };
      },
      deleteMergeTask: async id => {
        queued = queued.filter(task => task.id !== id);
        return { success: true };
      },
    });
    await ui.flush();
    ui.button('合并任务').props.onClick();
    ui.render();
    const choices = () => ui.nodes().filter(node => node.props.className === 'dm-merge-queue-choice');
    assert.deepEqual(choices().map(node => node.children[1].children[0]), ['太玄第二季', '太玄第十季', '太玄第十二季']);
    const merged = choices()[2];
    assert.equal(merged.props['data-unavailable'], true);
    assert.equal(merged.children[0].props.disabled, true);
    assert.equal(merged.children[0].props.checked, false);
    assert.equal(merged.children[2].children[0], '已合并');
    assert.ok(choices().slice(0, 2).every(node => !node.children[0].props.disabled));
    assert.equal(ui.button('加入合并队列').props.disabled, true);
    choices().slice(0, 2).forEach(node => node.children[0].props.onChange({ target: { checked: true } }));
    ui.render();
    await ui.button('加入合并队列 (2)').props.onClick();
    await ui.flush();
    assert.ok(ui.text().includes('合并队列尚未加载，请重启应用后重试。'));
    staleMain = false;
    await ui.button('加入合并队列 (2)').props.onClick();
    await ui.flush();
    assert.deepEqual(submitted.ids, ['A', 'B']);
    assert.equal(submitted.options.compatible, false);
    assert.ok(choices().every(node => node.children[0].props.disabled));
    assert.ok(ui.text().includes('等待合并'));
    await ui.find(node => node.props.title === '移出队列').props.onClick();
    await ui.flush();
    assert.ok(!ui.text().includes('等待合并'));
    ui.unmount();
  });
  await test('whole-series merge needs no checked tasks and identifies its series', async () => {
    let sent;
    const ui = mount({ getDownloadTasks: async () => [task(1, 'completed'), task(2, 'completed')], getSeriesList: async () => [{ series_id: 'A', series_title: '整部示例剧' }], mergeSeries: async (...args) => { sent = args; return { success: true, count: 2, totalBytes: 1000 }; } }); await ui.flush();
    assert.ok(rows(ui).every(row => row.props['aria-pressed'] === false));
    const merge = ui.button('合并整部剧'); assert.ok(merge); assert.equal(!!merge.props.disabled, false);
    merge.props.onClick(); ui.render(); assert.ok(ui.text().includes('《整部示例剧》')); assert.ok(ui.text().includes('全部已下载分集'));
    await ui.button('智能快速合并').props.onClick(); await ui.flush(); assert.equal(sent[0], 'A'); assert.equal(sent[2].compatible, false); ui.unmount();
  });
  await test('download sections and merge status follow the selected project', async () => {
    const tasks = [
      { ...task(1, 'completed'), hongguoInfo: { series_id: 'A', series_title: '甲剧', vid_index: 1 } },
      { ...task(2, 'pending'), hongguoInfo: { series_id: 'A', series_title: '甲剧', vid_index: 2 } },
      { ...task(3, 'completed'), hongguoInfo: { series_id: 'B', series_title: '乙剧', vid_index: 1 } },
      { ...task(4, 'stopped'), hongguoInfo: { series_id: 'C', series_title: '丙剧', vid_index: 1 } },
      { ...task(5, 'failed'), hongguoInfo: { series_id: 'A', series_title: '甲剧', vid_index: 3 } },
      { ...task(6, 'failed'), retryAt: Date.now() + 10000, hongguoInfo: { series_id: 'A', series_title: '甲剧', vid_index: 4 } },
    ];
    let submitted;
    const ui = mount({
      getDownloadTasks: async () => tasks,
      getSeriesList: async options => [
        { series_id: 'B', series_title: '乙剧', total: 1 },
        { series_id: 'A', series_title: '甲剧', total: 6,
          ...(options?.downloadSummary ? { untrackedEpisodeIndexes: [5] } : {}) },
        { series_id: 'C', series_title: '丙剧', total: 3, hasDownloadedEpisodes: false },
      ],
      getMergeTasks: async () => [
        { id: 'gone', seriesId: 'B', status: 'completed', total: 3, outputAvailable: false },
        { id: 'exists', seriesId: 'A', status: 'completed', total: 1, seriesTotal: 6, outputAvailable: true },
      ],
      mergeSeries: async (...args) => {
        submitted = args;
        return { success: true, count: 1, totalBytes: 1000 };
      },
    });
    await ui.flush();
    const section = label => ui.find(node => node.props.className === 'dm-download-section' && node.props['aria-label'] === label);
    const checkbox = (title, label) => ui.find(node => node.props['aria-label'] === `选择《${title}》的全部${label}任务`);
    const projectCounts = () => ui.nodes().filter(node => node.props.className?.startsWith('dm-episode-count'));
    for (const [label, count] of [['已下载', 2], ['未下载', 2], ['下载失败', 1]]) {
      const group = section(label);
      assert.equal(group.type, 'details');
      assert.equal(group.props.open, true);
      assert.equal(group.children[1].children.length, count);
    }
    const statuses = ui.nodes().filter(node => node.props.className?.startsWith('dm-merge-status')).map(node => node.children[0]);
    for (const status of ['部分合并', '未合并', '合集文件缺失']) assert.ok(statuses.includes(status));
    assert.equal(projectCounts().filter(node => node.props.title === '已下载 2/6 集'
      && node.props.className.includes('dm-episode-incomplete')).length, 3);
    assert.ok(projectCounts().some(node => node.props.title === '已下载 0/3 集'));
    assert.ok(projectCounts().some(node => node.props.title === '已下载 1/1 集'
      && !node.props.className.includes('dm-episode-incomplete')));
    checkbox('甲剧', '下载失败').props.onChange({ target: { checked: true } });
    ui.render();
    assert.deepEqual(rows(ui).filter(node => node.props['aria-pressed']).map(node => node.props['aria-label']),
      ['第5集 · 失败', '第6集 · 等待重试']);
    checkbox('甲剧', '下载失败').props.onChange({ target: { checked: false } });
    ui.render();
    checkbox('甲剧', '已下载').props.onChange({ target: { checked: true } });
    ui.render();
    assert.equal(checkbox('甲剧', '未下载').props.checked, false);
    checkbox('甲剧', '未下载').props.onChange({ target: { checked: true } });
    ui.render();
    assert.equal(ui.button('合并整部剧').props.disabled, false);
    checkbox('乙剧', '已下载').props.onChange({ target: { checked: true } });
    ui.render();
    assert.equal(ui.button('合并整部剧').props.disabled, false);
    ui.find(node => node.props.className === 'dm-episode-summary'
      && node.children.some(child => child?.props?.title === '甲剧')).props.onClick();
    ui.render();
    const tooltip = () => ui.find(node => node.props.role === 'tooltip');
    const info = ui.find(node => node.props['aria-label'] === '合并详情');
    assert.equal(tooltip(), undefined);
    info.props.onPointerEnter();
    ui.render();
    assert.ok(tooltip().children.some(node => node.children.includes('已合并 1/6 集')));
    info.props.onPointerLeave({ currentTarget: { matches: () => false } });
    ui.render();
    assert.equal(tooltip(), undefined);
    ui.button('合并整部剧').props.onClick();
    ui.render();
    assert.ok(ui.text().includes('《甲剧》'));
    assert.ok(ui.text().includes('未下齐（2/6 集）'));
    await ui.button('智能快速合并').props.onClick();
    assert.equal(submitted[0], 'A');
    ui.emit('onDownloadCompleted', { id: 't2' });
    ui.emit('onDownloadProgress', { id: 't6', progress: 10 });
    ui.advance(250);
    await ui.flush();
    assert.ok(projectCounts().some(node => node.props.title === '已下载 3/6 集'));
    assert.equal(projectCounts().some(node => node.props.title === '已下载 2/6 集'), false);
    const detail = ui.find(node => node.props.className === 'dm-project-episodes' && !node.props.hidden);
    const remaining = detail.children.find(node => node?.props?.['data-status'] === 'remaining');
    assert.equal(remaining.children[1].children[0].props['aria-label'], '第6集 · 下载中');
    ui.unmount();
  });
  await test('whole-series 1080P merge keeps the dialog and supports fallback modes', async () => {
    let resolveHigh;
    const calls = [];
    const ui = mount({
      getSeriesList: async () => [{ series_id: 'A', series_title: '混清晰度示例剧' }],
      getDownloadTasks: async () => [task(1, 'completed'), task(2, 'completed')],
      mergeSeries: (...args) => {
        calls.push(args);
        if (args[2].require1080) return new Promise(resolve => { resolveHigh = resolve; });
        return Promise.resolve({ success: true, count: 2, totalBytes: 1000 });
      },
    });
    await ui.flush();
    ui.button('合并整部剧').props.onClick(); ui.render();
    assert.match(ui.text(), /逐集检查实际文件，全部达到1080P才能开始/);
    assert.match(ui.text(), /优先无损拼接，保留每段原分辨率/);
    assert.match(ui.text(), /必要时转为H\.264\/AAC，仍保留每段原分辨率/);
    assert.match(ui.text(), /三种方式都保留原文件，只合并已下载分集/);
    assert.match(ui.text(), /未下载的分集不会自动补齐/);
    assert.match(ui.text(), /保留原文件/);
    const high = ui.button('高质量分辨率合并');
    const quick = ui.button('智能快速合并');
    assert.ok(high);
    high.props.onClick();
    quick.props.onClick();
    ui.render();
    assert.equal(calls.length, 1, 'rapid mode clicks must submit once');
    assert.equal(calls[0][0], 'A');
    assert.equal(calls[0][1], '');
    assert.equal(calls[0][2].compatible, false);
    assert.equal(calls[0][2].require1080, true);
    assert.deepEqual(Object.keys(calls[0][2]).sort(), ['compatible', 'require1080']);
    assert.equal(ui.button('高质量分辨率合并').props.disabled, true);
    assert.equal(ui.button('兼容合并（H.264）').props.disabled, true);
    assert.equal(ui.button('智能快速合并').props.disabled, true);
    resolveHigh({
      success: false,
      code: 'MERGE_1080_UNAVAILABLE',
      error: '第2集实际为720P，请选择快速合并或兼容合并',
    });
    await ui.flush();
    assert.ok(ui.button('高质量分辨率合并'), '1080P failure must keep the merge dialog open');
    const alert = ui.find(node => node.props.role === 'alert' && ui.text().includes('第2集实际为720P'));
    assert.ok(alert, '1080P failure must be shown inline');
    assert.match(ui.text(), /未下载的分集不会自动补齐/);
    assert.match(ui.text(), /保留原文件/);
    await ui.button('智能快速合并').props.onClick();
    await ui.flush();
    assert.equal(ui.button('高质量分辨率合并'), undefined, 'successful merge must close the dialog');
    assert.equal(calls[1][2].compatible, false);
    assert.deepEqual(Object.keys(calls[1][2]), ['compatible']);
    ui.button('合并整部剧').props.onClick(); ui.render();
    assert.ok(!ui.text().includes('第2集实际为720P'), 'reopening must clear the old error');
    await ui.button('兼容合并（H.264）').props.onClick();
    await ui.flush();
    assert.equal(calls[2][2].compatible, true);
    assert.deepEqual(Object.keys(calls[2][2]), ['compatible']);
    assert.equal(ui.button('高质量分辨率合并'), undefined);

    ui.button('合并整部剧').props.onClick(); ui.render();
    ui.button('高质量分辨率合并').props.onClick(); ui.render();
    ui.button('取消').props.onClick(); ui.render();
    ui.button('合并中...').props.onClick(); ui.render();
    resolveHigh({
      success: false,
      code: 'MERGE_1080_UNAVAILABLE',
      error: '旧剧第2集实际为720P',
    });
    await ui.flush();
    assert.ok(ui.button('高质量分辨率合并'), 'late failure from a closed dialog must not close the new dialog');
    assert.ok(!ui.text().includes('旧剧第2集实际为720P'), 'late failure from a closed dialog must not leak into the new dialog');

    ui.button('高质量分辨率合并').props.onClick(); ui.render();
    ui.button('取消').props.onClick(); ui.render();
    ui.button('合并中...').props.onClick(); ui.render();
    resolveHigh({ success: true, count: 2, totalBytes: 1000 });
    await ui.flush();
    assert.ok(ui.button('高质量分辨率合并'), 'late success from a closed dialog must not close the new dialog');
    ui.unmount();
  });
  await test('task grid retains distant selections together in the delete dialog', async () => {
    const ui = mount({ getDownloadTasks: async () => Array.from({ length: 205 }, (_, i) => task(i + 1, 'completed')) }); await ui.flush();
    assert.equal(rows(ui).length, 205); assert.ok(ui.text().includes('已完成 205'));
    assert.equal(ui.button('下一页'), undefined);
    rows(ui)[0].props.onClick(); ui.render();
    rows(ui).at(-1).props.onClick(); ui.render(); ui.button('删除已选').props.onClick(); ui.render(); assert.ok(ui.text().includes('共 2 个任务'));
    ui.find(node => node.type === 'button' && node.children.includes('取消')).props.onClick();
    ui.render(); assert.equal(rows(ui).filter(row => row.props['aria-pressed']).length, 2); ui.unmount();
  });
  for (const rejected of [false, true]) await test(`delete ${rejected ? 'rejection' : 'failure response'} is visible and preserves selection`, async () => {
    const ui = mount({ getDownloadTasks: async () => [task(1, 'completed')], deleteTasksWithFiles: async () => { if (rejected) throw new Error('删除失败示例'); return { success: false, error: '删除失败示例' }; } });
    await ui.flush(); rows(ui)[0].props.onClick(); ui.render(); ui.button('删除已选').props.onClick(); ui.render();
    await assert.doesNotReject(() => ui.button('仅删除记录').props.onClick(), 'delete rejection must become visible feedback'); await ui.flush();
    assert.ok(ui.text().includes('删除失败示例')); assert.ok(rows(ui)[0].props['aria-pressed']); ui.unmount();
  });
  for (const deleteFiles of [false, true]) await test(`delete persistence failure shows actual released bytes and retained records: files=${deleteFiles}`, async () => {
    const ui = mount({ getDownloadTasks: async () => [task(1, 'completed')], deleteTasksWithFiles: async () => ({ success: false, count: 0, freed: deleteFiles ? 1024 : 0, failed: 0, error: '任务记录保存失败，原记录已保留' }) });
    try {
      await ui.flush(); rows(ui)[0].props.onClick(); ui.render(); ui.button('删除已选').props.onClick(); ui.render();
      if (deleteFiles) { ui.find(n => n.props.className === 'dm-confirm-check').children.find(n => n.type === 'input').props.onChange({ target: { checked: true } }); ui.render(); }
      await ui.button(deleteFiles ? '删除任务和文件' : '仅删除记录').props.onClick(); await ui.flush();
      assert.match(ui.text(), /已移除 0 个任务记录/);
      assert.ok(ui.text().includes(deleteFiles ? '已释放 1.0 KB' : '已释放 0 B'));
      assert.match(ui.text(), /任务记录保存失败，原记录已保留/);
      assert.ok(rows(ui)[0].props['aria-pressed']);
    } finally { ui.unmount(); }
  });
  await test('merge cancellation only acknowledges the request and exposes failure', async () => {
    let fail = false;
    const ui = mount({ getMergeTasks: async () => [runningMerge()], cancelMerge: async () => fail ? { success: false, error: '取消请求失败' } : { success: true } }); await ui.flush();
    await ui.find(n => n.props.title === '取消合并').props.onClick(); await ui.flush();
    assert.ok(!ui.text().includes('已取消合并')); assert.ok(ui.text().includes('取消请求'));
    fail = true; await ui.find(n => n.props.title === '取消合并').props.onClick(); await ui.flush(); assert.ok(ui.text().includes('取消请求失败')); ui.unmount();
  });
  await test('unknown merge duration does not claim zero minutes', async () => {
    const ui = mount({ getSeriesList: async () => [{ series_id: 'A', series_title: 'A' }], mergeSeries: async () => ({ success: true, count: 2, totalBytes: 100000, totalDuration: 0 }) }); await ui.flush();
    ui.button('合并整部剧').props.onClick(); ui.render(); await ui.button('智能快速合并').props.onClick(); await ui.flush();
    assert.ok(!ui.text().includes('0 分钟')); assert.ok(ui.text().includes('开始合并 2 集')); ui.unmount();
  });
  console.log(`Download manager: ${passed} passed, ${failures} failed`); process.exitCode = failures ? 1 : 0;
})();
