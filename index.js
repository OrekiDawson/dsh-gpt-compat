export const inject = ['systemPrompt', 'commands'];

const toolGuidance = [
  'For the selected GPT route, send only required tool arguments and optional arguments you actually need. Omit unused fields; do not use empty strings, null, or guessed defaults as placeholders.',
  'Use the listed native bash tool for a bounded, one-shot command; reserve terminal tools for interactive or persistent state. For normal Bash execution use {"description":"Check the version of Git","command":"git --version"}. Omit sandbox_permissions and justification unless the host explicitly permits escalation after a real denial. Never invent an approval reason or use another tool to evade a denial. Read the tool result before continuing; distinguish a returned error from a command that actually ran.',
  'For timeline_read, use one query mode and omit unrelated selectors. If validation rejects a call, correct its arguments; do not repeat an unchanged call.',
].join(' ');

const interactionGuidance = 'Keep simple answers concise. For complex work, briefly say what you will check before the first substantial tool work. Use ordinary user-visible assistant text for this, not private reasoning, and continue with the tools in the same step when possible. Update only when evidence changes the next action or an important decision or blocker comes up. Close with the result, what verified it, and any important uncertainty. Do not narrate every call or claim unverified progress.';
const SECTION_ORDER = ['oreki:gpt-tool-arguments', 'oreki:gpt-visible-progress'];
const MAX_EVENTS = 1000;
const MAX_TEXT_CHARS = 200_000;
const MAX_ENTRY_TEXT = 20_000;
const EXCERPT_CHARS = 320;

const success = text => ({ kind: 'success', text });
const failure = text => ({ kind: 'error', text });

function routeKey(route) {
  if (!route || typeof route.provider !== 'string' || typeof route.model !== 'string') return undefined;
  return `${route.provider}\u0000${route.model}`;
}

function isGptRoute(route) {
  return typeof route?.provider === 'string'
    && !/^deepseek(?:[-_]|$)/i.test(route.provider)
    && typeof route?.model === 'string'
    && /(^|[/])gpt-[^\s]+$/i.test(route.model)
    && !/\s/.test(route.model);
}

function visibleText(message) {
  if (!Array.isArray(message?.content)) return '';
  return message.content.filter(block => block?.type === 'text').map(block => block.text ?? '').join('');
}

function streamText(stream) {
  if (!Array.isArray(stream)) return '';
  let text = '';
  for (const record of stream) {
    if (record?.type === 'text-chunks') text += record.texts.join('');
    else if (record?.type === 'chunk' && record.chunk?.type === 'text-delta') text += record.chunk.text;
  }
  return text;
}

function excerpt(value) {
  const text = value.slice(0, EXCERPT_CHARS).replace(/\s+/g, ' ').trim();
  return value.length > EXCERPT_CHARS ? `${text}…` : text;
}

function safeReason(reason) {
  if (!reason || typeof reason !== 'object') return undefined;
  return [reason.kind, reason.code].filter(value => typeof value === 'string').join('/').slice(0, 120) || undefined;
}

function createRecord(session, route, adaptation) {
  return {
    sessionId: session.id,
    route: { provider: route.provider, model: route.model },
    adaptation,
    startedAt: new Date().toISOString(),
    events: [],
    textChars: 0,
    streamTextByStep: new Map(),
    truncated: false,
  };
}

function append(record, entry) {
  if (record.events.length >= MAX_EVENTS) {
    record.truncated = true;
    return;
  }
  if (record.textChars >= MAX_TEXT_CHARS) {
    record.truncated = true;
    if (entry.text) entry.text = '';
  }
  if (entry.text) {
    const remaining = Math.max(0, MAX_TEXT_CHARS - record.textChars);
    if (entry.text.length > remaining) {
      entry.text = entry.text.slice(0, remaining);
      record.truncated = true;
    }
    record.textChars += entry.text.length;
  }
  record.events.push({ adaptation: record.adaptation, ...entry });
}

function eventMeta(event) {
  return {
    seq: event.seq,
    time: Number.isFinite(event.time) ? new Date(event.time).toISOString() : undefined,
    type: event.type,
    turn: event.data?.turn,
    step: event.data?.step,
  };
}

