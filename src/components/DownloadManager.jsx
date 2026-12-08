import { t, useLanguage, getLanguage } from '../i18n';
import { seasonTitle } from '../native/season-title.mjs';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import useDialogKeyboard from './useDialogKeyboard';
import './DownloadManager.css';
import { Download, Trash2, RefreshCw, X, Film, Square, Folder, Zap, Check, CheckSquare, Play, Pause, Layers, ChevronRight, Info } from './icons';

const STATUS_TEXT = {
  pending: '等待中',
  downloading: '下载中',
  completed: '已完成',
  failed: '失败',
  stopped: '已停止',
};

const STATUS_ORDER = {
  downloading: 0,
  pending: 1,
  failed: 2,
  stopped: 3,
  completed: 4,
};

const isWaitingRetry = task => task.status === 'failed' && !!task.retryAt;
const needsManualRetry = task => task.status === 'stopped' || task.status === 'failed' && !isWaitingRetry(task);
const seriesKey = task => {
  const id = String(task.hongguoInfo?.series_id ?? '').trim();
  return id ? `series:${id}` : `task:${task.id}`;
};
const seriesLabel = task => task.hongguoInfo?.series_title || task.title || task.filename || '';

function mergeStatus(task) {
  if (task?.status === 'queued') return { label: '等待合并', tone: 'pending' };
  if (task?.status === 'running') {
    if (task.stage === 'exporting') return { label: '整理附属文件', tone: 'pending' };
    const checking = task.stage === 'checking';
    const percent = checking ? (Number(task.checked) || 0) / (Number(task.total) || 1) * 100 : Number(task.progress) || 0;
    return {
      label: checking ? '检查分集' : '正在合并',
      tone: 'pending',
      percent: Math.max(0, Math.min(100, Math.round(percent))),
    };
  }
  if (task?.status === 'completed') {
    if (task.outputAvailable === false) return { label: '合集文件缺失', tone: 'failed' };
    if (task.outputAvailable === null) return { label: '合集暂无法验证', tone: 'stopped' };
    if (task.total < task.seriesTotal) return { label: '部分合并', tone: 'pending' };
    return { label: '已合并', tone: 'completed' };
  }
  if (task?.status === 'failed') return { label: '合并失败', tone: 'failed' };
  if (task?.status === 'stopped') return { label: '合并已取消', tone: 'stopped' };
  return { label: '未合并', tone: 'stopped' };
}

const mergeProjectKey = task => task.seriesId != null && task.seriesId !== ''
  ? `series:${task.seriesId}`
  : `merge:${task.id}`;
const mergePriority = task => {
  if (task.status === 'running') return 3;
  if (task.status === 'queued') return 2;
  return task.status === 'completed' && task.outputAvailable !== false && task.outputAvailable !== null ? 1 : 0;
};

const compareProjectNames = (a, b) =>
  a.base.localeCompare(b.base, 'zh-CN', { numeric: true }) || a.season - b.season;

function sortTasks(list, projectSort) {
  const groups = new Map();
  for (const task of list) {
    const key = seriesKey(task);
    const group = groups.get(key) || { key, title: seasonTitle(seriesLabel(task)), rank: 99, time: 0, tasks: [] };
    group.rank = Math.min(group.rank, STATUS_ORDER[task.status] ?? 99);
    group.time = Math.max(group.time, task.startTime || 0);
    group.tasks.push(task);
    groups.set(key, group);
  }
  const projects = [...groups.values()].sort((a, b) => {
    const byName = compareProjectNames(a.title, b.title);
    const byTime = b.time - a.time;
    const byKey = a.key.localeCompare(b.key, 'zh-CN', { numeric: true });
    switch (projectSort) {
      case 'title-desc': return -byName || byKey;
      case 'recent': return byTime || byName || byKey;
      case 'status': return a.rank - b.rank || byTime || byKey;
      default: return byName || byKey;
    }
  });
  return projects.flatMap(project => project.tasks.sort((a, b) =>
    (Number(a.hongguoInfo?.vid_index) || 0) - (Number(b.hongguoInfo?.vid_index) || 0)
    || (a.startTime || 0) - (b.startTime || 0)));
}

function fmtElapsed(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  return value < 60 ? `${value} 秒` : value < 3600 ? `${Math.floor(value / 60)} 分 ${value % 60} 秒` : `${Math.floor(value / 3600)} 小时 ${Math.floor(value % 3600 / 60)} 分`;
}

function fmtBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return v.toFixed(v >= 100 || i === 0 ? 0 : 1) + ' ' + units[i];
}

function mergeDetails(task) {
  const running = task.status === 'running';
  const elapsed = running
    ? (Date.now() - task.startTime) / 1000
    : task.elapsedSeconds || (task.endTime - task.startTime) / 1000;
  return [
    running && task.stageText && t(task.stageText),
    running && task.method && task.method !== task.stageText && t(task.method),
    task.status === 'completed' && (task.total < task.seriesTotal
      ? t('已合并 {0}/{1} 集', [task.total, task.seriesTotal])
      : t('已合并 {0} 集', [task.done || task.total || 0])),
    task.outputName,
    task.textFileCount > 0 && t('已汇总 {0} 个附属文件', [task.textFileCount]),
    task.outputBytes > 0 && fmtBytes(task.outputBytes),
    Number.isFinite(elapsed) && t('用时 ') + t(fmtElapsed(elapsed)),
    running && task.speed > 0 && task.speed.toFixed(1) + t(' 倍速'),
    running && Number.isFinite(task.etaSeconds) && t('本阶段约剩 ') + t(fmtElapsed(task.etaSeconds)),
    ...new Set([task.error, task.storageWarning, task.cleanupWarning, task.codecWarning, task.textWarning].filter(Boolean).map(message => t(message))),
  ].filter(Boolean);
}

