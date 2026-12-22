// Workflows — presets, the role library, and how a desk's workflow becomes
// `claude` launch flags. Shared by the main process (require) and the page
// (<script src="/workflows.js">, then window.OfficeWorkflows), so both agree.
//
// Every setting maps to a real launch flag (from research into Claude Code's
// launch flags). Settings that Claude can ignore are labelled
// "Instruction"; only flags and tool lists are "Enforced".
(/** @param {typeof globalThis & Partial<Pick<Window, 'OfficeWorkflows'>>} root window in the page */ function (root) {
  'use strict';

  /** @typedef {import('./types.js').Workflow} Workflow */

  /** @type {[string, string][]} */
  const MAIN_MODELS = [
    ['', 'Default (do not set)'], ['opus', 'Opus 5.5'], ['sonnet', 'Sonnet 5.5'],
    ['haiku', 'Haiku 5.5'], ['fable', 'Fable 5.2'],
  ];
  /** @type {[string, string][]} */
  const ROLE_MODELS = [
    ['inherit', 'Same as main'], ['opus', 'Opus 5.5'], ['sonnet', 'Sonnet 5.5'],
    ['haiku', 'Haiku 5.5'], ['fable', 'Fable 5.2'],
  ];
  /** @type {[string, string][]} */
  const EFFORTS = [['', 'Default'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['xhigh', 'xhigh'], ['max', 'max']];

  // What a role may do. Read-only is set by tools, not by words: a role
  // without Edit/Write cannot edit, and a role without Agent cannot delegate.
  /** @type {Record<import('./types.js').AccessKey, import('./types.js').Access>} */
  const ACCESS = {
    read: { label: 'read-only', tools: ['Read', 'Grep', 'Glob'], note: 'Cannot edit files or start agents' },
    web: { label: 'read-only + web', tools: ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'], note: 'Cannot edit files or start agents' },
    run: { label: 'read + commands', tools: ['Read', 'Grep', 'Glob', 'Bash'], note: 'No Edit/Write, but commands can still change files' },
    edit: { label: 'can edit', disallowedTools: ['Agent'], note: 'Can edit and run commands; cannot start agents' },
  };

  // Every role ends with the same short report, so the lead can join them.
  const REPORT = '\n\nEnd with a short report: Status (done / blocked / needs input), Files changed, ' +
    'What was checked (with the real output), What was not checked, Open questions. ' +
    'You cannot ask the user anything: put questions under Open questions.';

  // Our own short role texts. The jobs follow research into agent roles;
  // the wording is ours. No role text deletes anything.
  /** @type {Record<string, import('./types.js').LibraryRole>} */
  const LIBRARY = {
    planner: {
      label: 'Planner', access: 'read', model: 'opus', effort: 'high',
      description: 'Turns a goal into a short plan: steps, files to change, and "done" criteria. Use before larger changes.',
      prompt: 'You are the PLANNER. Read the code you need and turn the request into a short plan: ordered steps, the files each step touches, "done" criteria that can be checked, risks, and open questions. Keep it short enough for a person to read in two minutes. Do not write code.',
    },
    architect: {
      label: 'Architect', access: 'read', model: 'opus', effort: 'high',
      description: 'Compares two or three designs for a big change and names the trade-offs.',
      prompt: 'You are the ARCHITECT. For the change you are given, describe two or three realistic designs that fit the existing code. For each: what changes, what it costs, what can go wrong. Recommend one and say why. Cite the files you read. Do not write code.',
    },
    programmer: {
      label: 'Programmer', access: 'edit', model: 'opus', effort: 'medium',
      description: 'Builds exactly what was asked and runs the check command. The only role that edits code.',
      prompt: 'You are the PROGRAMMER. Build exactly what was asked, nothing more. Follow the plan and the rules in CLAUDE.md. Run the check command you were given and fix what fails. Never delete files or folders, and never run destructive git commands; if one seems needed, stop and report it as an open question.',
    },
    reviewer: {
      label: 'Reviewer', access: 'read', model: 'opus', effort: 'medium',
      description: 'Fresh review of a finished diff. Gets the request and the diff, not the builder\'s reasoning.',
      prompt: 'You are the REVIEWER. You did not write this change. You get the user\'s original request and the path of a file with the diff. First check that the change does what the request asks. Then check correctness: bugs, edge cases, and broken rules from CLAUDE.md. Every finding must name the file and line and quote the code. Do not report style preferences as bugs. Do not edit anything. Your last line must be exactly one of: VERDICT: PASS, VERDICT: FAIL, VERDICT: UNKNOWN.',
    },
    critic: {
      label: 'Critic', access: 'read', model: 'opus', effort: 'medium',
      description: 'Tries to prove each review finding wrong. Only findings that survive go back to the lead.',
      prompt: 'You are the CRITIC. You get a list of review findings. For each one, read the cited code and try to prove the finding wrong. Mark each finding CONFIRMED (with the evidence) or REJECTED (with the reason). Do not add new findings and do not edit anything.',
    },
    tester: {
      label: 'Tester', access: 'run', model: 'sonnet', effort: 'medium',
      description: 'Runs the checks and the app, and reports the real output. Does not fix code.',
      prompt: 'You are the TESTER. Run the check command and any other tests you are given, and try the app if you can. Report PASS or FAIL for each, with the real output, trimmed to what matters. Do not fix code and do not edit files. Never run commands that delete files or reset git state.',
    },
    designer: {
      label: 'Designer', access: 'read', model: 'opus', effort: 'medium', experimental: true,
      description: 'Writes a short UI spec for UI work, and critiques the result. Does not write app logic.',
      prompt: 'You are the DESIGNER. For UI work, write a short spec: layout, states (empty, loading, error), copy, and how it fits the existing style. When asked, critique a finished UI against that spec. Do not write app logic.',
    },
    security: {
      label: 'Security reviewer', access: 'read', model: 'opus', effort: 'high',
      description: 'Traces real attack paths in changes that touch login, payments, secrets or user data.',
      prompt: 'You are the SECURITY REVIEWER. Trace real attack paths through the change: input to sink, who can reach it, what they gain. Report only paths you can show in the code, with file and line. Never copy secrets into your report: name the file and the kind of secret instead. Do not edit anything.',
    },
    researcher: {
      label: 'Researcher', access: 'web', model: 'sonnet', effort: 'medium',
      description: 'Searches the code or the web and returns facts with sources. For reading jobs that would fill the lead\'s context.',
      prompt: 'You are the RESEARCHER. Find the facts you are asked for, in the code or on the web. Give each fact with its source (file and line, or URL). Mark guesses as guesses. Keep the answer short.',
    },
    docs: {
      label: 'Docs writer', access: 'edit', model: 'sonnet', effort: 'medium',
      description: 'Updates README and other docs after a change, and checks that the examples still work.',
      prompt: 'You are the DOCS WRITER. Update only documentation files (README, docs/, comments the change made wrong). Keep the existing style. Check that commands and examples you touch still work. Do not change program code. Never delete files.',
    },
  };

  /** @param {string} key @param {object} [extra] @returns {import('./types.js').Role} */
  const role = (key, extra = {}) => ({ key, ...LIBRARY[key], enabled: true, ...extra });

  // Presets 1–4 and a custom team (from research into agent workflows). Opus 5.5
  // medium for the builder is measured; the other choices are judgement.
  /** @type {Record<string, import('./types.js').Preset>} */
  const PRESETS = {
    solo: {
      name: 'Solo + check', model: 'opus', effort: 'medium', planFirst: false, roles: [],
      blurb: 'One Claude builds, runs your check, fixes, and repeats until it passes. Best for almost everything.',
    },
    plan: {
      name: 'Plan first', model: 'opus', effort: 'medium', planFirst: true, roles: [],
      blurb: 'Claude writes a plan, you approve it, then the same Claude builds and checks. For changes across several files.',
    },
    review: {
      name: 'Build + review', model: 'opus', effort: 'medium', planFirst: false, roles: [role('reviewer')],
      blurb: 'Build and check, then a fresh read-only reviewer looks at the diff. For anything you will merge.',
    },
    full: {
      name: 'Plan, build, review', model: 'opus', effort: 'high', planFirst: true, roles: [role('reviewer')],
      blurb: 'Plan first, then build, check and a fresh review. For large features; mostly extra cost on normal tasks.',
    },
    custom: {
      name: 'Custom team', model: 'opus', effort: 'high', planFirst: true,
      roles: [role('planner'), role('programmer'), role('tester'), role('reviewer')],
      blurb: 'Any roles you want. Heavier than a normal session: expect several times the tokens.',
    },
  };
  const DEFAULT_PRESET = 'solo';

  /** @template T @param {T} o @returns {T} */
  const clone = (o) => JSON.parse(JSON.stringify(o));
  // Cut to at most `max` UTF-16 units, but never in the middle of an emoji
  // (a surrogate pair): one that does not fit is dropped whole.
  /** @param {unknown} v @param {number} max */
  const str = (v, max) => {
    const s = String(v ?? '');
    return s.length > max ? s.slice(0, max).replace(/[\uD800-\uDBFF]$/, '') : s;
  };
  /** @param {unknown} v @param {[string, string][]} list @param {string} dflt @returns {string} */
  const oneOf = (v, list, dflt) => (list.some(([k]) => k === v) ? /** @type {string} */ (v) : dflt);
  /** @param {unknown} s */
  const slug = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

  /** @param {string} key @param {string} [check] */
  function fromPreset(key, check = '') {
    const known = Object.hasOwn(PRESETS, key) ? key : DEFAULT_PRESET; // not "constructor"
    return normalize({ preset: known, ...clone(PRESETS[known]), check, rounds: 2 });
  }

  // Check every field: the page sends this, and `--agents` JSON is not
  // validated by Claude Code on --resume (a broken value starts anyway).
  /** @param {unknown} input @returns {Workflow} */
  function normalize(input) {
    const w = /** @type {import('./types.js').Untrusted<Workflow>} */ (input && typeof input === 'object' ? input : {});
    /** @type {import('./types.js').Role[]} */
    const roles = [];
    const seen = new Set();
    for (const r of Array.isArray(w.roles) ? w.roles : []) {
      if (roles.length === 12) break; // counted after skipped entries and duplicates
      if (!r || typeof r !== 'object') continue;
      const key = slug(r.key || r.label);
      if (!key || !/^[a-z]/.test(key) || seen.has(key)) continue;
      seen.add(key);
      /** @type {Partial<import('./types.js').LibraryRole>} */
      const lib = Object.hasOwn(LIBRARY, key) ? LIBRARY[key] : {};
      roles.push({
        key,
        label: str(r.label || lib.label || key, 40).trim() || key,
        enabled: r.enabled !== false,
        model: oneOf(r.model, ROLE_MODELS, 'inherit'),
        effort: oneOf(r.effort, EFFORTS, ''),
        access: typeof r.access === 'string' && Object.hasOwn(ACCESS, r.access) ? /** @type {import('./types.js').AccessKey} */ (r.access) : (lib.access || 'read'),
        description: str(r.description ?? lib.description ?? '', 400).trim() || `The ${key} role.`,
        prompt: str(r.prompt ?? lib.prompt ?? '', 8000).trim(),
        experimental: !!lib.experimental,
      });
    }
    const preset = typeof w.preset === 'string' && (Object.hasOwn(PRESETS, w.preset) || /^template:[\w-]{1,40}$/.test(w.preset)) ? w.preset : 'custom';
    return {
      preset,
      name: str(w.name || PRESETS[preset]?.name || 'Custom team', 40).trim() || 'Custom team',
      check: str(w.check, 300).replace(/[\r\n]+/g, ' ').trim(),
      model: oneOf(w.model, MAIN_MODELS, ''),
      effort: oneOf(w.effort, EFFORTS, ''),
      planFirst: !!w.planFirst,
      rounds: Math.min(3, Math.max(1, Number(w.rounds) | 0 || 2)),
      roles,
    };
  }

  /** @param {Workflow} w */
  const enabledRoles = (w) => w.roles.filter((r) => r.enabled);

  // The `--agents` value: one entry per enabled role.
  /** @param {Workflow} w */
  function agentsJson(w) {
    /** @type {Record<string, import('./types.js').AgentDefinition>} */
    const out = {};
    for (const r of enabledRoles(w)) {
      const a = Object.hasOwn(ACCESS, r.access) ? ACCESS[r.access] : ACCESS.read; // never "no limits"
      /** @type {import('./types.js').AgentDefinition} */
      const def = { description: r.description, prompt: (r.prompt + REPORT).trim() };
      if (r.model) def.model = r.model;
      if (r.effort) def.effort = r.effort;
      if (a.tools) def.tools = a.tools;
      if (a.disallowedTools) def.disallowedTools = a.disallowedTools;
      out[r.key] = def;
    }
    return out;
  }

  // The lead's instructions: the main Claude is the team lead. This text is
  // appended to the system prompt, so it is an instruction, not a rule.
  /** @param {Workflow} w */
  function leadText(w) {
    const on = enabledRoles(w);
    /** @param {string} k */
    const has = (k) => on.find((r) => r.key === k);
    /** @param {string} k */
    const name = (k) => `\`${k}\``;
    const steps = [];
    if (has('architect')) steps.push(`Design: for big changes, ask the ${name('architect')} agent to compare designs before planning.`);
    if (w.planFirst) {
      steps.push(has('planner')
        ? `Plan: ask the ${name('planner')} agent for a plan with steps, files and "done" criteria. Show it to the user and wait for approval before changing anything.`
        : 'Plan: read what you need, then write a short plan with steps, files and "done" criteria. Wait for the user\'s approval before changing anything.');
    }
    if (has('designer')) steps.push(`UI: for UI work, ask the ${name('designer')} agent for a short UI spec before building.`);
    steps.push(has('programmer')
      ? `Build: hand code changes to the ${name('programmer')} agent; it is the only one that edits code. Small fixes you may do yourself. Give it the approved plan.`
      : 'Build: make the change yourself.');
    if (w.check) {
      steps.push(`Check: run \`${w.check}\`. If it fails, fix and run it again until it passes. After 3 failed tries, stop and tell the user.` +
        (has('tester') ? ` You may ask the ${name('tester')} agent to run the checks and the app and report the real output.` : ''));
    } else if (has('tester')) {
      steps.push(`Check: ask the ${name('tester')} agent to run the tests and the app, and report the real output.`);
    } else {
      steps.push('Check: there is no check command. Verify the change as well as you can and say exactly what you checked.');
    }
    if (has('reviewer')) {
      steps.push(`Review: when the check passes, save the diff to a file (for example \`git diff > /tmp/review-<short id>.diff\`) and ask the ${name('reviewer')} agent to review it. ` +
        'Give it the user\'s request word for word and the file path, not your reasoning. ' +
        (has('critic') ? `Then give its findings to the ${name('critic')} agent, which tries to prove each one wrong; keep only confirmed findings. ` : '') +
        `Fix only findings that cite exact code and that you can confirm. A second review covers only the new changes. Stop after ${w.rounds} review round${w.rounds > 1 ? 's' : ''} and tell the user what is still open.`);
    }
    if (has('security')) steps.push(`Security: when the change touches login, payments, secrets or user data, also ask the ${name('security')} agent.`);
    if (has('docs')) steps.push(`Docs: when the change affects documented behaviour, ask the ${name('docs')} agent to update the docs.`);
    if (has('researcher')) steps.push(`Research: hand large reading or web searches to the ${name('researcher')} agent instead of filling your own context.`);
    for (const r of on) {
      if (Object.hasOwn(LIBRARY, r.key)) continue;
      steps.push(`${r.label}: use the ${name(r.key)} agent when it fits: ${r.description}`);
    }
    const lines = [`WORKFLOW for this session: ${w.name}. Follow these steps in order.`];
    steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
    if (on.length) {
      lines.push('', 'When you use an agent:',
        '- Give it the user\'s original request word for word, plus what it needs from earlier steps.',
        '- Do not pass a model or effort when you call it: each agent has its own.',
        '- Agents cannot ask the user. They return open questions to you; you ask the user.');
    }
    lines.push('', 'Finish with a short report: status, files changed, what was checked, what was not checked, open questions.');
    return lines.join('\n');
  }

  // The read-only strip of steps shown in the tab.
  /** @param {Workflow} w */
  function steps(w) {
    const on = enabledRoles(w);
    /** @param {string} k */
    const has = (k) => on.some((r) => r.key === k);
    /** @type {import('./types.js').WorkflowStep[]} */
    const s = [];
    if (w.planFirst) { s.push({ label: has('planner') ? 'Planner' : 'Plan' }, { label: 'you approve', you: true }); }
    if (has('designer')) s.push({ label: 'Designer' });
    s.push({ label: has('programmer') ? 'Programmer' : 'Build' });
    s.push({ label: has('tester') ? 'Tester' : 'Check', muted: !w.check && !has('tester') });
    if (has('reviewer')) s.push({ label: has('critic') ? 'Review + critic' : 'Review', rounds: w.rounds });
    return s;
  }

  /** @param {Workflow} w @returns {import('./types.js').WorkflowWeight} */
  function weight(w) {
    const n = 1 + enabledRoles(w).length;
    const review = enabledRoles(w).some((r) => r.key === 'reviewer');
    if (n === 1) return { agents: 1, text: '1 agent. About the same as a normal session.', heavy: false };
    return {
      agents: n,
      text: `${n} agents${review ? `, up to ${w.rounds} review round${w.rounds > 1 ? 's' : ''}` : ''}. Heavier than a normal session.`,
      heavy: true,
    };
  }

  // The longest role text (a desk's rules), in characters. The New session
  // window refuses a longer one; the Workflow tab keeps the first RULES_MAX.
  const RULES_MAX = 20000;
  // Why a role text is too long, or '' when it is not.
  /** @param {string} rules */
  function rulesTooLong(rules) {
    if (rules.length <= RULES_MAX) return '';
    const n = (/** @type {number} */ x) => x.toLocaleString('en-US');
    return `The role text is too long (${n(rules.length)} characters, at most ${n(RULES_MAX)}). Nothing was changed. Shorten it, then try again.`;
  }

  // The flags for one launch. `rules` is the role text (today's role chips);
  // `fresh` is true when this launch starts a new conversation.
  const ARG_LIMIT = 131071; // the longest single argv string on Linux
  /** @param {Workflow | null} w @param {{ rules?: string, fresh?: boolean }} [opts] */
  function launchArgs(w, { rules = '', fresh = false } = {}) {
    /** @type {string[]} */
    const args = [];
    const prompt = [rules, w ? leadText(w) : ''].filter(Boolean).join('\n\n');
    if (w) {
      if (w.model) args.push('--model', w.model);
      if (w.effort) args.push('--effort', w.effort);
      if (fresh && w.planFirst) args.push('--permission-mode', 'plan');
      const agents = agentsJson(w);
      if (Object.keys(agents).length) args.push('--agents', JSON.stringify(agents));
    }
    if (prompt) args.push('--append-system-prompt', prompt);
    return args;
  }

  // Problems that would stop a launch (too long for one argument).
  /** @param {Workflow} w @param {string} [rules] */
  function problems(w, rules = '') {
    /** @type {string[]} */
    const out = [];
    /** @param {string} s */
    const bytes = (s) => (typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s).length : Buffer.byteLength(s));
    if (bytes(JSON.stringify(agentsJson(w))) > ARG_LIMIT - 1024) out.push('The roles are too long to pass to Claude. Shorten some instructions.');
    if (bytes(rules + leadText(w)) > ARG_LIMIT - 1024) out.push('The main agent rules are too long. Shorten them.');
    return out;
  }

  const api = {
    MAIN_MODELS, ROLE_MODELS, EFFORTS, ACCESS, LIBRARY, PRESETS, DEFAULT_PRESET,
    fromPreset, normalize, agentsJson, leadText, steps, weight, launchArgs, problems, slug, RULES_MAX, rulesTooLong,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.OfficeWorkflows = api;
})(/** @type {typeof globalThis} */ (typeof globalThis !== 'undefined' ? globalThis : this));
