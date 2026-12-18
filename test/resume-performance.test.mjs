import test from 'node:test';
import assert from 'node:assert/strict';
import { createClientHarness } from './client-harness.mjs';

const message = (index, session = 'resume') => ({
  key: 'node-' + index, kind: 'assistant-step', data: { blocks: [] },
  location: { kind: 'step', turn: { turn: index, status: 'closed' } },
});

test('RC4 真实长流开关不会接管聊天节点或卸载仍被原生管理的消息', async () => {
  const harness = await createClientHarness({ version: '0.3.0-rc.4',
    settings: { enabled: true, manualFold: true, overscan: 900 } });
  try {
    assert.equal(harness.entry.component, harness.native, 'RC4 原生聊天组件保持原样');
    const instance = harness.mount(harness.native, { node: message(1), sessionId: 'native-rc4' });
    assert.equal(instance.output, null);
    assert.equal(instance.renders, 1, '不能叠加第二套休眠或再渲染包装层');
  } finally { harness.dispose(); }
});

test('切换或打开长会话时只为视口邻域挂载富内容，其余条目一次渲染直接休眠', async () => {
  const harness = await createClientHarness({ settings: { enabled: true, manualFold: false, overscan: 350 } });
  try {
    const instances = Array.from({ length: 40 }, (_, index) => harness.mount(
      harness.entry.component, { node: message(index), sessionId: 'lazy-open' },
      { rect: () => ({ top: index * 100, bottom: index * 100 + 96, height: 96 }) },
    ));
    const rich = instances.flatMap((instance, index) => instance.output.children[0]?.type === harness.native ? [index] : []);
    assert.deepEqual(rich, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], '只有视口及预加载范围内的消息挂载原生内容');
    for (const instance of instances.slice(10)) {
      assert.equal(instance.renders, 1, '离屏消息首帧就是休眠占位，不再完整渲染一遍后卸载');
      assert.ok(parseFloat(instance.output.props.style.height) > 0, '休眠占位保留非零几何，避免首帧全部堆叠');
    }
  } finally { harness.dispose(); }
});

test('滚回休眠消息和离开预加载范围都按每帧预算逐步执行', async () => {
  const harness = await createClientHarness({ settings: { enabled: true, manualFold: false, overscan: 350 } });
  try {
    const count = 24;
    const instances = Array.from({ length: count }, (_, index) => harness.mount(
      harness.entry.component, { node: message(index), sessionId: 'frame-budget' },
      { cost: 4, rect: () => ({ top: 1000 + index * 100, bottom: 1096 + index * 100, height: 96 }) },
    ));
    const richCount = () => instances.filter(instance => instance.output.children[0]?.type === harness.native).length;
    assert.equal(richCount(), 0);
    harness.setNow(0);
    harness.intersect(instances.map(instance => [instance.element, true]));
    assert.equal(harness.pendingFrames(), 1, '同一批交叉事件只排一帧，不逐条请求渲染');
    harness.stepFrame();
    assert.equal(richCount(), 2, '首个 6ms 预算内只恢复两条，每条模拟渲染耗时 4ms');
    let frames = 1;
    while (harness.pendingFrames() && frames < 100) { harness.stepFrame(); frames++; }
    assert.equal(richCount(), count, '持续滚动时后续帧继续恢复，所有消息最终可见');
    assert.equal(frames, count / 2, '预算边界后让出当前帧，下一帧继续');

    harness.setNow(0);
    harness.intersect(instances.map(instance => [instance.element, false]));
    assert.equal(harness.pendingFrames(), 1);
    harness.stepFrame();
    assert.equal(count - richCount(), 2, '卸载富内容同样受帧预算限制，不在一帧同步卸载整批');
    while (harness.pendingFrames()) harness.stepFrame();
    assert.equal(richCount(), 0);
    assert.equal(harness.now(), 96, '每帧两条、每条 4ms，休眠批次同样按帧预算推进');
  } finally { harness.dispose(); }
});

test('再次进入会话沿用已测真实高度，休眠和恢复不触发整批强制布局测量', async () => {
  const harness = await createClientHarness({ settings: { enabled: true, manualFold: false, overscan: 350 } });
  try {
    let top = 0;
    const props = { node: message(7, 'height-cache'), sessionId: 'height-cache' };
    const first = harness.mount(harness.entry.component, props,
      { rect: () => ({ top, bottom: top + 240, height: 240 }) });
    assert.equal(first.output.children[0]?.type, harness.native);
    top = 2000;
    harness.intersect([[first.element, false]]);
    harness.stepFrame();
    assert.equal(first.output.props.style.height, '240px');
    const measured = first.renders;
    first.unmount();

    const second = harness.mount(harness.entry.component, props,
      { rect: () => ({ top: 2000, bottom: 2240, height: 240 }) });
    assert.equal(parseFloat(second.output.props.style.height), 240, '重进会话首帧直接使用上次实测高度');
    assert.equal(second.output.children[0], null);
    assert.equal(second.renders, 1);
    assert.ok(measured > 0);
  } finally { harness.dispose(); }
});
