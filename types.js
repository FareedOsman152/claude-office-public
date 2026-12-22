// Types for the type check only (jsconfig.json, `npm run typecheck`). JSDoc,
// no code: nothing loads this file when the app runs. Other files use a type
// with import('./types.js'), e.g. /** @type {import('./types.js').Desk} */.
//
// Values from outside the app are typed as what may be there, not as what
// should be there: page input in IPC handlers, JSON.parse results and Claude's
// transcripts get `unknown` or a type whose fields are all optional.

// =============================================================== state ====

/** @typedef {'personal' | 'work'} ProfileKey */

/**
 * A desk as main.js keeps it and saves it in state.json.
 * @typedef {object} Desk
 * @property {string} id The app's own id. The conversation is resumeId || id (conversationOf() in state.js).
 * @property {string} [resumeId] Set after a /clear or "new conversation", or when an existing conversation was opened.
 * @property {string} name
 * @property {string} role A DESK_RULES key, or 'custom'.
 * @property {string} [roleLabel] Missing in a desk from state.json that lacks it: state.js does not check a desk's fields.
 * @property {string} [customPrompt] Missing, like roleLabel.
 * @property {Workflow | null} [workflow] null or missing: Normal Claude.
 * @property {string} [color] placeDesk() always sets it, and state.js fills it in when state.json lacks it.
 * @property {string} cwd
 * @property {number} createdAt
 * @property {number | null} lastOpenedAt
 * @property {number} [pinnedAt] When it was pinned to the front; missing (or not a number): not pinned.
 * @property {boolean} [starred] true: marked as important; else missing.
 */

/**
 * A new desk's own fields: placeDesk() in desks.js adds the rest.
 * @typedef {Omit<Desk, 'id' | 'color' | 'cwd' | 'createdAt' | 'lastOpenedAt'>} DeskFields
 */

/**
 * A desk as the page gets it (publicDesks() in main.js): roleLabel is always
 * set there.
 * @typedef {Omit<Desk, 'roleLabel'> & { roleLabel: string, slot: number, running: boolean, workflowName: string }} PublicDesk
 */

/**
 * A conversation's role, workflow and star, kept so a conversation reopened from the
 * sidebar gets them back. As read from state.json, whose entries are not
 * checked field by field: everything but `t` may be missing.
 * @typedef {object} MemoEntry
 * @property {string} [role]
 * @property {string} [roleLabel]
 * @property {string} [customPrompt]
 * @property {Workflow | null} [workflow]
 * @property {number} t When it was saved.
 * @property {boolean} [starred] true: marked as important; else missing.
 */

/**
 * @typedef {object} Profile One profile's part of the state.
 * @property {(Desk | null)[]} desks Always DESK_COUNT entries.
 * @property {string[]} recentDirs Newest first.
 * @property {Record<string, Workflow>} projectDefaults folder -> workflow for new desks there.
 * @property {Record<string, MemoEntry>} memo conversation id -> its role, workflow and star.
 * @property {number[] | null} places Slot -> place after a desk was moved by hand; null: grouped by folder.
 */

/**
 * @typedef {object} Template A saved workflow, shared by both profiles.
 * @property {string} id
 * @property {string} name
 * @property {Workflow} workflow
 * @property {number} createdAt
 * @property {number} [updatedAt]
 */

/**
 * @typedef {object} State The whole saved state (state.json).
 * @property {number} version
 * @property {ProfileKey} active
 * @property {Record<ProfileKey, Profile>} profiles
 * @property {Template[]} templates
 */

/**
 * A parsed state.json before it is read: any version, any shape. Only
 * the fields stateFromJson() looks at, none of them checked yet. A file from
 * before profiles is one profile (ProfileFile) as a whole.
 * @typedef {ProfileFile & {
 *   version?: unknown,
 *   active?: unknown,
 *   profiles?: Record<string, ProfileFile | undefined>,
 *   templates?: unknown,
 * }} StateFile
 */

