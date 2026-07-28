import assert from "node:assert";
import { afterEach, describe, it } from "node:test";
import type { TerminalSessionOptions } from "../src/screen-mode.ts";
import { createOsc52ClipboardSequence, ProcessTerminal } from "../src/terminal.ts";

type ProcessHarness = {
	terminal: ProcessTerminal;
	events: string[];
	writes: string[];
	cleanup(): void;
};

const activeHarnesses = new Set<ProcessHarness>();

afterEach(() => {
	for (const harness of activeHarnesses) harness.cleanup();
});

function createProcessHarness(failWrite?: string): ProcessHarness {
	const terminal = new ProcessTerminal();
	const events: string[] = [];
	const writes: string[] = [];
	const previousWrite = process.stdout.write;
	const previousStdoutOn = process.stdout.on;
	const previousStdoutRemoveListener = process.stdout.removeListener;
	const previousStdinOn = process.stdin.on;
	const previousStdinRemoveListener = process.stdin.removeListener;
	const previousSetEncoding = process.stdin.setEncoding;
	const previousResume = process.stdin.resume;
	const previousPause = process.stdin.pause;
	const previousSetRawModeDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "setRawMode");
	const previousKill = process.kill;
	let cleaned = false;

	process.stdout.write = ((chunk: string | Uint8Array) => {
		const data = String(chunk);
		writes.push(data);
		events.push(data);
		if (data === failWrite) throw new Error(`write failed: ${JSON.stringify(data)}`);
		return true;
	}) as typeof process.stdout.write;
	process.stdout.on = (() => process.stdout) as typeof process.stdout.on;
	process.stdout.removeListener = (() => process.stdout) as typeof process.stdout.removeListener;
	process.stdin.on = (() => process.stdin) as typeof process.stdin.on;
	process.stdin.removeListener = (() => process.stdin) as typeof process.stdin.removeListener;
	process.stdin.setEncoding = (() => process.stdin) as typeof process.stdin.setEncoding;
	process.stdin.resume = (() => {
		events.push("resume");
		return process.stdin;
	}) as typeof process.stdin.resume;
	process.stdin.pause = (() => {
		events.push("pause");
		return process.stdin;
	}) as typeof process.stdin.pause;
	Object.defineProperty(process.stdin, "setRawMode", {
		configurable: true,
		value: (enabled: boolean) => {
			events.push(`raw:${enabled}`);
			return process.stdin;
		},
	});
	process.kill = (() => true) as typeof process.kill;

	const harness: ProcessHarness = {
		terminal,
		events,
		writes,
		cleanup(): void {
			if (cleaned) return;
			cleaned = true;
			try {
				terminal.stop();
			} finally {
				process.stdout.write = previousWrite;
				process.stdout.on = previousStdoutOn;
				process.stdout.removeListener = previousStdoutRemoveListener;
				process.stdin.on = previousStdinOn;
				process.stdin.removeListener = previousStdinRemoveListener;
				process.stdin.setEncoding = previousSetEncoding;
				process.stdin.resume = previousResume;
				process.stdin.pause = previousPause;
				if (previousSetRawModeDescriptor) {
					Object.defineProperty(process.stdin, "setRawMode", previousSetRawModeDescriptor);
				} else {
					Reflect.deleteProperty(process.stdin, "setRawMode");
				}
				process.kill = previousKill;
				activeHarnesses.delete(harness);
			}
		},
	};
	activeHarnesses.add(harness);
	return harness;
}

