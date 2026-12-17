/**
 * pi-subagents: persistent research subagents.
 *
 * The same extension loads in every pi process and takes one of two roles,
 * decided by the session it is attached to:
 *
 *   requester  an ordinary session. Gets the subagent_* tools, the widget and
 *              completion notices, and drives child processes via the Supervisor.
 *   subagent   a session seeded with an identity entry, whether it runs in a
 *              child process or a person has entered it. Gets the research
 *              instructions and no subagent tools, so subagents cannot nest.
 *
 * Nothing is started from the factory. The Supervisor lives per process (see
 * global.ts) and outlives this instance across /reload and session switches.
 */
import { join } from "node:path";
import { CONFIG_DIR_NAME, type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { DISABLED, registerCommands } from "./commands.ts";
import { loadSettings } from "./config.ts";
import { formatCost, formatDuration, outcomeLabel, snapshotLine } from "./format.ts";
import { currentSupervisor, getSupervisor } from "./global.ts";
import { refusal } from "./guard.ts";
import { ENV_SUBAGENT_ID, makeLauncher } from "./launch.ts";
import { researchInstructions } from "./prompt.ts";
import { findIdentity } from "./role.ts";
import { seedSession } from "./seed.ts";
import { Store } from "./store.ts";
import { type EndEvent, Supervisor } from "./supervisor.ts";
import { registerTools } from "./tools.ts";
import { type Identity, NOTICE_TYPE, type NotifyMode, type Settings, type SubagentRef } from "./types.ts";

const WIDGET = "subagents";
const STATUS = "subagents";
/** pi-session-maintenance's host control channel. */
const MAINTENANCE_CONTROL = "pi-session-maintenance:control:v1";

export default function piSubagents(pi: ExtensionAPI) {
	let ctx: ExtensionContext | undefined; // Valid from session_start until session_shutdown.
	let identity: Identity | undefined;
	let attached: Supervisor | undefined;
	let notifyOverride: NotifyMode | undefined;
	let problems: string[] = [];
	let shownProblems = "";
	let ticker: NodeJS.Timeout | undefined;
	let foregroundLock: SubagentRef | undefined;
	let maintenanceOff = false;
	let readOnly = true;

	const newStore = () => new Store(join(getAgentDir(), "subagents"));
	const supervisor = (): Supervisor =>
		getSupervisor(() => {
			const store = newStore();
			return new Supervisor(store, makeLauncher(store), seedSession);
		});

	const attach = (sup: Supervisor) => {
		detach();
		attached = sup;
		sup.on("change", refreshWidget);
		sup.on("end", onEnd);
		refreshWidget();
	};
	const detach = () => {
		attached?.off("change", refreshWidget);
		attached?.off("end", onEnd);
		attached = undefined;
	};

	/** Settings are re-read on use, so edits apply without a reload. */
	const settings = (context: ExtensionContext): Settings => {
		const loaded = loadSettings(getAgentDir(), context.isProjectTrusted() ? join(context.cwd, CONFIG_DIR_NAME) : undefined);
		problems = loaded.problems;
		const effective = notifyOverride ? { ...loaded.settings, notify: notifyOverride } : loaded.settings;
		currentSupervisor()?.configure(effective);
		return effective;
	};

	const host = {
		supervisor,
		settings,
		problems: () => problems,
		identity: () => identity,
		cwd: () => ctx?.cwd,
		setNotify: (mode: NotifyMode | undefined) => {
			notifyOverride = mode;
		},
	};

	registerCommands(pi, host);
	// Registered at load, not in session_start, so the tools exist before the first model call
	// after a reload. Subagent sessions deactivate them (see startSubagent).
	registerTools(pi, host);
	const isOwnTool = (name: string) => name.startsWith("subagent_");

	// ---- widget -----------------------------------------------------------

	const stopTicker = () => {
		if (ticker) clearInterval(ticker);
		ticker = undefined;
	};

	const refreshWidget = () => {
		if (!ctx?.hasUI || !attached) return;
		const live = attached.live(ctx.cwd);
		ctx.ui.setWidget(WIDGET, live.length > 0 ? live.map((snapshot) => snapshotLine(snapshot)) : undefined);
		if (live.some((snapshot) => snapshot.state !== "idle")) {
			if (!ticker) {
				// Elapsed times advance even when the subagent is quiet.
				ticker = setInterval(refreshWidget, 1000);
				ticker.unref?.();
			}
		} else stopTicker();
	};

	// ---- completion notices -----------------------------------------------

	// Keep candidates here, not in Pi's message queue: a tool can collect a report
	// between its completion and the next opportunity to notify the model.
	const pendingNotices = new Map<string, { n: number; summary: string; nextOnly: boolean }>();
	let noticeFlush: NodeJS.Immediate | undefined;

	const takeNotice = (context: ExtensionContext, atUserPrompt: boolean) => {
		if (identity || !attached || pendingNotices.size === 0) return;
		const mode = settings(context).notify;
		if (mode === "off" || (!atUserPrompt && mode !== "interrupt")) return;
		const lines: string[] = [];
		const ids: string[] = [];
		const me = context.sessionManager.getSessionId();
		for (const [id, notice] of pendingNotices) {
			const ref = { cwd: context.cwd, id };
			const assignment = attached.snapshot(ref)?.assignment;
			if (!assignment?.outcome || assignment.n !== notice.n || assignment.collected || assignment.noticed || assignment.requester.sessionId !== me) {
				pendingNotices.delete(id);
				continue;
			}
			if (notice.nextOnly && !atUserPrompt) continue;
			pendingNotices.delete(id);
			if (!attached.noticed(ref, notice.n)) continue;
			lines.push(`Subagent ${notice.summary}.`);
			ids.push(id);
		}
		if (ids.length > 0) {
			lines.push(`Call subagent_wait with ids ${JSON.stringify(ids)} to read ${ids.length === 1 ? "its report" : "their reports"}.`);
			return { customType: NOTICE_TYPE, content: lines.join("\n"), display: true };
		}
	};

	const scheduleIdleNotice = () => {
		if (!ctx?.isIdle() || pendingNotices.size === 0 || noticeFlush) return;
		// Batch completions and let other settled handlers finish. Recheck idle
		// then: if a new run started meanwhile, don't queue a Pi follow-up.
		noticeFlush = setImmediate(() => {
			noticeFlush = undefined;
			if (!ctx?.isIdle()) return;
			const message = takeNotice(ctx, false);
			if (message) pi.sendMessage(message, { triggerTurn: true });
		});
	};

	const onEnd = ({ record, assignment, result }: EndEvent) => {
		if (!ctx || !attached || record.cwd !== ctx.cwd) return;
		refreshWidget();
		if (!assignment.background) return; // A waiting tool call already has the report.
		const summary = `${result.id} "${result.title}" ${outcomeLabel(result)} · ${result.turns} turns · ${formatDuration(result.durationMs)} · ${formatCost(result.usage.cost)}`;
		if (ctx.hasUI) ctx.ui.notify(summary, result.outcome === "completed" ? "info" : "warning");
		// Only the session that asked gets a model-facing notice, and only once.
		if (identity || assignment.collected) return;
		if (assignment.requester.sessionId !== ctx.sessionManager.getSessionId()) return;
		pendingNotices.set(result.id, { n: assignment.n, summary, nextOnly: false });
		scheduleIdleNotice();
	};

	/** Recover unannounced reports without waking a session just because it was opened. */
	const recoverNotices = (context: ExtensionContext, sup: Supervisor) => {
		const me = context.sessionManager.getSessionId();
		for (const snapshot of sup.list(context.cwd)) {
			const assignment = snapshot.assignment;
			if (snapshot.state !== "idle" || !assignment?.outcome || !assignment.background) continue;
			if (assignment.collected || assignment.noticed || assignment.requester.sessionId !== me) continue;
			pendingNotices.set(snapshot.id, {
				n: assignment.n,
				summary: `${snapshot.id} "${snapshot.title}" ${outcomeLabel(assignment)} while this session was away`,
				nextOnly: true,
			});
		}
	};

	// ---- roles ------------------------------------------------------------

	const startRequester = (context: ExtensionContext) => {
		const sup = supervisor();
		const effective = settings(context);
		sup.configure(effective);
		// Disabled: the model never sees the tools. The tool_call hook below backs this up.
		if (!effective.enabled) pi.setActiveTools(pi.getActiveTools().filter((name) => !isOwnTool(name)));
		attach(sup);
		recoverNotices(context, sup);
		const report = problems.join("\n");
		if (report && report !== shownProblems && context.hasUI) {
			shownProblems = report;
			context.ui.notify(`pi-subagents settings:\n${report}`, "warning");
		}
	};

	const startSubagent = (context: ExtensionContext, who: Identity) => {
		readOnly = settings(context).readOnly;
		// Subagents cannot nest: withdraw the tools from this session. The tool_call hook below backs this up.
		pi.setActiveTools(pi.getActiveTools().filter((name) => !isOwnTool(name)));
		if (context.hasUI) context.ui.setStatus(STATUS, `subagent ${who.id}`);
		// A supervisor may already exist in this process (the person entered from a
		// requester session): keep the widget and notifications for the others alive.
		const sup = currentSupervisor();
		if (sup) attach(sup);
		if (process.env[ENV_SUBAGENT_ID] === who.id) return; // Child process: the requester's pi holds the lock.
		// A person has this session open. Claim it so no process starts the subagent underneath them.
		const ref = { cwd: who.cwd, id: who.id };
		const lock = newStore().acquireLock(ref.cwd, ref.id, "foreground");
		if (lock.ok) foregroundLock = ref;
		else if (context.hasUI) {
			context.ui.notify(
				`Subagent ${who.id} is running in another pi process (pid ${lock.owner.pid}). Typing here could corrupt its session.`,
				"warning",
			);
		}
	};

	/**
	 * Subagent sessions must not trigger idle maintenance (knowledge review,
	 * summaries, rotation): it would spend unattended and act on research
	 * transcripts. `configure` is local to this runtime; the workspace-wide
	 * `suspend` would also pause the person's own sessions.
	 */
	const disableMaintenance = async () => {
		if (maintenanceOff) return;
		const request: { protocol: 1; operation: "configure"; settings: { enabled: false }; result?: Promise<unknown> } = {
			protocol: 1,
			operation: "configure",
			settings: { enabled: false },
		};
		pi.events.emit(MAINTENANCE_CONTROL, request);
		if (!request.result) {
			maintenanceOff = true; // pi-session-maintenance is not loaded: nothing to switch off.
			return;
		}
		try {
			await request.result;
			maintenanceOff = true;
		} catch {
			// Its coordinator is not attached yet (it loads after us). Retried before the next run.
		}
	};

	pi.on("session_start", (_event, context) => {
		ctx = context;
		identity = findIdentity(context.sessionManager.getEntries());
		if (identity) {
			startSubagent(context, identity);
			void disableMaintenance();
		} else startRequester(context);
	});

	pi.on("agent_settled", scheduleIdleNotice);

	pi.on("before_agent_start", async (event, context) => {
		if (!identity) {
			if (event.messageType !== "user") return;
			const message = takeNotice(context, true);
			if (message) return { message };
			return;
		}
		// Every session_start handler has run by now, whatever the extension load order.
		await disableMaintenance();
		event.systemPromptOptions.sections.subagent = researchInstructions(identity);
	});

	pi.on("tool_call", (event, context) => {
		if (!identity) {
			if (isOwnTool(event.toolName) && !settings(context).enabled) return { block: true, reason: DISABLED };
			return;
		}
		if (isOwnTool(event.toolName)) return { block: true, reason: "Subagents cannot start or control other subagents." };
		if (!readOnly) return;
		const reason = refusal(event.toolName, event.input, context.cwd, identity);
		if (reason) return { block: true, reason };
	});

	pi.on("session_shutdown", async (event) => {
		const context = ctx;
		ctx = undefined; // Supervisor events during teardown must not touch a dying session.
		stopTicker();
		if (noticeFlush) clearImmediate(noticeFlush);
		noticeFlush = undefined;
		pendingNotices.clear();
		detach();
		if (context?.hasUI) {
			context.ui.setWidget(WIDGET, undefined);
			context.ui.setStatus(STATUS, undefined);
		}
		if (foregroundLock) {
			newStore().releaseLock(foregroundLock.cwd, foregroundLock.id);
			foregroundLock = undefined;
		}
		// Subagents keep working across /reload and session switches, but never after pi quits.
		if (event.reason === "quit") await currentSupervisor()?.shutdownAll();
	});
}