/**
 * One profile in a parsed state.json (or a whole file from before profiles).
 * @typedef {object} ProfileFile
 * @property {unknown} [desks]
 * @property {unknown} [recentDirs]
 * @property {unknown} [projectDefaults]
 * @property {unknown} [memo]
 * @property {unknown} [places]
 */

/**
 * @typedef {object} ProfileInfo An entry of PROFILES in main.js.
 * @property {string} label
 * @property {string} cmd What the user types to run `claude` with this account.
 * @property {string} dir ~/.claude or ~/.claude-work
 * @property {string | null} configDir CLAUDE_CONFIG_DIR, null for personal.
 */

/**
 * @typedef {object} ProfileSummary A profile as the page sees it.
 * @property {ProfileKey} key
 * @property {string} label
 * @property {string} cmd
 * @property {string} dir With the home folder as "~".
 * @property {boolean} active
 * @property {number[] | null} places Slot -> place after a desk was moved by hand; null: grouped by folder.
 * @property {{ id: string, running: boolean }[]} desks
 */

/**
 * @typedef {object} DeskRule A desk rule (role chip) as the page gets it.
 * @property {string} key
 * @property {string} label
 * @property {string} prompt
 */

// =========================================================== workflows ====

/** @typedef {'read' | 'web' | 'run' | 'edit'} AccessKey */

/**
 * @typedef {object} Access What a role may do (ACCESS in workflows.js).
 * @property {string} label
 * @property {string[]} [tools]
 * @property {string[]} [disallowedTools]
 * @property {string} note
 */

/**
 * @typedef {object} LibraryRole A ready-made team role (LIBRARY in workflows.js).
 * @property {string} label
 * @property {AccessKey} access
 * @property {string} model
 * @property {string} effort
 * @property {string} description
 * @property {string} prompt
 * @property {boolean} [experimental]
 */

/**
 * A team role of a workflow. normalize() always sets every field; a role card
 * the Workflow tab has just added has no `experimental` until then.
 * @typedef {object} Role
 * @property {string} key
 * @property {string} label
 * @property {boolean} enabled
 * @property {string} model
 * @property {string} effort
 * @property {AccessKey} access
 * @property {string} description
 * @property {string} prompt
 * @property {boolean} [experimental]
 */

/**
 * A workflow, as normalize() returns it.
 * @typedef {object} Workflow
 * @property {string} preset A PRESETS key, "template:<id>" or "custom".
 * @property {string} name
 * @property {string} check
 * @property {string} model
 * @property {string} effort
 * @property {boolean} planFirst
 * @property {number} rounds 1 to 3.
 * @property {Role[]} roles
 */

/**
 * @typedef {object} Preset (PRESETS in workflows.js)
 * @property {string} name
 * @property {string} model
 * @property {string} effort
 * @property {boolean} planFirst
 * @property {Role[]} roles
 * @property {string} blurb
 */

/**
 * One entry of the `--agents` JSON.
 * @typedef {object} AgentDefinition
 * @property {string} description
 * @property {string} prompt
 * @property {string} [model]
 * @property {string} [effort]
 * @property {string[]} [tools]
 * @property {string[]} [disallowedTools]
 */

/** @typedef {{ label: string, you?: boolean, muted?: boolean, rounds?: number }} WorkflowStep */
/** @typedef {{ agents: number, text: string, heavy: boolean }} WorkflowWeight */

// ============================================================== agents ====

/**
 * The input of a tool call in a transcript. Not checked: only the fields
 * describe() reads, each of them maybe missing.
 * @typedef {object} ToolInput
 * @property {string} [file_path]
 * @property {string} [notebook_path]
 * @property {string} [description]
 * @property {string} [command]
 * @property {string} [bash_id]
 * @property {string} [pattern]
 * @property {string} [path]
 * @property {string} [query]
 * @property {string} [url]
 * @property {string} [subagent_type]
 * @property {string} [to]
 * @property {{ question?: string }[]} [questions]
 * @property {string} [skill]
 * @property {string} [args]
 */

