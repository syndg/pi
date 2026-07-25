import assert from "node:assert";
import { describe, it } from "node:test";
import { FullscreenLayout } from "../src/components/fullscreen-layout.ts";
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

function createLayout(): FullscreenLayout {
	const transcript = new Container();
	transcript.addChild(new Lines(Array.from({ length: 10 }, (_, index) => `t${index}`)));
	return new FullscreenLayout({
		transcript,
		dock: {
			aboveEditor: new Lines([]),
			editor: new Lines(["editor"]),
			belowEditor: new Lines([]),
			footer: new Lines([]),
		},
		scrollbar: "never",
	});
}

describe("TUI fullscreen resize", () => {
	it("keeps the dock pinned and preserves detached or follow-tail state", async () => {
		const terminal = new VirtualTerminal(10, 5);
		const layout = createLayout();
		const tui = new TUI(terminal, undefined, undefined, {
			screenMode: "fullscreen",
			layout,
			mouseTracking: false,
		});
		tui.start();
		await terminal.waitForRender();

		layout.scroll({ type: "top" });
		tui.requestRender();
		await terminal.waitForRender();
		terminal.resize(8, 3);
		await terminal.waitForRender();
		assert.deepEqual(terminal.getViewport(), ["t0", "↓ bottom", "editor"]);
		assert.deepEqual(layout.getViewportState(), { mode: "detached", offset: 0 });

		terminal.resize(8, 6);
		await terminal.waitForRender();
		assert.deepEqual(terminal.getViewport(), ["t0", "t1", "t2", "t3", "↓ bottom", "editor"]);
		assert.deepEqual(layout.getViewportState(), { mode: "detached", offset: 0 });

		layout.scroll({ type: "bottom" });
		terminal.resize(8, 4);
		await terminal.waitForRender();
		assert.deepEqual(terminal.getViewport(), ["t7", "t8", "t9", "editor"]);
		assert.deepEqual(layout.getViewportState(), { mode: "follow-tail", offset: 7 });
		tui.stop();
	});
});
