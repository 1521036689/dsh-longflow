<p align="center"><img src="assets/cover.svg" alt="长流 Longflow · 长对话与存储工具箱" width="100%"></p>

<p align="center">
  <a href="https://github.com/1521036689/dsh-longflow/releases/tag/v1.3.0">v1.3.0</a> ·
  <a href="https://github.com/topics/dsh-plugin">DSH 插件</a> ·
  <a href="LICENSE">MIT</a> ·
  <a href="CHANGELOG.md">更新记录</a>
</p>

长流（Longflow）是一个 DeepSeek Harness（DSH）长对话与存储工具箱。DSH 0.3.0-rc.4 已自行管理消息内容的按需呈现、工作步骤折叠、回复显示与滚动，长流不再重复这些能力，专注四件仍有价值的事：**首屏消息预算、自定义快照目录、空间用量扫描和按需性能诊断**。

Longflow is a toolbox for DSH conversations and storage. On DSH 0.3.0-rc.4 the host owns message presentation, folding and scrolling; Longflow keeps opening-batch limits, configurable snapshot directories, storage usage scans and on-demand diagnostics.

## 适用版本

已适配 **Windows 桌面版 DSH 0.2.2-rc.5、0.3.0-rc.1、0.3.0-rc.2、0.3.0-rc.3 和 0.3.0-rc.4**，并在同版本 Windows 网页版（`dsh web`）上实测。

**在 RC4 上**，长流不替换聊天节点、不卸载消息正文，也不改写回复或折叠策略。面板只呈现首屏消息预算、快照、扫描与诊断；旧的休眠、预加载、历史目录加速和结束收起控件不再展示，已经保存的旧档位保持原样。**RC5、RC1–RC3** 仍保留旧的呈现适配；RC2 起回合目录由 sessionData 持有，旧式目录重建接口不存在，因此历史目录优化仅在 RC5 的已验证接口上可用，RC1–RC4 一直沿用原生。未知版本、其它操作系统尚未验收；内部接口变化或被锁定时，对应优化停用。

## 安装

### 网页版与其他 CLI 管理的 profile

全局 CLI 安装 rc.4 后，用 `dsh plugin --profile web add <本地 tgz 路径>` 安装下载的本地安装包（示例）：

```powershell
dsh plugin --profile web add "dsh-longflow@file:C:/你的下载目录/dsh-longflow-1.3.0.tgz"
```

随后重启网页版服务，打开 `浏览器访问地址 → 设置 → 长流` 即可。桌面 `desktop` profile 由 DSH Electron 独占，不能直接用 `dsh plugin --profile desktop` 管理；请在桌面应用内通过 **插件 → 添加插件** 选择本地安装包，或使用桌面随包 CLI 中的插件管理入口。

### 桌面版

