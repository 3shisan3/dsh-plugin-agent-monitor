# Agent Monitor · 子智能体监控

See which backend ran a subagent without leaving the current DeepSeek Harness (DSH) session. The plugin uses the native session panel. No separate dashboard or source patch is required.

## 使用方法

在 DSH 的「插件」中添加发布页提供的固定版本安装包，启用后打开包含子智能体的会话。查看子智能体行上的后端标签及详情。无需安装特定 CLI。

- 根据当前环境的事件识别执行后端，不依赖作者的安装路径或路由表。
- 例如 agy、CodeBuddy 国际版、CodeBuddy 国内版及 Codex CLI；其他工具按可验证的标识显示。
- 后端不等于模型。未回传的型号、无法关联的历史任务或未公开的内部执行进度，不会根据提示词猜测。

开发版：在右侧栏的「＋」菜单选择「委派树」，查看当前会话的委派关系、后端和进度。未回传的状态显示为未知。此视图不显示提示或结果正文。

## Install and verify

On this branch, choose **Delegation tree** from the right sidebar’s **+** menu. This read-only view follows the active session and its descendants. It does not display prompt or result bodies.

For DSH Web `^0.3.0-rc.4 || ^0.4.1-alpha.2`. Use the pinned `.tgz` from [Releases](https://github.com/3shisan3/dsh-plugin-agent-monitor/releases) or add the extracted package directory in Plugins. Open the session panel in a session with subagents. Compare two different delegation backends and confirm that ordinary navigation still works. Disable the plugin to remove its UI. The repository can be ahead of the published package.

## Privacy and limits

The host reads local session events to correlate delegates and display execution metadata. No network requests, credential access, CLI invocation, telemetry, model calls or additional service charges. Existing DSH access controls apply. Missing or ambiguous metadata may limit identification. External tools that do not create subagent rows have no row to label.

Run `npm test` with Node 22+ to exercise local fixtures. No build step or runtime dependencies. MIT license.
