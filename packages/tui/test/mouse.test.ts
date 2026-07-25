import assert from "node:assert";
import { describe, it } from "node:test";
import { parseSgrMouse } from "../src/mouse.ts";

describe("parseSgrMouse", () => {
	it("parses a left-button press into zero-based viewport coordinates", () => {
		assert.deepEqual(parseSgrMouse("\x1b[<0;10;5M"), {
			type: "press",
			button: "left",
			column: 9,
			row: 4,
			shift: false,
			meta: false,
			ctrl: false,
		});
	});

	it("parses wheel direction and modifiers", () => {
		assert.deepEqual(parseSgrMouse("\x1b[<85;3;2M"), {
			type: "wheel",
			button: "wheel-down",
			column: 2,
			row: 1,
			shift: true,
			meta: false,
			ctrl: true,
		});
	});

	it("parses release and motion reports", () => {
		assert.deepEqual(parseSgrMouse("\x1b[<10;1;1m"), {
			type: "release",
			button: "right",
			column: 0,
			row: 0,
			shift: false,
			meta: true,
			ctrl: false,
		});
		assert.deepEqual(parseSgrMouse("\x1b[<35;7;9M"), {
			type: "move",
			button: "none",
			column: 6,
			row: 8,
			shift: false,
			meta: false,
			ctrl: false,
		});
	});

	it("rejects malformed, out-of-bounds, and unsupported wheel reports", () => {
		assert.equal(parseSgrMouse("not mouse"), undefined);
		assert.equal(parseSgrMouse("\x1b[<0;0;1M"), undefined);
		assert.equal(parseSgrMouse("\x1b[<66;1;1M"), undefined);
	});
});
