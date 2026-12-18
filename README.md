<p align="center"><img src="assets/cover.svg" alt="长流 Longflow · 让长对话轻一点" width="100%"></p>

<p align="center">
  <a href="https://github.com/1521036689/dsh-longflow/releases/tag/v1.2.2">v1.2.2</a> ·
  <a href="https://github.com/topics/dsh-plugin">DSH 插件</a> ·
  <a href="LICENSE">MIT</a> ·
  <a href="CHANGELOG.md">更新记录</a>
</p>

长流（Longflow）是一个 DeepSeek Harness（DSH）社区插件。DSH 0.3.0-rc.4 已内置消息按需呈现与滚动管理，长流在这个版本沿用宿主原生消息、工作步骤和回复显示，提供首屏消息预算、快照、用量扫描与诊断；在仍使用旧呈现接口的宿主上保留离屏富内容休眠。

Longflow is a community plugin for DeepSeek Harness: offscreen content sleeping, faster history outline rebuilds, smaller opening batches, and configurable directories for new workspace snapshots.

## 适用版本

已适配 **Windows 桌面版 DSH 0.2.2-rc.5、0.3.0-rc.1、0.3.0-rc.2、0.3.0-rc.3 和 0.3.0-rc.4**，并在同版本 Windows 网页版（`dsh web`）上实测可用。**从长流 1.2.2 起，RC4 的消息正文、工作步骤折叠、回复显示与滚动完全沿用宿主原生实现**，不再包装聊天节点或流程插槽；首屏预算、设置面板、快照路由仍可用。真实 RC4 隔离宿主已对照验证向上翻页与会话切换，历史目录按设计回退原生。RC3 及更早仍按旧呈现接口适配；RC2 起回合目录状态由 sessionData 持有，历史加速依赖的旧式 registrations/buildCell/restore 接口已移除，因此长流在 RC1–RC4 保留原生目录实现并显示回退原因。未知版本、其它操作系统尚未验收；内部接口变化或被锁定时，对应优化停用。

## 安装

### 网页版与其他 CLI 管理的 profile

全局 CLI 安装 rc.4 后，用 `dsh plugin --profile web add <本地 tgz 路径>` 安装下载的本地安装包（示例）：

```powershell
dsh plugin --profile web add "dsh-longflow@file:C:/你的下载目录/dsh-longflow-1.2.2.tgz"
```

随后重启网页版服务，打开 `浏览器访问地址 → 设置 → 长流` 确认插件面板即可。桌面 `desktop` profile 由 DSH Electron 独占，不能直接用 `dsh plugin --profile desktop` 管理；请在桌面应用内通过 **插件 → 添加插件** 选择下载的本地安装包，或使用桌面随包 CLI 中的插件管理入口。

### 桌面版

