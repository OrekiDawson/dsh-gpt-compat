export const inject = ['systemPrompt'];

const guidance = [
  'For the selected GPT route, send only required tool arguments and optional arguments you actually need. Omit unused fields; do not use empty strings, null, or guessed defaults as placeholders.',
  'Use the listed native bash tool for a bounded, one-shot command; reserve terminal tools for interactive or persistent state. For normal Bash execution use {"description":"Check the version of Git","command":"git --version"}. Omit sandbox_permissions and justification unless the host explicitly permits escalation after a real denial. Never invent an approval reason or use another tool to evade a denial. Read the tool result before continuing; distinguish a returned error from a command that actually ran.',
  'For timeline_read, use one query mode and omit unrelated selectors. If validation rejects a call, correct its arguments; do not repeat an unchanged call.',
  'Keep simple answers concise. For a complex task, give one short user-visible sentence about what you will check before the first nontrivial actions. During multiple tool steps, give a brief visible update only when new evidence changes the plan or a decision or blocker matters. Close with the result and its evidence; distinguish completed checks from work still pending. Do not narrate every call or invent progress.',
].join(' ');

export function apply(ctx) {

  ctx.systemPrompt.section({
    name: 'oreki:gpt-tool-arguments',
    order: ctx.systemPrompt.getSectionOrder('TOOL_BASH') + 1,
    interpolate: false,
    text({ modelSelection }) {
      return /^gpt-/i.test(modelSelection?.model ?? '') ? guidance : '';
    },
  });
}
