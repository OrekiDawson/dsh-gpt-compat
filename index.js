export const inject = ['systemPrompt'];

const toolGuidance = [
  'For the selected GPT route, send only required tool arguments and optional arguments you actually need. Omit unused fields; do not use empty strings, null, or guessed defaults as placeholders.',
  'Use the listed native bash tool for a bounded, one-shot command; reserve terminal tools for interactive or persistent state. For normal Bash execution use {"description":"Check the version of Git","command":"git --version"}. Omit sandbox_permissions and justification unless the host explicitly permits escalation after a real denial. Never invent an approval reason or use another tool to evade a denial. Read the tool result before continuing; distinguish a returned error from a command that actually ran.',
  'For timeline_read, use one query mode and omit unrelated selectors. If validation rejects a call, correct its arguments; do not repeat an unchanged call.',
].join(' ');

const interactionGuidance = 'Keep simple answers concise. For complex work, briefly say what you will check before the first substantial tool work. Use ordinary user-visible assistant text for this, not private reasoning, and continue with the tools in the same step when possible. Update only when evidence changes the next action or an important decision or blocker comes up. Close with the result, what verified it, and any important uncertainty. Do not narrate every call or claim unverified progress.';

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

  const order = ctx.systemPrompt.getSectionOrder('TOOL_BASH');
  for (const [offset, name, text] of [
    [1, 'oreki:gpt-tool-arguments', toolGuidance],
    [2, 'oreki:gpt-visible-progress', interactionGuidance],
  ]) {
    ctx.systemPrompt.section({
      name, order: order + offset, interpolate: false,
      text({ modelSelection }) {
        return targets.get(modelSelection?.provider)?.has(modelSelection?.model) ? text : '';
      },
    });
  }
}
