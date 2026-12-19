import assert from 'node:assert/strict';
import test from 'node:test';
import { apply } from '../index.js';

function harness() {
  const sections = [];
  return { sections, ctx: { systemPrompt: { section: x => sections.push(x), getSectionOrder: () => 1000 } } };
}

test('off by default; exact allowlist does not match other routes', () => {
  const { ctx, sections } = harness();
  apply(ctx);
  assert.equal(sections.length, 0);
  const target = { provider: 'kimiarena', model: 'gpt-fixture' };
  apply(ctx, { routes: [target] });
  assert.equal(sections.length, 1);
  const [section] = sections;
  assert.match(section.text({ modelSelection: target }), /Omit unused fields/);
  for (const modelSelection of [undefined, { ...target, provider: 'other' }, { ...target, model: 'gpt-other' }, { provider: 'deepseek-account', model: 'deepseek-flash' }]) {
    assert.equal(section.text({ modelSelection }), '');
  }
});

test('bad configuration fails closed without registration', () => {
  const { ctx, sections } = harness();
  for (const routes of [{}, [{ provider: 'deepseek-account', model: 'gpt-fixture' }], [{ provider: 'fixture', model: 'deepseek-flash' }]]) {
    assert.throws(() => apply(ctx, { routes }), TypeError);
  }
  assert.equal(sections.length, 0);
});
