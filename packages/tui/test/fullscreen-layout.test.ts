import assert from "node:assert";
import { describe, it } from "node:test";
import { FullscreenLayout, type FullscreenScrollbarPolicy } from "../src/components/fullscreen-layout.ts";
import { type Component, Container, CURSOR_MARKER } from "../src/tui.ts";
import { visibleWidth } from "../src/utils.ts";

class Lines implements Component {
	lines: string[];
	renderWidths: number[] = [];
	invalidations = 0;

	constructor(lines: string[]) {
		this.lines = lines;
	}

	render(width: number): string[] {
		this.renderWidths.push(width);
		return this.lines;
	}

	invalidate(): void {
		this.invalidations++;
	}
}

function scrollbarGlyph(line: string): string | undefined {
	return line.includes("\x1b[1m┃") ? "┃" : line.at(-1);
}

function createLayout({
	transcriptChildren,
	above = [],
	editor = ["editor"],
	below = [],
	footer = [],
	scrollbar = "never",
	styleJumpToBottom,
}: {
	transcriptChildren: Lines[];
	above?: string[];
	editor?: string[];
	below?: string[];
	footer?: string[];
	scrollbar?: FullscreenScrollbarPolicy;
	styleJumpToBottom?: (text: string) => string;
}): FullscreenLayout {
	const transcript = new Container();
	for (const child of transcriptChildren) transcript.addChild(child);
	return new FullscreenLayout({
		transcript,
		dock: {
			aboveEditor: new Lines(above),
			editor: new Lines(editor),
			belowEditor: new Lines(below),
			footer: new Lines(footer),
		},
		scrollbar,
		styleJumpToBottom,
	});
}