function report(record) {
  const counts = Object.create(null);
  for (const event of record.events) counts[event.type] = (counts[event.type] ?? 0) + 1;
  const lines = [
    `Session 验收记录（仅当前 Session）`,
    `路由：${record.route.provider}/${record.route.model}`,
    `临时适配：${record.adaptation === 'on' ? '启用' : '关闭'}；开始：${record.startedAt}`,
    `事件：${record.events.length}${record.truncated ? '（达到记录上限，后续内容省略）' : ''}；类型统计：${Object.entries(counts).map(([type, count]) => `${type} ${count}`).join('，') || '无'}`,
    `内存回复摘录缓存：${record.textChars} 字符；工具参数值和工具结果正文未复制到报告。完整消息仍以原生 Session 事件为准。`,
    '事件顺序：',
  ];
  for (const event of record.events) {
    const prefix = `#${event.seq ?? '?'} ${event.type}${event.turn !== undefined ? ` T${event.turn}` : ''}${event.step !== undefined ? ` S${event.step}` : ''}【适配${event.adaptation === 'on' ? '开' : '关'}】`;
    if (event.type === 'assistant/message') {
      lines.push(`${prefix} ${event.chars} 字符；Host 流与归档${event.streamMatches === undefined ? '未比较' : event.streamMatches ? '一致' : '不一致'}${event.excerpt ? `；“${event.excerpt}”` : ''}`);
    } else if (event.type === 'user/message') lines.push(`${prefix} ${event.chars} 字符`);
    else if (event.type === 'tool/call') lines.push(`${prefix} ${event.name}${event.argumentKeys?.length ? `；参数键 ${event.argumentKeys.join(', ')}` : ''}`);
    else if (event.type === 'tool/result') lines.push(`${prefix} ${event.error ? `失败${event.error}` : '完成'}；${event.chars} 字符`);
    else if (event.reason) lines.push(`${prefix} ${event.reason}`);
    else lines.push(prefix);
  }
  lines.push('UI 画面核对：此记录来自 Host 的流事件与原生 Session 归档；不会据此声称已经完成视觉 UI 验收。');
  return lines.join('\n');
}

/**
 * Register the normal GPT prompt guidance and a Session-local acceptance recorder.
 * `routes` remains the default allowlist; slash commands only override that
 * allowlist inside the Session that invoked them.
 */