/**
 * A content block of a transcript message, as parsed. Not checked: any field
 * may be missing or of another type, and `name` may be any JSON value. A
 * message's list of blocks may also hold null (TranscriptRecord). apply() and
 * promptText() skip what they cannot read.
 * @typedef {object} ContentBlock
 * @property {string} [type]
 * @property {string} [text]
 * @property {string} [id]
 * @property {unknown} [name]
 * @property {ToolInput} [input]
 * @property {string} [tool_use_id]
 * @property {boolean} [is_error]
 */

/**
 * One line of a Claude Code transcript (*.jsonl), with blocks of type B.
 * Claude Code does not document this format: nothing here is checked, any
 * field may be missing.
 * @template B
 * @typedef {object} RecordOf
 * @property {string} [type]
 * @property {string} [subtype]
 * @property {string} [timestamp]
 * @property {{ content?: string | B[], model?: string, stop_reason?: string }} [message]
 * @property {boolean} [isMeta]
 * @property {boolean} [isSidechain]
 * @property {boolean} [isCompactSummary]
 * @property {string | null} [parentUuid]
 * @property {string} [cwd]
 * @property {string} [customTitle]
 * @property {string} [aiTitle]
 * @property {string} [lastPrompt]
 * @property {{ id?: string, via?: string }[]} [sessions]
 */

/**
 * A transcript line as JSON.parse gives it: a block may be null. Tail.read()
 * can also give a line that is just `null`. Other JSON values (a number, a
 * text, an array) have none of these fields: the code reads them like a
 * record with every field missing.
 * @typedef {RecordOf<ContentBlock | null>} TranscriptRecord
 */

/**
 * A sub-agent's .meta.json, as parsed. Not checked.
 * @typedef {object} AgentMeta
 * @property {string} [agentType]
 * @property {string} [description]
 * @property {number} [spawnDepth]
 * @property {string} [toolUseId]
 * @property {string} [requestShape]
 * @property {string} [model]
 * @property {boolean} [finished]
 */

/** @typedef {{ cat: string, label: string, detail?: string }} Activity What a tool call means (describe()). */
/** @typedef {{ cat: string, label: string, detail: string, t: number | null }} Current What an agent does now. */

/**
 * A tool call of an agent.
 * @typedef {object} Action
 * @property {string} cat
 * @property {string} label
 * @property {string} [detail]
 * @property {string} [id]
 * @property {number} t
 * @property {boolean} done
 * @property {boolean} error
 */

/**
 * What an agent is doing. agents.js sets it only to these values; it is never
 * read from a session log.
 * @typedef {'idle' | 'working' | 'ask' | 'done'} AgentStatus
 */

/**
 * One agent (main Claude or a sub-agent) while agents.js follows it.
 * @typedef {object} Agent
 * @property {string} id
 * @property {'main' | 'sub'} kind
 * @property {string} type
 * @property {string} description
 * @property {number} depth
 * @property {AgentStatus} status
 * @property {Current} current
 * @property {Action[]} history
 * @property {Map<string | undefined, Action>} pending Open tool calls by tool_use id.
 * @property {number | null} startedAt
 * @property {number | null} lastAt
 * @property {number | null} endedAt
 * @property {number} toolCount
 * @property {string | null} toolUseId
 * @property {boolean} background
 * @property {boolean} finished
 * @property {string} model
 * @property {string} [metaModel]
 * @property {string} [prompt]
 */

/**
 * An agent as the page gets it.
 * @typedef {object} PublicAgent
 * @property {string} id
 * @property {'main' | 'sub'} kind
 * @property {string} type
 * @property {string} description
 * @property {number} depth
 * @property {AgentStatus} status
 * @property {Current} current
 * @property {boolean} background
 * @property {{ cat: string, label: string, detail?: string, t: number, done: boolean, error: boolean }[]} history
 * @property {number | null} startedAt
 * @property {number | null} lastAt
 * @property {number | null} endedAt
 * @property {number} toolCount
 * @property {number} pending
 * @property {string} model
 */

