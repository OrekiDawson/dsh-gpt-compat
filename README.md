# DSH GPT Compatibility

面向 DeepSeek Harness 的轻量 Host 插件。两项修复独立：普通命令先修原生 Responses 路由的工具定义，插件则只向指定 GPT 模型补充选参和协作表达指令。两者都继续使用原生 Agent Loop。

## 兼容与边界

- `0.1.0` 声明并离线测试 DSH **`0.3.0-rc.3`、`0.3.0-rc.4`**；其他版本未验证，不需要绕过版本门禁。
- 表达插件仅通过 `systemPrompt.section()` 注册指令，并用当前步骤的完整 Provider／model ID 匹配。默认 `routes: []`，不会添加任何提示，也不切换模型。
- 插件没有运行时依赖、文件读取、网络、凭据、后台任务或安装脚本。它不改用户的 Provider 设置、Reasoning、工具分派、审批或沙箱。原生 Agent Loop、会话、工具、MCP 与 Skills 仍由 DSH 管理。

参考 [Codex 的模型指令组织](https://github.com/openai/codex/blob/main/codex-rs/core/src/context/model_instructions.rs)、[Responses 请求类型](https://github.com/openai/codex/blob/main/codex-rs/codex-api/src/common.rs) 和 [工具调用协议](https://developers.openai.com/api/docs/guides/function-calling)。只借鉴模型指令与协议执行分离的设计，未复制 Codex 代码；协议与 Reasoning 继续由 DSH 原生适配器承担。

## P0-1：普通命令的 Responses 兼容配置

排查时，Host 的 Bash schema 只要求 `description`、`command`，但仍观察到 GPT 把可选参数一并提交（包括空 `justification` 和 `sandbox_permissions`）；`timeline_read` 也收到过互斥的空过滤项。这些参数问题不等于普通执行器不可用。

DSH 使用的 pi-ai 在自定义 `openai-responses` 路由上默认**省略** `strict`。按 [Responses 函数调用文档](https://developers.openai.com/api/docs/guides/function-calling#strict-mode)，省略时服务端可能将可选字段归一成必填。对确认接受显式 `strict: false` 的 Responses 端点，在**现有 GPT 模型项**合并以下原生设置（也可参考[独立示例](examples/openai-responses.model.yml)）。保留现有路由、模型 ID 及其他字段；不要替换模型列表，不要加到整个 Provider，也不要套到其他协议或 DeepSeek：

```yaml
# 现有 llm-pi-ai → config → providers → <路由> → models → <目标模型项>
- id: gpt-example
  # 保留此模型项的其它字段。
  compat:
    supportsStrictMode: true
```

这里的 `true` 表示 **端点接受 `strict` 字段**，而不是开启严格采样。两版原生适配器实测保留 Bash 原 schema，并在出站函数定义中显式发送 `strict: false`。这是**原生 Provider 配置**，安装插件不会自动添加。DSH 继续校验收到的参数，不删审批字段，不改权限，不自动转 PTY。

## P0-2：适度协作表达

真实 GPT 会话的固定 42 个工具步骤中，只有 1 个包含普通正文；该步的 `commentary` 同时保留在适配器后的增量和已结算消息中，其余 41 个两边都没有正文，且该段未出现压缩。证据不支持把这批沉默归因于会话落盘或 Web 一律隐藏；也不能区分当时网关没发正文还是流格式导致适配器未解析。

插件的独立提示段要求简单问题直接答，复杂任务在关键操作前用普通可见文字说清检查目标，仅在新证据改变下一步或遇到重要阻碍时更新，结尾区分结果、证据和未验证事项。它不合成进度、不修改推理、输出上限或 verbosity，也不拦截响应流。Web 若配置为仅显示最终回复，已结束回合的中间文字可能被折叠；这与模型有没有发出正文是两件事。

## Session 内真实模型验收记录

插件提供 `/gpt-compat-acceptance` Host 命令，用于在当前 GPT Session 内临时启停提示适配并记录 Host / Session 证据：

```text
/gpt-compat-acceptance start       # 开始记录，并在本 Session 临时启用适配
/gpt-compat-acceptance start off   # 开始记录，适配关闭，作为对照
/gpt-compat-acceptance adapt off   # 记录期间切换为关闭
/gpt-compat-acceptance adapt on    # 记录期间切换为启用
/gpt-compat-acceptance report     # 输出带原生事件序号的报告
/gpt-compat-acceptance stop       # 输出报告并清除本 Session 的临时状态
```

用 `start` 后在同一个 Session 正常发送测试任务；报告按原生 Session 序号列出用户消息、助手回复、工具调用/结果与回合结束，并比较 Agent 文本流和结算消息。参数值及工具结果正文不会复制到验收报告；完整回复与事件仍保存在 DSH 原生 Session。命令结果也由 Host 呈现在当前会话中。每条记录标出当时适配开关状态，切换和结束不会影响其他 Session。停止、插件卸载或 Host 重启会清除内存中的采集状态；插件路由配置保持原样。

报告验证的是 Host 流和 Session 归档的一致性，不能单独证明屏幕上每段文字如何渲染或折叠。要完成视觉 UI 核对，仍需在实际桌面窗口观察。该功能只接收已配置 GPT 路由，不调用模型、不发起测试任务，也不修改 Provider、模型、推理强度或 Agent Loop。

## 安装与配置

插件不发布到 npm；从有权限的 GitHub 账户克隆仓库后，在 DSH Web Profile 安装本地工作树。macOS 上先按 DSH 官方方式启动 Web：`npx @deepseek-ai/dsh web`。这使用 `web` Profile，不启动 TUI。

在另一个终端执行：

```sh
git clone https://github.com/OrekiDawson/dsh-gpt-compat.git "$HOME/src/dsh-gpt-compat"
dsh plugin --profile web add "$HOME/src/dsh-gpt-compat"
```

随后在 Web UI 的 **Plugins** 页面启用 `dsh-gpt-compat`。本地 link 安装会引用该 checkout；更新源码后重启 Web Host 以加载新代码。插件要求 DSH `0.3.0-rc.3` 或 `0.3.0-rc.4`，超出范围不要豁免版本检查；先对照该版 API 并更新回归矩阵。

插件默认 `routes: []`，启用后仍不向任何模型注入提示。要只对目标模型启用，编辑 Web Profile 的 `cordis.patch.yml`，在现有 `- insert:` 项中合并下列 bundle entry；保留文件里其他 patch：

Web Profile 的文件路径为 `$DSH_HOME/profiles/web/cordis.patch.yml`；按 DSH 的实际 home 设置定位，不要用其他 Profile 的 patch 覆盖。

```yaml
- insert:
    - id: oreki-gpt-compat
      name: dsh-gpt-compat
      config:
        routes:
          - provider: your-gpt-route
            model: gpt-example
```

将示例里的 `provider` 换成现有 Provider **路由 ID**，将 `model` 换成该路由实际请求的 **model ID**。两者都区分大小写，插件以完整 ID 精确匹配。模型和 API 认证仍在 DSH 原有 **Settings → Models** 中配置；不要把 Base URL、密钥或现有用户 Provider 配置写进本仓库。

### Bash `strict: false` 协议配置

这项修复**不由插件代码启用**。对确认接受 Responses API `strict` 字段的 GPT 兼容端点，在 DSH Profile 的现有 `llm-pi-ai → config → providers → <路由> → models → <模型项>` 中，把以下字段合并进现有模型项：

```yaml
compat:
  supportsStrictMode: true
```

保留该模型项其余配置，不要替换整份模型列表。这个字段表示端点接受 `strict` 属性；DSH 的 Responses 适配器据此在每个函数定义上发 `strict: false`，让 schema 可选字段保持可选。只用于接受该字段的 `openai-responses` 端点，不用于 DeepSeek Messages 或其他协议。独立模型项参考：[examples/openai-responses.model.yml](examples/openai-responses.model.yml)。

该字段必须放在 Web Profile 当前生效的 `llm-pi-ai` 配置层；若部署工具维护现有模型项，就在那份配置里合并，避免在被覆盖的低优先级 patch 中创建重复配置。

README 示例、`cordis.patch.yml` 和测试均不包含个人路径或凭据。仓库中的 `test/` key 字符串只用于离线固定 SSE fixture，值为合成占位符，不能用于认证。

### 复现验收

在 Web 新建一个目标 GPT Session，先确认 DSH Web 的模型选择器显示所需的 Provider 和模型，然后运行：

```text
/gpt-compat-acceptance start
```

完成简单问答、连续原生工具操作、长任务、无破坏性失败处理和最终文件交付后，运行 `report`，再运行 `stop`。同一 Session 可用 `adapt off` / `adapt on` 分段切换；干净的新回合或新 Session 更适合做启用/关闭对照。Host 报告记录原生事件序号、实时文本与归档对照；Web UI 的文字展示需另行人工核对。

**截至 2026-12-19 的 DSH Web rc4 实机验收：**

- Web Host 以 `127.0.0.1:3080` 启动；本机未登录请求返回 401 登录页，LAN 地址连接被拒绝。通过 DSH 原生 Host token 登录后，Edge 进入已认证的 Web UI，不需要 Oreki-Laptop 配对。一个无效跨站 `Origin` 的配对 POST 被返回 403；没有关闭认证或 CSRF 防护。登录 token、Cookie 和设备身份均未写入报告。
- 真实 rc4 暴露了验收命令兼容缺陷：Host 要求处理器返回 `{ kind: 'success'|'error', text }`，旧代码返回字符串会抛出 `handler must return a CommandResult`。新增正确结果类型和参数提示后，已在本机运行 `start`、`adapt off`、`report`；已部署副本通过 `node --check`，重启后命令可用。
- 插件默认启用的一轮在追踪器启动前运行：UI 显示了工具前计划句，普通 Bash 的 `pwd` 和 `printf` 均成功；模型端随后返回 HTTP 429，任务未得到最终回复。由于追踪器晚启动，这一轮没有事件序号证据，不能据此宣称启用条件完成验收。
- 关闭适配的追踪轮完成：助手先在 UI 显示操作说明，再由普通 Bash 执行只读 `printf` 并返回 `off-ok`，随后给出结论。Host 报告记录工具调用/结果及完整回合；两条助手消息均标记“Host 流与归档一致”，浏览器实际呈现的文字与归档一致。工具参数值和结果正文未拷入追踪报告。
- 因启用组遇到 429，本次只能确认插件关闭时的正常模型、Bash、可见进度与归档链路；不能将两组表现差异归因于提示插件。待服务端限流解除后，应在新 Session 以同一短任务再完成启用组复测。除上述命令修复外，没有改 DSH 核心、认证、模型、审批或沙箱策略。


## 独立回滚

- **插件适配和验收命令**：在 Web UI **Plugins** 页面禁用或移除 `dsh-gpt-compat`；若用 CLI 安装，可在 Web 关闭后运行 `dsh plugin --profile web remove dsh-gpt-compat`。`stop` 会清除当前 Session 临时覆盖；Host 重启也会清理进程内采集状态。禁用插件不会删除既有 Session 内容。
- **Bash `strict: false`**：只删除本次新增的 `compat.supportsStrictMode`；如果原值被替换，恢复原值。若网关拒绝 `strict` 字段或参数仍被填满，先回滚，再比对脱敏出站 schema 和入站参数；不要放宽 Host 工具验证。

## 验收与复现

在 Node.js 26.15.0 下运行（依赖仅安装到测试目录）：

```sh
node --test test/scope.test.mjs
for fixture in rc3 rc4; do
  npm ci --ignore-scripts --no-audit --no-fund --prefix "test/$fixture" || exit 1
  env -i PATH="$PATH" timeout 30s node test/smoke.mjs "$PWD/test/$fixture" || exit 1
done
```

GitHub Actions 在每次 push 和 pull request 上以 Node.js 26.15.0 运行相同的 `rc3` / `rc4` 矩阵，含 Session 契约、包内容、语法和固定 SSE 原生循环回归；CI 不调用真实模型。

GitHub Actions 使用同一双版本矩阵。两个版本的测试均使用原生适配器、Agent Loop、工具注册和 Session，由本地固定 SSE 替代推理服务：

- **普通命令**：基线省略 `strict`，对照显式 `false`，工具 schema 逐项等价。禁用插件也验证无效参数返回错误、后续只读 `printf` 成功、结果和调用 ID 正确回到模型下一步，且原生 PTY 独立返回会话 ID。DeepSeek Messages 出站请求等价，原生 Bash 和 PTY 均正常。
- **交互表达**：分别验证简答、复杂开场、连续调用中的关键进展和总结。显式 `commentary` 事件流既流经 `agent/assistant-stream`，也按顺序归档并在下一请求按原 phase 重放。测试不改变配置的模型、推理或输出参数；它不能证明真实模型在每个场景都会按提示生成文字。

在一条实际 GPT 会话中另验证过：只传 Bash 两个必填字段，成功执行只读命令、收到回执并继续；原生 PTY 可独立运行；至少一条工具前的普通进展文字进入会话记录。没有额外进行真实 DeepSeek 对照、逐场景线上 A/B 或 Web 视觉验收，也没有捕获网关的原始请求。这些证据不代表所有 Responses 兼容网关行为相同。

若实机仍沉默，按 **网关 SSE 事件类型 → Host 文本增量与归档 → Web 展示** 排查；只保留脱敏的参数形状、事件类型、错误码或计数，不捕获请求凭据、原始提示或推理。实机行为回归应使用现有授权和额度，不因本插件增加推理调用或切换模型。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
