import assert from "node:assert";
import { Buffer } from "node:buffer";
import { describe, it } from "node:test";
import { FullscreenLayout, type FullscreenScrollbarPolicy } from "../src/components/fullscreen-layout.ts";
import { type Component, Container, TUI } from "../src/tui.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

class Lines implements Component {
	lines: string[];

	constructor(lines: string[]) {
		this.lines = lines;
	}

	render(): string[] {
		return this.lines;
	}

	invalidate(): void {}
}

class LoggingVirtualTerminal extends VirtualTerminal {
	readonly writes: string[] = [];

	override write(data: string): void {
		this.writes.push(data);
		super.write(data);
	}

	clearWrites(): void {
		this.writes.length = 0;
	}
}

class FailingStartupTerminal extends VirtualTerminal {
	stopCalls = 0;
	showCalls = 0;

	override hideCursor(): void {
		throw new Error("hide cursor failed");
	}

	override showCursor(): void {
		this.showCalls++;
		super.showCursor();
	}

	override stop(): void {
		this.stopCalls++;
		super.stop();
	}
}

function createLayout(scrollbar: FullscreenScrollbarPolicy = "never"): {
	layout: FullscreenLayout;
	transcript: Lines;
	editor: Lines;
} {
	const transcriptContainer = new Container();
	const transcript = new Lines(["t0", "t1", "t2", "t3", "t4", "t5"]);
	const editor = new Lines(["editor"]);
	transcriptContainer.addChild(transcript);
	return {
		transcript,
		editor,
		layout: new FullscreenLayout({
			transcript: transcriptContainer,
			dock: {
				aboveEditor: new Lines([]),
				editor,
				belowEditor: new Lines([]),
				footer: new Lines([]),
			},
			scrollbar,
		}),
	};
}

