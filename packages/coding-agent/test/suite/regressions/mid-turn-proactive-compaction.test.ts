import type { Agent, AgentTool } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHarness, getMessageText, type Harness } from "../harness.ts";

type SessionWithCompactionInternals = {
	_compactBeforeNextProviderRequest: (
		context: Pick<Agent["state"], "messages" | "systemPrompt" | "tools">,
		signal?: AbortSignal,
	) => Promise<unknown>;
	_checkCompaction: (
		assistantMessage: ReturnType<typeof fauxAssistantMessage>,
		skipAbortedCheck?: boolean,
	) => Promise<boolean>;
	_runAutoCompaction: (reason: "overflow" | "threshold", willRetry: boolean) => Promise<boolean>;
};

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
		let secondRequestSawLateSteering = false;
		let secondRequestSawHookMarker = false;
		let requestHookSawSummary = false;
		let queueLateSteering: (() => Promise<void>) | undefined;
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
			configureAgent: (agent) => {
				agent.prepareNextProviderRequest = async ({ context }) => {
					requestHookSawSummary = context.messages.some(
						(message) => message.role === "compactionSummary" && message.summary === "mid-turn proactive summary",
					);
					return {
						context: {
							...context,
							messages: [
								...context.messages,
								{ role: "user", content: "post-compaction hook marker", timestamp: Date.now() },
							],
						},
					};
				};
			},
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async (event) => {
						await queueLateSteering?.();
						return {
							compaction: {
								summary: "mid-turn proactive summary",
								firstKeptEntryId: event.preparation.firstKeptEntryId,
								tokensBefore: event.preparation.tokensBefore,
								details: {},
							},
						};
					});
				},
			],
		});
		harnesses.push(harness);
		queueLateSteering = async () => await harness.session.steer("steering queued during compaction");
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
				secondRequestSawLateSteering = context.messages.some((message) =>
					getMessageText(message).includes("steering queued during compaction"),
				);
				secondRequestSawHookMarker = context.messages.some((message) =>
					getMessageText(message).includes("post-compaction hook marker"),
				);
				return fauxAssistantMessage("done");
			},
		]);

		await harness.session.prompt("start a long tool-driven task");

		expect(secondRequestSawSummary).toBe(true);
		expect(secondRequestSawLateSteering).toBe(true);
		expect(requestHookSawSummary).toBe(true);
		expect(secondRequestSawHookMarker).toBe(true);
		expect(harness.eventsOfType("compaction_end")).toContainEqual(
			expect.objectContaining({
				reason: "threshold",
				aborted: false,
			}),
		);
		expect(harness.session.messages.filter((message) => getMessageText(message) === "done")).toHaveLength(1);
		expect(harness.faux.state.callCount).toBe(2);
	});

	it("ignores very large bash output excluded from provider context", async () => {
		const continueTool: AgentTool = {
			name: "continue_once",
			label: "Continue once",
			description: "Force a second provider request",
			parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text", text: "continue" }], details: {} }),
		};
		const harness = await createHarness({
			models: [{ id: "faux-1", contextWindow: 16_000, maxTokens: 100 }],
			settings: {
				compaction: { enabled: true, thresholdPercent: 50, keepRecentTokens: 100 },
			},
			tools: [continueTool],
			initialActiveToolNames: [continueTool.name],
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", (event) => ({
						compaction: {
							summary: "unexpected excluded-output summary",
							firstKeptEntryId: event.preparation.firstKeptEntryId,
							tokensBefore: event.preparation.tokensBefore,
							details: {},
						},
					}));
				},
			],
		});
		harnesses.push(harness);
		harness.session.recordBashResult(
			"generate noisy output",
			{
				output: "x".repeat(160_000),
				exitCode: 0,
				cancelled: false,
				truncated: false,
			},
			{ excludeFromContext: true },
		);
		const sessionInternals = harness.session as unknown as SessionWithCompactionInternals;
		const runAutoCompaction = vi.spyOn(sessionInternals, "_runAutoCompaction").mockResolvedValue(false);
		await sessionInternals._compactBeforeNextProviderRequest(harness.session.state);
		expect(runAutoCompaction).not.toHaveBeenCalled();

		harness.setResponses([
			fauxAssistantMessage(fauxToolCall(continueTool.name, {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("start");

		expect(harness.eventsOfType("compaction_start")).toHaveLength(0);
		expect(runAutoCompaction).not.toHaveBeenCalled();
		expect(harness.faux.state.callCount).toBe(2);
		expect(harness.getPendingResponseCount()).toBe(0);
	});

	it("cancels an in-flight mid-turn summary with the agent signal", async () => {
		let notifySummaryStarted: (() => void) | undefined;
		const summaryStarted = new Promise<void>((resolve) => {
			notifySummaryStarted = resolve;
		});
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
		const harness = await createHarness({
			models: [{ id: "faux-1", contextWindow: 16_000, maxTokens: 100 }],
			settings: {
				compaction: { enabled: true, thresholdPercent: 50, keepRecentTokens: 4_100 },
			},
			tools: [largeResultTool],
			initialActiveToolNames: [largeResultTool.name],
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async (event) => {
						notifySummaryStarted?.();
						return await new Promise<{ cancel: true }>((resolve) => {
							if (event.signal.aborted) {
								resolve({ cancel: true });
								return;
							}
							event.signal.addEventListener("abort", () => resolve({ cancel: true }), { once: true });
						});
					});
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
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall(largeResultTool.name, {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("unexpected second provider request"),
		]);

		const promptPromise = harness.session.prompt("start a long tool-driven task");
		await summaryStarted;
		const completion = Promise.all([promptPromise, harness.session.abort()]);
		const settledPromptly = await Promise.race([
			completion.then(() => true),
			new Promise<false>((resolve) => setTimeout(() => resolve(false), 500)),
		]);
		if (!settledPromptly) {
			harness.session.abortCompaction();
			await completion;
		}

		expect(settledPromptly).toBe(true);
		expect(harness.faux.state.callCount).toBe(1);
		expect(harness.getPendingResponseCount()).toBe(1);
		expect(harness.sessionManager.getEntries().filter((entry) => entry.type === "compaction")).toHaveLength(0);
		expect(harness.eventsOfType("compaction_end")).toContainEqual(
			expect.objectContaining({
				reason: "threshold",
				aborted: true,
				result: undefined,
			}),
		);
	});

	it("preserves existing agent hooks when installing the request refresh", async () => {
		let existingRequestHookCalls = 0;
		let secondRequestSawMarker = false;
		let secondRequestModelId = "";
		let secondRequestReasoning: unknown;
		let retryRequestSawMarker = false;
		let retryRequestModelId = "";
		let retryRequestReasoning: unknown;
		let replacementModel: Agent["state"]["model"] | undefined;
		const legacyPrepareNextTurn: NonNullable<Agent["prepareNextTurn"]> = async () => undefined;
		const legacyPrepareNextTurnWithContext: NonNullable<Agent["prepareNextTurnWithContext"]> = async () => undefined;
		const existingRequestHook: NonNullable<Agent["prepareNextProviderRequest"]> = async ({ context }) => {
			existingRequestHookCalls++;
			return {
				context: {
					...context,
					messages: [
						...context.messages,
						{ role: "user", content: "existing request hook marker", timestamp: Date.now() },
					],
				},
				model: replacementModel,
				thinkingLevel: "high",
			};
		};
		const tool: AgentTool = {
			name: "continue_once",
			label: "Continue once",
			description: "Force a second provider request",
			parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text", text: "continue" }], details: {} }),
		};
		const harness = await createHarness({
			tools: [tool],
			initialActiveToolNames: [tool.name],
			settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 } },
			configureAgent: (agent) => {
				replacementModel = {
					...agent.state.model,
					id: "faux-request-hook",
					name: "Faux request hook",
					reasoning: true,
				};
				agent.prepareNextTurn = legacyPrepareNextTurn;
				agent.prepareNextTurnWithContext = legacyPrepareNextTurnWithContext;
				agent.prepareNextProviderRequest = existingRequestHook;
			},
		});
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" }),
			(context, options, _state, model) => {
				secondRequestSawMarker = context.messages.some((message) =>
					getMessageText(message).includes("existing request hook marker"),
				);
				secondRequestModelId = model.id;
				secondRequestReasoning = options?.reasoning;
				return fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded_error" });
			},
			(context, options, _state, model) => {
				retryRequestSawMarker = context.messages.some((message) =>
					getMessageText(message).includes("existing request hook marker"),
				);
				retryRequestModelId = model.id;
				retryRequestReasoning = options?.reasoning;
				return fauxAssistantMessage("done");
			},
		]);

		expect(harness.session.agent.prepareNextTurn).toBe(legacyPrepareNextTurn);
		expect(harness.session.agent.prepareNextTurnWithContext).toBe(legacyPrepareNextTurnWithContext);

		await harness.session.prompt("start");

		expect(existingRequestHookCalls).toBe(2);
		expect(secondRequestSawMarker).toBe(true);
		expect(secondRequestModelId).toBe("faux-request-hook");
		expect(secondRequestReasoning).toBe("high");
		expect(retryRequestSawMarker).toBe(true);
		expect(retryRequestModelId).toBe("faux-request-hook");
		expect(retryRequestReasoning).toBe("high");

		const sessionInternals = harness.session as unknown as SessionWithCompactionInternals;
		const runAutoCompaction = vi.spyOn(sessionInternals, "_runAutoCompaction").mockResolvedValue(false);
		const overflowFromHookModel = {
			...fauxAssistantMessage("", { stopReason: "error", errorMessage: "prompt is too long" }),
			api: replacementModel!.api,
			provider: replacementModel!.provider,
			model: replacementModel!.id,
		};
		await sessionInternals._checkCompaction(overflowFromHookModel, false);
		expect(runAutoCompaction).toHaveBeenCalledWith("overflow", true, undefined, replacementModel);
	});

	it("refreshes dynamic context after a composed request hook returns no context", async () => {
		let configuredAgent: Agent | undefined;
		const tool: AgentTool = {
			name: "continue_once",
			label: "Continue once",
			description: "Force a second provider request",
			parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text", text: "continue" }], details: {} }),
		};
		const harness = await createHarness({
			tools: [tool],
			initialActiveToolNames: [tool.name],
			configureAgent: (agent) => {
				configuredAgent = agent;
				agent.prepareNextProviderRequest = async () => {
					configuredAgent!.state.tools = [];
					configuredAgent!.state.systemPrompt = "updated by request hook";
					return { thinkingLevel: "off" };
				};
			},
		});
		harnesses.push(harness);
		let secondRequestToolCount = -1;
		let secondRequestSystemPrompt = "";
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall(tool.name, {}), { stopReason: "toolUse" }),
			(context) => {
				secondRequestToolCount = context.tools?.length ?? 0;
				secondRequestSystemPrompt = context.systemPrompt ?? "";
				return fauxAssistantMessage("done");
			},
		]);

		await harness.session.prompt("start");

		expect(secondRequestToolCount).toBe(0);
		expect(secondRequestSystemPrompt).toBe("updated by request hook");
	});
});
