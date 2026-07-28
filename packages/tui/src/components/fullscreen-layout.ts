import { isImageLine } from "../terminal-image.ts";
import { type Component, Container, CURSOR_MARKER } from "../tui.ts";
import { sliceByColumn, visibleWidth } from "../utils.ts";

export type FullscreenScrollbarPolicy = "auto" | "always" | "never";
export type FullscreenScrollCommand =
	| { readonly type: "line"; readonly direction: "up" | "down" }
	| { readonly type: "page"; readonly direction: "up" | "down" }
	| { readonly type: "top" }
	| { readonly type: "bottom" };

export type FullscreenViewportState =
	| { readonly mode: "follow-tail"; readonly offset: number }
	| { readonly mode: "detached"; readonly offset: number };

export interface FullscreenGeometry {
	readonly width: number;
	readonly height: number;
	readonly dockHeight: number;
	readonly viewportHeight: number;
	readonly contentRows: number;
	readonly maxOffset: number;
}

export interface FullscreenScrollbarGeometry {
	readonly column: number;
	readonly trackHeight: number;
	readonly thumbStart: number;
	readonly thumbHeight: number;
}

export interface FullscreenDock {
	readonly aboveEditor: Component;
	readonly editor: Component;
	readonly belowEditor: Component;
	readonly footer: Component;
}

export interface FullscreenLayoutOptions {
	readonly transcript: Container;
	readonly dock: FullscreenDock;
	readonly scrollbar: FullscreenScrollbarPolicy;
	readonly styleJumpToBottom?: (text: string) => string;
}

interface TranscriptChildRange {
	readonly section: Component;
	readonly child: Component;
	readonly childIndex: number;
	readonly startRow: number;
	readonly endRow: number;
}

interface TranscriptAnchor {
	readonly section: Component;
	readonly child: Component;
	readonly childIndex: number;
	readonly intraRow: number;
}

export class FullscreenLayout {
	private readonly transcript: Container;
	private readonly dock: FullscreenDock;
	private readonly styleJumpToBottom: (text: string) => string;
	private scrollbar: FullscreenScrollbarPolicy;
	private viewportState: FullscreenViewportState = { mode: "follow-tail", offset: 0 };
	private childRanges: TranscriptChildRange[] = [];
	private anchor: TranscriptAnchor | undefined;
	private scrollbarGeometry: FullscreenScrollbarGeometry | undefined;
	private geometry: FullscreenGeometry = {
		width: 0,
		height: 0,
		dockHeight: 0,
		viewportHeight: 0,
		contentRows: 0,
		maxOffset: 0,
	};

	constructor(options: FullscreenLayoutOptions) {
		this.transcript = options.transcript;
		this.dock = options.dock;
		this.scrollbar = options.scrollbar;
		this.styleJumpToBottom = options.styleJumpToBottom ?? ((text) => text);
	}

	setScrollbar(policy: FullscreenScrollbarPolicy): void {
		this.scrollbar = policy;
		this.scrollbarGeometry = undefined;
	}

	invalidate(): void {
		this.transcript.invalidate();
		this.dock.aboveEditor.invalidate();
		this.dock.editor.invalidate();
		this.dock.belowEditor.invalidate();
		this.dock.footer.invalidate();
	}

	getViewportState(): FullscreenViewportState {
		return { ...this.viewportState };
	}

	getGeometry(): FullscreenGeometry {
		return { ...this.geometry };
	}

	getScrollbarGeometry(): FullscreenScrollbarGeometry | undefined {
		return this.scrollbarGeometry ? { ...this.scrollbarGeometry } : undefined;
	}

	getScrollbarReservedColumn(): number | undefined {
		return this.scrollbar !== "never" && this.geometry.width > 0 ? this.geometry.width - 1 : undefined;
	}

	scrollToScrollbar(row: number, thumbOffset: number): boolean {
		const scrollbar = this.scrollbarGeometry;
		if (!scrollbar) return false;
		const travel = scrollbar.trackHeight - scrollbar.thumbHeight;
		const thumbStart = Math.max(0, Math.min(row - thumbOffset, travel));
		const offset =
			travel === 0 ? this.geometry.maxOffset : Math.round((thumbStart / travel) * this.geometry.maxOffset);
		this.viewportState =
			offset === this.geometry.maxOffset ? { mode: "follow-tail", offset } : { mode: "detached", offset };
		if (this.viewportState.mode === "detached") this.captureAnchor(offset);
		else this.anchor = undefined;
		return true;
	}

