export type MouseButton = "left" | "middle" | "right" | "none" | "wheel-up" | "wheel-down";

export type SgrMouseEvent = {
	type: "press" | "release" | "move" | "wheel";
	button: MouseButton;
	column: number;
	row: number;
	shift: boolean;
	meta: boolean;
	ctrl: boolean;
};

const BUTTONS: readonly MouseButton[] = ["left", "middle", "right", "none"];

export function parseSgrMouse(sequence: string): SgrMouseEvent | undefined {
	const match = sequence.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/);
	if (!match) return undefined;

	const code = Number.parseInt(match[1]!, 10);
	const column = Number.parseInt(match[2]!, 10);
	const row = Number.parseInt(match[3]!, 10);
	if (column < 1 || row < 1) return undefined;

	const wheel = Boolean(code & 64);
	const buttonCode = code & 3;
	if (wheel && buttonCode > 1) return undefined;

	return {
		type: wheel ? "wheel" : match[4] === "m" ? "release" : code & 32 ? "move" : "press",
		button: wheel ? (buttonCode === 0 ? "wheel-up" : "wheel-down") : BUTTONS[buttonCode]!,
		column: column - 1,
		row: row - 1,
		shift: Boolean(code & 4),
		meta: Boolean(code & 8),
		ctrl: Boolean(code & 16),
	};
}
