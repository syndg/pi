import { type Component, Container, FullscreenLayout, type ScreenMode, Text, type TUI } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import type { AgentSessionRuntime } from "../src/core/agent-session-runtime.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { getMarkdownTheme, initTheme } from "../src/modes/interactive/theme/theme.ts";

function createRuntime(screenMode: ScreenMode): AgentSessionRuntime {
	const settingsManager = {
		getScreenMode: () => screenMode,
		getFullscreenMouse: () => false,
		getFullscreenScrollbar: () => "always" as const,
		getShowHardwareCursor: () => false,
		getClearOnShrink: () => false,
		getEditorPaddingX: () => 0,
		getAutocompleteMaxVisible: () => 5,
		getHideThinkingBlock: () => false,
		getOutputPad: () => 1,
		getThemeSetting: () => "dark",
		getShowTerminalProgress: () => false,
	};
	const sessionManager = { getCwd: () => "/tmp" };
	const session = {
		settingsManager,
		sessionManager,
		autoCompactionEnabled: true,
		resourceLoader: { getThemes: () => ({ themes: [] }) },
	};
	return {
		session,
		setBeforeSessionInvalidate: vi.fn(),
		setRebindSession: vi.fn(),
	} as unknown as AgentSessionRuntime;
}

type LayoutState = {
	ui: TUI;
	fullscreenLayout?: FullscreenLayout;
	transcriptContainer: Container;
	headerContainer: Container;
	loadedResourcesContainer: Container;
	chatContainer: Container;
	pendingMessagesContainer: Container;
	statusContainer: Container;
	widgetContainerAbove: Container;
	editorContainer: Container;
	widgetContainerBelow: Container;
	footerContainer: Container;
	footer: object;
	stop(): void;
};

function getLayoutState(mode: InteractiveMode): LayoutState {
	return mode as unknown as LayoutState;
}

type AttachLayoutContext = {
	ui: Container;
	headerContainer: Container;
	loadedResourcesContainer: Container;
	chatContainer: Container;
	pendingMessagesContainer: Container;
	statusContainer: Container;
	widgetContainerAbove: Container;
	editorContainer: Container;
	widgetContainerBelow: Container;
	footerContainer: Container;
	transcriptContainer: Container;
	renderWidgets(): void;
};

type DisposableComponent = Component & { dispose?(): void };

type FooterContext = {
	customFooter?: DisposableComponent;
	footer: Component;
	footerContainer: Container;
	footerDataProvider: object;
	ui: {
		addChild: ReturnType<typeof vi.fn>;
		removeChild: ReturnType<typeof vi.fn>;
		requestRender: ReturnType<typeof vi.fn>;
	};
};

type InteractiveModeLayoutPrototype = {
	attachLayout(this: AttachLayoutContext): void;
	followFullscreenTail(this: { fullscreenLayout?: FullscreenLayout }): void;
	getEffectiveShowImages(this: {
		fullscreenLayout?: FullscreenLayout;
		settingsManager: { getShowImages(): boolean };
	}): boolean;
	handleEvent(this: object, event: object): Promise<void>;
	handleHotkeysCommand(this: object): void;
	renderCurrentSessionState(this: object): void;
	scrollFullscreen(this: object, command: object): void;
	setExtensionFooter(this: FooterContext, factory: (() => DisposableComponent) | undefined): void;
	setupKeyHandlers(this: object): void;
};

const layoutPrototype = InteractiveMode.prototype as unknown as InteractiveModeLayoutPrototype;