/** @typedef {{ count: number, models: string[], lastAt: number }} Usage */

/**
 * A desktop notification for a desk (notify.js, shown by notifyDesk() in main.js).
 * @typedef {{ kind: 'done' | 'ask' | 'ended' | 'failed', title: string, body: string }} Note
 */

/**
 * What a desk's agents are doing (SessionWatch.snapshot()).
 * @typedef {object} AgentSnapshot
 * @property {string} deskId
 * @property {string} sessionId
 * @property {boolean} found
 * @property {boolean} running
 * @property {PublicAgent} main
 * @property {(PublicAgent & { prompt: string })[]} subs
 * @property {{ working: number, done: number, total: number }} counts
 * @property {Record<string, Usage>} usage
 * @property {{ count: number, kinds: string[] }} unrecognised Records of this
 *   conversation that apply() does not recognise (unrecognised() in agents.js),
 *   and lines that are not JSON: how many, and the first 5 names of what was
 *   odd, each cut to 40 characters. Back to 0 after a /clear.
 */

// ============================================================ sessions ====

/** @typedef {{ cwd: string, title: string, named: boolean, empty: boolean }} TranscriptInfo */

/** @typedef {{ id: string, title: string, named: boolean, lastAt: number, size: number }} SessionInfo */

/**
 * @typedef {object} Project A project folder and its conversations (listProjects()).
 * @property {string} cwd
 * @property {string} name
 * @property {boolean} exists
 * @property {number} lastAt
 * @property {SessionInfo[]} sessions
 */

/**
 * A conversation in the sidebar: also the desk it is on, if any. color is
 * undefined for a desk that has none in state.json. starred: marked as
 * important, on a desk or not.
 * @typedef {SessionInfo & { slot: number | null, color: string | null | undefined, running: boolean, starred: boolean }} SessionRow
 */

/** @typedef {Omit<Project, 'sessions'> & { sessions: SessionRow[] }} ProjectRow */

// ================================================================= IPC ====

/** @typedef {{ ok: false, error: string }} Failure */

/**
 * @typedef {object} NewSessionOptions The New session window's choices.
 * @property {string} name
 * @property {string} role
 * @property {string} customLabel
 * @property {string} customPrompt
 * @property {string} cwd
 * @property {number | null} slot
 * @property {string} workflow 'none', 'project', a PRESETS key or "template:<id>".
 * @property {string} check
 */

/** @typedef {{ id: string, cwd: string, title: string }} OpenExistingOptions */

/** @typedef {{ pinned?: boolean, starred?: boolean }} DeskMarks What to change on a desk: true puts the mark on, false takes it off. */

/**
 * @typedef {object} ApplyWorkflowOptions
 * @property {Workflow | null} workflow null: Normal Claude.
 * @property {string} rules
 * @property {boolean} newConversation
 * @property {boolean} [projectDefault] Only when the box was changed.
 * @property {string} [roleLabel]
 */

/**
 * @typedef {object} InitReply
 * @property {(PublicDesk | null)[]} desks
 * @property {ProfileSummary[]} profiles
 * @property {DeskRule[]} deskRules
 * @property {Template[]} templates
 * @property {string[]} recentDirs
 * @property {string} home
 * @property {string | null} claudeBin
 * @property {string | null} autoOpen
 * @property {string | null} stateNotice state.json could not be used as it is: what happened, and the copy kept. Sent once.
 * @property {WindowsPty | null} windowsPty For xterm.js on Windows (platform.js windowsPty()); null elsewhere.
 */

/**
 * xterm.js's windowsPty option: the terminal runs on Windows' ConPTY.
 * @typedef {{ backend: 'conpty', buildNumber?: number }} WindowsPty
 */

/** @typedef {{ ok: true, slot: number, id: string, evicted: Desk | null }} Placed A desk put in place. */