	private getJumpToBottomButton(contentWidth: number): { text: string; width: number; start: number } {
		const full = " Jump to bottom (click) ↓ ";
		const medium = " Jump to bottom ↓ ";
		const compact = "↓ bottom";
		const text =
			contentWidth >= visibleWidth(full)
				? full
				: contentWidth >= visibleWidth(medium)
					? medium
					: contentWidth >= visibleWidth(compact)
						? compact
						: "↓";
		const width = visibleWidth(text);
		return { text, width, start: Math.max(0, Math.floor((contentWidth - width) / 2)) };
	}

	isJumpToBottomHit(row: number, column: number): boolean {
		if (this.viewportState.mode !== "detached" || row !== this.geometry.viewportHeight - 1) return false;
		const contentWidth = Math.max(
			0,
			this.geometry.width - (this.scrollbar !== "never" && this.geometry.width > 0 ? 1 : 0),
		);
		const button = this.getJumpToBottomButton(contentWidth);
		return column >= button.start && column < button.start + button.width;
	}

	private captureAnchor(offset: number): void {
		const range = this.childRanges.find(({ startRow, endRow }) => offset >= startRow && offset < endRow);
		this.anchor = range
			? {
					section: range.section,
					child: range.child,
					childIndex: range.childIndex,
					intraRow: offset - range.startRow,
				}
			: undefined;
	}

	scroll(command: FullscreenScrollCommand): void {
		const { maxOffset, viewportHeight } = this.geometry;
		if (command.type === "bottom") {
			this.viewportState = { mode: "follow-tail", offset: maxOffset };
			this.anchor = undefined;
			return;
		}

		let offset: number;
		if (command.type === "top") {
			offset = 0;
		} else {
			const distance = command.type === "line" ? 1 : Math.max(1, viewportHeight - 1);
			offset = this.viewportState.offset + (command.direction === "up" ? -distance : distance);
		}
		offset = Math.max(0, Math.min(offset, maxOffset));
		this.viewportState = offset === maxOffset ? { mode: "follow-tail", offset } : { mode: "detached", offset };
		if (this.viewportState.mode === "detached") this.captureAnchor(offset);
		else this.anchor = undefined;
	}

	private renderDock(width: number, height: number): string[] {
		const renderSlot = (component: Component): string[] =>
			component.render(width).map((line) => (isImageLine(line) ? "[Image hidden in fullscreen]" : line));
		let aboveEditor = renderSlot(this.dock.aboveEditor);
		let editor = renderSlot(this.dock.editor);
		let belowEditor = renderSlot(this.dock.belowEditor);
		let footer = renderSlot(this.dock.footer);
		const maxDockHeight = height === 1 && editor.length > 0 ? 1 : Math.max(0, height - 1);
		let dockHeight = aboveEditor.length + editor.length + belowEditor.length + footer.length;

		if (dockHeight > maxDockHeight) {
			dockHeight -= footer.length;
			footer = [];
		}
		if (dockHeight > maxDockHeight) {
			dockHeight -= belowEditor.length;
			belowEditor = [];
		}
		if (dockHeight > maxDockHeight) {
			dockHeight -= aboveEditor.length;
			aboveEditor = [];
		}
		const editorHeight = Math.max(0, maxDockHeight - aboveEditor.length - belowEditor.length - footer.length);
		if (editorHeight === 0) editor = [];
		else if (editor.length > editorHeight) {
			const cursorRow = editor.findIndex((line) => line.includes(CURSOR_MARKER));
			const maxStart = editor.length - editorHeight;
			const start =
				cursorRow === -1 ? 0 : Math.max(0, Math.min(cursorRow - Math.floor((editorHeight - 1) / 2), maxStart));
			editor = editor.slice(start, start + editorHeight);
		}

		return [...aboveEditor, ...editor, ...belowEditor, ...footer];
	}

