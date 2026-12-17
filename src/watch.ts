import { stripVTControlCharacters } from "node:util";
import type { ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import { type Component, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { formatDuration, outcomeLabel, snapshotLine } from "./format.ts";
import type { Snapshot } from "./types.ts";

// Raw output is data, not terminal instructions. Keep only structural newlines.
function clean(text: string): string {
	return stripVTControlCharacters(text).replace(/\t/g, "    ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
}

export async function watchSubagent(ctx: ExtensionCommandContext, id: string, snapshot: () => Snapshot | undefined): Promise<void> {
	await ctx.ui.custom<void>((tui, theme, keys, done) => {
		const view = watchComponent(
			id, snapshot, theme,
			() => tui.terminal.rows,
			() => tui.requestRender(),
			() => done(),
			(data) => keys.matches(data, "tui.select.cancel"),
		);
		// Poll only while the overlay is open; token updates don't drive the renderer.
		const timer = setInterval(() => tui.requestRender(), 200);
		timer.unref?.();
		return { ...view, dispose: () => clearInterval(timer) };
	}, { overlay: true, overlayOptions: { anchor: "center", width: "90%", margin: 1 } });
}

export function watchComponent(
	id: string,
	snapshot: () => Snapshot | undefined,
	theme: Pick<Theme, "fg">,
	rows: () => number,
	redraw: () => void,
	close: () => void,
	cancel: (data: string) => boolean,
): Component {
	let scroll: number | undefined; // undefined follows the newest output
	let viewport = 1;
	let maxScroll = 0;
	let position = 0;
	return {
		render(width) {
			if (width < 4) return [truncateToWidth("Esc", width)];
			const current = snapshot();
			const inner = width - 2;
			const row = (line: string) => {
				const text = truncateToWidth(line, inner);
				return theme.fg("border", "│") + text + " ".repeat(inner - visibleWidth(text)) + theme.fg("border", "│");
			};
			const status = current?.state === "idle" && current.assignment
				? `${id} · ${outcomeLabel(current.assignment)} · ${current.title}`
				: current ? snapshotLine(current, { activity: false }) : `${id} is no longer in the registry`;
			const activity = current?.activity ?? [];
			const output = current?.preview;
			const body = [
				...(activity.length ? ["Recent activity", ...activity] : ["No tool activity recorded in this Pi process."]),
				...(output ? ["", "Latest assistant output", output] : []),
			].flatMap((text) => clean(text).split("\n").flatMap((line) => wrapTextWithAnsi(line, inner)));
			const elapsed = current?.elapsedMs;
			const heading = ` Watch ${clean(status)}${elapsed === undefined ? "" : ` · ${formatDuration(elapsed)} elapsed`}`;
			const height = Math.floor(rows() * 0.75);
			if (height < 5) return [row(heading), row(" Esc close")];
			viewport = height - 4;
			maxScroll = Math.max(0, body.length - viewport);
			position = scroll === undefined ? maxScroll : Math.min(maxScroll, scroll);
			const shown = body.slice(position, position + viewport);
			return [
				theme.fg("border", `╭${"─".repeat(inner)}╮`),
				row(theme.fg("accent", heading)),
				...shown.concat(Array<string>(viewport - shown.length).fill("")).map(row),
				row(theme.fg("dim", ` Esc close · ↑↓ scroll · PgUp/PgDn · End follow${scroll === undefined ? " [live]" : ""}`)),
				theme.fg("border", `╰${"─".repeat(inner)}╯`),
			];
		},
		handleInput(data) {
			if (matchesKey(data, "escape") || cancel(data)) return close();
			if (matchesKey(data, "end")) scroll = undefined;
			else if (matchesKey(data, "home")) scroll = 0;
			else if (matchesKey(data, "up")) scroll = Math.max(0, position - 1);
			else if (matchesKey(data, "pageUp")) scroll = Math.max(0, position - viewport);
			else if (matchesKey(data, "down") || matchesKey(data, "pageDown")) {
				const next = position + (matchesKey(data, "down") ? 1 : viewport);
				scroll = next >= maxScroll ? undefined : next;
			} else return;
			redraw();
		},
		invalidate() {},
	};
}
