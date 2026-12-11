import test from 'node:test';
import assert from 'node:assert/strict';

test('按需采样计算阻塞量，结束或取消后清理全部句柄', async () => {
  const { startSample } = await import('../src/diagnostics.js');
  let frame; let timer; let onEntry; let disconnected = 0; let result; let time = 0;
  let frames = 0; let timers = 0;
  class Observer { constructor(callback) { onEntry = callback; } observe() {} disconnect() { disconnected++; } takeRecords() { return []; } }
  const env = {
    now: () => time, hidden: () => false, PerformanceObserver: Observer,
    requestFrame(callback) { frame = callback; frames++; return frames; }, cancelFrame() { frames--; },
    setTimer(callback) { timer = callback; timers++; return 1; }, clearTimer() { timers--; },
  };
  const sample = startSample(env, value => { result = value; });
  time = 16; frame(time); time = 116; frame(time);
  onEntry({ getEntries: () => [{ duration: 60 }, { duration: 120 }] });
  time = 8000; timer();
  assert.equal(result.longTasks, 2); assert.equal(result.blockingMs, 80); assert.equal(result.maxFrameGapMs, 100);
  assert.equal(result.durationMs, 8000); assert.equal(disconnected, 1);
  sample.cancel(); assert.equal(disconnected, 1);
  const second = startSample(env, () => assert.fail('取消不能发布完成结果'));
  second.cancel(); assert.equal(disconnected, 2);
});

test('诊断只允许白名单数值与设置，不携带正文、账号或路径', async () => {
  const { diagnosticReport } = await import('../src/diagnostics.js');
  const result = diagnosticReport({ version: '1.1.0', settings: { enabled: true, snapshotEnabled: true, fastOutline: true, initialMessages: 24, overscan: 900 },
    performance: { outline: { active: true, builds: 5 }, opening: { active: true, limited: 3 } },
    snapshots: { target: 'C:/secret', routed: 4 }, account: 'secret', scan: { path: 'secret' } },
    { total: 30, sleeping: 24, secret: 'private-text' }, { longTasks: 2, message: 'private-text' });
  const text = JSON.stringify(result);
  assert.ok(text.includes('initialMessages')); assert.ok(text.includes('longTasks'));
  assert.ok(!text.includes('private-text')); assert.ok(!text.includes('secret')); assert.ok(!text.includes('target'));
});

test('后台停顿跨越的时间不计为可见页面卡顿，取消时移除可见性监听', async () => {
  const { startSample } = await import('../src/diagnostics.js');
  let frame; let finish; let visibility; let hidden = false; let result; let removed = 0;
  const task = startSample({ now: () => 0, hidden: () => hidden,
    requestFrame(fn) { frame = fn; return 1; }, cancelFrame() {}, setTimer(fn) { finish = fn; return 1; }, clearTimer() {},
    onVisibility(fn) { visibility = fn; return () => { removed++; }; },
  }, value => { result = value; });
  frame(16); hidden = true; visibility(); hidden = false; visibility(); frame(5000); frame(5016); finish();
  assert.equal(result.maxFrameGapMs, 16); assert.equal(removed, 1); task.cancel(); assert.equal(removed, 1);
});
