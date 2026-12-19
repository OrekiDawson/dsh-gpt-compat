import assert from 'node:assert/strict';
import test from 'node:test';
import { apply } from '../index.js';

function harness() {
  const sections = [];
  return { sections, ctx: { systemPrompt: { section: x => sections.push(x), getSectionOrder: () => 1000 } } };
}

test('automatically injects for every GPT-prefixed model across providers', () => {
  const { ctx, sections } = harness();
  apply(ctx);
  assert.equal(sections.length, 1);
  const [section] = sections;
  for (const modelSelection of [
    { provider: 'kimiarena', model: 'gpt-6.2-sol' },
    { provider: 'openai', model: 'gpt-6.1' },
    { provider: 'custom-provider', model: 'GPT-6.2-preview' },
  ]) assert.match(section.text({ modelSelection }), /Omit unused fields/);
  for (const modelSelection of [
    undefined,
    { provider: 'deepseek', model: 'deepseek-v3' },
    { provider: 'openai', model: 'o3' },
    { provider: 'custom', model: 'claude-sonnet' },
    { provider: 'custom', model: 'vendor/gpt-6.2' },
  ]) assert.equal(section.text({ modelSelection }), '');
});
