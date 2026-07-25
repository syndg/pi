export type ScreenMode = "native-scrollback" | "fullscreen";

/** Terminal-global modes selected for one start/stop session. */
export interface TerminalSessionOptions {
	screenMode?: ScreenMode;
	mouseTracking?: boolean;
}
