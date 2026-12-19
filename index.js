export const inject = ['systemPrompt'];

const guidance = [
  'For the selected GPT route, send only required tool arguments and optional arguments you actually need. Omit unused fields; do not use empty strings, null, or guessed defaults as placeholders.',
  'For routine Bash calls, send description and command. Omit sandbox_permissions and justification unless you are explicitly requesting an escalation allowed by the current DSH policy. Never invent an approval reason or use a different tool to evade a denial.',
  'For timeline_read, use one query mode and omit unrelated selectors. If validation rejects a call, correct its arguments; do not repeat an unchanged call.',
].join(' ');

export function apply(ctx, { routes = [] } = {}) {
  if (!Array.isArray(routes)) throw new TypeError('routes must be an array of exact provider/model pairs');
  const targets = new Map();
  for (const { provider, model } of routes) {
    if (typeof provider !== 'string' || !provider || provider.trim() !== provider || /^deepseek(?:[-_]|$)/i.test(provider)
      || typeof model !== 'string' || !/(^|[/])gpt-[^\s]+$/i.test(model) || /\s/.test(model)) {
      throw new TypeError('Each route needs a non-DeepSeek provider ID and an exact GPT model ID');
    }
    const models = targets.get(provider) ?? new Set();
    models.add(model);
    targets.set(provider, models);
  }
  if (!targets.size) return;

  ctx.systemPrompt.section({
    name: 'oreki:gpt-tool-arguments',
    order: ctx.systemPrompt.getSectionOrder('TOOL_BASH') + 1,
    interpolate: false,
    text({ modelSelection }) {
      return targets.get(modelSelection?.provider)?.has(modelSelection?.model) ? guidance : '';
    },
  });
}
