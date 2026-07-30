import type { AgentTool } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, getMessageText, type Harness } from "../harness.ts";

describe("mid-turn proactive compaction", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) {
			harnesses.pop()?.cleanup();
		}
	});

	it("compacts after a large tool result before the next provider request", async () => {
		const largeResultTool: AgentTool = {
			name: "large_result",
			label: "Large result",
			description: "Return a large result",
			parameters: Type.Object({}),
			execute: async () => ({
				content: [{ type: "text", text: "x".repeat(16_000) }],
				details: {},
			}),
		};
		let secondRequestSawSummary = false;
		const harness = await createHarness({
			models: [{ id: "faux-1", contextWindow: 16_000, maxTokens: 100 }],
			settings: {
				compaction: {
					enabled: true,
					thresholdPercent: 50,
					keepRecentTokens: 4_100,
				},
			},
			tools: [largeResultTool],
			initialActiveToolNames: ["large_result"],
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async (event) => ({
						compaction: {
							summary: "mid-turn proactive summary",
							firstKeptEntryId: event.preparation.firstKeptEntryId,
							tokensBefore: event.preparation.tokensBefore,
							details: {},
						},
					}));
				},
			],
		});
		harnesses.push(harness);
		const oldUser = {
			role: "user" as const,
			content: [{ type: "text" as const, text: `old request ${"u".repeat(10_000)}` }],
			timestamp: Date.now() - 2,
		};
		const oldAssistant = fauxAssistantMessage(`old answer ${"a".repeat(10_000)}`, { timestamp: Date.now() - 1 });
		harness.sessionManager.appendMessage(oldUser);
		harness.sessionManager.appendMessage(oldAssistant);
		harness.session.state.messages.push(oldUser, oldAssistant);
		const model = harness.getModel();
		const toolRequest = {
			...fauxAssistantMessage(fauxToolCall("large_result", {}), { stopReason: "toolUse" }),
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: {
				input: 40,
				output: 10,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 50,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
		};
		harness.setResponses([
			toolRequest,
			(context) => {
				secondRequestSawSummary = context.messages.some((message) =>
					getMessageText(message).includes("mid-turn proactive summary"),
				);
				return fauxAssistantMessage("done");
			},
		]);

		await harness.session.prompt("start a long tool-driven task");

		expect(secondRequestSawSummary).toBe(true);
		expect(harness.eventsOfType("compaction_end")).toContainEqual(
			expect.objectContaining({
				reason: "threshold",
				aborted: false,
			}),
		);
		expect(harness.session.messages.filter((message) => getMessageText(message) === "done")).toHaveLength(1);
		expect(harness.faux.state.callCount).toBe(2);
	});
});