function DownloadManager({ onNavigate, active = true }) {
  useLanguage();
  const [tasks, setTasks] = useState([]);
  const [selected, setSelected] = useState(new Set());
  const [inspectedTaskId, setInspectedTaskId] = useState(null);
  const [toast, setToast] = useState(null);
  const [queue, setQueue] = useState({ active: 0, queued: 0, maxConcurrent: 3 });
  const [seriesList, setSeriesList] = useState([]);
  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState('');
  const [mergeTasks, setMergeTasks] = useState([]);
  const [mergeDeleteSources, setMergeDeleteSources] = useState(false);
  const [confirmAsk, setConfirmAsk] = useState(null); // 删除确认（可勾选删除本地文件）
  const [mergeAsk, setMergeAsk] = useState(null);    // 确认框打开时固定目标剧集
  const [mergeQueueOpen, setMergeQueueOpen] = useState(false);
  const [mergeSelected, setMergeSelected] = useState(new Set());
  const [batchMergeMode, setBatchMergeMode] = useState('fast');
  const [batchMergeError, setBatchMergeError] = useState('');
  const [seriesFilter, setSeriesFilter] = useState('');
  const [orderVersion, setOrderVersion] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [projectSort, setProjectSort] = useState('title-asc');
  const [viewProjectKey, setViewProjectKey] = useState(null);
  const [mergeInfoId, setMergeInfoId] = useState(null);
  const projectDetailRef = useRef(null);
  const projectContentRef = useRef(null);
  const toastTimerRef = useRef(null);
  const mergeRequestRef = useRef(false);
  const mergeDialogGenerationRef = useRef(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const requests = useRef({ tasks: 0, queue: 0, series: 0, merges: 0 });
  const taskIndex = useRef(new Map());
  const downloadedSeries = useRef(new Set());
  const untrackedEpisodes = useRef(new Map());

  const refresh = useCallback(async (verifyFiles = false) => {
    const request = ++requests.current.tasks;
    try {
      const list = await window.electronAPI.getDownloadTasks({ verifyFiles });
      if (!activeRef.current || request !== requests.current.tasks) return;
      if (!Array.isArray(list)) throw new Error('下载任务读取失败，请重试');
      for (const task of list) if (task.status === 'completed' && task.hongguoInfo?.series_id) downloadedSeries.current.add(String(task.hongguoInfo.series_id));
      setTasks(list);
      setOrderVersion(value => value + 1);
      const ids = new Set(list.map(task => task.id));
      setSelected(previous => new Set([...previous].filter(id => ids.has(id))));
      setLoadError('');
    } catch (error) {
      if (activeRef.current && request === requests.current.tasks) setLoadError(error.message || '下载任务读取失败，请重试');
    }
  }, []);

  const loadQueue = useCallback(async () => {
    const request = ++requests.current.queue;
    try {
      const q = await window.electronAPI.getQueueStatus();
      if (q && activeRef.current && request === requests.current.queue) setQueue(q);
    } catch (_) {}
  }, []);

  const loadSeriesList = useCallback(async (verifyFiles = true) => {
    const request = ++requests.current.series;
    try {
      const list = (await window.electronAPI.getSeriesList(verifyFiles
        ? { downloadedOnly: true, downloadSummary: true } : undefined)) || [];
      if (!activeRef.current || request !== requests.current.series) return;
      if (verifyFiles) {
        downloadedSeries.current = new Set(list.filter(series => series.hasDownloadedEpisodes !== false)
          .map(series => String(series.series_id)));
        untrackedEpisodes.current = new Map(list.map(series => [String(series.series_id), series.untrackedEpisodeIndexes || []]));
      }
      setSeriesList(list);
    } catch (_) {}
  }, []);

  useEffect(() => {
    if (!mergeAsk || seriesList.some(series => String(series.series_id) === String(mergeAsk.series_id)
      && downloadedSeries.current.has(String(series.series_id)))) return;
    mergeDialogGenerationRef.current += 1;
    setMergeAsk(null);
    setMergeError('');
    setMergeDeleteSources(false);
  }, [seriesList, mergeAsk]);

  const loadMergeTasks = useCallback(async () => {
    const request = ++requests.current.merges;
    try {
      const list = (await window.electronAPI.getMergeTasks()) || [];
      if (activeRef.current && request === requests.current.merges) setMergeTasks(list);
    } catch (_) {}
  }, []);

  const showToast = useCallback((text, type = 'success') => {
    setToast({ text, type });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  useEffect(() => {
    if (!active) return;
    refresh();
    let verifying = false;
    const verifyTimer = setTimeout(async () => {
      verifying = true;
      try { await refresh(true); }
      finally { verifying = false; }
    }, 1000);
    loadQueue();
    loadSeriesList();
    loadMergeTasks();
    const patches = new Map();
    let batchTimer = null, fullRefresh = false, reorder = false, seriesDirty = false, queueDirty = false;
    const schedule = () => {
      if (batchTimer !== null) return;
      batchTimer = setTimeout(() => {
        batchTimer = null;
        if (fullRefresh) refresh();
        else if (patches.size) {
          const updates = new Map(patches);
          setTasks(previous => previous.map(task => updates.has(task.id) ? { ...task, ...updates.get(task.id) } : task));
          if (reorder) setOrderVersion(value => value + 1);
        }
        if (seriesDirty) loadSeriesList(false);
        if (queueDirty) loadQueue();
        patches.clear();
        fullRefresh = reorder = seriesDirty = queueDirty = false;
      }, 200);
    };
    const patchTask = (data, status, affectsOrder = false) => {
      if (!data?.id) return;
      patches.set(data.id, { ...patches.get(data.id), ...data, status });
      reorder ||= affectsOrder || taskIndex.current.get(data.id)?.status !== status;
      schedule();
    };
    let mergePatches = new Map(), mergeTimer = null, lastMergeFlush = 0;
    const flushMergeProgress = () => {
      mergeTimer = null;
      if (!mergePatches.size) return;
      lastMergeFlush = Date.now();
      const updates = mergePatches;
      mergePatches = new Map();
      setMergeTasks((prev) =>
        prev.map((item) => (updates.has(item.id) ? { ...item, ...updates.get(item.id) } : item))
      );
    };
    const cleanups = [
      window.electronAPI.onDownloadProgress((data) => {
        patchTask(data, 'downloading');
      }),
      window.electronAPI.onDownloadTaskAdded(() => { fullRefresh = seriesDirty = true; schedule(); }),
      window.electronAPI.onDownloadCompleted((data) => {
        const sid = data?.hongguoInfo?.series_id ?? taskIndex.current.get(data?.id)?.hongguoInfo?.series_id;
        if (sid) downloadedSeries.current.add(String(sid));
        seriesDirty = true;
        patchTask({ ...data, progress: 100 }, 'completed', true);
      }),
      window.electronAPI.onDownloadFailed((data) => {
        patchTask(data, 'failed', true);
      }),
      window.electronAPI.onDownloadStopped((data) => {
        patchTask(data, 'stopped', true);
      }),
      window.electronAPI.onDownloadQueueChanged(() => {
        fullRefresh = queueDirty = seriesDirty = true;
        schedule();
      }),
      window.electronAPI.onMergeTaskAdded(() => loadMergeTasks()),
      window.electronAPI.onMergeProgress((data) => {
        mergePatches.set(data.id, { ...(mergePatches.get(data.id) || {}), ...data });
        const elapsed = Date.now() - lastMergeFlush;
        if (elapsed >= 200) {
          clearTimeout(mergeTimer);
          flushMergeProgress();
        } else if (!mergeTimer) {
          mergeTimer = setTimeout(flushMergeProgress, 200 - elapsed);
        }
      }),
      window.electronAPI.onMergeCompleted((data) => {
        loadMergeTasks();
        if (data.cleanedCount || data.cleanupWarning) {
          refresh();
          loadSeriesList();
        }
        const name = data.path ? data.path.split(/[\\/]/).pop() : '';
        const warning = [data.cleanupWarning && `分集删除未完全成功：${data.cleanupWarning}`, data.storageWarning, data.textWarning]
          .filter(Boolean).join('；');
        if (warning) showToast(`合并完成，但${warning}`, 'error');
        else if (data.cleanedCount) showToast(`合并完成，已删除 ${data.cleanedCount} 个分集文件`, 'success');
        else showToast('合并完成：' + name, 'success');
      }),
      window.electronAPI.onMergeFailed((data) => {
        loadMergeTasks();
        showToast('合并失败：' + (data.error || '未知错误'), 'error');
      }),
    ];
    let polling = false;
    const timer = setInterval(async () => {
      if (polling || verifying) return;
      polling = true;
      try {
        await Promise.all([loadQueue(), refresh(), loadMergeTasks()]);
      } finally {
        polling = false;
      }
    }, 15000);
    return () => {
      cleanups.forEach(cleanup => cleanup());
      clearInterval(timer);
      clearTimeout(verifyTimer);
      clearTimeout(batchTimer);
      clearTimeout(mergeTimer);
      for (const key of Object.keys(requests.current)) requests.current[key]++;
    };
  }, [active, refresh, loadQueue, loadSeriesList, loadMergeTasks, showToast]);

  const toggleSelect = (id) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const clearSelection = () => setSelected(new Set());
  const viewProject = (key) => {
    setViewProjectKey(key);
    if (key && window.matchMedia?.('(max-width: 930px)').matches) {
      projectDetailRef.current?.scrollIntoView({ block: 'nearest' });
    }
  };
  const selectProject = (projectTasks, checked) => {
    setSelected(previous => {
      const next = new Set(previous);
      for (const task of projectTasks) {
        if (checked) next.add(task.id);
        else next.delete(task.id);
      }
      return next;
    });
  };
  const fmtSize = fmtBytes;

  /** 弹删除确认：默认只删记录，可勾选同时删除本地文件 */
  const askDelete = (list, label) => {
    const items = (list || []).filter(Boolean);
    if (!items.length) return;
    // 用已下载字节数估算可释放空间（完成任务才有意义）
    const estBytes = items.reduce((s, t) => s + (t.totalBytes || t.receivedBytes || 0), 0);
    const withFile = items.filter((t) => t.status === 'completed').length;
    setConfirmAsk({
      title: label,
      count: items.length,
      withFile,
      estBytes,
      onOk: async (deleteFiles) => {
        try {
          const ids = items.map((t) => t.id);
          const res = await window.electronAPI.deleteTasksWithFiles(ids, deleteFiles);
          await Promise.all([refresh(), loadSeriesList()]);
          if (!res?.success) {
            const progress = Number.isFinite(res?.count) && Number.isFinite(res?.freed)
              ? `已移除 ${res.count} 个任务记录，已释放 ${fmtSize(res.freed)}；` : '';
            throw new Error(progress + (res?.error || '删除失败，请重试'));
          }
          showToast(deleteFiles
            ? `已删除 ${res.count} 个任务，释放 ${fmtSize(res.freed)}`
            : `已删除 ${res.count} 个任务记录（本地文件已保留）`);
        } catch (error) { showToast(error.message || '删除失败，请重试', 'error'); }
      },
    });
  };

  const deleteSelected = async () => {
    if (selected.size === 0) return;
    askDelete(tasks.filter((t) => selected.has(t.id)), '删除选中任务');
  };
  const retrySelected = async () => {
    if (selected.size === 0) return;
    const res = await window.electronAPI.retryTasks(Array.from(selected));
    setSelected(new Set());
    await refresh();
    if (res && res.success) {
      showToast(res.count > 0 ? `已重新加入队列：${res.count} 项` : '选中项中没有可重试的任务');
    } else {
      showToast((res && res.error) || '重试失败', 'error');
    }
  };

  const openMergeDialog = (series) => {
    if (!series) return;
    mergeDialogGenerationRef.current += 1;
    setMergeError('');
    setMergeDeleteSources(false);
    setMergeAsk(series);
  };

  const closeMergeDialog = (force = false) => {
    if (merging && !force) return;
    mergeDialogGenerationRef.current += 1;
    setMergeError('');
    setMergeDeleteSources(false);
    setMergeAsk(null);
  };

  const doMerge = async (compatible, require1080 = false) => {
    if (mergeRequestRef.current) return;
    if (!mergeAsk?.series_id) {
      showToast('请先选择要合并的短剧', 'error');
      return;
    }
    mergeRequestRef.current = true;
    const dialogGeneration = mergeDialogGenerationRef.current;
    setMerging(true);
    setMergeError('');
    try {
      const options = { compatible, ...(require1080 ? { require1080: true } : {}), ...(mergeDeleteSources ? { deleteSources: true } : {}) };
      const res = await window.electronAPI.mergeSeries(String(mergeAsk.series_id), '', options);
      if (dialogGeneration !== mergeDialogGenerationRef.current) return;
      if (!res || !res.success) {
        setMergeError((res && res.error) || '合并失败');
        return;
      }
      closeMergeDialog(true);
      await loadMergeTasks();
      const sizeGb = (res.totalBytes / 1073741824).toFixed(2);
      const duration = res.totalDuration > 0 ? ` / ${fmtElapsed(res.totalDuration)}` : ' / 时长待探测';
      showToast((compatible
        ? `开始兼容格式合并 ${res.count} 集（H.264，耗时较长）`
        : require1080
        ? `开始高质量分辨率合并 ${res.count} 集`
        : `开始合并 ${res.count} 集（约 ${sizeGb} GB${duration}）`)
        + (mergeDeleteSources ? '；成功后删除已合并分集' : ''));
      if (res.codecWarning) showToast(res.codecWarning, 'error');
    } catch (e) {
      if (dialogGeneration === mergeDialogGenerationRef.current) setMergeError('合并异常: ' + e.message);
    } finally {
      mergeRequestRef.current = false;
      setMerging(false);
    }
  };

  const cancelMerge = async (id) => {
    try {
      const result = await window.electronAPI.cancelMerge(id);
      if (!result?.success) throw new Error(result?.error || '取消请求失败，请重试');
      showToast('取消请求已发送，正在等待合并停止。');
      await loadMergeTasks();
    } catch (error) { showToast(error.message || '取消请求失败，请重试', 'error'); }
  };

  const submitMergeBatch = async () => {
    if (mergeRequestRef.current || !selectedMergeIds.length) return;
    mergeRequestRef.current = true;
    setMerging(true);
    setBatchMergeError('');
    try {
      const enqueueMergeSeries = window.electronAPI?.enqueueMergeSeries;
      if (typeof enqueueMergeSeries !== 'function') {
        throw new Error('合并队列尚未加载，请重启应用后重试。');
      }
      const result = await enqueueMergeSeries(selectedMergeIds, {
        compatible: batchMergeMode === 'compatible',
        require1080: batchMergeMode === '1080',
      });
      if (!result?.success) throw new Error(result?.error || '无法加入合并队列');
      setMergeSelected(new Set());
      await loadMergeTasks();
    } catch (error) {
      const message = error?.message || '无法加入合并队列';
      setBatchMergeError(message.includes("No handler registered for 'enqueue-merge-series'")
        ? '合并队列尚未加载，请重启应用后重试。' : message);
    } finally {
      mergeRequestRef.current = false;
      setMerging(false);
    }
  };

  const openMergedFile = async (path) => {
    if (!path) return;
    try {
      const result = await window.electronAPI.showInFolder(path);
      if (!result?.success) throw new Error(result?.error || '无法打开文件夹');
    } catch (error) { showToast(error.message || '无法打开文件夹', 'error'); }
  };

  const removeMergeRecord = async (id) => {
    try {
      const result = await window.electronAPI.deleteMergeTask(id);
      if (!result?.success) throw new Error(result?.error || '移除记录失败');
      await loadMergeTasks();
    } catch (error) { showToast(error.message || '移除记录失败，请重试', 'error'); }
  };

  const renderMergeActions = record => record.stage === 'exporting' ? null : (
    <div className="dm-merge-actions">
      {record.status === 'running' ? (
        <button type="button" className="icon-btn" title={t("取消合并")} aria-label={t("取消合并")}
          onClick={() => cancelMerge(record.id)}><Square size={16} /></button>
      ) : (
        <>
          {record.status === 'completed' && (
            <button type="button" className="icon-btn" title={t("打开所在文件夹")} aria-label={t("打开所在文件夹")}
              disabled={!record.output || record.outputAvailable === false}
              onClick={() => openMergedFile(record.output)}><Folder size={16} /></button>
          )}
          <button type="button" className="icon-btn icon-btn-danger"
            title={t(record.status === 'queued' ? "移出队列" : "移除记录")}
            aria-label={t(record.status === 'queued' ? "移出队列" : "移除记录")}
            onClick={() => removeMergeRecord(record.id)}><Trash2 size={16} /></button>
        </>
      )}
    </div>
  );

  const openTaskFolder = async (id) => {
    try {
      const result = await window.electronAPI.openFolder(id);
      if (!result?.success) throw new Error(result?.error || '无法打开文件夹');
    } catch (error) { showToast(error.message || '无法打开文件夹', 'error'); }
  };

  // 一键暂停：取消进行中的 + 清空等待队列
  const pauseAll = async () => {
    try {
      const res = await window.electronAPI.pauseAll();
      await refresh();
      await loadQueue();
      showToast(res?.success ? `已暂停 ${res.count} 个任务` : (res?.error || '暂停失败'), res?.success ? 'success' : 'error');
    } catch (error) { showToast(error.message || '暂停失败', 'error'); }
  };

  // 一键启动：把所有已停止/失败/等待中的任务重新排队开跑
  const resumeAll = async () => {
    try {
      const res = await window.electronAPI.resumeAll();
      await refresh();
      await loadQueue();
      showToast(res?.success ? `已启动 ${res.count} 个任务` : (res?.error || '启动失败'), res?.success ? 'success' : 'error');
    } catch (error) { showToast(error.message || '启动失败', 'error'); }
  };

  // 重试失败/已停止的任务
  const retryAllFailed = async () => {
    const ids = scopedTasks.filter(needsManualRetry).map((t) => t.id);
    if (ids.length === 0) return;
    const res = await window.electronAPI.retryTasks(ids);
    await refresh();
    if (res && res.success) {
      showToast(`已重新加入队列：${res.count} 项`);
    } else {
      showToast((res && res.error) || '重试失败', 'error');
    }
  };

  // 一键选中全部失败/已停止的任务（选中后可再点「重试选中」）
  const selectAllFailed = () => {
    const ids = scopedTasks.filter(needsManualRetry).map((t) => t.id);
    if (ids.length === 0) {
      showToast('没有失败或已停止的任务');
      return;
    }
    setSelected(new Set(ids));
    showToast(`已选中 ${ids.length} 项，可点「重试选中」重新下载`);
  };

  const clearCompleted = async () => {
    const done = scopedTasks.filter((t) => t.status === 'completed');
    if (done.length === 0) return;
    askDelete(done, '清空已完成任务');
  };

  // Progress updates change row values, not the established series/episode order.
  const sortedIds = useMemo(() => sortTasks(tasks, projectSort).map(task => task.id), [orderVersion, projectSort]);
  const taskById = useMemo(() => new Map(tasks.map(task => [task.id, task])), [tasks]);
  taskIndex.current = taskById;
  const seriesOptions = useMemo(() => {
    const groups = new Map();
    for (const task of tasks) {
      const key = seriesKey(task);
      const group = groups.get(key) || { key, label:seriesLabel(task), count:0, waiting:0, failed:0 };
      group.count++;
      if (isWaitingRetry(task)) group.waiting++;
      if (needsManualRetry(task)) group.failed++;
      groups.set(key, group);
    }
    return [...groups.values()].sort((a, b) => compareProjectNames(seasonTitle(a.label), seasonTitle(b.label)));
  }, [tasks]);
  const activeSeries = seriesOptions.find(option => option.key === seriesFilter);
  const activeFilter = activeSeries?.key || '';
  const scopedTasks = useMemo(() => activeFilter
    ? tasks.filter(task => seriesKey(task) === activeFilter) : tasks, [tasks, activeFilter]);
  const orderedTasks = useMemo(() => sortedIds
    .map(id => taskById.get(id))
    .filter(task => task && (!activeFilter || seriesKey(task) === activeFilter)),
  [sortedIds, taskById, activeFilter]);
  const allSelected = scopedTasks.length > 0 && scopedTasks.every(task => selected.has(task.id));
  const selectAll = () => setSelected(new Set(scopedTasks.map(task => task.id)));
  const mergesByProject = useMemo(() => {
    const projects = new Map();
    for (const task of mergeTasks) {
      const key = mergeProjectKey(task);
      if (!projects.has(key)) projects.set(key, []);
      projects.get(key).push(task);
    }
    for (const records of projects.values()) {
      records.sort((a, b) => mergePriority(b) - mergePriority(a) || (b.startTime || 0) - (a.startTime || 0));
    }
    return projects;
  }, [mergeTasks]);
  const seriesById = useMemo(() => new Map(seriesList.map(series => [String(series.series_id), series])), [seriesList]);
  const taskGroups = useMemo(() => {
    const groups = new Map();
    for (const task of orderedTasks) {
      const key = seriesKey(task);
      const group = groups.get(key) || { key, label: seriesLabel(task), seriesId: task.hongguoInfo?.series_id,
        downloaded: [], remaining: [], failed: [] };
      const section = task.status === 'completed' ? 'downloaded' : task.status === 'failed' ? 'failed' : 'remaining';
      group[section].push(task);
      groups.set(key, group);
    }
    for (const series of seriesList) {
      const key = `series:${series.series_id}`;
      if (downloadedSeries.current.has(String(series.series_id)) && (!activeFilter || activeFilter === key) && !groups.has(key)) {
        groups.set(key, { key, label: series.series_title, seriesId: series.series_id,
          downloaded: [], remaining: [], failed: [], libraryOnly: true });
      }
    }
    for (const [key, [record]] of mergesByProject) {
      if ((!activeFilter || activeFilter === key) && !groups.has(key)) {
        groups.set(key, { key, label: record.seriesTitle || record.outputName || t('合并记录'),
          seriesId: record.seriesId, downloaded: [], remaining: [], failed: [], mergeOnly: true });
      }
    }
    for (const group of groups.values()) {
      if (group.mergeOnly) continue;
      const id = String(group.seriesId);
      const series = seriesById.get(id);
      const downloaded = new Set(untrackedEpisodes.current.get(id));
      const episodeKey = task => Number(task.hongguoInfo?.vid_index) || task.id;
      for (const task of group.downloaded) downloaded.add(episodeKey(task));
      const all = new Set(downloaded);
      for (const task of [...group.remaining, ...group.failed]) all.add(episodeKey(task));
      group.downloadedCount = downloaded.size;
      group.totalCount = Math.max(all.size, Number(series?.total) || 0, series?.episodes?.length || 0);
    }
    return [...groups.values()];
  }, [orderedTasks, seriesList, seriesById, activeFilter, mergesByProject]);
  const viewedProject = viewProjectKey === '' ? undefined : taskGroups.find(group => group.key === viewProjectKey)
    || taskGroups.find(group => mergesByProject.get(group.key)?.[0]?.status === 'running')
    || taskGroups.find(group => group.downloaded.length || group.libraryOnly || group.mergeOnly);
  useEffect(() => {
    if (projectContentRef.current) projectContentRef.current.scrollTop = 0;
  }, [viewedProject?.key]);
  const downloadSections = [
    { key: 'downloaded', label: t('已下载'), selectLabel: '选择《{0}》的全部已下载任务' },
    { key: 'remaining', label: t('未下载'), selectLabel: '选择《{0}》的全部未下载任务' },
    { key: 'failed', label: t('下载失败'), selectLabel: '选择《{0}》的全部下载失败任务' },
    { key: 'mergeOnly', label: t('合并记录') },
  ].map(section => ({ ...section, groups: taskGroups.filter(group =>
    group[section.key]?.length > 0 || (section.key === 'downloaded' && group.libraryOnly) ||
      (section.key === 'mergeOnly' && group.mergeOnly)) }))
    .filter(section => section.groups.length > 0);
  const [currentMerge, ...olderMerges] = mergesByProject.get(viewedProject?.key) || [];
  const currentMergeDetails = currentMerge ? mergeDetails(currentMerge) : [];
  const mergeInfoOpen = active && mergeInfoId === currentMerge?.id;
  const viewedSeriesId = String(viewedProject?.seriesId);
  const mergeTarget = downloadedSeries.current.has(viewedSeriesId) ? seriesById.get(viewedSeriesId) : undefined;
  const runningMerges = mergeTasks.filter(task => task.status === 'running');
  const waitingMerges = mergeTasks.filter(task => task.status === 'queued').reverse();
  const activeMerges = [...runningMerges, ...waitingMerges];
  const busyMergeIds = new Set(activeMerges.map(task => String(task.seriesId)));
  const mergeBusy = merging || activeMerges.length > 0;
  const mergeCandidates = mergeQueueOpen
    ? seriesList.filter(series => downloadedSeries.current.has(String(series.series_id)))
      .sort((a, b) => compareProjectNames(seasonTitle(a.series_title), seasonTitle(b.series_title)))
      .map(series => {
        const id = String(series.series_id);
        const total = Math.max(Number(series.total) || 0, series.episodes?.length || 0);
        const merged = mergesByProject.get(`series:${id}`)?.some(record =>
          record.status === 'completed' && record.outputAvailable === true && record.total > 0
          && record.total >= Math.max(total, Number(record.seriesTotal) || 0));
        const status = busyMergeIds.has(id) ? '队列中' : merged ? '已合并' : '';
        return { id, title: series.series_title, status };
      })
    : [];
  const selectedMergeIds = mergeCandidates.filter(({ id, status }) => !status && mergeSelected.has(id)).map(({ id }) => id);
  const detailTasks = viewedProject ? orderedTasks.filter(task => seriesKey(task) === viewedProject.key) : [];
  const task = detailTasks.find(task => task.id === inspectedTaskId && selected.has(task.id))
    || detailTasks.find(task => selected.has(task.id));
  const waitingRetry = task && isWaitingRetry(task);
  const canStop = task && (task.status === 'downloading' || task.status === 'pending' || waitingRetry);
  const canRetry = task && (task.status === 'failed' || task.status === 'stopped');
  const pct = task?.progress || 0;

  const { activeCount, completedCount, retryingCount, failedTasks } = useMemo(() => {
    let activeTotal = 0, completedTotal = 0, retryingTotal = 0;
    const failed = [];
    for (const item of scopedTasks) {
      if (item.status === 'downloading' || item.status === 'pending') activeTotal++;
      else if (item.status === 'completed') completedTotal++;
      if (isWaitingRetry(item)) retryingTotal++;
      if (needsManualRetry(item)) failed.push(item);
    }
    return { activeCount: activeTotal, completedCount: completedTotal, retryingCount: retryingTotal, failedTasks: failed };
  }, [scopedTasks]);
  const failedCount = failedTasks.length;

  // 与主进程 pauseAllTasks 一致；按钮始终控制所有剧，不受当前筛选影响。
  const pausableCount = useMemo(
    () => tasks.filter((t) => ['pending', 'downloading'].includes(t.status) || t.status === 'failed' && t.retryAt).length,
    [tasks]
  );

  // 已选中项里真正可重试的数量
  const retryableSelectedCount = useMemo(
    () =>
      Array.from(selected).filter((id) => {
        const t = taskById.get(id);
        return t && (t.status === 'failed' || t.status === 'stopped');
      }).length,
    [selected, taskById]
  );

  const closeMergeQueue = () => { if (!merging) setMergeQueueOpen(false); };
  useDialogKeyboard(active && !!(confirmAsk || mergeAsk || mergeQueueOpen), () => {
    setConfirmAsk(null);
    closeMergeDialog();
    closeMergeQueue();
  }, '.dm-container .player-confirm');

  return (
    <div className="dm-container">
      <div className="dm-header">
        <div className="dm-title">
          <h2>{t("下载管理")}</h2>
        </div>
        <div className="dm-stats">
          <span className="stat stat-active">{t("进行中 ")}{t(activeCount)}</span>
          {retryingCount > 0 && <span className="stat stat-active">{t("等待重试 ")}{t(retryingCount)}</span>}
          <span className="stat stat-done">{t("已完成 ")}{t(completedCount)}</span>
          <span className="stat stat-fail">{t("失败/停止 ")}{t(failedCount)}</span>
        </div>
      </div>

      <div className="dm-usage-notice" role="note" aria-label={t("下载风险与使用倡议")}>
        <p><strong>{t("临时故障会自动重试。")}</strong>{t("红果片源下载遇到断网、超时或传输不完整时，普通故障最多追加 3 次重试，分别等待 10、30、60 秒；注册拒绝或空响应最多追加 6 轮重试，分别等待 15、30、60、120、300、600 秒；来源暂不可用时等待 3、8、15 分钟。等待期间可停止或手动重试，但共享冷却可能让手动重试延后开始。权限限制、磁盘错误等需手动处理；重试后仍失败的任务会保留。")}</p>
        <p>{t("本软件用于学习研究，建议体验后 24 小时内自行删除；请勿冒充官方或以虚假授权名义收费。开源权利义务以 GPLv3 为准。上述倡议不代表获得平台或版权方授权，也不构成免责承诺。")}</p>
      </div>

      <div className="dm-toolbar">
        <button
          className="btn btn-primary"
          onClick={resumeAll}
          disabled={!tasks.some(task => ['stopped', 'failed', 'pending'].includes(task.status))}
          title={t("全部开始：把所有剧中等待中 / 已停止 / 失败的任务排队开跑")}
        >
          <Play size={15} />{t("全部开始")}</button>
        <button
          className="btn btn-outline"
          onClick={pauseAll}
          disabled={pausableCount === 0}
          title={t("全部暂停：暂停所有剧中正在下载、等待中及等待自动重试的任务")}
        >
          <Pause size={15} />{t("全部暂停")}</button>
        <button
          className="btn btn-outline"
          onClick={retryAllFailed}
          disabled={failedCount === 0}
          title={t("把所有失败/已停止的任务一次性重新加入下载队列")}
        >
          <Zap size={15} />
          {t(failedCount > 0 ? `重试失败 (${failedCount})` : '重试失败')}
        </button>
        <button
          className="btn btn-outline"
          onClick={selectAllFailed}
          disabled={failedCount === 0}
          title={t("一键勾选所有失败/已停止的任务")}
        >
          <CheckSquare size={15} />
          {t(failedCount > 0 ? `选中失败项 (${failedCount})` : '选中失败项')}
        </button>
        <button className="btn btn-outline" onClick={clearCompleted} disabled={completedCount === 0}>
          <X size={15} />{t("清空已完成")}</button>
        <button className="btn btn-outline" onClick={clearSelection} disabled={selected.size === 0}>{t("取消选择")}</button>
        <button type="button" className="btn btn-outline" onClick={() => setMergeQueueOpen(true)}>
          <Layers size={15} />{t("合并任务")}{activeMerges.length > 0 && ` (${activeMerges.length})`}
        </button>
        <button
          className="btn btn-outline"
          onClick={async () => {
            const r = await window.electronAPI.rescanDownloads();
            await refresh();
            await loadSeriesList();
            showToast(r && r.success
              ? (r.count > 0 ? `已从磁盘补回 ${r.count} 条下载记录` : '没有发现未登记的文件')
              : '扫描失败');
          }}
          title={t("扫描下载目录，把磁盘上已有但列表里没有的文件补登记回来")}
        >
          <RefreshCw size={15} />{t("扫描下载目录")}</button>
        {onNavigate && (
          <button className="btn btn-primary dm-toolbar-end" onClick={() => onNavigate('download')}>
            <Film size={15} />{t("添加下载")}</button>
        )}
      </div>

      {loadError && <div className="alert alert-error" role="alert">{t(loadError)}<button className="btn btn-outline btn-sm" onClick={() => refresh(true)}>{t("重新加载")}</button></div>}
      {seriesOptions.length > 1 && (
        <div className="dm-series-filter">
          <label htmlFor="dm-series-select">{t("按剧集查看")}</label>
          <select id="dm-series-select" className="input-field dm-series-select" value={activeFilter}
            onChange={(event) => {
              setSeriesFilter(event.target.value);
              viewProject(event.target.value);
              setSelected(new Set());
            }}
            title={activeSeries?.label || t("全部剧集（{0} 项）", [tasks.length])}>
            <option value="">{t("全部剧集（{0} 项）", [tasks.length])}</option>
            {seriesOptions.map(option => (
              <option key={option.key} value={option.key}>
                {option.label} · {option.count}{option.waiting ? ` · ${t('等待重试')} ${option.waiting}` : ''}{option.failed ? ` · ${t('待重试')} ${option.failed}` : ''}
              </option>
            ))}
          </select>
        </div>
      )}
      {scopedTasks.length > 0 && (
        <div className="dm-selection-summary">
          <div className="dm-selection-actions">
            <button className="btn btn-outline btn-sm" onClick={allSelected ? clearSelection : selectAll}>
              <CheckSquare size={15} />{t(allSelected ? '取消全选' : '全选')}
            </button>
            {retryableSelectedCount > 0 && (
              <button className="btn btn-primary btn-sm" onClick={retrySelected}>
                <Download size={15} />{t("重试选中 (")}{t(retryableSelectedCount)})
              </button>
            )}
            <button className="btn btn-outline btn-sm" onClick={deleteSelected} disabled={selected.size === 0}
              title={t("删除已选任务，确认时可选择是否同时删除本地文件")}>
              <Trash2 size={15} />{t("删除已选（")}{t(selected.size)}{t("项）")}
            </button>
          </div>
          <span>{t("共 ")}{scopedTasks.length}{t(" 项")}{selected.size > 0 && <> · {t("已选 {0} 项", [selected.size])}</>}</span>
          {taskGroups.length > 1 && (
            <label className="dm-project-sort">
              {t("项目排序")}
              <select className="input-field dm-project-sort-select" value={projectSort}
                onChange={event => setProjectSort(event.target.value)}>
                <option value="title-asc">{t("剧名和季号（升序）")}</option>
                <option value="title-desc">{t("剧名和季号（降序）")}</option>
                <option value="recent">{t("最近添加")}</option>
                <option value="status">{t("按下载状态")}</option>
              </select>
            </label>
          )}
        </div>
      )}

      {taskGroups.length === 0 && !queue.active && !queue.queued ? (
        <div className="dm-empty">
          <Download size={40} />
          <p>{t("暂无下载任务")}</p>
          <p className="dm-empty-sub">{t("搜索剧名或粘贴分享链接，选择想保存的集数。")}</p>
          {onNavigate && <button className="btn btn-primary" onClick={() => onNavigate('download')}>{t("添加第一部短剧")}</button>}
        </div>
      ) : (
        <div className="dm-workspace">
          <div key={activeFilter} className="dm-list" role="region" aria-label={t("下载任务")} tabIndex={0}>
            {downloadSections.map(section => (
              <details key={section.key} className="dm-download-section" data-status={section.key} aria-label={section.label} open>
                <summary className="dm-section-toggle">{section.label} · {section.groups.length}</summary>
                <div className="dm-project-list">
                  {section.groups.map(group => {
                    const groupTasks = section.key === 'mergeOnly' ? [] : group[section.key];
                    const { downloadedCount, totalCount } = group;
                    const incomplete = downloadedCount < totalCount;
                    const checkedCount = groupTasks.filter(task => selected.has(task.id)).length;
                    const checked = checkedCount === groupTasks.length;
                    const record = mergesByProject.get(group.key)?.[0];
                    const outcome = mergeStatus(record);
                    return (
                      <div key={group.key} className="dm-project">
                        {groupTasks.length > 0 && <label className="dm-project-check">
                          <input type="checkbox" checked={checked}
                            ref={input => { if (input) input.indeterminate = checkedCount > 0 && !checked; }}
                            aria-label={t(section.selectLabel, [group.label])}
                            onChange={event => selectProject(groupTasks, event.target.checked)} />
                        </label>}
                        <button type="button" className={`dm-episode-summary${groupTasks.length ? '' : ' dm-project-no-check'}`} aria-expanded={viewedProject?.key === group.key}
                          aria-controls="dm-project-detail" onClick={() => viewProject(group.key)}>
                          <span className="dm-episode-title" title={group.label}>{group.label}</span>
                          {(group.seriesId != null || record) && <span className={`dm-merge-status status-tag status-${outcome.tone}`}>
                            {t(outcome.label)}{outcome.percent != null && <> {outcome.percent}%</>}
                          </span>}
                          {totalCount > 0 && <span className={`dm-episode-count${incomplete ? ' dm-episode-incomplete' : ''}`}
                            title={t("已下载 {0}/{1} 集", [downloadedCount, totalCount])}>
                            {incomplete && <>{t("未下齐")} </>}{downloadedCount}/{totalCount}
                          </span>}
                          <ChevronRight size={16} aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </details>
            ))}
          </div>
          <section id="dm-project-detail" ref={projectDetailRef} className="dm-project-detail" aria-label={t("项目分集")}>
            <div className="dm-project-detail-heading">
              <h3 title={viewedProject?.label}>{viewedProject?.label || t("项目分集")}</h3>
              <div className="dm-project-detail-actions">
                {(queue.active > 0 || queue.queued > 0) && (
                  <div className="dm-queue-running" title={t("并发数可在「设置 → 最大并发下载数」调整")}>
                    {queue.active > 0 && <span className="dm-queue-pulse" aria-hidden="true" />}
                    <span>{t("正在并发下载 ")}<b>{t(queue.active)}</b> / {t(queue.maxConcurrent)}
                      {queue.queued > 0 && <>{t(" · 队列等待 ")}<b>{t(queue.queued)}</b></>}</span>
                  </div>
                )}
                {currentMergeDetails.length > 0 && (
                  <div className="dm-merge-info" key={currentMerge.id}>
                    <button type="button" className="icon-btn" aria-label={t("合并详情")}
                      aria-describedby={mergeInfoOpen ? 'dm-merge-tooltip' : undefined}
                      onPointerEnter={() => setMergeInfoId(currentMerge.id)}
                      onPointerLeave={event => {
                        if (!event.currentTarget.matches(':focus-visible')) setMergeInfoId(null);
                      }}
                      onFocus={() => setMergeInfoId(currentMerge.id)}
                      onBlur={() => setMergeInfoId(null)}
                      onKeyDown={event => {
                        if (event.key === 'Escape') setMergeInfoId(null);
                      }}><Info size={16} /></button>
                    {mergeInfoOpen && <div id="dm-merge-tooltip" className="dm-merge-tooltip" role="tooltip">
                      {currentMergeDetails.map((detail, index) => <div key={index}>{detail}</div>)}
                    </div>}
                  </div>
                )}
                {currentMerge && renderMergeActions(currentMerge)}
                {mergeTarget && <button type="button" className="btn btn-outline btn-sm"
                  onClick={() => openMergeDialog({ ...mergeTarget, downloadedCount: viewedProject.downloadedCount, totalCount: viewedProject.totalCount })}
                  disabled={mergeBusy} title={t("把该剧已下载的分集合并成单个 mp4")}>
                  <Layers size={15} />{t(merging ? '合并中...' : '合并整部剧')}
                </button>}
                {viewedProject && <button type="button" className="icon-btn" aria-label={t("关闭")} title={t("关闭")}
                  onClick={() => setViewProjectKey("")}><X size={16} /></button>}
              </div>
            </div>
            <div className="dm-project-detail-content" ref={projectContentRef} tabIndex={0}>
              {!viewedProject && <p className="dm-project-placeholder">{t("选择一个项目查看分集。")}</p>}
              {viewedProject?.libraryOnly && <p className="dm-project-placeholder">{t("本地分集可直接合并。")}</p>}
              {olderMerges.length > 0 && (
                <details className="dm-merge-history" key={viewedProject.key}>
                  <summary>{t("合并记录")} · {olderMerges.length}</summary>
                  {olderMerges.map(record => {
                    const outcome = mergeStatus(record);
                    return (
                      <div className="dm-merge-history-item" key={record.id}>
                        <span title={mergeDetails(record).join('\n')}>{t(outcome.label)}{record.outputName && ` · ${record.outputName}`}</span>
                        {renderMergeActions(record)}
                      </div>
                    );
                  })}
                </details>
              )}
              {taskGroups.map(group => (
                <div className="dm-project-episodes" key={group.key} hidden={viewedProject?.key !== group.key}>
                  {downloadSections.filter(section => group[section.key]?.length > 0).map(section => (
                    <details key={section.key} className="dm-detail-section" data-status={section.key} aria-label={section.label} open>
                      <summary className="dm-section-toggle">{section.label} · {group[section.key].length}</summary>
                      <div className="dm-episode-grid">
                        {group[section.key].map(task => {
                          const isSelected = selected.has(task.id);
                          const status = isWaitingRetry(task) ? 'pending' : task.status;
                          const statusText = t(isWaitingRetry(task) ? '等待重试' : STATUS_TEXT[status] || status);
                          const label = `${task.title || task.filename} · ${statusText}`;
                          const number = Number(task.hongguoInfo?.vid_index);
                          const hasNumber = Number.isInteger(number) && number > 0;
                          return (
                            <button type="button" key={task.id} aria-label={label} aria-pressed={isSelected} title={label}
                              className={`ep-chip ep-${status}${isSelected ? ' ep-current' : ''}${hasNumber ? '' : ' dm-episode-wide'}`}
                              onClick={() => {
                                setViewProjectKey(group.key);
                                setInspectedTaskId(task.id);
                                toggleSelect(task.id);
                              }}>
                              <span className="ep-num">{hasNumber ? t(number) : seriesLabel(task)}</span>
                              {status === 'completed' && <Check size={11} className="ep-badge" aria-hidden="true" />}
                              {status === 'downloading' && <span className="ep-progress" style={{ width: `${task.progress || 0}%` }} />}
                            </button>
                          );
                        })}
                      </div>
                    </details>
                  ))}
                </div>
              ))}
              {task && (
                  <div key={task.id} className="dm-task">
                    <div className="dm-task-cover">
                      {task.videoInfo && task.videoInfo.cover ? (
                        <img src={task.videoInfo.cover} alt="" />
                      ) : (
                        <div className="cover-placeholder"><Film size={18} /></div>
                      )}
                    </div>
                    <div className="dm-task-body">
                      <div className="dm-task-title">{(task.title || task.filename)}</div>
                      <div className="dm-task-meta">
                        <span className={`status-tag status-${waitingRetry ? 'pending' : task.status}`}>{t(waitingRetry ? '等待重试' : STATUS_TEXT[task.status] || task.status)}</span>
                        {waitingRetry && <span className="dm-size">{t("自动重试 ")}{t(task.sourceRetries)}/{t(task.sourceRetryLimit || 3)} · {t(new Date(task.retryAt).toLocaleTimeString(getLanguage(), { hour12: false }))}{t(" 后排队")}</span>}
                        {task.status === 'downloading' && task.totalBytes > 0 && (
                          <span className="dm-size">{t(fmtBytes(task.receivedBytes))} / {t(fmtBytes(task.totalBytes))}</span>
                        )}
                        {['failed', 'stopped'].includes(task.status) && task.error && <span className="dm-error">{t(task.error)}</span>}
                      </div>
                      {['downloading', 'completed'].includes(task.status) && task.qualityNotice && <div className="dm-quality-notice">{t(task.qualityNotice)}</div>}
                      {task.nasWarning && <div className="dm-error">{t(task.nasWarning)}</div>}
                      {task.metadataWarning && <div className="dm-error">{t(task.metadataWarning)}</div>}
                      {(task.status === 'downloading' || task.status === 'pending') && (
                        <div className="dm-progress">
                          <div className="dm-progress-bar">
                            <div className="dm-progress-fill" style={{ width: pct + '%' }}></div>
                          </div>
                          <span className="dm-pct">{t(pct)}%</span>
                        </div>
                      )}
                    </div>
                    <div className="dm-task-actions">
                      {canStop && (
                        <button className="icon-btn" title={t(waitingRetry ? '停止自动重试' : '停止')} onClick={async () => {
                          try {
                            const result = await window.electronAPI.stopDownload(task.id);
                            if (!result?.success) throw new Error(result?.error || '停止失败');
                            await refresh();
                          } catch (error) { showToast(error.message || '停止失败', 'error'); }
                        }}>
                          <Square size={16} />
                        </button>
                      )}
                      {canRetry && (
                        <button className="icon-btn" title={t(waitingRetry ? '手动重试（共享冷却可能延后开始）' : '重试')} onClick={async () => {
                          try {
                            const result = await window.electronAPI.retryTask(task.id);
                            if (!result?.success) throw new Error(result?.error || '重试失败');
                          } catch (error) { showToast(error.message || '重试失败', 'error'); }
                        }}>
                          <RefreshCw size={16} />
                        </button>
                      )}
                      <button className="icon-btn" title={t("打开文件夹")} onClick={() => openTaskFolder(task.id)}>
                        <Folder size={16} />
                      </button>
                      <button
                        className="icon-btn icon-btn-danger"
                        title={t("删除任务（可选是否同时删除本地文件）")}
                        onClick={() => {
                          askDelete([task], `删除《${task.hongguoInfo && task.hongguoInfo.series_title ? task.hongguoInfo.series_title : ''}》第 ${task.hongguoInfo ? task.hongguoInfo.vid_index : ''} 集任务`);
                        }}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
              )}
            </div>
          </section>
        </div>
      )}

      {toast && (
        <div className={`dm-toast dm-toast-${toast.type}`} role={toast.type === 'error' ? 'alert' : 'status'} onClick={() => setToast(null)}>
          {t(toast.text)}
        </div>
      )}

      {mergeQueueOpen && (
        <div className="player-confirm-mask" onClick={closeMergeQueue}>
          <div className="player-confirm dm-merge-queue" role="dialog" aria-modal="true" aria-labelledby="dm-merge-queue-title"
            tabIndex={-1} onClick={event => event.stopPropagation()}>
            <div id="dm-merge-queue-title" className="player-confirm-title"><Layers size={17} />{t("合并任务")}</div>
            <div className="dm-merge-queue-columns">
              <section aria-label={t("选择剧季")}>
                <h3>{t("选择剧季")}</h3>
                <div className="dm-merge-queue-list">
                  {mergeCandidates.length === 0 && <p>{t("暂无可合并的剧集")}</p>}
                  {mergeCandidates.map(({ id, title, status }) => (
                    <label className="dm-merge-queue-choice" data-unavailable={Boolean(status)} key={id}>
                      <input type="checkbox" checked={status === '队列中' || (!status && mergeSelected.has(id))}
                        disabled={merging || Boolean(status)}
                        onChange={event => {
                          const checked = event.target.checked;
                          setMergeSelected(previous => {
                            const next = new Set(previous);
                            if (checked) next.add(id);
                            else next.delete(id);
                            return next;
                          });
                        }} />
                      <span>{title}</span>
                      {status && <span className="dm-merge-queue-muted">{t(status)}</span>}
                    </label>
                  ))}
                </div>
              </section>
              <section aria-label={t("任务列表")}>
                <h3>{t("任务列表")}</h3>
                <div className="dm-merge-queue-list">
                  {mergeTasks.length === 0 && <p>{t("暂无合并任务")}</p>}
                  {[...activeMerges, ...mergeTasks.filter(task => task.status !== 'running' && task.status !== 'queued')].map(record => {
                    const outcome = mergeStatus(record);
                    return (
                      <div className="dm-merge-queue-item" key={record.id}>
                        <div className="dm-merge-queue-item-body">
                          <span>{record.seriesTitle}</span>
                          {record.status === 'failed' && record.error && <small title={t(record.error)}>{t(record.error)}</small>}
                        </div>
                        <span className={`dm-merge-status status-tag status-${outcome.tone}`}>
                          {t(outcome.label)}{outcome.percent != null && <> {outcome.percent}%</>}
                        </span>
                        {renderMergeActions(record)}
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
            <p className="dm-merge-queue-muted">{t("每批按季号从小到大逐个合并，使用开始时已下载的分集。")}</p>
            {batchMergeError && <p className="alert-error" role="alert">{t(batchMergeError)}</p>}
            <div className="player-confirm-foot">
              <label className="dm-merge-queue-mode">
                {t("合并方式")}
                <select className="input-field" value={batchMergeMode} disabled={merging} onChange={event => setBatchMergeMode(event.target.value)}>
                  <option value="fast">{t("智能快速合并")}</option>
                  <option value="compatible">{t("兼容合并（H.264）")}</option>
                  <option value="1080">{t("高质量分辨率合并")}</option>
                </select>
              </label>
              <button type="button" className="btn btn-outline" onClick={closeMergeQueue} disabled={merging}>{t("关闭")}</button>
              <button type="button" className="btn btn-primary" onClick={submitMergeBatch} disabled={merging || !selectedMergeIds.length}>
                {t("加入合并队列")}{selectedMergeIds.length > 0 && ` (${selectedMergeIds.length})`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 合并格式选择 */}
      {mergeAsk && (
        <div className="player-confirm-mask" onClick={() => closeMergeDialog()}>
          <div className="player-confirm" role="dialog" aria-modal="true" aria-label={t('合并导出')} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <div className="player-confirm-title" style={{ color: 'var(--accent)' }}>
              <Layers size={17} />{t("合并整部剧")}</div>
            <div className="player-confirm-msg">
              <p>{t("将《")}{mergeAsk.series_title}{t("》的全部已下载分集合并为一个 mp4。未下载的分集不会自动补齐。")}</p>
              {mergeAsk.downloadedCount < mergeAsk.totalCount && <p className="dm-episode-incomplete">
                {t("未下齐（{0}/{1} 集），合集文件名会标记为未下齐。", [mergeAsk.downloadedCount, mergeAsk.totalCount])}
              </p>}
              <p><b>{t("高质量分辨率合并")}</b>{t("：逐集检查实际文件，全部达到1080P才能开始；有低清分集请选快速或兼容合并。")}</p>
              <p><b>{t("快速合并")}</b>{t("：优先无损拼接，保留每段原分辨率，部分设备可能不兼容。")}</p>
              <p><b>{t("兼容合并")}</b>{t("：必要时转为H.264/AAC，仍保留每段原分辨率，处理较慢。")}</p>
              <p>{t("三种方式都保留原文件，只合并已下载分集，不自动补齐，也不会把低清变成真高清。")}</p>
              <label className="dm-confirm-check">
                <input type="checkbox" checked={mergeDeleteSources} onChange={event => setMergeDeleteSources(event.target.checked)} />
                <span>{t("合并成功后删除已合并分集")}</span>
              </label>
              <p>{t("开启后会永久删除本次已合并的分集视频和下载记录；合并失败、取消或输出未成功时不会删除。")}</p>
              {mergeError && <p className="alert-error" role="alert">{t(mergeError)}</p>}
            </div>
            <div className="player-confirm-foot">
              <button className="btn btn-outline" onClick={() => doMerge(false, true)} disabled={merging}>{t("高质量分辨率合并")}</button>
              <button className="btn btn-outline" onClick={() => closeMergeDialog()} disabled={merging}>{t("取消")}</button>
              <button className="btn btn-outline" onClick={() => doMerge(true)} disabled={merging}>{t("兼容合并（H.264）")}</button>
              <button className="btn btn-primary" onClick={() => doMerge(false)} disabled={merging}>{t("智能快速合并")}</button>
            </div>
          </div>
        </div>
      )}

      {/* 删除确认（可选是否连本地文件一起删） */}
      {confirmAsk && (
        <div className="player-confirm-mask" onClick={() => setConfirmAsk(null)}>
          <div className="player-confirm" role="dialog" aria-modal="true" aria-label={t(confirmAsk ? confirmAsk.title : '合并导出')} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <div className="player-confirm-title">
              <Trash2 size={17} />
              {t(confirmAsk.title)}
            </div>
            <div className="player-confirm-msg">
              <p>{t("共 ")}{t(confirmAsk.count)}{t(" 个任务，其中 ")}{t(confirmAsk.withFile)}{t(" 个已下载完成")}{t(confirmAsk.estBytes > 0 ? `（约 ${fmtSize(confirmAsk.estBytes)}）` : '')}。</p>
              <label className="dm-confirm-check">
                <input
                  type="checkbox"
                  checked={!!confirmAsk._del}
                  onChange={(e) => setConfirmAsk({ ...confirmAsk, _del: e.target.checked })}
                />
                <span>{t("同时删除本地文件")}{t(confirmAsk.estBytes > 0 ? `（释放约 ${fmtSize(confirmAsk.estBytes)}）` : '')}
                </span>
              </label>
              <p className="dm-confirm-hint">{t("不勾选则只移除任务记录，磁盘上的视频文件会保留（可在文件管理器里自行管理）。")}</p>
            </div>
            <div className="player-confirm-foot">
              <button className="btn btn-outline" onClick={() => setConfirmAsk(null)}>{t("取消")}</button>
              <button
                className={`btn ${confirmAsk._del ? 'btn-danger-solid' : 'btn-primary'}`}
                onClick={async () => {
                  const fn = confirmAsk.onOk;
                  const del = !!confirmAsk._del;
                  setConfirmAsk(null);
                  await fn(del);
                }}
              >
                {t(confirmAsk._del ? '删除任务和文件' : '仅删除记录')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default DownloadManager;
