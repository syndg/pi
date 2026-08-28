import { setKeybindings } from "@earendil-works/pi-tui";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import {
	type SettingsCallbacks,
	type SettingsConfig,
	SettingsSelectorComponent,
} from "../src/modes/interactive/components/settings-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function createConfig(overrides: Partial<SettingsConfig> = {}): SettingsConfig {
	return {
		autoCompact: true,
		overflowRecovery: true,
		compactionThresholdPercent: undefined,
		defaultModel: "not set",
		availableDefaultModels: [],
		showImages: true,
		imageWidthCells: 60,
		autoResizeImages: true,
		blockImages: false,
		enableSkillCommands: true,
		steeringMode: "one-at-a-time",
		followUpMode: "one-at-a-time",
		transport: "auto",
		httpIdleTimeoutMs: 300000,
		thinkingLevel: "off",
		availableThinkingLevels: ["off"],
		modelThinkingLevels: {},
		currentTheme: "dark",
		terminalTheme: "dark",
		availableThemes: ["dark"],
		hideThinkingBlock: false,
		mermaidRenderingMode: "streaming",
		showCacheMissNotices: false,
		collapseChangelog: false,
		enableInstallTelemetry: true,
		doubleEscapeAction: "tree",
		treeFilterMode: "default",
		showHardwareCursor: false,
		editorPaddingX: 0,
		outputPad: 1,
		autocompleteMaxVisible: 5,
		quietStartup: false,
		defaultProjectTrust: "ask",
		clearOnShrink: false,
		tuiMode: "regular",
		fullscreenExitOutput: "transcript",
		fullscreenScrollbar: "auto",
		fullscreenCopyOnSelect: true,
		showTerminalProgress: false,
		warnings: {},
		...overrides,
	};
}

function createCallbacks(overrides: Partial<SettingsCallbacks> = {}): SettingsCallbacks {
	return {
		onAutoCompactChange: () => {},
		onOverflowRecoveryChange: () => {},
		onCompactionThresholdPercentChange: () => {},
		onShowImagesChange: () => {},
		onImageWidthCellsChange: () => {},
		onAutoResizeImagesChange: () => {},
		onBlockImagesChange: () => {},
		onEnableSkillCommandsChange: () => {},
		onSteeringModeChange: () => {},
		onFollowUpModeChange: () => {},
		onTransportChange: () => {},
		onHttpIdleTimeoutMsChange: () => {},
		onModelThinkingLevelChange: () => {},
		onModelThinkingLevelRemove: () => {},
		onThemeChange: () => {},
		onHideThinkingBlockChange: () => {},
		onMermaidRenderingModeChange: () => {},
		onShowCacheMissNoticesChange: () => {},
		onCollapseChangelogChange: () => {},
		onEnableInstallTelemetryChange: () => {},
		onDoubleEscapeActionChange: () => {},
		onTreeFilterModeChange: () => {},
		onShowHardwareCursorChange: () => {},
		onEditorPaddingXChange: () => {},
		onOutputPadChange: () => {},
		onAutocompleteMaxVisibleChange: () => {},
		onQuietStartupChange: () => {},
		onDefaultProjectTrustChange: () => {},
		onClearOnShrinkChange: () => {},
		onTuiModeChange: () => {},
		onFullscreenExitOutputChange: () => {},
		onFullscreenScrollbarChange: () => {},
		onFullscreenCopyOnSelectChange: () => {},
		onShowTerminalProgressChange: () => {},
		onWarningsChange: () => {},
		onCancel: () => {},
		...overrides,
	};
}

function search(selector: SettingsSelectorComponent, query: string): void {
	for (const character of query) {
		selector.getSettingsList().handleInput(character);
	}
}

describe("SettingsSelectorComponent compaction threshold", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	it("shows Default and cycles through the exact OMP percentage choices", () => {
		const onCompactionThresholdPercentChange = vi.fn();
		const selector = new SettingsSelectorComponent(
			createConfig(),
			createCallbacks({ onCompactionThresholdPercentChange }),
		);

		search(selector, "compactionthreshold");
		const output = stripAnsi(selector.render(120).join("\n"));
		expect(output).toContain("Compaction threshold");
		expect(output).toContain("Default");
		expect(output).toContain("reserve tokens");

		for (const thresholdPercent of [10, 20, 30, 40, 50, 60, 70, 75, 80, 85, 90, 95, undefined]) {
			selector.getSettingsList().handleInput("\n");
			expect(onCompactionThresholdPercentChange).toHaveBeenLastCalledWith(thresholdPercent);
		}
	});

	it("wraps the last percentage choice back to Default", () => {
		const onCompactionThresholdPercentChange = vi.fn();
		const selector = new SettingsSelectorComponent(
			createConfig({ compactionThresholdPercent: 95 }),
			createCallbacks({ onCompactionThresholdPercentChange }),
		);

		search(selector, "compactionthreshold");
		selector.getSettingsList().handleInput("\n");
		expect(onCompactionThresholdPercentChange).toHaveBeenCalledWith(undefined);
	});
});

describe("SettingsSelectorComponent", () => {
	beforeAll(() => {
		initTheme("dark");
		setKeybindings(new KeybindingsManager());
	});

	it("cycles through fullscreen settings", () => {
		const onExitOutputChange = vi.fn();
		const onScrollbarChange = vi.fn();
		const onCopyOnSelectChange = vi.fn();
		const config = {
			fullscreenExitOutput: "transcript",
			fullscreenScrollbar: "auto",
			fullscreenCopyOnSelect: true,
			warnings: {},
			defaultModel: "not set",
			availableDefaultModels: [],
			availableThinkingLevels: [],
			modelThinkingLevels: {},
			availableThemes: [],
		} as unknown as SettingsConfig;
		const callbacks = {
			onFullscreenExitOutputChange: onExitOutputChange,
			onFullscreenScrollbarChange: onScrollbarChange,
			onFullscreenCopyOnSelectChange: onCopyOnSelectChange,
		} as unknown as SettingsCallbacks;

		const cycle = (label: string, count: number) => {
			const list = new SettingsSelectorComponent(config, callbacks).getSettingsList();
			for (const character of label) list.handleInput(character);
			for (let i = 0; i < count; i++) list.handleInput("\r");
		};

		cycle("Fullscreen exit output", 2);
		expect(onExitOutputChange.mock.calls.flat()).toEqual(["resume-hint", "transcript"]);
		cycle("Fullscreen scrollbar", 3);
		expect(onScrollbarChange.mock.calls.flat()).toEqual(["always", "hidden", "auto"]);
		cycle("Fullscreen copy on select", 2);
		expect(onCopyOnSelectChange.mock.calls.flat()).toEqual([false, true]);
	});
});