/**
 * @typedef {object} WorkflowInfo A desk's workflow for the Workflow tab.
 * @property {Workflow | null} workflow
 * @property {string} role
 * @property {string | undefined} roleLabel The desk's own label: missing if state.json has none.
 * @property {string} rules
 * @property {boolean} started
 * @property {boolean} running
 * @property {string} cwd
 * @property {Workflow | null} projectDefault
 * @property {Template[]} templates
 * @property {ProfileKey} profile
 */

/**
 * Every ipcMain.handle channel: what the page passes, and what main answers.
 * main.js checks each handler against it (Handler<C>), preload.js and the
 * page use the same replies (OfficeApi).
 * @typedef {{
 *   'office:init': { args: [], reply: InitReply },
 *   'desk:preview': { args: [preferred: number | null], reply: { slot: number, replaces: Desk | null } },
 *   'desk:mark': { args: [deskId: string, marks: DeskMarks], reply: Failure | { ok: true } },
 *   'session:new': { args: [opts: NewSessionOptions], reply: Failure | Placed },
 *   'session:start': { args: [id: string, cols: number, rows: number], reply: Failure | { ok: true, already?: true } },
 *   'session:restart': { args: [id: string, cols: number, rows: number], reply: Failure | { ok: true, already?: true } },
 *   'session:dismiss': { args: [id: string], reply: Failure | { ok: true, old: Desk } },
 *   'projects:list': { args: [], reply: ProjectRow[] },
 *   'session:openExisting': { args: [opts: OpenExistingOptions], reply: Failure | Placed | { ok: true, slot: number, id: string, evicted?: undefined } },
 *   'workflow:get': { args: [deskId: string], reply: WorkflowInfo | null },
 *   'workflow:apply': { args: [deskId: string, opts: ApplyWorkflowOptions], reply: Failure | { ok: true, workflow: Workflow | null } },
 *   'workflow:saveTemplate': { args: [name: string, workflow: Workflow], reply: Failure | { ok: true, templates: Template[] } },
 *   'workflow:removeTemplate': { args: [id: string], reply: { ok: true, templates: Template[] } },
 *   'workflow:projectDefault': { args: [cwd: string], reply: { workflow: Workflow | null, templates: Template[] } },
 *   'agents:get': { args: [deskId: string], reply: AgentSnapshot | null },
 *   'profile:switch': { args: [key: ProfileKey], reply: Failure | { ok: true, desks: (PublicDesk | null)[], profiles: ProfileSummary[], recentDirs: string[] } },
 *   'profile:places': { args: [key: ProfileKey, places: number[] | null], reply: Failure | { ok: true } },
 *   'dialog:folder': { args: [current: string], reply: string | null },
 * }} InvokeChannels
 */

/**
 * The reply of an ipcMain.handle channel.
 * @template {keyof InvokeChannels} C
 * @typedef {InvokeChannels[C]['reply']} Reply
 */

/**
 * What the page may pass: the arguments of a channel, as main.js receives
 * them. Not checked by Electron: a page could pass anything, so objects have
 * only optional fields of unknown type, and other values are unknown.
 * @template T
 * @typedef {T extends object ? { [K in keyof T]?: unknown } : unknown} Untrusted
 */

/**
 * @template {unknown[]} A
 * @typedef {{ [I in keyof A]: Untrusted<A[I]> }} UntrustedArgs
 */

/**
 * An ipcMain.handle listener for channel C.
 * @template {keyof InvokeChannels} C
 * @typedef {(event: import('electron').IpcMainInvokeEvent, ...args: UntrustedArgs<InvokeChannels[C]['args']>) => Reply<C> | Promise<Reply<C>>} Handler
 */

/**
 * Every ipcMain.on channel (the page sends, nothing comes back).
 * @typedef {{
 *   'pty:input': [id: string, data: string],
 *   'pty:resize': [id: string, cols: number, rows: number],
 *   'gl:failed': [msg: string],
 *   'open:external': [url: string],
 *   'desk:viewing': [id: string | null],
 * }} SendChannels
 */

