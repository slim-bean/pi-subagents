import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";

// Exercise the development host's actual minimatch callsite without loading any
// extension, user settings, auth, or provider. A glob override must not broaden
// package resource filters or drop literal bracket/Unicode filenames.
test("host package resource filters retain selected extensions only", async () => {
	const root = mkdtempSync(join(tmpdir(), "pi-host-resources-"));
	try {
		const pkg = join(root, "fixture");
		const agentDir = join(root, "agent");
		mkdirSync(join(pkg, "extensions"), { recursive: true });
		mkdirSync(agentDir);
		writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "fixture", pi: { extensions: ["extensions"] } }));
		for (const name of ["selected.ts", "[draft].ts", "résumé.ts", "private-secret.ts"]) {
			writeFileSync(join(pkg, "extensions", name), "throw new Error('resource discovery must not execute files');\n");
		}
		const settingsManager = SettingsManager.inMemory({ packages: [{ source: pkg, extensions: ["extensions/*.ts", "!**/private-*.ts"] }] });
		const manager = new DefaultPackageManager({ cwd: root, agentDir, settingsManager });
		const resources = await manager.resolve(() => { throw new Error("No package installation allowed"); });
		assert.deepEqual(resources.installFailures ?? [], []);
		assert.deepEqual(resources.extensions.filter((entry) => entry.enabled).map((entry) => basename(entry.path)).sort(), ["[draft].ts", "résumé.ts", "selected.ts"].sort());
		assert.ok(resources.extensions.some((entry) => basename(entry.path) === "private-secret.ts" && !entry.enabled));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
