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
		currentTheme: "dark",
		terminalTheme: "dark",
		availableThemes: ["dark"],
		hideThinkingBlock: false,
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
		screenMode: "native-scrollback",
		fullscreenMouse: true,
		fullscreenScrollbar: "auto",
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
		onThinkingLevelChange: () => {},
		onThemeChange: () => {},
		onHideThinkingBlockChange: () => {},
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
		onScreenModeChange: () => {},
		onFullscreenMouseChange: () => {},
		onFullscreenScrollbarChange: () => {},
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

describe("SettingsSelectorComponent fullscreen terminal settings", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	it("marks screen mode as restart-required and emits the next mode", () => {
		const onScreenModeChange = vi.fn();
		const selector = new SettingsSelectorComponent(createConfig(), createCallbacks({ onScreenModeChange }));

		search(selector, "screenmode");
		const output = stripAnsi(selector.render(120).join("\n"));
		expect(output).toContain("Screen mode");
		expect(output).toContain("native-scrollback");
		expect(output).toContain("restart required");

		selector.getSettingsList().handleInput("\n");
		expect(onScreenModeChange).toHaveBeenCalledWith("fullscreen");
	});

	it("explains mouse selection behavior and toggles capture", () => {
		const onFullscreenMouseChange = vi.fn();
		const selector = new SettingsSelectorComponent(createConfig(), createCallbacks({ onFullscreenMouseChange }));

		search(selector, "fullscreenmouse");
		const output = stripAnsi(selector.render(120).join("\n"));
		expect(output).toContain("OSC 52 copy");

		selector.getSettingsList().handleInput("\n");
		expect(onFullscreenMouseChange).toHaveBeenCalledWith(false);
	});

	it("cycles through fullscreen scrollbar policies", () => {
		const onFullscreenScrollbarChange = vi.fn();
		const selector = new SettingsSelectorComponent(createConfig(), createCallbacks({ onFullscreenScrollbarChange }));

		search(selector, "fullscreenscrollbar");
		selector.getSettingsList().handleInput("\n");

		expect(onFullscreenScrollbarChange).toHaveBeenCalledWith("always");
	});
});