/**
 * An ipcMain.on listener for channel C.
 * @template {keyof SendChannels} C
 * @typedef {(event: import('electron').IpcMainEvent, ...args: UntrustedArgs<SendChannels[C]>) => void} Listener
 */

/**
 * Every message main sends to the page (send() in main.js).
 * @typedef {{
 *   'pty:data': [id: string, data: string],
 *   'pty:exit': [id: string, code: number | null, stopped: boolean],
 *   'agents:update': [deskId: string, snap: AgentSnapshot],
 *   'desks:changed': [desks: (PublicDesk | null)[], profiles: ProfileSummary[]],
 *   'desk:show': [deskId: string],
 * }} PageEvents
 */

/**
 * Electron's ipcRenderer as preload.js uses it: the channel name picks the
 * arguments and the reply from the maps above, so a misspelt channel or
 * arguments of the wrong type are type errors. Only types: preload.js casts
 * require('electron') to it once.
 * @typedef {{
 *   invoke<C extends keyof InvokeChannels>(channel: C, ...args: InvokeChannels[C]['args']): Promise<Reply<C>>,
 *   send<C extends keyof SendChannels>(channel: C, ...args: SendChannels[C]): void,
 *   on<C extends keyof PageEvents>(channel: C, listener: (event: import('electron').IpcRendererEvent, ...args: PageEvents[C]) => void): void,
 * }} OfficeIpcRenderer
 */

/**
 * Electron's ipcMain as main.js uses it: the channel name picks the type of
 * the listener (Handler or Listener above), so a misspelt channel, a listener
 * for another channel or a reply of the wrong shape is a type error. Only
 * types: main.js casts require('electron') to it once.
 * @typedef {{
 *   handle<C extends keyof InvokeChannels>(channel: C, listener: Handler<C>): void,
 *   on<C extends keyof SendChannels>(channel: C, listener: Listener<C>): void,
 * }} OfficeIpcMain
 */

/**
 * window.office: everything the page may ask the main process (preload.js).
 * @typedef {object} OfficeApi
 * @property {() => Promise<Reply<'office:init'>>} init
 * @property {(slot: number | null) => Promise<Reply<'desk:preview'>>} previewDesk
 * @property {(deskId: string, marks: DeskMarks) => Promise<Reply<'desk:mark'>>} markDesk
 * @property {(opts: NewSessionOptions) => Promise<Reply<'session:new'>>} newSession
 * @property {(id: string, cols: number, rows: number) => Promise<Reply<'session:start'>>} start
 * @property {(id: string, cols: number, rows: number) => Promise<Reply<'session:restart'>>} restart
 * @property {(id: string) => Promise<Reply<'session:dismiss'>>} dismiss
 * @property {(id: string, data: string) => void} input
 * @property {(id: string, cols: number, rows: number) => void} resize
 * @property {(current: string) => Promise<Reply<'dialog:folder'>>} pickFolder
 * @property {(msg: string) => void} webglFailed
 * @property {(url: string) => void} openExternal
 * @property {(fn: (...args: PageEvents['pty:data']) => void) => void} onData
 * @property {(fn: (...args: PageEvents['pty:exit']) => void) => void} onExit
 * @property {(key: ProfileKey) => Promise<Reply<'profile:switch'>>} switchProfile
 * @property {(key: ProfileKey, places: number[] | null) => Promise<Reply<'profile:places'>>} setPlaces
 * @property {() => Promise<Reply<'projects:list'>>} projects
 * @property {(opts: OpenExistingOptions) => Promise<Reply<'session:openExisting'>>} openExisting
 * @property {(deskId: string) => Promise<Reply<'agents:get'>>} agents
 * @property {(fn: (...args: PageEvents['agents:update']) => void) => void} onAgents
 * @property {(deskId: string) => Promise<Reply<'workflow:get'>>} workflow
 * @property {(deskId: string, opts: ApplyWorkflowOptions) => Promise<Reply<'workflow:apply'>>} applyWorkflow
 * @property {(name: string, workflow: Workflow) => Promise<Reply<'workflow:saveTemplate'>>} saveTemplate
 * @property {(id: string) => Promise<Reply<'workflow:removeTemplate'>>} removeTemplate
 * @property {(cwd: string) => Promise<Reply<'workflow:projectDefault'>>} projectDefault
 * @property {(fn: (...args: PageEvents['desks:changed']) => void) => void} onDesks
 * @property {(id: string | null) => void} setViewing The desk whose terminal is open (no desktop notifications for it while the window has the focus), or null.
 * @property {(fn: (...args: PageEvents['desk:show']) => void) => void} onShowDesk A click on a desktop notification: open this desk.
 */

