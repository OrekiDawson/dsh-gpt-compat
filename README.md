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

## 安装与启用提示

本包没有自动安装，也不通过 npm 公开发布。取得仓库工作树后，建议先用隔离 Profile 验证：将源码包复制到单独目录，在**副本**的 `cordis.patch.yml` 中将 `routes: []` 改为已核实的 Provider **路由 ID** 与模型 **请求 ID**，例如：

```yaml
- insert:
    - id: oreki-gpt-compat
      name: dsh-gpt-compat
      config:
        routes:
          - provider: your-gpt-route
            model: gpt-example
```

在 DSH 打开 **插件 → 添加插件**，选择含 `package.json` 的**副本目录**。确认插件启用后，用目标路由的新会话验证提示。目录安装会链接到该副本，安装后请保留目录。不要在插件补丁中填写 Base URL 或密钥；副本的本机配置不应提交到 Git。

## 独立回滚

- **P0-1**：在现有模型项中删除本次新增的 `compat.supportsStrictMode`；如果替换过原值，恢复原值。若网关拒绝 `strict` 字段或仍填满参数，先回滚，再对比脱敏出站定义和入站参数，不放宽 Host 验证。
- **P0-2**：在插件管理器禁用或移除插件。禁用会停止新的提示注入，不会抹去会话中已保存的文本；干净对照请用新会话。

## 验收与复现

在 Node.js 26.15.0 下运行（依赖仅安装到测试目录）：

```sh
node --test test/scope.test.mjs
for fixture in rc3 rc4; do
  npm ci --ignore-scripts --no-audit --no-fund --prefix "test/$fixture" || exit 1
  env -i PATH="$PATH" timeout 30s node test/smoke.mjs "$PWD/test/$fixture" || exit 1
done
```

GitHub Actions 使用同一双版本矩阵。两个版本的测试均使用原生适配器、Agent Loop、工具注册和 Session，由本地固定 SSE 替代推理服务：

- **普通命令**：基线省略 `strict`，对照显式 `false`，工具 schema 逐项等价。禁用插件也验证无效参数返回错误、后续只读 `printf` 成功、结果和调用 ID 正确回到模型下一步，且原生 PTY 独立返回会话 ID。DeepSeek Messages 出站请求等价，原生 Bash 和 PTY 均正常。
- **交互表达**：分别验证简答、复杂开场、连续调用中的关键进展和总结。显式 `commentary` 事件流既流经 `agent/assistant-stream`，也按顺序归档并在下一请求按原 phase 重放。测试不改变配置的模型、推理或输出参数；它不能证明真实模型在每个场景都会按提示生成文字。

在一条实际 GPT 会话中另验证过：只传 Bash 两个必填字段，成功执行只读命令、收到回执并继续；原生 PTY 可独立运行；至少一条工具前的普通进展文字进入会话记录。没有额外进行真实 DeepSeek 对照、逐场景线上 A/B 或 Web 视觉验收，也没有捕获网关的原始请求。这些证据不代表所有 Responses 兼容网关行为相同。

若实机仍沉默，按 **网关 SSE 事件类型 → Host 文本增量与归档 → Web 展示** 排查；只保留脱敏的参数形状、事件类型、错误码或计数，不捕获请求凭据、原始提示或推理。实机行为回归应使用现有授权和额度，不因本插件增加推理调用或切换模型。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