describe("TUI fullscreen rendering", () => {
	it("paints an exact-height frame without growing terminal scrollback", async () => {
		const terminal = new VirtualTerminal(12, 5);
		const { layout } = createLayout();
		const tui = new TUI(terminal, undefined, undefined, {
			screenMode: "fullscreen",
			layout,
			mouseTracking: false,
		});

		tui.start();
		await terminal.waitForRender();

		assert.deepEqual(terminal.getViewport(), ["t2", "t3", "t4", "t5", "editor"]);
		assert.equal(terminal.getScrollBuffer().length, 5);

		tui.requestRender();
		await terminal.waitForRender();
		assert.equal(terminal.getScrollBuffer().length, 5);

		tui.stop();
	});

	it("updates changed rows by absolute position and omits native exit newlines", async () => {
		const terminal = new LoggingVirtualTerminal(12, 5);
		const { layout, transcript } = createLayout();
		const tui = new TUI(terminal, undefined, undefined, {
			screenMode: "fullscreen",
			layout,
			mouseTracking: false,
		});
		tui.start();
		await terminal.waitForRender();
		terminal.clearWrites();

		transcript.lines[4] = "changed";
		tui.requestRender();
		await terminal.waitForRender();

		assert.deepEqual(terminal.getViewport(), ["t2", "t3", "changed", "t5", "editor"]);
		assert.match(terminal.writes.join(""), /\x1b\[3;1H\x1b\[2Kchanged/);
		assert.equal(terminal.writes.join("").includes("\r\n"), false);
		terminal.clearWrites();
		tui.stop();
		assert.equal(terminal.writes.join("").includes("\r\n"), false);
	});

	it("routes transcript wheel input without moving editor focus", async () => {
		const terminal = new VirtualTerminal(12, 5);
		const { layout } = createLayout();
		const tui = new TUI(terminal, undefined, undefined, {
			screenMode: "fullscreen",
			layout,
			mouseTracking: true,
		});
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<64;2;2M");
		await terminal.waitForRender();

		assert.deepEqual(terminal.getViewport(), ["t0", "t1", "t2", "  ↓ bottom", "editor"]);
		assert.deepEqual(layout.getViewportState(), { mode: "detached", offset: 0 });

		terminal.sendInput("\x1b[<0;1;4M");
		assert.deepEqual(layout.getViewportState(), { mode: "detached", offset: 0 });
		terminal.sendInput("\x1b[<0;6;4M");
		await terminal.waitForRender();
		assert.deepEqual(terminal.getViewport(), ["t2", "t3", "t4", "t5", "editor"]);
		assert.deepEqual(layout.getViewportState(), { mode: "follow-tail", offset: 2 });
		tui.stop();
	});

	it("jumps on scrollbar track clicks and drags the thumb", async () => {
		const terminal = new VirtualTerminal(12, 5);
		const { layout } = createLayout("auto");
		const tui = new TUI(terminal, undefined, undefined, {
			screenMode: "fullscreen",
			layout,
			mouseTracking: true,
		});
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;12;1M");
		await terminal.waitForRender();
		assert.deepEqual(layout.getViewportState(), { mode: "detached", offset: 0 });

		terminal.sendInput("\x1b[<0;12;1m");
		terminal.sendInput("\x1b[<0;12;1M");
		terminal.sendInput("\x1b[<32;10;3M");
		await terminal.waitForRender();
		assert.deepEqual(layout.getViewportState(), { mode: "follow-tail", offset: 2 });
		terminal.sendInput("\x1b[<0;10;3m");
		tui.stop();
	});

	it("keeps drag selection inside the fullscreen transcript viewport", async () => {
		const terminal = new LoggingVirtualTerminal(12, 5);
		const { layout } = createLayout("auto");
		const tui = new TUI(terminal, undefined, undefined, {
			screenMode: "fullscreen",
			layout,
			mouseTracking: true,
		});
		tui.start();
		await terminal.waitForRender();
		terminal.clearWrites();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;2;5M");
		await terminal.waitForRender();

		const dragWrites = terminal.writes.join("");
		assert.match(dragWrites, /\x1b\[7m/);
		assert.equal(dragWrites.includes("\x1b[5;1H"), false);

		terminal.sendInput("\x1b[<0;2;5m");
		await terminal.waitForRender();
		terminal.clearWrites();
		tui.requestRender(true);
		await terminal.waitForRender();
		assert.match(terminal.writes.join(""), /\x1b\[7m/);

		terminal.clearWrites();
		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<0;1;1m");
		await terminal.waitForRender();
		assert.equal(terminal.writes.join("").includes("\x1b[7m"), false);
		assert.equal(terminal.writes.join("").includes("\x1b]52;"), false);
		tui.stop();
	});

	it("clears a persisted selection when a growing dock reflows the viewport", async () => {
		const terminal = new LoggingVirtualTerminal(12, 5);
		const { layout, editor } = createLayout();
		const tui = new TUI(terminal, undefined, undefined, {
			screenMode: "fullscreen",
			layout,
			mouseTracking: true,
		});
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;2;4M");
		terminal.sendInput("\x1b[<0;2;4m");
		await terminal.waitForRender();
		editor.lines = ["editor-a", "editor-b", "editor-c"];
		terminal.clearWrites();
		tui.requestRender(true);
		await terminal.waitForRender();

		const resizedDockWrites = terminal.writes.join("");
		assert.equal(resizedDockWrites.includes("\x1b[7m"), false);
		tui.stop();
	});

	it("does not start selection on the detached jump-to-bottom row", async () => {
		const terminal = new LoggingVirtualTerminal(12, 5);
		const { layout } = createLayout();
		const tui = new TUI(terminal, undefined, undefined, {
			screenMode: "fullscreen",
			layout,
			mouseTracking: true,
		});
		tui.start();
		await terminal.waitForRender();
		layout.scroll({ type: "top" });
		tui.requestRender();
		await terminal.waitForRender();
		terminal.clearWrites();

		terminal.sendInput("\x1b[<0;1;4M");
		terminal.sendInput("\x1b[<32;2;4M");
		await terminal.waitForRender();

		assert.equal(terminal.writes.join("").includes("\x1b[7m"), false);
		tui.stop();
	});

	it("does not select the reserved auto-scrollbar lane when the bar is hidden", async () => {
		const terminal = new LoggingVirtualTerminal(12, 8);
		const { layout } = createLayout("auto");
		const tui = new TUI(terminal, undefined, undefined, {
			screenMode: "fullscreen",
			layout,
			mouseTracking: true,
		});
		tui.start();
		await terminal.waitForRender();
		assert.equal(layout.getScrollbarGeometry(), undefined);
		terminal.clearWrites();

		terminal.sendInput("\x1b[<0;12;1M");
		terminal.sendInput("\x1b[<32;12;2M");
		terminal.sendInput("\x1b[<0;12;2m");
		await terminal.waitForRender();

		const writes = terminal.writes.join("");
		assert.equal(writes.includes("\x1b[7m"), false);
		assert.equal(writes.includes("\x1b]52;"), false);
		tui.stop();
	});

	it("selects a whole wide grapheme when dragging from its second cell", async () => {
		const terminal = new LoggingVirtualTerminal(12, 2);
		const { layout, transcript } = createLayout();
		transcript.lines = ["中x"];
		const tui = new TUI(terminal, undefined, undefined, {
			screenMode: "fullscreen",
			layout,
			mouseTracking: true,
		});
		tui.start();
		await terminal.waitForRender();
		terminal.clearWrites();

		terminal.sendInput("\x1b[<0;2;1M");
		terminal.sendInput("\x1b[<32;3;1M");
		await terminal.waitForRender();

		assert.match(terminal.writes.join(""), /\x1b\[7m中x/);
		tui.stop();
	});

	it("copies selected transcript text through OSC 52 on release", async () => {
		const terminal = new LoggingVirtualTerminal(12, 3);
		const { layout, transcript } = createLayout("auto");
		transcript.lines = ["\x1b[31mα中x\x1b[0m", "second"];
		const tui = new TUI(terminal, undefined, undefined, {
			screenMode: "fullscreen",
			layout,
			mouseTracking: true,
		});
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;7;2M");
		await terminal.waitForRender();
		terminal.clearWrites();
		terminal.sendInput("\x1b[<0;7;2m");

		const match = terminal.writes.join("").match(/\x1b\]52;c;([A-Za-z0-9+/=]+)\x07/);
		assert.ok(match);
		assert.equal(Buffer.from(match[1], "base64").toString("utf8"), "α中x\nsecond");

		terminal.clearWrites();
		terminal.sendInput("\x1b[<0;7;2m");
		assert.equal(terminal.writes.join("").includes("\x1b]52;"), false);

		terminal.sendInput("\x1b[<0;7;2M");
		terminal.sendInput("\x1b[<32;1;1M");
		await terminal.waitForRender();
		terminal.clearWrites();
		terminal.sendInput("\x1b[<0;1;1m");
		const reverseMatch = terminal.writes.join("").match(/\x1b\]52;c;([A-Za-z0-9+/=]+)\x07/);
		assert.ok(reverseMatch);
		assert.equal(Buffer.from(reverseMatch[1], "base64").toString("utf8"), "α中x\nsecond");
		tui.stop();
	});

	it("enables fullscreen mouse selection and scrolling by default", async () => {
		const terminal = new LoggingVirtualTerminal(12, 5);
		const { layout } = createLayout();
		const tui = new TUI(terminal, undefined, undefined, {
			screenMode: "fullscreen",
			layout,
		});
		tui.start();
		await terminal.waitForRender();
		terminal.clearWrites();

		terminal.sendInput("\x1b[<0;1;1M");
		terminal.sendInput("\x1b[<32;2;2M");
		await terminal.waitForRender();
		assert.match(terminal.writes.join(""), /\x1b\[7m/);

		terminal.sendInput("\x1b[<0;2;2m");
		assert.equal(terminal.writes.join("").includes("\x1b]52;"), true);
		terminal.sendInput("\x1b[<64;2;2M");
		assert.deepEqual(layout.getViewportState(), { mode: "detached", offset: 0 });
		tui.stop();
	});

	it("restores the terminal when initialization fails after terminal startup", () => {
		const terminal = new FailingStartupTerminal(12, 5);
		const { layout } = createLayout();
		const tui = new TUI(terminal, undefined, undefined, { screenMode: "fullscreen", layout });

		assert.throws(() => tui.start(), /hide cursor failed/);
		assert.equal(terminal.stopCalls, 1);
		assert.equal(terminal.showCalls, 1);
	});

	it("fully repaints after restarting a fullscreen session", async () => {
		const terminal = new LoggingVirtualTerminal(12, 5);
		const { layout } = createLayout();
		const tui = new TUI(terminal, undefined, undefined, { screenMode: "fullscreen", layout });
		tui.start();
		await terminal.waitForRender();
		tui.stop();
		terminal.clearWrites();

		tui.start();
		await terminal.waitForRender();

		assert.match(terminal.writes.join(""), /\x1b\[H\x1b\[2Kt2/);
		tui.stop();
	});
});