1. 启动或打开 DSH，进入 **插件 → 添加插件**（或插件市场中的添加入口）。
2. 从 [v1.3.0 Release](https://github.com/1521036689/dsh-longflow/releases/tag/v1.3.0) 下载 `dsh-longflow-1.3.0.tgz`，选择这个本地文件。
3. 安装完成后重启 DSH，进入 **设置 → 长流**。RC4 上应看到“DSH 原生呈现已接管”和四个保留的工具入口。

插件包已包含构建好的 `client.js`，无需单独构建或增加运行依赖。卸载长流时，在 DSH 的插件管理界面移除 `dsh-longflow`（网页版用 `dsh plugin --profile web remove dsh-longflow`）。卸载不会删除设置或快照，它们保留于 `.dsh/longflow/settings.json` 与 `DSH-Longflow/snapshots`。

## 在 RC4 上实际能做什么

| 功能 | 行为与适用场景 |
|---|---|
| 首屏消息预算 | 24 / 50 / 原生三档，默认 24，下次打开或重连生效。只限制宿主打开聊天时预取的消息事件数量，不删除历史、不修改摘要。适合减少长会话重新打开时的初始呈现量；实际启动收益随会话与机器变化。 |
| 自定义新快照目录 | 为后续工作区快照指定绝对路径；保存前真实创建、写入验证，可随时恢复默认。只影响新快照，旧快照不搬移。适合把快照放到空间充足的磁盘。 |
| 历史快照查看与清理 | 按当前、默认及系统临时目录查看历史快照，筛选保留天数，最多选择 100 个确认清理。当前运行可能使用、备份、只读或仍年轻的快照保留。它不删除聊天记录、附件或工作区文件。 |
| 存储用量扫描 | 按需统计会话历史、附件、插件数据、应用缓存和新工作区快照，互斥分类、说明缺失或未完整统计。平时不后台遍历磁盘。适合排查 DSH 数据占了多少空间。 |
| 按需性能诊断 | 打开面板后手动采样 8 秒，查看长任务数、阻塞合计和最长帧间隔；平时不采集。复制内容只含白名单计数，不含聊天正文或账号，适合向插件或宿主维护者报告卡顿。 |

### 旧宿主上的兼容功能

RC5、RC1–RC3 仍可在面板调整轻量呈现、滚动预加载、结束收起等旧档位；RC4 不展示这些控件，也不会把旧档位应用到当前聊天。RC4 的消息正文、工具与思考、工作步骤、回复显示与滚动全部沿用 DSH 自身行为；用户在 DSH 中设置的“全部回复 / 仅最终回答”、收起时机与显示模式继续生效。

## 给快照安个新家

长流 1.2.0 起默认使用 `DSH-Longflow/snapshots` 与 `.dsh/longflow/settings.json`。旧版本 1.1.x 留下的设置与快照目录不会自动搬移或删除；如需沿用旧快照，请在面板中把新快照目录填为旧路径并保存，原文件保持原位。

在设置页填写完整路径，例如 `D:/DSH-Longflow/snapshots`，点击 **保存目录**。保存后立即影响后续新快照，重启继续使用；留空或点击 **恢复默认** 回到默认位置。失败时保留原设置。Windows 默认目录位于插件所在盘根目录下的 `DSH-Longflow/snapshots`，以面板显示的实际目录为准。插件只接管系统临时目录中 `dsh-workspace-changes-` 前缀的新目录，不搬移或删除旧快照，不改变全局 TEMP。

## 数据与边界

- 设置保存于 `~/.dsh/longflow/settings.json`；修改前保留只读备份。自定义目录会在本机面板中显示。
- 插件不上传数据、不增加遥测、不发送模型请求。诊断复制不包含对话正文、账号、路径或容量扫描详情。
- RC4 不添加消息虚拟化、休眠或收起层。消息正文、历史分页、实时事件树和会话日志增长由宿主管理；首屏预算不改变已经加载到运行时中的历史。
- 容量扫描只统计面板列出的目录，不代表整块硬盘或全部 DSH 数据。清理只针对历史快照，且需在面板再次确认。
- 不建议与修改同一历史目录或渲染插槽的其它性能插件叠加。检测到不兼容时保留原生；组合效果需单独验证。

## 开发与验证

使用 Node.js 24，无需 `npm install`：

```powershell
npm run check
npm test
npm run build
npm run pack:check
```

默认测试运行可独立验证的行为，并将真实宿主集成用例标记为跳过。RC5 专项测试使用 `DSH_TEST_ROOT` 指向含 `0.2.2-rc.5` 模块的运行包目录；RC 首屏集成测试使用 `DSH_RC2_TEST_ROOT` 指向含目标版本模块的 CLI 包目录，并用 `DSH_HOST_VERSION` 指定目标版本，然后运行 `npm test`。版本不匹配时会跳过对应版本的真实宿主用例。

```powershell
$env:DSH_TEST_ROOT = 'X:/path/to/dsh'
$env:DSH_RC2_TEST_ROOT = 'X:/path/to/rc4/node_modules/@deepseek-ai/dsh'
$env:DSH_HOST_VERSION = '0.3.0-rc.4'
npm test
Remove-Item Env:DSH_TEST_ROOT
Remove-Item Env:DSH_RC2_TEST_ROOT
Remove-Item Env:DSH_HOST_VERSION
```

v1.2.1 曾在真实 rc.4 会话副本上以 Chrome 滚轮对照测出重复包装会唤醒原生隐藏行；v1.2.2 改为委托原生后，向上翻页中位帧间隔由 42.2 ms 恢复到 6.1 ms，与无插件原生基线一致。v1.3.0 延续该边界，只精简 RC4 面板与产品定位，不改变渲染路径。自动测试不能替代真实机器上的主观流畅度与在线模型回合验收。

## 致谢与许可

历史目录的 preview 和线性折叠思路参考 [dsh-large-proj-perf](https://github.com/orangeofcarl0-sys/dsh-large-proj-perf/tree/5e9898bb6e0c223697db1f90808a7f79b50eecad)，MIT 声明保留于 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。也调研过 [dsh-coldread-cache](https://github.com/iuuuuuuuu/dsh-coldread-cache) 与 [dsh-render-perf](https://github.com/wendou-chen/dsh-render-perf)。

本项目采用 [MIT 许可](LICENSE)。社区作品，与 DeepSeek 官方无隶属关系。
