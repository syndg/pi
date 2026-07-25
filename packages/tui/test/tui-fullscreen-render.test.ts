import assert from "node:assert";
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
} {
	const transcriptContainer = new Container();
	const transcript = new Lines(["t0", "t1", "t2", "t3", "t4", "t5"]);
	transcriptContainer.addChild(transcript);
	return {
		transcript,
		layout: new FullscreenLayout({
			transcript: transcriptContainer,
			dock: {
				aboveEditor: new Lines([]),
				editor: new Lines(["editor"]),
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

	it("ignores SGR mouse input when fullscreen mouse tracking is disabled", async () => {
		const terminal = new VirtualTerminal(12, 5);
		const { layout } = createLayout();
		const tui = new TUI(terminal, undefined, undefined, {
			screenMode: "fullscreen",
			layout,
			mouseTracking: false,
		});
		tui.start();
		await terminal.waitForRender();

		terminal.sendInput("\x1b[<64;2;2M");
		assert.deepEqual(layout.getViewportState(), { mode: "follow-tail", offset: 2 });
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