export function apply(ctx, { routes = [] } = {}) {
  if (!Array.isArray(routes)) throw new TypeError('routes must be an array of exact provider/model pairs');
  const targets = new Map();
  for (const route of routes) {
    const { provider, model } = route ?? {};
    if (typeof provider !== 'string' || !provider || provider.trim() !== provider || /^deepseek(?:[-_]|$)/i.test(provider)
      || typeof model !== 'string' || !/(^|[/])gpt-[^\s]+$/i.test(model) || /\s/.test(model)) {
      throw new TypeError('Each route needs a non-DeepSeek provider ID and an exact GPT model ID');
    }
    const models = targets.get(provider) ?? new Set();
    models.add(model);
    targets.set(provider, models);
  }

  const sessions = new Map();
  const order = ctx.systemPrompt.getSectionOrder('TOOL_BASH');
  for (const [offset, name, text] of [
    [1, SECTION_ORDER[0], toolGuidance],
    [2, SECTION_ORDER[1], interactionGuidance],
  ]) {
    ctx.systemPrompt.section({
      name, order: order + offset, interpolate: false,
      text({ modelSelection, session }) {
        const key = routeKey(modelSelection);
        const temporary = session && sessions.get(session.id);
        if (temporary) return temporary.adaptation === 'on' && key === routeKey(temporary.route) ? text : '';
        return targets.get(modelSelection?.provider)?.has(modelSelection?.model) ? text : '';
      },
    });
  }

  const disposeSessionEvent = ctx.on('session/event', (session, event) => {
    const record = sessions.get(session?.id);
    if (!record) return;
    const meta = eventMeta(event);
    const data = event.data ?? {};
    switch (event.type) {
      case 'user/message': {
        const text = visibleText(data);
        append(record, { ...meta, chars: text.length });
        break;
      }
      case 'assistant/message': {
        const text = visibleText(data.message);
        const key = `${data.turn}:${data.step}`;
        const hostStreamText = record.streamTextByStep.get(key);
        const durableStreamText = streamText(data.stream);
        const comparedText = hostStreamText ?? durableStreamText;
        append(record, {
          ...meta,
          chars: text.length,
          streamMatches: comparedText === undefined ? undefined : comparedText === text,
          text: text.slice(0, MAX_ENTRY_TEXT),
          excerpt: excerpt(text),
        });
        record.streamTextByStep.delete(key);
        break;
      }
      case 'assistant/attempt':
        append(record, { ...meta, chars: streamText(data.stream).length, reason: '无结算的模型尝试' });
        break;
      case 'tool/call': {
        let argumentKeys;
        try {
          const parsed = JSON.parse(data.arguments);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) argumentKeys = Object.keys(parsed).slice(0, 20);
        } catch { /* Keep the event and omit malformed argument details. */ }
        append(record, {
          ...meta,
          name: typeof data.name === 'string' ? data.name.slice(0, 120) : 'unknown-tool',
          callId: typeof data.callId === 'string' ? data.callId.slice(0, 120) : undefined,
          argumentKeys,
        });
        break;
      }
      case 'tool/result': {
        const text = visibleText(data.message);
        append(record, {
          ...meta,
          callId: data.message?.toolCallId,
          error: data.message?.isError ? (data.error?.code ?? data.error?.name ?? 'tool-error') : undefined,
          chars: text.length,
        });
        break;
      }
      case 'turn/end':
        append(record, { ...meta, reason: safeReason(data.reason) ?? 'turn/end' });
        break;
      default:
        if (event.type === 'turn/start' || event.type === 'step/start' || event.type === 'step/end') append(record, meta);
    }
  });

  const disposeStream = ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const record = sessions.get(agent?.session?.id);
    if (!record || !frame || frame.type !== 'chunk' || frame.chunk?.type !== 'text-delta') return;
    const key = `${frame.turn}:${frame.step}`;
    const previous = record.streamTextByStep.get(key) ?? '';
    if (previous.length >= MAX_TEXT_CHARS) {
      record.truncated = true;
      return;
    }
    record.streamTextByStep.set(key, previous + frame.chunk.text.slice(0, MAX_TEXT_CHARS - previous.length));
  });

  const disposeCommand = ctx.commands.register({
    name: 'gpt-compat-acceptance',
    description: 'Start, inspect, or stop a Session-local GPT compatibility acceptance trace.',
    input: { hint: 'start | start off | adapt on | adapt off | report | stop' },
    recordInput: false,
    handler({ agent, rawInput = '' }) {
      const action = String(rawInput).trim().toLowerCase();
      const session = agent?.session;
      const route = agent?.model?.current?.();
      if (!session?.id || !routeKey(route)) return failure('当前命令没有可用的 Session 或模型路由，未开始验收记录。');
      if (!isGptRoute(route)) return failure(`当前路由 ${route.provider}/${route.model} 不属于受支持的 GPT 路由，未更改 Session 状态。`);

      if (action === 'start' || action === 'start on' || action === 'on') {
        sessions.set(session.id, createRecord(session, route, 'on'));
        return success(`已在当前 Session 开始验收记录，并临时启用 ${route.provider}/${route.model} 的 GPT 适配提示。发送测试任务后运行 /gpt-compat-acceptance report 查看事件记录；stop 会清除覆盖并恢复常规配置。`);
      }
      if (action === 'start off' || action === 'off') {
        sessions.set(session.id, createRecord(session, route, 'off'));
        return success(`已在当前 Session 开始对照记录，并临时关闭该 Session 的 GPT 适配提示。其他 Session 不受影响。`);
      }
      const record = sessions.get(session.id);
      if (!record) return failure('当前 Session 尚未开始验收记录。用 /gpt-compat-acceptance start 或 start off 开始。');
      if (action === 'adapt on' || action === 'adapt off') {
        record.adaptation = action.endsWith('on') ? 'on' : 'off';
        return success(`已将当前 Session 的 GPT 适配提示${record.adaptation === 'on' ? '启用' : '关闭'}；记录继续，其他 Session 不受影响。`);
      }
      if (action === 'report' || action === 'status' || action === '') return success(report(record));
      if (action === 'stop') {
        const result = report(record);
        sessions.delete(session.id);
        return success(`${result}\n\n记录已停止；该 Session 恢复到插件配置的默认适配行为。`);
      }
      return failure('用法：/gpt-compat-acceptance start | start off | adapt on | adapt off | report | stop');
    },
  });

  return () => {
    disposeStream();
    disposeSessionEvent();
    disposeCommand?.();
    sessions.clear();
  };
}