// ================================================================ page ====

/**
 * The elements of renderer/index.html the page reads by id, with their type:
 * the $() helpers only take these ids. The checker does not read index.html,
 * so it cannot tell whether an element is really there.
 * @typedef {{
 *   'agents': HTMLElement,
 *   'brand-path': SVGPathElement,
 *   'btn-agents': HTMLButtonElement,
 *   'btn-back': HTMLButtonElement,
 *   'btn-browse': HTMLButtonElement,
 *   'btn-cancel': HTMLButtonElement,
 *   'btn-dismiss': HTMLButtonElement,
 *   'btn-group': HTMLButtonElement,
 *   'btn-new': HTMLButtonElement,
 *   'btn-pin': HTMLButtonElement,
 *   'btn-star': HTMLButtonElement,
 *   'btn-view': HTMLButtonElement,
 *   'btn-restart': HTMLButtonElement,
 *   'btn-sessions': HTMLButtonElement,
 *   'btn-sessions2': HTMLButtonElement,
 *   'btn-workflow': HTMLButtonElement,
 *   'custom-fields': HTMLDivElement,
 *   'drawer': HTMLElement,
 *   'f-check': HTMLInputElement,
 *   'f-custom-label': HTMLInputElement,
 *   'f-custom-prompt': HTMLTextAreaElement,
 *   'f-cwd': HTMLInputElement,
 *   'f-name': HTMLInputElement,
 *   'f-roles': HTMLDivElement,
 *   'f-workflow': HTMLSelectElement,
 *   'f-workflow-note': HTMLSpanElement,
 *   'form-error': HTMLParagraphElement,
 *   'headcount': HTMLDivElement,
 *   'modal': HTMLDivElement,
 *   'new-form': HTMLFormElement,
 *   'panel': HTMLElement,
 *   'panel-cwd': HTMLSpanElement,
 *   'panel-dot': HTMLSpanElement,
 *   'panel-name': HTMLDivElement,
 *   'panel-role': HTMLSpanElement,
 *   'panel-status': HTMLSpanElement,
 *   'panel-wf': HTMLButtonElement,
 *   'recent-dirs': HTMLDataListElement,
 *   'seat-note': HTMLParagraphElement,
 *   'stage': HTMLDivElement,
 *   'terms': HTMLDivElement,
 *   'toast': HTMLDivElement,
 *   'workflow': HTMLElement,
 * }} PageElements
 */

/** @typedef {'empty' | 'working' | 'running' | 'sleeping'} DeskStatus */

/**
 * Terminal output of one desk: when it last printed, and since when it prints.
 * `noPrompt`: the page started the session and you have not pressed Enter in
 * it yet, so its output is not finished work (renderer/ui-state.js).
 * @typedef {{ last: number, burstStart: number, wasWorking?: boolean, noPrompt?: boolean }} TermActivity
 */

/**
 * The state the parts of the page share (renderer/ui-state.js).
 * @typedef {object} UiState
 * @property {number | null} currentSlot The desk whose terminal is open.
 * @property {number | null} hoverSlot The desk under the pointer.
 * @property {ProfileSummary[]} profiles
 * @property {boolean} workflowOpen
 * @property {boolean} agentsOpen
 * @property {string} homeDir
 * @property {string[]} recentDirs
 * @property {boolean} dirty
 * @property {Map<string, TermActivity>} activity desk id -> terminal output
 * @property {Set<string>} attention desk ids that finished work while you were away
 * @property {WindowsPty | null} windowsPty From office:init: set on Windows only.
 */

