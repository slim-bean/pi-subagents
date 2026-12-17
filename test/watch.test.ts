import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { Snapshot } from "../src/types.ts";
import { watchComponent } from "../src/watch.ts";

const theme = { fg: (_color: unknown, text: string) => text };

test("watch follows new output, scrolls away from the tail, and closes on Escape", () => {
	const shot: Snapshot = {
		id: "s1", title: "probe", cwd: "/test", state: "running", sessionFile: "probe.jsonl", assignments: 1, updatedAt: 0,
		activity: ["$ echo first", "$ echo second"], preview: "line one\nline two\nline three\nline four\nline five\nline six",
	};
	let closed = false;
	let redraws = 0;
	const view = watchComponent("s1", () => shot, theme, () => 12, () => redraws++, () => { closed = true; }, () => false);
	const display = () => view.render(76).join("\n");
	assert.match(display(), /line six/);
	assert.doesNotMatch(display(), /echo first/);
	shot.preview += "\nline seven";
	assert.match(display(), /line seven/);
	view.handleInput!("\x1b[H"); // Home
	assert.match(display(), /echo first/);
	assert.doesNotMatch(display(), /line seven/);
	view.handleInput!("\x1b[F"); // End
	assert.match(display(), /line seven/);
	assert.equal(redraws, 2);
	view.handleInput!("\x1b");
	assert.equal(closed, true);
});

test("watch fits a narrow terminal and strips raw control characters", () => {
	const shot: Snapshot = {
		id: "s1", title: "probe", cwd: "/test", state: "running", sessionFile: "probe.jsonl", assignments: 1, updatedAt: 0,
		activity: [], preview: "\x1b[2J\x07wide 漢字 🚀\nvisible",
	};
	const view = watchComponent("s1", () => shot, theme, () => 16, () => {}, () => {}, () => false);
	const lines = view.render(14);
	assert.ok(lines.every((line) => visibleWidth(line) <= 14));
	assert.match(lines.join("\n"), /visible/);
	assert.doesNotMatch(lines.join("\n").replaceAll("\x1b[0m", ""), /[\x1b\x07]/);
});
