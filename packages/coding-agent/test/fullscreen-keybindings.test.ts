import { describe, expect, it } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";

describe("fullscreen keybindings", () => {
	it("provides configurable defaults for transcript navigation", () => {
		const bindings = new KeybindingsManager().getEffectiveConfig();

		expect(bindings["app.fullscreen.scrollLineUp"]).toBe("shift+up");
		expect(bindings["app.fullscreen.scrollLineDown"]).toBe("shift+down");
		expect(bindings["app.fullscreen.scrollPageUp"]).toBe("ctrl+alt+b");
		expect(bindings["app.fullscreen.scrollPageDown"]).toBe("ctrl+alt+f");
		expect(bindings["app.fullscreen.scrollTop"]).toBe("ctrl+alt+home");
		expect(bindings["app.fullscreen.scrollBottom"]).toBe("ctrl+alt+end");
	});
});