describe("InteractiveMode fullscreen layout", () => {
	it("assembles transcript and named dock containers before constructing fullscreen TUI", () => {
		const mode = new InteractiveMode(createRuntime("fullscreen"));
		const state = getLayoutState(mode);

		try {
			expect(state.fullscreenLayout).toBeInstanceOf(FullscreenLayout);
			expect(state.transcriptContainer.children).toEqual([
				state.headerContainer,
				state.loadedResourcesContainer,
				state.chatContainer,
				state.pendingMessagesContainer,
				state.statusContainer,
			]);
			expect(state.footerContainer.children).toEqual([state.footer]);
			expect(state.ui.children).not.toContain(state.transcriptContainer);
		} finally {
			state.stop();
		}
	});

	it("does not read or pass fullscreen-only options in native mode", () => {
		const runtime = createRuntime("native-scrollback");
		const mouse = vi.spyOn(runtime.session.settingsManager, "getFullscreenMouse");
		const scrollbar = vi.spyOn(runtime.session.settingsManager, "getFullscreenScrollbar");
		const mode = new InteractiveMode(runtime);
		const state = getLayoutState(mode);

		try {
			expect(state.fullscreenLayout).toBeUndefined();
			expect(mouse).not.toHaveBeenCalled();
			expect(scrollbar).not.toHaveBeenCalled();
		} finally {
			state.stop();
		}
	});

	it("preserves native child order with the stable footer slot last", () => {
		const context: AttachLayoutContext = {
			ui: new Container(),
			headerContainer: new Container(),
			loadedResourcesContainer: new Container(),
			chatContainer: new Container(),
			pendingMessagesContainer: new Container(),
			statusContainer: new Container(),
			widgetContainerAbove: new Container(),
			editorContainer: new Container(),
			widgetContainerBelow: new Container(),
			footerContainer: new Container(),
			transcriptContainer: new Container(),
			renderWidgets: vi.fn(),
		};

		layoutPrototype.attachLayout.call(context);

		expect(context.renderWidgets).toHaveBeenCalledTimes(1);
		expect(context.ui.children).toEqual([
			context.headerContainer,
			context.loadedResourcesContainer,
			context.chatContainer,
			context.pendingMessagesContainer,
			context.statusContainer,
			context.widgetContainerAbove,
			context.editorContainer,
			context.widgetContainerBelow,
			context.footerContainer,
		]);
		expect(context.ui.children).not.toContain(context.transcriptContainer);
	});

	it("replaces footer content in place and disposes each previous custom footer", () => {
		const builtInFooter: Component = { render: () => ["built-in"], invalidate: () => {} };
		const firstFooter: DisposableComponent = {
			render: () => ["first"],
			invalidate: () => {},
			dispose: vi.fn(),
		};
		const secondFooter: DisposableComponent = {
			render: () => ["second"],
			invalidate: () => {},
			dispose: vi.fn(),
		};
		const footerContainer = new Container();
		footerContainer.addChild(builtInFooter);
		const context: FooterContext = {
			footer: builtInFooter,
			footerContainer,
			footerDataProvider: {},
			ui: { addChild: vi.fn(), removeChild: vi.fn(), requestRender: vi.fn() },
		};

		layoutPrototype.setExtensionFooter.call(context, () => firstFooter);
		expect(footerContainer.children).toEqual([firstFooter]);
		layoutPrototype.setExtensionFooter.call(context, () => secondFooter);
		expect(firstFooter.dispose).toHaveBeenCalledTimes(1);
		expect(footerContainer.children).toEqual([secondFooter]);
		layoutPrototype.setExtensionFooter.call(context, undefined);
		expect(secondFooter.dispose).toHaveBeenCalledTimes(1);
		expect(footerContainer.children).toEqual([builtInFooter]);
		expect(context.ui.addChild).not.toHaveBeenCalled();
		expect(context.ui.removeChild).not.toHaveBeenCalled();
	});

	it("registers fullscreen transcript actions through editor action plumbing", () => {
		const handlers = new Map<string, () => void>();
		const scroll = vi.fn();
		const requestRender = vi.fn();
		const scrollContext = { fullscreenLayout: { scroll }, ui: { requestRender } };
		const context = {
			defaultEditor: {
				onAction: (action: string, handler: () => void) => handlers.set(action, handler),
			},
			fullscreenLayout: scrollContext.fullscreenLayout,
			scrollFullscreen: (command: object) => layoutPrototype.scrollFullscreen.call(scrollContext, command),
			ui: {},
		};

		layoutPrototype.setupKeyHandlers.call(context);
		handlers.get("app.fullscreen.scrollLineUp")?.();
		handlers.get("app.fullscreen.scrollLineDown")?.();
		handlers.get("app.fullscreen.scrollPageUp")?.();
		handlers.get("app.fullscreen.scrollPageDown")?.();
		handlers.get("app.fullscreen.scrollTop")?.();
		handlers.get("app.fullscreen.scrollBottom")?.();

		expect(scroll.mock.calls).toEqual([
			[{ type: "line", direction: "up" }],
			[{ type: "line", direction: "down" }],
			[{ type: "page", direction: "up" }],
			[{ type: "page", direction: "down" }],
			[{ type: "top" }],
			[{ type: "bottom" }],
		]);
		expect(requestRender).toHaveBeenCalledTimes(6);
	});

	it("reattaches a full session rebuild to the transcript tail", () => {
		const transcript = new Container();
		transcript.addChild(new Text("one\ntwo\nthree\nfour\nfive", 0, 0));
		const emptyDock = () => new Container();
		const fullscreenLayout = new FullscreenLayout({
			transcript,
			dock: {
				aboveEditor: emptyDock(),
				editor: emptyDock(),
				belowEditor: emptyDock(),
				footer: emptyDock(),
			},
			scrollbar: "never",
		});
		fullscreenLayout.renderFrame(20, 3);
		fullscreenLayout.scroll({ type: "top" });
		expect(fullscreenLayout.getViewportState().mode).toBe("detached");
		const context = {
			fullscreenLayout,
			loadedResourcesContainer: new Container(),
			chatContainer: new Container(),
			pendingMessagesContainer: new Container(),
			compactionQueuedMessages: [{ text: "queued", mode: "steer" }],
			streamingComponent: {},
			streamingMessage: {},
			pendingTools: new Map([["tool", {}]]),
			renderInitialMessages: vi.fn(),
			followFullscreenTail: () => layoutPrototype.followFullscreenTail.call({ fullscreenLayout }),
		};

		layoutPrototype.renderCurrentSessionState.call(context);

		expect(fullscreenLayout.getViewportState().mode).toBe("follow-tail");
		expect(context.renderInitialMessages).toHaveBeenCalledTimes(1);
		expect(context.pendingTools.size).toBe(0);
	});

	it("keeps a detached transcript detached during streaming updates", async () => {
		const transcript = new Container();
		transcript.addChild(new Text("one\ntwo\nthree\nfour\nfive", 0, 0));
		const emptyDock = () => new Container();
		const fullscreenLayout = new FullscreenLayout({
			transcript,
			dock: {
				aboveEditor: emptyDock(),
				editor: emptyDock(),
				belowEditor: emptyDock(),
				footer: emptyDock(),
			},
			scrollbar: "never",
		});
		fullscreenLayout.renderFrame(20, 3);
		fullscreenLayout.scroll({ type: "top" });
		const context = {
			isInitialized: true,
			footer: { invalidate: vi.fn() },
			streamingComponent: { updateContent: vi.fn() },
			streamingMessage: undefined,
			pendingTools: new Map(),
			ui: { requestRender: vi.fn() },
			fullscreenLayout,
		};

		await layoutPrototype.handleEvent.call(context, {
			type: "message_update",
			message: { role: "assistant", content: [{ type: "text", text: "streaming" }] },
		});

		expect(fullscreenLayout.getViewportState().mode).toBe("detached");
		expect(context.streamingComponent.updateContent).toHaveBeenCalledTimes(1);
	});

	it("forces tool-result image fallback only in fullscreen mode", () => {
		const settingsManager = { getShowImages: () => true };
		expect(layoutPrototype.getEffectiveShowImages.call({ settingsManager })).toBe(true);
		expect(
			layoutPrototype.getEffectiveShowImages.call({
				fullscreenLayout: {} as FullscreenLayout,
				settingsManager,
			}),
		).toBe(false);
	});

	it("lists configurable fullscreen actions in /hotkeys", () => {
		initTheme("dark");
		const chatContainer = new Container();
		const context = {
			fullscreenLayout: {},
			getEditorKeyDisplay: (action: string) => action,
			getAppKeyDisplay: (action: string) => action,
			session: { extensionRunner: { getShortcuts: () => new Map() } },
			keybindings: { getEffectiveConfig: () => ({}) },
			chatContainer,
			getMarkdownThemeWithSettings: () => getMarkdownTheme(),
			ui: { requestRender: vi.fn() },
		};

		layoutPrototype.handleHotkeysCommand.call(context);
		const output = chatContainer.render(160).join("\n");

		expect(output).toContain("Fullscreen transcript");
		expect(output).toContain("app.fullscreen.scrollLineUp");
		expect(output).toContain("app.fullscreen.scrollPageDown");
		expect(output).toContain("app.fullscreen.scrollBottom");
	});
});