/**
 * The picture on a desk's monitor.
 * @typedef {object} DeskScreen
 * @property {HTMLCanvasElement} canvas
 * @property {CanvasRenderingContext2D} ctx
 * @property {import('three').CanvasTexture} tex
 * @property {{ indent: number, len: number, hue: number }[]} lines
 * @property {number} t
 * @property {string | number} last What is drawn now, to skip drawing it again.
 */

/** @typedef {import('three').MeshStandardMaterial | import('three').MeshLambertMaterial} OfficeMaterial */

/**
 * The employee at a desk (makeEmployee() in renderer/scene.js).
 * @typedef {object} Employee
 * @property {import('three').Group} root
 * @property {import('three').Mesh<import('three').BufferGeometry, OfficeMaterial>} body
 * @property {import('three').Group[]} arms
 * @property {import('three').Group} headYaw
 * @property {import('three').Mesh<import('three').BufferGeometry, OfficeMaterial>} head
 * @property {import('three').Group} ring
 * @property {import('three').Mesh<import('three').BufferGeometry, import('three').MeshBasicMaterial>} arc
 * @property {import('three').Sprite} unread
 * @property {number} ringK
 * @property {number} unreadK
 * @property {number} phase
 * @property {number} appear
 * @property {boolean} leaving
 * @property {boolean} [settling]
 */

/**
 * One desk in the 3D office (buildDesk() in renderer/scene.js).
 * @typedef {object} DeskView
 * @property {number} slot
 * @property {import('three').Group} group
 * @property {import('three').Group} chair
 * @property {DeskScreen} screen
 * @property {HTMLDivElement} tagWrap Holds the name tag, and above it the project label of a group.
 * @property {HTMLDivElement} tag
 * @property {import('three/addons/renderers/CSS2DRenderer.js').CSS2DObject} label
 * @property {Employee | null} char
 * @property {PublicDesk | null} data
 * @property {import('three').Mesh<import('three').BufferGeometry, OfficeMaterial>} mug
 * @property {string} [tagKey] What the name tag shows now, to skip drawing it again.
 * @property {string} [proj] The chip colour of the desk's project group ('' when free), for the tag's stripe.
 */

/**
 * A row's neighbouring places held by one project group, or by free desks
 * (officeLayout() in renderer/office-layout.js).
 * @typedef {object} LayoutRun
 * @property {number} row 0 front, 1 middle, 2 back.
 * @property {number} firstCol Leftmost column, 0..4.
 * @property {number} lastCol Rightmost column.
 * @property {number | null} group Index in OfficeLayout.groups; null: free desks.
 * @property {number[]} slots Its desks, in place order.
 * @property {number} leftSlot The desk on its leftmost place.
 */

/**
 * The desks of one project folder.
 * @typedef {object} LayoutGroup
 * @property {string} key The folder, without a trailing "/".
 * @property {number} color Index in PALETTE: no two groups in one office share it.
 * @property {string} name For the label: last path part, "~", "/" or "parent/name".
 * @property {string} text The label's text: the name, plus " · N" for N > 1 desks.
 * @property {number[]} slots Its desks, by slot.
 * @property {string[]} names The desks' names, same order.
 * @property {number} labelSlot The desk its label stands above.
 * @property {LayoutRun[]} runs From the front. One per row it stands in; more when desks moved by hand or pinned split it.
 * @property {{ row: number, firstCol: number, lastCol: number }[]} connectors Where its runs in `row` and the row behind it overlap.
 */

/**
 * @typedef {object} OfficeLayout
 * @property {number[]} placeOfSlot Slot -> place 0..14 (placeCell() gives row and column).
 * @property {LayoutGroup[]} groups In order of their lowest slot.
 * @property {LayoutRun[]} runs In place order.
 */

module.exports = {};