describe("ProcessTerminal session lifecycle", () => {
	it("keeps native startup and cleanup idempotent", () => {
		const harness = createProcessHarness();

		harness.terminal.start(
			() => {},
			() => {},
		);
		harness.terminal.start(
			() => {},
			() => {},
			{ screenMode: "fullscreen", mouseTracking: true },
		);
		harness.terminal.stop();
		harness.terminal.stop();

		assert.deepEqual(harness.writes, ["\x1b[?2004h", "\x1b[>7u\x1b[?u\x1b[c", "\x1b[?2004l", "\x1b[<u"]);
		assert.deepEqual(
			harness.events.filter((event) => event.startsWith("raw:") || event === "resume" || event === "pause"),
			["raw:true", "resume", "pause", "raw:false"],
		);
	});

	it("orders fullscreen startup and reverse-order cleanup", () => {
		const harness = createProcessHarness();
		const options: TerminalSessionOptions = { screenMode: "fullscreen", mouseTracking: true };

		harness.terminal.start(
			() => {},
			() => {},
			options,
		);
		harness.terminal.stop();

		assert.deepEqual(harness.writes, [
			"\x1b[?2004h",
			"\x1b[?1049h",
			"\x1b[>7u\x1b[?u\x1b[c",
			"\x1b[?1002h\x1b[?1006h",
			"\x1b[?1006l\x1b[?1002l",
			"\x1b[?1049l",
			"\x1b[?2004l",
			"\x1b[<u",
		]);
		assert.ok(harness.events.indexOf("raw:true") < harness.events.indexOf("\x1b[?2004h"));
	});

	it("rolls back startup without leaving an alternate screen that failed to enter", () => {
		const harness = createProcessHarness("\x1b[?1049h");

		assert.throws(
			() =>
				harness.terminal.start(
					() => {},
					() => {},
					{ screenMode: "fullscreen", mouseTracking: true },
				),
			/write failed/,
		);
		harness.terminal.stop();

		assert.deepEqual(harness.writes, ["\x1b[?2004h", "\x1b[?1049h", "\x1b[?2004l"]);
		assert.equal(harness.writes.includes("\x1b[?1049l"), false);
		assert.deepEqual(
			harness.events.filter((event) => event.startsWith("raw:") || event === "resume" || event === "pause"),
			["raw:true", "resume", "pause", "raw:false"],
		);
	});

	it("only rolls back terminal modes that started successfully", () => {
		const harness = createProcessHarness("\x1b[?2004h");

		assert.throws(
			() =>
				harness.terminal.start(
					() => {},
					() => {},
					{ screenMode: "fullscreen", mouseTracking: true },
				),
			/write failed/,
		);
		harness.terminal.stop();

		assert.deepEqual(harness.writes, ["\x1b[?2004h"]);
		assert.deepEqual(
			harness.events.filter((event) => event.startsWith("raw:") || event === "resume" || event === "pause"),
			["raw:true", "resume", "pause", "raw:false"],
		);
	});

	it("leaves a successfully entered alternate screen when later startup fails", () => {
		const harness = createProcessHarness("\x1b[>7u\x1b[?u\x1b[c");

		assert.throws(
			() =>
				harness.terminal.start(
					() => {},
					() => {},
					{ screenMode: "fullscreen", mouseTracking: true },
				),
			/write failed/,
		);

		assert.equal(harness.writes.includes("\x1b[?1002h\x1b[?1006h"), false);
		assert.equal(harness.writes.filter((write) => write === "\x1b[?1049l").length, 1);
		assert.ok(harness.writes.indexOf("\x1b[?1049h") < harness.writes.indexOf("\x1b[?1049l"));
	});
	it("does not enable mouse tracking unless requested", () => {
		const harness = createProcessHarness();

		harness.terminal.start(
			() => {},
			() => {},
			{ screenMode: "fullscreen" },
		);
		harness.terminal.stop();

		assert.equal(
			harness.writes.some((write) => write.includes("?1002") || write.includes("?1006")),
			false,
		);
		assert.ok(harness.writes.indexOf("\x1b[?1049h") < harness.writes.indexOf("\x1b[>7u\x1b[?u\x1b[c"));
	});

	it("toggles fullscreen mouse tracking live and idempotently", () => {
		const harness = createProcessHarness();
		harness.terminal.start(
			() => {},
			() => {},
			{ screenMode: "fullscreen", mouseTracking: true },
		);

		harness.terminal.setMouseTracking(false);
		harness.terminal.setMouseTracking(false);
		harness.terminal.setMouseTracking(true);
		harness.terminal.setMouseTracking(true);
		harness.terminal.stop();

		assert.equal(harness.writes.filter((write) => write === "\x1b[?1002h\x1b[?1006h").length, 2);
		assert.equal(harness.writes.filter((write) => write === "\x1b[?1006l\x1b[?1002l").length, 2);
	});

	it("leaves keyboard draining to drainInput and cleans up fullscreen modes once", async () => {
		const harness = createProcessHarness();
		harness.terminal.start(
			() => {},
			() => {},
			{ screenMode: "fullscreen", mouseTracking: true },
		);

		await harness.terminal.drainInput(0);
		harness.terminal.stop();
		harness.terminal.stop();

		assert.equal(harness.writes.filter((write) => write === "\x1b[<u").length, 1);
		assert.equal(harness.writes.filter((write) => write === "\x1b[?1006l\x1b[?1002l").length, 1);
		assert.equal(harness.writes.filter((write) => write === "\x1b[?1049l").length, 1);
		assert.ok(harness.writes.indexOf("\x1b[?1006l\x1b[?1002l") < harness.writes.indexOf("\x1b[?1049l"));
	});

	it("creates bounded BEL-terminated OSC 52 clipboard writes", () => {
		assert.equal(createOsc52ClipboardSequence("中"), "\x1b]52;c;5Lit\x07");
		assert.ok(createOsc52ClipboardSequence("x".repeat(75_000)));
		assert.equal(createOsc52ClipboardSequence("x".repeat(75_001)), undefined);
	});
});