describe("FullscreenLayout", () => {
	it("renders an exact-height frame with a bottom dock and follows the transcript tail", () => {
		const layout = createLayout({
			transcriptChildren: [new Lines(["t0", "t1", "t2", "t3", "t4"])],
			above: ["above"],
			below: ["below"],
			footer: ["footer"],
		});

		assert.deepStrictEqual(layout.renderFrame(12, 7), ["t2", "t3", "t4", "above", "editor", "below", "footer"]);
	});

	it("normalizes terminal dimensions and clips every rendered line to the frame width", () => {
		const layout = createLayout({
			transcriptChildren: [new Lines(["abcdef"])],
			editor: ["editor-long"],
		});

		const frame = layout.renderFrame(4, 3);
		assert.deepStrictEqual(frame, ["", "abcd", "edit"]);
		assert.ok(frame.every((line) => visibleWidth(line) <= 4));
		assert.deepStrictEqual(layout.renderFrame(4, -2), []);
	});

	it("reserves a stable transcript column for auto scrollbars and exposes defensive state snapshots", () => {
		const child = new Lines(["1234567"]);
		const layout = createLayout({ transcriptChildren: [child], scrollbar: "auto" });

		assert.deepStrictEqual(layout.renderFrame(8, 3), ["        ", "1234567 ", "editor"]);
		assert.deepStrictEqual(child.renderWidths, [7]);
		assert.deepStrictEqual(layout.getViewportState(), { mode: "follow-tail", offset: 0 });
		assert.deepStrictEqual(layout.getGeometry(), {
			width: 8,
			height: 3,
			dockHeight: 1,
			viewportHeight: 2,
			contentRows: 1,
			maxOffset: 0,
		});

		const state = layout.getViewportState();
		(state as { offset: number }).offset = 99;
		assert.strictEqual(layout.getViewportState().offset, 0);
	});

	it("supports line, page, top, and bottom commands with clamped detached state", () => {
		const layout = createLayout({
			transcriptChildren: [new Lines(Array.from({ length: 10 }, (_, index) => `t${index}`))],
		});
		assert.deepStrictEqual(layout.renderFrame(10, 5).slice(0, 4), ["t6", "t7", "t8", "t9"]);

		layout.scroll({ type: "line", direction: "up" });
		assert.deepStrictEqual(layout.renderFrame(10, 5).slice(0, 4), ["t5", "t6", "t7", " ↓ bottom"]);
		assert.deepStrictEqual(layout.getViewportState(), { mode: "detached", offset: 5 });

		layout.scroll({ type: "page", direction: "up" });
		assert.deepStrictEqual(layout.renderFrame(10, 5).slice(0, 4), ["t2", "t3", "t4", " ↓ bottom"]);

		layout.scroll({ type: "top" });
		assert.deepStrictEqual(layout.renderFrame(10, 5).slice(0, 4), ["t0", "t1", "t2", " ↓ bottom"]);

		layout.scroll({ type: "page", direction: "down" });
		assert.strictEqual(layout.getViewportState().offset, 3);
		layout.scroll({ type: "line", direction: "down" });
		assert.strictEqual(layout.getViewportState().offset, 4);

		layout.scroll({ type: "bottom" });
		assert.deepStrictEqual(layout.renderFrame(10, 5).slice(0, 4), ["t6", "t7", "t8", "t9"]);
		assert.deepStrictEqual(layout.getViewportState(), { mode: "follow-tail", offset: 6 });
	});

	it("follows appended content at the tail and preserves a detached child anchor when earlier content grows", () => {
		const first = new Lines(["a0", "a1"]);
		const anchored = new Lines(["b0", "b1", "b2", "b3"]);
		const tail = new Lines(["c0", "c1", "c2", "c3"]);
		const transcript = new Container();
		transcript.addChild(first);
		transcript.addChild(anchored);
		transcript.addChild(tail);
		const layout = new FullscreenLayout({
			transcript,
			dock: {
				aboveEditor: new Lines([]),
				editor: new Lines(["editor"]),
				belowEditor: new Lines([]),
				footer: new Lines([]),
			},
			scrollbar: "never",
		});

		assert.deepStrictEqual(layout.renderFrame(10, 5).slice(0, 4), ["c0", "c1", "c2", "c3"]);
		tail.lines.push("c4");
		assert.deepStrictEqual(layout.renderFrame(10, 5).slice(0, 4), ["c1", "c2", "c3", "c4"]);

		layout.scroll({ type: "page", direction: "up" });
		assert.deepStrictEqual(layout.renderFrame(10, 5).slice(0, 4), ["b2", "b3", "c0", " ↓ bottom"]);
		first.lines.push("a2", "a3");
		assert.deepStrictEqual(layout.renderFrame(10, 5).slice(0, 4), ["b2", "b3", "c0", " ↓ bottom"]);
		assert.deepStrictEqual(layout.getViewportState(), { mode: "detached", offset: 6 });
	});

	it("drops footer, below-editor, then above-editor before capping the editor in tiny frames", () => {
		const layout = createLayout({
			transcriptChildren: [new Lines(Array.from({ length: 10 }, (_, index) => `t${index}`))],
			above: ["above"],
			editor: ["e0", "e1"],
			below: ["below"],
			footer: ["footer"],
		});

		assert.deepStrictEqual(layout.renderFrame(10, 5), ["t9", "above", "e0", "e1", "below"]);
		assert.deepStrictEqual(layout.renderFrame(10, 4), ["t9", "above", "e0", "e1"]);
		assert.deepStrictEqual(layout.renderFrame(10, 3), ["t9", "e0", "e1"]);
		assert.deepStrictEqual(layout.renderFrame(10, 2), ["t9", "e0"]);
		assert.deepStrictEqual(layout.renderFrame(10, 1), ["e0"]);
	});

	it("keeps a dock cursor marker only when its row survives layout", () => {
		const layout = createLayout({
			transcriptChildren: [new Lines([`transcript${CURSOR_MARKER}`])],
			editor: ["editor-top", `editor-${CURSOR_MARKER}cursor`, "editor-bottom"],
			footer: [`footer${CURSOR_MARKER}`],
		});

		const frame = layout.renderFrame(20, 2);
		assert.strictEqual(frame[0], "transcript");
		assert.strictEqual(frame[1], `editor-${CURSOR_MARKER}cursor`);
		assert.strictEqual(frame.join("").split(CURSOR_MARKER).length - 1, 1);
	});

	it("draws proportional auto and always scrollbars in the reserved right column", () => {
		const overflow = createLayout({
			transcriptChildren: [new Lines(Array.from({ length: 10 }, (_, index) => `t${index}`))],
			scrollbar: "auto",
		});
		assert.deepStrictEqual(overflow.renderFrame(6, 6).slice(0, 5).map(scrollbarGlyph), ["│", "│", "│", "┃", "┃"]);

		overflow.scroll({ type: "top" });
		assert.deepStrictEqual(overflow.renderFrame(6, 6).slice(0, 5).map(scrollbarGlyph), ["┃", "┃", "│", "│", "│"]);

		const always = createLayout({ transcriptChildren: [new Lines(["short"])], scrollbar: "always" });
		assert.deepStrictEqual(always.renderFrame(6, 4).slice(0, 3).map(scrollbarGlyph), ["┃", "┃", "┃"]);
	});

	it("isolates scrollbar glyphs from transcript styles and maps track positions to offsets", () => {
		const layout = createLayout({
			transcriptChildren: [new Lines(Array.from({ length: 10 }, (_, index) => `\x1b[47mstyled-${index}`))],
			scrollbar: "auto",
		});

		const frame = layout.renderFrame(12, 6);
		assert.match(frame[3]!, /\x1b\[0m\x1b\[1m┃$/);
		assert.deepStrictEqual(layout.getScrollbarGeometry(), {
			column: 11,
			trackHeight: 5,
			thumbStart: 3,
			thumbHeight: 2,
		});

		assert.equal(layout.scrollToScrollbar(0, 0), true);
		assert.deepStrictEqual(layout.getViewportState(), { mode: "detached", offset: 0 });
		assert.equal(layout.scrollToScrollbar(4, 1), true);
		assert.deepStrictEqual(layout.getViewportState(), { mode: "follow-tail", offset: 5 });
	});

	it("keeps a detached anchor across a zero-height resize", () => {
		const layout = createLayout({
			transcriptChildren: [new Lines(Array.from({ length: 10 }, (_, index) => `t${index}`))],
		});
		layout.renderFrame(10, 5);
		layout.scroll({ type: "top" });

		assert.deepStrictEqual(layout.renderFrame(10, 0), []);
		assert.deepStrictEqual(layout.getViewportState(), { mode: "detached", offset: 0 });
		assert.deepStrictEqual(layout.getGeometry(), {
			width: 10,
			height: 0,
			dockHeight: 0,
			viewportHeight: 0,
			contentRows: 10,
			maxOffset: 10,
		});
		assert.deepStrictEqual(layout.renderFrame(10, 5).slice(0, 4), ["t0", "t1", "t2", " ↓ bottom"]);
	});

	it("invalidates transcript and dock render caches through the root layout", () => {
		const transcriptChild = new Lines(["transcript"]);
		const dockSlots = [
			new Lines(["above"]),
			new Lines(["editor"]),
			new Lines(["below"]),
			new Lines(["footer"]),
		] as const;
		const transcript = new Container();
		transcript.addChild(transcriptChild);
		const layout = new FullscreenLayout({
			transcript,
			dock: {
				aboveEditor: dockSlots[0],
				editor: dockSlots[1],
				belowEditor: dockSlots[2],
				footer: dockSlots[3],
			},
			scrollbar: "never",
		});

		layout.invalidate();

		assert.equal(transcriptChild.invalidations, 1);
		assert.deepEqual(
			dockSlots.map((slot) => slot.invalidations),
			[1, 1, 1, 1],
		);
	});

	it("styles a compact clickable jump-to-bottom button on the last detached viewport row", () => {
		const layout = createLayout({
			transcriptChildren: [new Lines(Array.from({ length: 10 }, (_, index) => `t${index}`))],
			styleJumpToBottom: (text) => `\x1b[7m${text}\x1b[27m`,
		});
		layout.renderFrame(40, 5);
		layout.scroll({ type: "top" });

		const frame = layout.renderFrame(40, 5);
		assert.match(frame[3]!, /^ {7}\x1b\[7m Jump to bottom \(click\) ↓ \x1b\[27m/);
		assert.equal(layout.isJumpToBottomHit(3, 6), false);
		assert.equal(layout.isJumpToBottomHit(3, 7), true);
		assert.equal(frame[4], "editor");
	});

	it("anchors to nested transcript children instead of a whole section container", () => {
		const earlier = new Lines(["a0", "a1"]);
		const anchored = new Lines(["b0", "b1", "b2", "b3"]);
		const tail = new Lines(["c0", "c1", "c2", "c3"]);
		const chat = new Container();
		chat.addChild(earlier);
		chat.addChild(anchored);
		chat.addChild(tail);
		const transcript = new Container();
		transcript.addChild(chat);
		const empty = () => new Lines([]);
		const layout = new FullscreenLayout({
			transcript,
			dock: { aboveEditor: empty(), editor: new Lines(["editor"]), belowEditor: empty(), footer: empty() },
			scrollbar: "never",
		});
		layout.renderFrame(20, 5);
		layout.scroll({ type: "page", direction: "up" });
		assert.equal(layout.renderFrame(20, 5)[0], "b1");

		earlier.lines.push("a2", "a3");
		assert.equal(layout.renderFrame(20, 5)[0], "b1");

		chat.clear();
		chat.addChild(new Lines(["a0", "a1", "a2", "a3", "a4", "a5"]));
		chat.addChild(new Lines(["b0", "b1", "b2", "b3"]));
		chat.addChild(new Lines(["c0", "c1", "c2", "c3"]));
		assert.equal(layout.renderFrame(20, 5)[0], "b1");
	});

	it("replaces terminal image protocol lines in transcript and dock with safe placeholders", () => {
		const layout = createLayout({
			transcriptChildren: [new Lines(["\x1b_Gi=1,r=2;AAAA\x1b\\", ""])],
			editor: ["\x1b_Gi=2,r=1;BBBB\x1b\\"],
		});

		const frame = layout.renderFrame(40, 3);
		assert.equal(
			frame.some((line) => line.includes("\x1b_G")),
			false,
		);
		assert.equal(frame.filter((line) => line.includes("Image hidden in fullscreen")).length, 2);
	});
});
