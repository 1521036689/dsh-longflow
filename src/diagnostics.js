/** 手动的一次采样；没有全局心跳，没有消息内容采集。 */
export function startSample(env, done, durationMs = 8000) {
  const started = env.now(); let stopped = false; let last = null; let frameId; let timerId; let observer;
  let frameCount = 0; let maxFrameGapMs = 0; let longTasks = 0; let blockingMs = 0; let maxTaskMs = 0; let hiddenFrames = 0;
  const collect = entries => {
    for (const entry of entries) {
      if (Number.isFinite(entry.startTime) && entry.startTime < started) continue;
      if (!Number.isFinite(entry.duration) || entry.duration < 50) continue;
      longTasks++; blockingMs += Math.max(0, entry.duration - 50); maxTaskMs = Math.max(maxTaskMs, entry.duration);
    }
  };
  let longTaskSupported = false;
  try {
    observer = new env.PerformanceObserver(list => { if (!stopped) collect(list.getEntries()); });
    observer.observe({ type: 'longtask', buffered: false }); longTaskSupported = true;
  } catch { observer?.disconnect(); observer = undefined; }
  const stopVisibility = env.onVisibility?.(() => { last = null; });
  const cleanup = () => { env.cancelFrame(frameId); env.clearTimer(timerId); observer?.disconnect(); stopVisibility?.(); };
  const frame = time => {
    if (stopped) return;
    if (env.hidden()) { last = null; hiddenFrames++; }
    else { if (last !== null) maxFrameGapMs = Math.max(maxFrameGapMs, time - last); last = time; frameCount++; }
    frameId = env.requestFrame(frame);
  };
  frameId = env.requestFrame(frame);
  timerId = env.setTimer(() => {
    if (stopped) return;
    collect(observer?.takeRecords?.() ?? []); stopped = true; cleanup();
    done({ durationMs: Math.round(env.now() - started), frameCount, maxFrameGapMs: Math.round(maxFrameGapMs),
      longTasks, blockingMs: Math.round(blockingMs), maxTaskMs: Math.round(maxTaskMs), longTaskSupported, hiddenFrames });
  }, durationMs);
  return { cancel() { if (!stopped) { stopped = true; cleanup(); } } };
}

export function diagnosticReport(data, metrics, sample) {
  const pick = (value, keys) => Object.fromEntries(keys.filter(key => ['number', 'boolean'].includes(typeof value?.[key]) && (typeof value[key] !== 'number' || Number.isFinite(value[key]))).map(key => [key, value[key]]));
  return {
    plugin: 'dsh-qingzhou', version: data?.version, createdAt: new Date().toISOString(),
    settings: pick(data?.settings, ['enabled', 'manualFold', 'snapshotEnabled', 'fastOutline', 'initialMessages', 'overscan']),
    rendering: pick(metrics, ['total', 'sleeping']),
    outline: pick(data?.performance?.outline, ['active', 'enabled', 'builds', 'restores', 'events']),
    opening: pick(data?.performance?.opening, ['active', 'openings', 'limited']),
    sample: sample ? pick(sample, ['durationMs', 'frameCount', 'maxFrameGapMs', 'longTasks', 'blockingMs', 'maxTaskMs', 'longTaskSupported', 'hiddenFrames']) : null,
  };
}
