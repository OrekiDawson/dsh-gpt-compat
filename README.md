# DSH GPT Compatibility

面向 DeepSeek Harness 的轻量 Host 插件。它自动给所有模型 ID 以 `gpt-` 开头的路由补充一小段工具调用指令：不填无关可选项，按校验错误修正参数，不重复失败调用。当前观测到的两类错误是 Bash 收到空 `justification` 和不应出现的 `sandbox_permissions`，以及 `timeline_read` 收到与当前查询模式互斥的空过滤项。

## 兼容与边界

- `0.2.0` 声明并离线测试 DSH **`0.3.0-rc.3`、`0.3.0-rc.4`**。没有承诺其他版本，不改版本门禁。
- 仅通过 `systemPrompt.section()` 注册内容，并检查当前步骤的模型 ID 是否以 `gpt-` 开头；不需要维护 Provider/model allowlist，也不依赖 Provider 名称。非 GPT 模型（包括 DeepSeek 原生模型 ID）不注入。
- 无运行时依赖、文件读取、网络、凭据、后台任务或安装脚本。不更改 schema、参数、Reasoning、Provider、审批或沙箱。原生 Agent Loop、会话、工具、MCP 与 Skills 仍由 DSH 管理。
- 它是**针对已观察现象的提示修补**，不是协议转换器。若入站参数由外层 schema/网关强制补齐，指令可能无效，需对比实际出站 schema 与入站参数后再修对应层，不能在工具执行前偷偷删掉权限字段。

### 原生 Timeline 契约

按运行中 0.3.0-rc.4 所带 `dsh-timeline/src/tools.ts` 核对：`timeline_read` 默认看计划，`task` 看单任务，`status`/`limit` 列叶子；`report` 和 `annotation` 各自独占，`task` 不与 `status` 或 `limit` 混用。执行层校验这些组合，不能假定出站工具 schema 已完整表达互斥规则。`timeline_pull` 的 `next` 和计数是原生树状态，不是项目验收。`timeline_tasks` 使用原生批处理，省略字段不会重写，组状态从叶子得出，`done` 单位可推导状态；插件不调用写操作、不改变状态、不改写 schema 或错误结果。普通等待不等于阻塞，报告或离线检查只完成其自身的验收项。

参考 [Codex 的模型指令组织](https://github.com/openai/codex/blob/main/codex-rs/core/src/context/model_instructions.rs)、[Responses 请求类型](https://github.com/openai/codex/blob/main/codex-rs/codex-api/src/common.rs) 和 [工具调用协议](https://developers.openai.com/api/docs/guides/function-calling)。只借鉴模型指令与协议执行分离的设计，未复制 Codex 代码；协议与 Reasoning 继续由 DSH 原生适配器承担。

## 手动试用与回滚

本包没有自动安装，也不通过 npm 公开发布。先在隔离 Profile 准备副本，将包内 `cordis.patch.yml` 的插件配置保持默认即可；插件会自动识别模型 ID 以 `gpt-` 开头的模型，无需逐个添加 Provider 或模型。

```yaml
- insert:
    - id: oreki-gpt-compat
      name: dsh-gpt-compat
      config: {}
```

由用户从 DSH 插件管理器添加**该副本**；不改生产 Profile 或既有路由。禁用/移除插件即可停止新注入；当前会话沿用 DSH 原生历史与段落撤销机制，既有文本不会被删除，干净对照用新测试会话。不要将已有 DeepSeek 配置复制进插件，也不要在此填 Base URL 或密钥。

## 交互表达（独立 P0）

所有模型 ID 以 `gpt-` 开头的路由增加一条简短表达指令：简单问题直接答；复杂任务在首个关键操作前简述查证计划，只在证据改变计划或出现重要阻碍时更新；结尾区分结果、证据和未验证事项。插件不合成进度、不改 Reasoning、最大输出或 verbosity；不监听或改写响应流。

同一离线测试对两版 Host 注入“简答”及“开场文字＋工具 → 关键进展＋工具 → 结论”的 Responses SSE 样本，确认文本片段在 `agent/assistant-stream` 中可见，并与工具回执按顺序归档到 Session。它证明原生链路可保留这种输出，未证明真实模型一定生成它，也未在 Web UI 实测渲染或验证线上网关是否吞掉文字。若线上仍沉默，应先对比提供方是否发送文本事件、Host 是否归档、界面是否展示，不再盲目加长提示。

## 验收与复现

在 Node.js 26.15.0 下运行（依赖仅安装到测试目录）：

```sh
node --test test/scope.test.mjs
for fixture in rc3 rc4; do
  npm ci --ignore-scripts --no-audit --no-fund --prefix "test/$fixture" || exit 1
  env -i PATH="$PATH" timeout 30s node test/smoke.mjs "$PWD/test/$fixture" || exit 1
done
```

两个版本均用**真实原生 Agent Loop、原生工具注册和 Session**运行：普通文本响应；一次调用及结果回传；两次连续调用，第二次使用第一次回执；原生 DeepSeek Messages 的普通响应，以及有/无插件时出站 JSON 等价。传输由本地固定 SSE 应答，无推理 API 请求。另测跨 Provider 的 GPT 前缀自动匹配、大小写不敏感、非 GPT 模型不注入及缺失 modelSelection 安全返回空字符串。

**原生 Bash / PTY 对照**：两个协议的模拟出站请求同时包含 `bash` 和 `terminal_open`。两条路线都让原生 `bash` 执行只读 `printf`，验证标准输出及原调用 ID 回到下一模型步骤；之后由原生 `terminal_open` 建立并返回独立 PTY 会话 ID。测试没有用 PTY 模拟 Bash，末尾由测试上下文释放终端。隔离测试不代表用户现用审批配置，也不代表线上模型已修复选参。

尚未在用户实际 Profile 安装，亦没有发起额外 KimiArena/DeepSeek 线上调用，因此未证明真实模型能改善选参，未核验 KimiArena 的实际请求协议或推理参数。真实回归应在明确的现有额度和用户手动选择下进行：普通回复 → 一次工具及回执 → 两次依赖调用 → 原有 DeepSeek 回归；失败时保留脱敏的 schema 形状、入站参数与错误码。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
