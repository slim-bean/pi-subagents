import assert from "node:assert/strict";
import { test } from "node:test";
import { type Tool, type ToolCall, validateToolArguments } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerTools } from "../src/tools.ts";

// Exercise the registered TypeBox schemas through the real host validator,
// including StringEnum from pi-ai (a different schema builder). No supervisor,
// session directory, credentials or child process is needed to register tools.
function registeredTools(): Map<string, Tool & { outputSchema?: Tool["parameters"] }> {
	const tools = new Map<string, Tool & { outputSchema?: Tool["parameters"] }>();
	registerTools(
		{
			registerTool(tool) {
				tools.set(tool.name, tool);
			},
		} as ExtensionAPI,
		{
			supervisor() {
				throw new Error("schema inspection must not start a supervisor");
			},
			settings() {
				throw new Error("schema inspection must not read settings");
			},
		},
	);
	return tools;
}

function validate(tool: Tool, args: ToolCall["arguments"]): Record<string, unknown> {
	return validateToolArguments(tool, { type: "toolCall", id: "fixture", name: tool.name, arguments: args });
}

test("registered tool schemas retain optional fields and host enum/coercion semantics", () => {
	const tools = registeredTools();
	assert.deepEqual([...tools.keys()], ["subagent_run", "subagent_steer", "subagent_wait", "subagent_list", "subagent_stop"]);
	const run = tools.get("subagent_run")!;
	assert.deepEqual(validate(run, { task: "read the fixture" }), { task: "read the fixture" });
	const raw = { task: "read the fixture", thinking: "low", maxTurns: "3", background: "true" };
	const converted = validate(run, raw);
	assert.deepEqual(converted, { task: "read the fixture", thinking: "low", maxTurns: 3, background: true });
	assert.deepEqual(raw, { task: "read the fixture", thinking: "low", maxTurns: "3", background: "true" });
	converted.task = "changed by caller";
	assert.equal(validate(run, raw).task, "read the fixture", "cached validator must not retain an earlier result");
	assert.throws(() => validate(run, {}), /task/);
	assert.throws(() => validate(run, { task: "read the fixture", thinking: "not-a-level" }), /thinking/);
	assert.throws(() => validate(run, { task: "read the fixture", maxTurns: "not-a-number" }), /maxTurns/);
	assert.deepEqual(validate(tools.get("subagent_wait")!, {}), {});
	assert.deepEqual(validate(tools.get("subagent_wait")!, { ids: "s1", timeoutSeconds: "2" }), { ids: ["s1"], timeoutSeconds: 2 });
	assert.deepEqual(validate(tools.get("subagent_list")!, {}), {});
	assert.throws(() => validate(tools.get("subagent_stop")!, {}), /id/);
	assert.throws(() => validate(tools.get("subagent_steer")!, { id: "s1" }), /message/);
});

test("TypeBox output schemas preserve nested required fields and fractional usage", () => {
	const tools = registeredTools();
	const list = tools.get("subagent_list")!;
	assert.ok(list.outputSchema);
	const output = { ...list, parameters: list.outputSchema };
	const result = {
		id: "s1", title: "fixture", state: "idle", sessionFile: "/fixture/session.jsonl",
		outcome: "completed", report: "done", costUsd: 0.00000001, durationMs: 0.25, turns: 1,
	};
	const raw = { subagents: [result] };
	assert.deepEqual(validate(output, raw), raw);
	assert.deepEqual(validate(output, { subagents: [] }), { subagents: [] });
	assert.throws(() => validate(output, {}), /subagents/);
	for (const field of ["id", "title", "state", "sessionFile"]) {
		const incomplete = { ...result } as Record<string, string | number>;
		delete incomplete[field];
		assert.throws(() => validate(output, { subagents: [incomplete] }), new RegExp(field));
	}
	assert.throws(() => validate(output, { subagents: [{ ...result, costUsd: "invalid" }] }), /costUsd/);
	const converted = validate(output, raw) as { subagents: typeof result[] };
	converted.subagents[0].title = "changed";
	assert.equal(result.title, "fixture", "nested schema validation must not mutate the source result");
	assert.equal((validate(output, raw) as typeof raw).subagents[0].title, "fixture");
	assert.deepEqual(validate(tools.get("subagent_run")!, { task: "fixture", maxCostUsd: 0.00000001, maxMinutes: 0.25 }),
		{ task: "fixture", maxCostUsd: 0.00000001, maxMinutes: 0.25 });
});
