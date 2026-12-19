export const inject = ['systemPrompt'];

const guidance = [
  'For the selected GPT route, send only required tool arguments and optional arguments you actually need. Omit unused fields; do not use empty strings, null, or guessed defaults as placeholders.',
  'Use the listed native bash tool for a bounded, one-shot command; reserve terminal tools for interactive or persistent state. For normal Bash execution use {"description":"Check the version of Git","command":"git --version"}. Omit sandbox_permissions and justification unless the host explicitly permits escalation after a real denial. Never invent an approval reason or use another tool to evade a denial. Read the tool result before continuing; distinguish a returned error from a command that actually ran.',
  'Use one timeline_read mode: {} for the selected plan; {"task":"<task-id>"} for details; {"status":"unfinished","limit":5} for a leaf list; or exactly one of {"report":"<report-id>"} and {"annotation":"<annotation-id>"} alone. Replace example IDs with IDs from prior results. Add tree only when targeting a different known tree in a plan, task, or leaf query. Do not combine task with status or limit; a limit alone selects unfinished leaves. If validation rejects a call, correct its arguments rather than repeating it.',
  'Use timeline_pull for next work. Its next value summarizes the selected tree; recheck-blocked requests a dependency check and done does not certify real-world acceptance. For timeline_tasks update stable IDs and only changed fields; group state is derived. Supply a note when changing status or units on an existing leaf. Mark done (including full units) only when this leaf\'s requirements have direct evidence; a report, CI, or an offline exercise cannot substitute for a live acceptance test. Use pending for work not started and active for work underway. A normal wait is not blocked; use blocked only for a concrete external dependency with no available path around it, and note what would unblock it. Use paused for explicitly deferred work. If uncertain, preserve the true state and do not inflate progress.',
  'Keep simple answers concise. For a complex task, give one short user-visible sentence about what you will check before the first nontrivial actions. During multiple tool steps, give a brief visible update only when new evidence changes the plan or a decision or blocker matters. Close with the result and its evidence; distinguish completed checks from work still pending. Do not narrate every call or invent progress.',
].join(' ');

export function apply(ctx) {

  ctx.systemPrompt.section({
    name: 'oreki:gpt-tool-arguments',
    order: ctx.systemPrompt.getSectionOrder('TOOL_BASH') + 1,
    interpolate: false,
    text({ modelSelection }) {
      return typeof modelSelection?.model === 'string' && /^gpt-/i.test(modelSelection.model) ? guidance : '';
    },
  });
}