1. 启动 DSH，打开 **插件 → 添加插件**（或插件市场中的添加入口）。
2. 从 [v1.2.2 Release](https://github.com/1521036689/dsh-longflow/releases/tag/v1.2.2) 下载 `dsh-longflow-1.2.2.tgz`，在添加插件界面选择这个本地文件。
3. 安装完成后重启 DSH，进入 **设置 → 长流**。

插件包已包含构建好的 `client.js`，无需单独构建或增加运行依赖。

卸载长流时，在 DSH 的插件管理界面移除 `dsh-longflow`（网页版用 `dsh plugin --profile web remove dsh-longflow`）。卸载不会删除你的设置或快照：它们保留于 `.dsh/longflow/settings.json` 与 `DSH-Longflow/snapshots`。

## 功能

| 功能 | 使用方式与行为 |
|---|---|
| 宿主原生呈现（RC4） | 1.2.2 起，RC4 的消息内容、工作步骤折叠、回复显示、滚动锚定与分页直接使用 DSH 原生实现；长流不替换聊天插槽、不卸载消息正文，也不强制收起回合。回复显示沿用 DSH 的“全部回复 / 仅最终回答”偏好。 |
| 轻量呈现（旧宿主） | 仅 RC5、RC1–RC3 使用：已结束消息离开预加载范围后卸载富内容，保留高度占位；滚回时恢复。开放回合、未知状态、焦点和选区受到保护。RC4 面板会显示“沿用宿主原生呈现”。 |
| 完整呈现（旧宿主） | 仅在旧适配生效时，按 Ctrl+F、跨屏选择或面板按钮恢复全部已加载消息。RC4 由宿主管理查找与折叠。 |
| 回答结束后收起工作步骤（旧宿主） | 仅在 RC5、RC1–RC3 使用；收起中间回复、工具与思考并保留最终答复，支持手动展开和搜索恢复。RC4 由宿主按用户设置处理，长流不再改写回复策略。 |
| 首屏消息预算 | 24 / 50 / 原生三档，默认 24；下次打开或重连生效。按原生消息事件计数，向上翻页仍可读取更早历史。 |
| 滚动预加载（旧宿主） | 仅旧适配生效：节省内存 / 均衡 / 滚动优先，分别为 350 / 900 / 1600px。RC4 滚动邻域由宿主管理，面板置灰并保留已保存档位。 |
| 帧预算恢复（旧宿主） | RC5、RC1–RC3 的离屏内容进入预加载范围后按约 6ms 的每帧预算分批挂载、休眠。RC4 不再执行第二套消息调度。 |
| 合并收起刷新（旧宿主） | 旧适配中同一批挂载的结束回合控制行共享一次订阅刷新。RC4 不包装流程，直接沿用原生状态管理。 |
| 历史目录加速 | 在已验证的 RC5 投影接口中优化同步冷重建；RC1–RC4 接口不同，自动保留原生实现。实时事件继续使用宿主逻辑。 |
| 按需诊断 | 手动采样 8 秒，查看长任务、阻塞合计和最长帧间隔；复制诊断仅含白名单统计。 |
| 扫描用量 | 按需统计会话、附件、插件数据、缓存及新快照；只读、有界、不跟随链接，明确报告缺失或未完成。 |
| 自定义新快照目录 | 输入绝对路径后保存；自动创建目录并真实验证可写。只影响未来新快照，旧快照留在原位。 |

## 给快照安个新家

长流 1.2.0 起默认使用 `DSH-Longflow/snapshots` 与 `.dsh/longflow/settings.json`。旧版本 1.1.x 留下的设置与快照目录不会自动搬移或删除；如需沿用旧快照，请在面板中把新快照目录填为旧路径并保存，原文件保持原位。

在设置页填写完整路径，例如 `D:/DSH-Longflow/snapshots`，点击 **保存目录**。保存后立即影响后续新快照，重启继续使用；留空或点击 **恢复默认** 可以回到默认位置。失败时保留原设置。

Windows 默认目录位于**插件所在盘根目录**下的 `DSH-Longflow/snapshots`，例如插件安装在 D 盘时为 `D:/DSH-Longflow/snapshots`。插件装在系统盘时，默认目录也在系统盘；希望减轻系统盘占用，请指定其它可写盘。以面板显示的实际目录为准。

![1.1.1 快照目录设置](assets/snapshot-directory.png)

*真实 1.1.1 界面截图，路径已替换为示例。*

插件仅接管系统临时目录中 `dsh-workspace-changes-` 前缀的新目录，不搬移、清理或删除旧快照，不改变全局 TEMP。目标不可用时，创建调用回退到原位置；关闭开关后，后续快照恢复宿主位置。

## 数据与边界

- 设置保存于用户主目录的 `.dsh/longflow/settings.json`；修改前保留只读备份。自定义目录会在本机面板中显示。
- 插件不上传数据、不增加遥测、不发送模型请求。诊断复制不包含对话正文、账号、路径或容量扫描详情。
- RC4 不添加列表虚拟化、消息休眠或收起层，只保留首屏预算、快照、扫描与诊断。旧宿主上的轻量呈现也保留原生外层节点和已加载事件；首次打开仍由宿主解码日志，实时事件树和会话日志增长仍由宿主管理。
- 容量扫描仅统计面板列出的目录，不代表整块硬盘或全部 DSH 数据，也不执行清理。
- 不建议与修改同一历史目录或渲染插槽的其它性能插件叠加。检测到不兼容时会退回原生；组合效果需单独验证。

## 开发与验证

使用 Node.js 24，无需 `npm install`：

```powershell
npm run check
npm test
npm run build
npm run pack:check
```

默认测试运行可独立验证的行为，并将真实宿主集成用例标记为跳过。RC5 专项测试使用 `DSH_TEST_ROOT` 指向含 `0.2.2-rc.5` 模块的运行包目录；RC 首屏集成测试使用 `DSH_RC2_TEST_ROOT` 指向含目标版本模块的 CLI 包目录，并用 `DSH_HOST_VERSION` 指定目标版本（默认 `0.3.0-rc.2`，RC3/RC4 分别传 `0.3.0-rc.3` / `0.3.0-rc.4`），然后运行 `npm test`。版本不匹配时会跳过对应版本的真实宿主用例。

```powershell
$env:DSH_TEST_ROOT = 'X:/path/to/dsh'
$env:DSH_RC2_TEST_ROOT = 'X:/path/to/rc4/node_modules/@deepseek-ai/dsh'
$env:DSH_HOST_VERSION = '0.3.0-rc.4'
npm test
Remove-Item Env:DSH_TEST_ROOT
Remove-Item Env:DSH_RC2_TEST_ROOT
Remove-Item Env:DSH_HOST_VERSION
```

1.1.1 的桌面验收覆盖目录保存、中文路径、恢复默认、设置持久化、开关、滚回、查找/选区和窄屏。路由另经真实 Node 文件系统测试；**未发起新的模型轮次，尚未在线验收该轮次中的快照创建**。自动测试不能替代这项在线验收。

反馈问题时，请说明 DSH/插件版本、复现步骤及面板状态；可附白名单诊断。截图前请检查路径等个人信息。

## 致谢与许可

历史目录的 preview 和线性折叠思路参考 [dsh-large-proj-perf](https://github.com/orangeofcarl0-sys/dsh-large-proj-perf/tree/5e9898bb6e0c223697db1f90808a7f79b50eecad)，MIT 声明完整保留于 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。也调研过 [dsh-coldread-cache](https://github.com/iuuuuuuuu/dsh-coldread-cache) 与 [dsh-render-perf](https://github.com/wendou-chen/dsh-render-perf)。

本项目采用 [MIT 许可](LICENSE)。社区作品，与 DeepSeek 官方无隶属关系。
