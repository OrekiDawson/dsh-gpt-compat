import assert from 'node:assert/strict';
import test from 'node:test';
import { apply } from '../index.js';

function harness() {
  const sections = [];
  const listeners = new Map();
  const commands = new Map();
  return {
    sections, listeners, commands,
    ctx: {
      systemPrompt: { section: x => sections.push(x), getSectionOrder: () => 1000 },
      on(name, listener) {
        const bucket = listeners.get(name) ?? new Set();
        bucket.add(listener);
        listeners.set(name, bucket);
        return () => bucket.delete(listener);
      },
      commands: { register(command) { commands.set(command.name, command); return () => commands.delete(command.name); } },
    },
  };
}

test('off by default; exact allowlist does not match other routes', () => {
  const { ctx, sections } = harness();
  apply(ctx);
  assert.equal(sections.length, 2);
  assert.equal(sections.every(section => section.text({ modelSelection: { provider: 'fixture-provider', model: 'gpt-fixture' } }) === ''), true);
  const configured = harness();
  const target = { provider: 'fixture-provider', model: 'gpt-fixture' };
  apply(configured.ctx, { routes: [target] });
  const [tools, collaboration] = configured.sections;
  assert.match(tools.text({ modelSelection: target }), /Omit unused fields/);
  assert.match(collaboration.text({ modelSelection: target }), /ordinary user-visible assistant text/);
  for (const modelSelection of [undefined, { ...target, provider: 'other' }, { ...target, model: 'gpt-other' }, { provider: 'deepseek-account', model: 'deepseek-flash' }]) {
    for (const section of sections) assert.equal(section.text({ modelSelection }), '');
  }
});

test('bad configuration fails closed without registration', () => {
  const { ctx, sections } = harness();
  for (const routes of [{}, [{ provider: 'deepseek-account', model: 'gpt-fixture' }], [{ provider: 'fixture', model: 'deepseek-flash' }]]) {
    assert.throws(() => apply(ctx, { routes }), TypeError);
  }
  assert.equal(sections.length, 0);
});

test('acceptance switches and trace are scoped to the invoking Session', () => {
  const { ctx, sections, listeners, commands } = harness();
  const dispose = apply(ctx);
  const command = commands.get('gpt-compat-acceptance');
  const sessionA = { id: 'session-a' };
  const sessionB = { id: 'session-b' };
  const route = { provider: 'kimiarena', model: 'gpt-6.2-sol' };
  const agentA = { session: sessionA, model: { current: () => route } };
  const agentB = { session: sessionB, model: { current: () => route } };
  const base = { modelSelection: route };
  const [tools, prose] = sections;

  assert.equal(tools.text({ ...base, session: sessionA }), '');
  assert.match(command.handler({ agent: agentA, rawInput: 'start' }), /临时启用/);
  assert.match(tools.text({ ...base, session: sessionA }), /Omit unused fields/);
  assert.equal(tools.text({ ...base, session: sessionB }), '');
  assert.match(prose.text({ ...base, session: sessionA }), /ordinary user-visible assistant text/);
  assert.match(command.handler({ agent: agentA, rawInput: 'adapt off' }), /关闭/);
  assert.equal(tools.text({ ...base, session: sessionA }), '');
  assert.match(command.handler({ agent: agentA, rawInput: 'adapt on' }), /启用/);
  assert.match(tools.text({ ...base, session: sessionA }), /Omit unused fields/);

  const sessionEvent = [...listeners.get('session/event')][0];
  const streamEvent = [...listeners.get('agent/assistant-stream')][0];
  sessionEvent(sessionA, { seq: 1, time: Date.now(), type: 'user/message', data: { content: [{ type: 'text', text: 'compute 2 + 2' }] } });
  streamEvent({ agent: agentA, frame: { type: 'chunk', turn: 1, step: 1, chunk: { type: 'text-delta', text: '4' } } });
  sessionEvent(sessionA, { seq: 2, time: Date.now(), type: 'assistant/message', data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '4' }] }, stream: [{ type: 'text-chunks', texts: ['4'] }] } });
  sessionEvent(sessionA, { seq: 3, time: Date.now(), type: 'tool/call', data: { turn: 1, step: 2, callId: 'call-a', name: 'bash', arguments: '{"command":"printf secret"}' } });
  sessionEvent(sessionA, { seq: 4, time: Date.now(), type: 'tool/result', data: { turn: 1, step: 2, message: { toolCallId: 'call-a', isError: true, content: [{ type: 'text', text: 'private output' }] }, error: { code: 'exit-1' } } });
  const output = command.handler({ agent: agentA, rawInput: 'report' });
  assert.match(output, /assistant\/message/);
  assert.match(output, /Host 流与归档一致/);
  assert.match(output, /#2 assistant\/message T1 S1【适配开】/);
  assert.match(output, /tool\/call.*bash/);
  assert.match(output, /tool\/result T1 S2【适配开】 失败exit-1/);
  assert.doesNotMatch(output, /printf secret|private output/);
  assert.match(command.handler({ agent: agentA, rawInput: 'stop' }), /记录已停止/);
  assert.equal(tools.text({ ...base, session: sessionA }), '');
  assert.equal(tools.text({ ...base, session: sessionB }), '');
  dispose();
});

test('temporary off suppresses configured guidance only in that Session', () => {
  const { ctx, sections, commands } = harness();
  apply(ctx, { routes: [{ provider: 'kimiarena', model: 'gpt-6.2-sol' }] });
  const command = commands.get('gpt-compat-acceptance');
  const sessionA = { id: 'a' };
  const sessionB = { id: 'b' };
  const agentA = { session: sessionA, model: { current: () => ({ provider: 'kimiarena', model: 'gpt-6.2-sol' }) } };
  assert.match(sections[0].text({ modelSelection: agentA.model.current(), session: sessionA }), /Omit unused fields/);
  command.handler({ agent: agentA, rawInput: 'start off' });
  assert.equal(sections[0].text({ modelSelection: agentA.model.current(), session: sessionA }), '');
  assert.match(sections[0].text({ modelSelection: agentA.model.current(), session: sessionB }), /Omit unused fields/);
});