	renderFrame(width: number, height: number): string[] {
		const frameWidth = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
		const frameHeight = Number.isFinite(height) ? Math.max(0, Math.floor(height)) : 0;

		const dockLines = this.renderDock(frameWidth, frameHeight);
		const dockHeight = dockLines.length;
		const viewportHeight = Math.max(0, frameHeight - dockHeight);
		const reservesScrollbar = this.scrollbar !== "never" && frameWidth > 0;
		const contentWidth = Math.max(0, frameWidth - (reservesScrollbar ? 1 : 0));
		const transcriptLines: string[] = [];
		const childRanges: TranscriptChildRange[] = [];
		for (const section of this.transcript.children) {
			const children = section instanceof Container ? section.children : [section];
			for (const [childIndex, child] of children.entries()) {
				const startRow = transcriptLines.length;
				transcriptLines.push(
					...child
						.render(contentWidth)
						.map((line) =>
							isImageLine(line) ? "[Image hidden in fullscreen]" : line.split(CURSOR_MARKER).join(""),
						),
				);
				childRanges.push({ section, child, childIndex, startRow, endRow: transcriptLines.length });
			}
		}
		const maxOffset = Math.max(0, transcriptLines.length - viewportHeight);
		let resolvedOffset: number;
		if (this.viewportState.mode === "follow-tail") {
			resolvedOffset = maxOffset;
		} else {
			const anchoredRange = this.anchor
				? childRanges.find(
						({ section, child, childIndex }) =>
							child === this.anchor?.child ||
							(section === this.anchor?.section && childIndex === this.anchor.childIndex),
					)
				: undefined;
			if (anchoredRange && anchoredRange.endRow > anchoredRange.startRow && this.anchor) {
				resolvedOffset =
					anchoredRange.startRow +
					Math.min(this.anchor.intraRow, anchoredRange.endRow - anchoredRange.startRow - 1);
			} else {
				resolvedOffset = this.viewportState.offset;
			}
			resolvedOffset = Math.max(0, Math.min(resolvedOffset, maxOffset));
		}
		this.childRanges = childRanges;
		this.viewportState =
			this.viewportState.mode === "follow-tail" || resolvedOffset === maxOffset
				? { mode: "follow-tail", offset: resolvedOffset }
				: { mode: "detached", offset: resolvedOffset };
		if (this.viewportState.mode === "detached") this.captureAnchor(resolvedOffset);
		else this.anchor = undefined;
		this.geometry = {
			width: frameWidth,
			height: frameHeight,
			dockHeight,
			viewportHeight,
			contentRows: transcriptLines.length,
			maxOffset,
		};
		const visibleTranscript = transcriptLines.slice(resolvedOffset, resolvedOffset + viewportHeight);
		while (visibleTranscript.length < viewportHeight) visibleTranscript.unshift("");
		const drawsScrollbar =
			viewportHeight > 0 &&
			(this.scrollbar === "always" || (this.scrollbar === "auto" && transcriptLines.length > viewportHeight));
		const thumbHeight = drawsScrollbar
			? transcriptLines.length <= viewportHeight
				? viewportHeight
				: Math.max(1, Math.floor((viewportHeight * viewportHeight) / transcriptLines.length))
			: 0;
		const thumbStart =
			drawsScrollbar && maxOffset > 0
				? Math.round((resolvedOffset / maxOffset) * (viewportHeight - thumbHeight))
				: 0;
		this.scrollbarGeometry = drawsScrollbar
			? {
					column: frameWidth - 1,
					trackHeight: viewportHeight,
					thumbStart,
					thumbHeight,
				}
			: undefined;
		const viewportLines = visibleTranscript.map((line, index) => {
			let clipped = sliceByColumn(line, 0, contentWidth, true);
			if (this.viewportState.mode === "detached" && index === viewportHeight - 1 && contentWidth > 0) {
				const button = this.getJumpToBottomButton(contentWidth);
				clipped = " ".repeat(button.start) + this.styleJumpToBottom(button.text);
			}
			if (!reservesScrollbar) return clipped;
			const padding = " ".repeat(Math.max(0, contentWidth - visibleWidth(clipped)));
			const scrollbarCell = drawsScrollbar
				? index >= thumbStart && index < thumbStart + thumbHeight
					? "\x1b[1m┃\x1b[22m"
					: "│"
				: " ";
			const styleIsolation = drawsScrollbar ? "\x1b]8;;\x1b\\\x1b[0m" : "";
			return `${clipped}${padding}${styleIsolation}${scrollbarCell}`;
		});

		if (frameHeight === 0) return [];
		return [...viewportLines, ...dockLines]
			.slice(-frameHeight)
			.map((line) => sliceByColumn(line, 0, frameWidth, true));
	}
}
