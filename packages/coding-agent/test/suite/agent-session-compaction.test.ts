import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import {
	type AssistantMessage,
	type Context,
	createAssistantMessageEventStream,
	fauxAssistantMessage,
	type Model,
	type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { estimateTokens } from "../../src/core/compaction/index.ts";
import type { SessionCompactFailedEvent } from "../../src/index.ts";
import { createHarness, getMessageText, getUserTexts, type Harness } from "./harness.ts";

type SessionWithCompactionInternals = {
	_checkCompaction: (assistantMessage: AssistantMessage, skipAbortedCheck?: boolean) => Promise<boolean>;
	_runAutoCompaction: (reason: "overflow" | "threshold", willRetry: boolean) => Promise<boolean>;
};

function createUsage(totalTokens: number) {
	return {
		input: totalTokens,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

const hugeToolParameters = Type.Object({
	payload: Type.String({ description: "x".repeat(1200) }),
});

function createHugeSchemaTool(): AgentTool<typeof hugeToolParameters, Record<string, never>> {
	return {
		name: "huge_schema",
		label: "Huge schema",
		description: "Tool with a deliberately large model-visible schema",
		parameters: hugeToolParameters,
		execute: async () => ({ content: [{ type: "text", text: "unused" }], details: {} }),
	};
}

function createAssistant(
	harness: Harness,
	options: {
		stopReason?: AssistantMessage["stopReason"];
		errorMessage?: string;
		totalTokens?: number;
		timestamp?: number;
	},
): AssistantMessage {
	const model = harness.getModel();
	return {
		...fauxAssistantMessage("", {
			stopReason: options.stopReason,
			errorMessage: options.errorMessage,
			timestamp: options.timestamp,
		}),
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: createUsage(options.totalTokens ?? 0),
	};
}

function useSummaryStreamFn(
	harness: Harness,
	summary: string,
	onRequest?: (context: Context, options: SimpleStreamOptions | undefined) => void,
): () => number {
	let callCount = 0;
	harness.session.agent.streamFunction = (model, context, options) => {
		callCount++;
		onRequest?.(context, options);
		const stream = createAssistantMessageEventStream();
		queueMicrotask(() => {
			const message: AssistantMessage = {
				...fauxAssistantMessage(summary),
				api: model.api,
				provider: model.provider,
				model: model.id,
				usage: createUsage(10),
			};
			stream.push({ type: "done", reason: "stop", message });
		});
		return stream;
	};
	return () => callCount;
}

function seedCompactableSession(harness: Harness): void {
	harness.settingsManager.applyOverrides({ compaction: { keepRecentTokens: 1 } });
	const now = Date.now();
	harness.sessionManager.appendMessage({
		role: "user",
		content: [{ type: "text", text: "message to compact" }],
		timestamp: now - 1000,
	});
	const assistant = createAssistant(harness, {
		stopReason: "stop",
		totalTokens: 100,
		timestamp: now - 500,
	});
	assistant.content = [{ type: "text", text: "assistant response to compact" }];
	harness.sessionManager.appendMessage(assistant);
	harness.session.agent.state.messages = harness.sessionManager.buildSessionContext().messages;
}

describe("AgentSession compaction characterization", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		while (harnesses.length > 0) {
			harnesses.pop()?.cleanup();
		}
	});

	it("manually compacts using an extension-provided summary", async () => {
		const summaryUsage = {
			input: 10,
			output: 20,
			cacheRead: 30,
			cacheWrite: 40,
			totalTokens: 100,
			cost: { input: 0.1, output: 0.2, cacheRead: 0.3, cacheWrite: 0.4, total: 1 },
		};
		const harness = await createHarness({
			settings: { compaction: { keepRecentTokens: 1 } },
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async (event) => ({
						compaction: {
							summary: "summary from extension",
							firstKeptEntryId: event.preparation.firstKeptEntryId,
							tokensBefore: event.preparation.tokensBefore,
							usage: summaryUsage,
							details: { source: "extension" },
						},
					}));
				},
			],
		});
		harnesses.push(harness);

		await harness.session.prompt("one");
		await harness.session.prompt("two");
		const statsBefore = harness.session.getSessionStats();

		const result = await harness.session.compact();
		const compactionEntries = harness.sessionManager.getEntries().filter((entry) => entry.type === "compaction");
		const estimatedTokensAfter = harness.session.messages.reduce((sum, message) => sum + estimateTokens(message), 0);

		expect(result.summary).toBe("summary from extension");
		expect(result.usage).toEqual(summaryUsage);
		expect(result.estimatedTokensAfter).toBe(estimatedTokensAfter);
		expect(compactionEntries).toHaveLength(1);
		const compactionEntry = compactionEntries[0];
		if (compactionEntry?.type === "compaction") {
			expect(compactionEntry.usage).toEqual(summaryUsage);
		}
		const statsAfter = harness.session.getSessionStats();
		expect(statsAfter.tokens.input).toBe(statsBefore.tokens.input + summaryUsage.input);
		expect(statsAfter.tokens.output).toBe(statsBefore.tokens.output + summaryUsage.output);
		expect(statsAfter.tokens.cacheRead).toBe(statsBefore.tokens.cacheRead + summaryUsage.cacheRead);
		expect(statsAfter.tokens.cacheWrite).toBe(statsBefore.tokens.cacheWrite + summaryUsage.cacheWrite);
		expect(statsAfter.cost).toBe(statsBefore.cost + summaryUsage.cost.total);
		expect(harness.session.messages[0]?.role).toBe("compactionSummary");
	});

	it.each(["manual", "auto"] as const)(
		"emits the newly appended compaction entry when %s compaction repeats an older summary",
		async (mode) => {
			const summary = "repeated compaction summary";
			const emittedCompactionEntryIds: string[] = [];
			const harness = await createHarness({
				settings: { compaction: { keepRecentTokens: 1 } },
				extensionFactories: [
					(pi) => {
						pi.on("session_before_compact", (event) => ({
							compaction: {
								summary,
								firstKeptEntryId: event.preparation.firstKeptEntryId,
								tokensBefore: event.preparation.tokensBefore,
								details: {},
							},
						}));
						pi.on("session_compact", (event) => {
							emittedCompactionEntryIds.push(event.compactionEntry.id);
						});
					},
				],
			});
			harnesses.push(harness);
			seedCompactableSession(harness);
			const firstKeptEntryId = harness.sessionManager.getEntries()[0]?.id;
			if (!firstKeptEntryId) throw new Error("missing initial entry");
			const olderCompactionId = harness.sessionManager.appendCompaction(summary, firstKeptEntryId, 100);
			const now = Date.now();
			for (let i = 0; i < 2; i++) {
				harness.sessionManager.appendMessage({
					role: "user",
					content: [{ type: "text", text: `fresh message ${i} ${"x".repeat(100)}` }],
					timestamp: now + i * 2,
				});
				const assistant = createAssistant(harness, {
					stopReason: "stop",
					totalTokens: 100,
					timestamp: now + i * 2 + 1,
				});
				assistant.content = [{ type: "text", text: `fresh response ${i}` }];
				harness.sessionManager.appendMessage(assistant);
			}
			harness.session.agent.state.messages = harness.sessionManager.buildSessionContext().messages;

			if (mode === "manual") {
				await harness.session.compact();
			} else {
				const sessionInternals = harness.session as unknown as SessionWithCompactionInternals;
				await sessionInternals._runAutoCompaction("threshold", false);
			}

			const compactionEntryIds = harness.sessionManager
				.getEntries()
				.filter((entry) => entry.type === "compaction")
				.map((entry) => entry.id);
			expect(compactionEntryIds).toHaveLength(2);
			expect(emittedCompactionEntryIds).toEqual([compactionEntryIds.at(-1)]);
			expect(emittedCompactionEntryIds).not.toContain(olderCompactionId);
		},
	);

	it("combines compaction-time wakes with a prompt submitted from compaction_end", async () => {
		let providerUserTexts: string[] = [];
		const harness = await createHarness({
			settings: { compaction: { keepRecentTokens: 1 } },
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async (event) => {
						pi.sendMessage(
							{ customType: "compaction-wake", content: "wake queued during compaction", display: true },
							{ deliverAs: "followUp", triggerTurn: true },
						);
						return {
							compaction: {
								summary: "manual compacted",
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
		seedCompactableSession(harness);
		harness.setResponses([
			(context) => {
				providerUserTexts = context.messages
					.filter((message) => message.role === "user")
					.map((message) => getMessageText(message));
				return fauxAssistantMessage("queued response");
			},
		]);

		let queuedPrompt: Promise<void> | undefined;
		harness.session.subscribe((event) => {
			if (event.type === "compaction_end" && event.reason === "manual" && event.result) {
				expect(harness.session.isCompacting).toBe(false);
				queuedPrompt = harness.session.prompt("queued after compaction");
			}
		});

		await harness.session.compact();
		if (!queuedPrompt) throw new Error("compaction_end did not start the queued prompt");
		await queuedPrompt;

		expect(getUserTexts(harness)).toContain("queued after compaction");
		expect(harness.session.getLastAssistantText()).toBe("queued response");
		expect(providerUserTexts.slice(-2)).toEqual(["queued after compaction", "wake queued during compaction"]);
		expect(harness.faux.state.callCount).toBe(1);
	});

	it.each([
		"null result",
		"empty summary",
		"invalid boundary",
		"circular details",
		"circular usage extras",
		"null usage",
		"NaN token usage",
		"NaN cost usage",
	])("falls back to native compaction for malformed extension %s", async (malformation) => {
		const harness = await createHarness({
			settings: { compaction: { keepRecentTokens: 1 } },
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", (event) => {
						const base = {
							summary: "extension summary",
							firstKeptEntryId: event.preparation.firstKeptEntryId,
							tokensBefore: event.preparation.tokensBefore,
							details: {},
						};
						let malformed: unknown = base;
						if (malformation === "null result") malformed = null;
						if (malformation === "empty summary") malformed = { ...base, summary: "" };
						if (malformation === "invalid boundary") malformed = { ...base, firstKeptEntryId: "missing" };
						if (malformation === "circular details") {
							const details: Record<string, unknown> = {};
							details.self = details;
							malformed = { ...base, details };
						}
						if (malformation === "circular usage extras") {
							const usage: Record<string, unknown> = { ...createUsage(10) };
							usage.extra = usage;
							malformed = { ...base, usage };
						}
						if (malformation === "null usage") malformed = { ...base, usage: null };
						if (malformation === "NaN token usage") {
							malformed = { ...base, usage: { ...createUsage(10), input: Number.NaN } };
						}
						if (malformation === "NaN cost usage") {
							malformed = {
								...base,
								usage: { ...createUsage(10), cost: { ...createUsage(10).cost, total: Number.NaN } },
							};
						}
						return { compaction: malformed as never };
					});
				},
			],
		});
		harnesses.push(harness);
		seedCompactableSession(harness);
		const getStreamCallCount = useSummaryStreamFn(harness, "native fallback summary");

		const result = await harness.session.compact();

		expect(result.summary).toContain("native fallback summary");
		expect(getStreamCallCount()).toBe(1);
		const compactionEntry = harness.sessionManager.getEntries().find((entry) => entry.type === "compaction");
		expect(compactionEntry?.type === "compaction" ? compactionEntry.fromHook : undefined).toBe(false);
	});

	it("throws when compacting without a model", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		harness.session.agent.state.model = undefined as unknown as Model<any>;

		await expect(harness.session.compact()).rejects.toThrow("No model selected");
	});

	it("throws when compacting without configured auth", async () => {
		const harness = await createHarness({ withConfiguredAuth: false });
		harnesses.push(harness);

		await expect(harness.session.compact()).rejects.toThrow(`No API key found for ${harness.getModel().provider}.`);
	});

	it("manually compacts with a custom streamFn when registry auth is absent", async () => {
		const harness = await createHarness({ withConfiguredAuth: false });
		harnesses.push(harness);
		seedCompactableSession(harness);
		const getStreamCallCount = useSummaryStreamFn(harness, "summary from custom stream");

		const result = await harness.session.compact();

		expect(result.summary).toContain("summary from custom stream");
		expect(getStreamCallCount()).toBe(1);
	});

	it("manually compacts with provider-resolved bearer auth", async () => {
		const harness = await createHarness({ withConfiguredAuth: false });
		harnesses.push(harness);
		const model = harness.getModel();
		harness.session.modelRuntime.registerNativeProvider({
			id: model.provider,
			name: "Faux bearer provider",
			auth: {
				apiKey: {
					name: "Faux bearer token",
					resolve: async () => ({
						auth: { headers: { Authorization: "Bearer ambient-token" } },
						source: "ambient bearer token",
					}),
				},
			},
			getModels: () => harness.models,
			stream: () => createAssistantMessageEventStream(),
			streamSimple: () => createAssistantMessageEventStream(),
		});
		seedCompactableSession(harness);
		harness.setResponses([
			(_context, options) => {
				expect(options?.apiKey).toBeUndefined();
				expect(options?.headers).toEqual({ Authorization: "Bearer ambient-token" });
				return fauxAssistantMessage("summary with bearer auth");
			},
		]);

		const result = await harness.session.compact();

		expect(result.summary).toContain("summary with bearer auth");
		expect(harness.faux.state.callCount).toBe(1);
	});

	it("uses the standalone compaction request context", async () => {
		const harness = await createHarness({ settings: { compaction: { keepRecentTokens: 1 } } });
		harnesses.push(harness);
		seedCompactableSession(harness);

		const transformContext = vi.fn(async (messages: AgentMessage[]) => messages);
		harness.session.agent.transformContext = transformContext;
		harness.session.agent.sessionId = "active-routing-session";
		harness.session.agent.transport = "websocket";

		let requestContext: Context | undefined;
		let requestOptions: SimpleStreamOptions | undefined;
		useSummaryStreamFn(harness, "standalone summary", (context, options) => {
			requestContext = context;
			requestOptions = options;
		});

		await harness.session.compact();

		expect(transformContext).not.toHaveBeenCalled();
		expect(requestContext?.systemPrompt).not.toBe(harness.session.agent.state.systemPrompt);
		expect(requestContext?.tools).toBeUndefined();
		expect(JSON.stringify(requestContext?.messages)).toContain("<conversation>");
		expect(requestOptions).toMatchObject({ cacheRetention: "none" });
		expect(requestOptions?.sessionId).not.toBe("active-routing-session");
		expect(requestOptions?.transport).toBeUndefined();
	});

	it("persists usage from pi-generated manual compaction", async () => {
		const harness = await createHarness({ withConfiguredAuth: false });
		harnesses.push(harness);
		seedCompactableSession(harness);
		useSummaryStreamFn(harness, "summary from custom stream");

		const result = await harness.session.compact();

		const compactionEntries = harness.sessionManager.getEntries().filter((entry) => entry.type === "compaction");
		expect(result.usage).toEqual(createUsage(10));
		expect(compactionEntries).toHaveLength(1);
		expect(compactionEntries[0]?.type === "compaction" ? compactionEntries[0].usage : undefined).toEqual(
			createUsage(10),
		);
	});

	it("auto-compacts with a custom streamFn when registry auth is absent", async () => {
		const harness = await createHarness({ withConfiguredAuth: false });
		harnesses.push(harness);
		seedCompactableSession(harness);
		const getStreamCallCount = useSummaryStreamFn(harness, "auto summary from custom stream");
		const sessionInternals = harness.session as unknown as SessionWithCompactionInternals;

		await sessionInternals._runAutoCompaction("threshold", false);

		const compactionEntries = harness.sessionManager.getEntries().filter((entry) => entry.type === "compaction");
		const compactionEnd = harness.eventsOfType("compaction_end").at(-1);
		expect(compactionEntries).toHaveLength(1);
		expect(compactionEnd?.result?.estimatedTokensAfter).toBeGreaterThan(0);
		expect(getStreamCallCount()).toBe(1);
	});

	it.each(["cancel", "failure"] as const)(
		"preserves overflow retry intent when auto-compaction ends in %s",
		async (outcome) => {
			const failedEvents: SessionCompactFailedEvent[] = [];
			const harness = await createHarness({
				extensionFactories: [
					(pi) => {
						if (outcome === "cancel") {
							pi.on("session_before_compact", () => ({ cancel: true }));
						}
						pi.on("session_compact_failed", (event) => {
							failedEvents.push(event);
						});
					},
				],
			});
			harnesses.push(harness);
			seedCompactableSession(harness);
			if (outcome === "failure") {
				harness.session.agent.streamFunction = () => {
					throw new Error("summary generator blew up");
				};
			}
			const sessionInternals = harness.session as unknown as SessionWithCompactionInternals;

			await expect(sessionInternals._runAutoCompaction("overflow", true)).resolves.toBe(false);

			expect(harness.eventsOfType("compaction_end").at(-1)).toMatchObject({
				reason: "overflow",
				aborted: outcome === "cancel",
				willRetry: false,
				...(outcome === "failure"
					? { errorMessage: "Context overflow recovery failed: summary generator blew up" }
					: {}),
			});
			expect(failedEvents).toEqual([
				expect.objectContaining({
					type: "session_compact_failed",
					reason: "overflow",
					aborted: outcome === "cancel",
					willRetry: true,
					fromExtension: false,
					...(outcome === "failure"
						? { errorMessage: "Context overflow recovery failed: summary generator blew up" }
						: {}),
				}),
			]);
		},
	);

	it("compacts and resumes after a length stop below the desired output limit", async () => {
		const harness = await createHarness({
			models: [{ id: "faux-1", contextWindow: 10_000, maxTokens: 100 }],
			settings: { compaction: { keepRecentTokens: 1, reserveTokens: 0 } },
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async (event) => ({
						compaction: {
							summary: "overflow compacted",
							firstKeptEntryId: event.preparation.firstKeptEntryId,
							tokensBefore: event.preparation.tokensBefore,
							details: {},
						},
					}));
				},
			],
		});
		harnesses.push(harness);
		harness.setResponses([
			() => fauxAssistantMessage("partial response", { stopReason: "length", timestamp: Date.now() + 10_000 }),
			fauxAssistantMessage("completed response"),
		]);

		await harness.session.prompt("x".repeat(5000));

		expect(harness.faux.state.callCount).toBe(2);
		expect(harness.eventsOfType("compaction_end").at(-1)).toMatchObject({
			reason: "overflow",
			aborted: false,
			willRetry: true,
		});
		expect(harness.session.getLastAssistantText()).toBe("completed response");
	});

	it("does not compact when a length stop reaches the desired output limit", async () => {
		const harness = await createHarness({
			models: [{ id: "faux-1", contextWindow: 1_000_000, maxTokens: 100 }],
		});
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("x".repeat(400), { stopReason: "length" })]);

		await harness.session.prompt("hello");

		expect(harness.faux.state.callCount).toBe(1);
		expect(harness.eventsOfType("compaction_start")).toHaveLength(0);
	});

	it("stops after one compact-and-retry when a second response is also truncated", async () => {
		const harness = await createHarness({
			models: [{ id: "faux-1", contextWindow: 1_000_000, maxTokens: 100 }],
			settings: { compaction: { keepRecentTokens: 1, reserveTokens: 0 } },
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async (event) => ({
						compaction: {
							summary: "overflow compacted",
							firstKeptEntryId: event.preparation.firstKeptEntryId,
							tokensBefore: event.preparation.tokensBefore,
							details: {},
						},
					}));
				},
			],
		});
		harnesses.push(harness);
		harness.setResponses([
			() => fauxAssistantMessage("x".repeat(64), { stopReason: "length", timestamp: Date.now() + 10_000 }),
			() => fauxAssistantMessage("y".repeat(64), { stopReason: "length", timestamp: Date.now() + 10_000 }),
		]);

		await harness.session.prompt("x".repeat(5000));

		expect(harness.faux.state.callCount).toBe(2);
		expect(harness.eventsOfType("compaction_start").filter((event) => event.reason === "overflow")).toHaveLength(1);
		expect(harness.eventsOfType("compaction_end").at(-1)?.errorMessage).toBe(
			"Truncated response recovery failed after one compact-and-retry attempt.",
		);
	});

	it("keeps overflow wording when a repeated length stop fills the context window", async () => {
		const harness = await createHarness({
			models: [{ id: "faux-1", contextWindow: 100, maxTokens: 100 }],
		});
		harnesses.push(harness);
		const sessionInternals = harness.session as unknown as SessionWithCompactionInternals;
		const lengthOverflowMessage = createAssistant(harness, {
			stopReason: "length",
			totalTokens: 100,
			timestamp: Date.now(),
		});
		const runAutoCompactionSpy = vi.spyOn(sessionInternals, "_runAutoCompaction").mockResolvedValue(false);
		const compactionErrors: string[] = [];
		harness.session.subscribe((event) => {
			if (event.type === "compaction_end" && event.errorMessage) {
				compactionErrors.push(event.errorMessage);
			}
		});

		await sessionInternals._checkCompaction(lengthOverflowMessage);
		await sessionInternals._checkCompaction({ ...lengthOverflowMessage, timestamp: Date.now() + 1 });

		expect(runAutoCompactionSpy).toHaveBeenCalledTimes(1);
		expect(compactionErrors).toContain(
			"Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.",
		);
	});

	it("cancels in-progress manual compaction when abortCompaction is called", async () => {
		const harness = await createHarness({
			settings: { compaction: { keepRecentTokens: 1 } },
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async (event) => {
						return await new Promise<{ cancel: true }>((resolve) => {
							event.signal.addEventListener("abort", () => resolve({ cancel: true }), { once: true });
						});
					});
				},
			],
		});
		harnesses.push(harness);

		await harness.session.prompt("one");
		await harness.session.prompt("two");

		const compactPromise = harness.session.compact();
		await new Promise((resolve) => setTimeout(resolve, 0));
		harness.session.abortCompaction();

		await expect(compactPromise).rejects.toThrow("Compaction cancelled");
	});

	it("reserves manual compaction before waiting for the active run to abort", async () => {
		let wakeParent = () => {};
		let sawQueuedMessage = false;
		const harness = await createHarness({
			settings: { compaction: { keepRecentTokens: 1 } },
			extensionFactories: [
				(pi) => {
					wakeParent = () => {
						pi.sendMessage(
							{ customType: "compaction-message", content: "wake during abort", display: true },
							{ deliverAs: "followUp", triggerTurn: true },
						);
					};
					pi.on("session_before_compact", async (event) => ({
						compaction: {
							summary: "manual compacted",
							firstKeptEntryId: event.preparation.firstKeptEntryId,
							tokensBefore: event.preparation.tokensBefore,
							details: {},
						},
					}));
				},
			],
		});
		harnesses.push(harness);
		seedCompactableSession(harness);
		harness.setResponses([
			(context) => {
				sawQueuedMessage = context.messages.some(
					(message) => message.role === "user" && getMessageText(message) === "wake during abort",
				);
				return fauxAssistantMessage("handled queued message");
			},
		]);
		let markAbortStarted = () => {};
		const abortStarted = new Promise<void>((resolve) => {
			markAbortStarted = resolve;
		});
		let releaseAbort = () => {};
		const abortRelease = new Promise<void>((resolve) => {
			releaseAbort = resolve;
		});
		const sessionInternals = harness.session as unknown as { _waitForAgentRunSettlement(): Promise<void> };
		vi.spyOn(sessionInternals, "_waitForAgentRunSettlement").mockImplementation(async () => {
			markAbortStarted();
			await abortRelease;
		});

		const compactPromise = harness.session.compact();
		await abortStarted;
		expect(harness.session.isCompacting).toBe(true);
		wakeParent();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(harness.faux.state.callCount).toBe(0);

		releaseAbort();
		await compactPromise;
		await harness.session.waitForIdle();

		expect(harness.faux.state.callCount).toBe(1);
		expect(sawQueuedMessage).toBe(true);
	});

	it("cancels manual compaction while it is waiting for agent settlement", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		let markSettlementWaitStarted = () => {};
		const settlementWaitStarted = new Promise<void>((resolve) => {
			markSettlementWaitStarted = resolve;
		});
		let releaseSettlementWait = () => {};
		const settlementWaitRelease = new Promise<void>((resolve) => {
			releaseSettlementWait = resolve;
		});
		const sessionInternals = harness.session as unknown as { _waitForAgentRunSettlement(): Promise<void> };
		vi.spyOn(sessionInternals, "_waitForAgentRunSettlement").mockImplementation(async () => {
			markSettlementWaitStarted();
			await settlementWaitRelease;
		});

		const compactPromise = harness.session.compact();
		await settlementWaitStarted;
		expect(harness.session.isCompacting).toBe(true);
		expect(harness.session.isIdle).toBe(false);

		harness.session.abortCompaction();
		releaseSettlementWait();
		await expect(compactPromise).rejects.toThrow("Compaction cancelled");
		expect(harness.session.isCompacting).toBe(false);
		expect(harness.session.isIdle).toBe(true);
	});

	it("queues waking custom messages until manual compaction finishes", async () => {
		let markCompactionStarted = () => {};
		const compactionStarted = new Promise<void>((resolve) => {
			markCompactionStarted = resolve;
		});
		let releaseCompaction = () => {};
		const compactionRelease = new Promise<void>((resolve) => {
			releaseCompaction = resolve;
		});
		let wakeParent = () => {};
		const idleDuringCompaction: boolean[] = [];
		let sawQueuedMessage = false;
		const harness = await createHarness({
			settings: { compaction: { keepRecentTokens: 1 } },
			extensionFactories: [
				(pi) => {
					wakeParent = () => {
						pi.sendMessage(
							{ customType: "compaction-message", content: "wake after compaction", display: true },
							{ deliverAs: "followUp", triggerTurn: true },
						);
					};
					pi.on("session_before_compact", async (event, ctx) => {
						idleDuringCompaction.push(ctx.isIdle());
						markCompactionStarted();
						await compactionRelease;
						return {
							compaction: {
								summary: "manual compacted",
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
		seedCompactableSession(harness);
		harness.setResponses([
			(context) => {
				sawQueuedMessage = context.messages.some(
					(message) => message.role === "user" && getMessageText(message) === "wake after compaction",
				);
				return fauxAssistantMessage("handled queued message");
			},
		]);

		const compactPromise = harness.session.compact();
		expect(harness.session.isIdle).toBe(false);
		let idleResolved = false;
		const idlePromise = harness.session.waitForIdle().then(() => {
			idleResolved = true;
		});
		await compactionStarted;
		wakeParent();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(harness.faux.state.callCount).toBe(0);
		expect(idleDuringCompaction).toEqual([false]);
		expect(idleResolved).toBe(false);

		releaseCompaction();
		await compactPromise;
		await idlePromise;

		expect(harness.faux.state.callCount).toBe(1);
		expect(sawQueuedMessage).toBe(true);
	});

	it("resumes after threshold compaction when only agent-level queued messages exist", async () => {
		vi.useFakeTimers();
		const harness = await createHarness({
			settings: { compaction: { keepRecentTokens: 1 } },
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async (event) => ({
						compaction: {
							summary: "auto compacted",
							firstKeptEntryId: event.preparation.firstKeptEntryId,
							tokensBefore: event.preparation.tokensBefore,
							details: {},
						},
					}));
				},
			],
		});
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
		await harness.session.prompt("first");
		await harness.session.prompt("second");

		harness.session.agent.followUp({
			role: "custom",
			customType: "test",
			content: [{ type: "text", text: "queued custom" }],
			display: false,
			timestamp: Date.now(),
		});

		const sessionInternals = harness.session as unknown as SessionWithCompactionInternals;

		await expect(sessionInternals._runAutoCompaction("threshold", false)).resolves.toBe(true);
	});

	it("does not retry overflow recovery more than once", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		const sessionInternals = harness.session as unknown as SessionWithCompactionInternals;
		const overflowMessage = createAssistant(harness, {
			stopReason: "error",
			errorMessage: "prompt is too long",
			timestamp: Date.now(),
		});
		const runAutoCompactionSpy = vi.spyOn(sessionInternals, "_runAutoCompaction").mockResolvedValue(false);
		const compactionErrors: string[] = [];
		harness.session.subscribe((event) => {
			if (event.type === "compaction_end" && event.errorMessage) {
				compactionErrors.push(event.errorMessage);
			}
		});

		await sessionInternals._checkCompaction(overflowMessage);
		await sessionInternals._checkCompaction({ ...overflowMessage, timestamp: Date.now() + 1 });

		expect(runAutoCompactionSpy).toHaveBeenCalledTimes(1);
		expect(compactionErrors).toContain(
			"Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.",
		);
	});

	it("compacts successful overflow responses without retrying", async () => {
		const harness = await createHarness({
			settings: { compaction: { enabled: true, keepRecentTokens: 1, reserveTokens: 0 } },
			models: [{ id: "faux-1", contextWindow: 1, maxTokens: 100 }],
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async (event) => ({
						compaction: {
							summary: "successful overflow compacted",
							firstKeptEntryId: event.preparation.firstKeptEntryId,
							tokensBefore: event.preparation.tokensBefore,
							details: {},
						},
					}));
				},
			],
		});
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("completed answer")]);

		await expect(harness.session.prompt("hello")).resolves.toBeUndefined();

		const compactionEnd = harness.eventsOfType("compaction_end").at(-1);
		expect(compactionEnd).toMatchObject({
			reason: "overflow",
			aborted: false,
			willRetry: false,
		});
		expect(harness.faux.state.callCount).toBe(1);
	});

	it("does not recover overflows when overflow recovery is disabled", async () => {
		const harness = await createHarness({ settings: { compaction: { enabled: false, overflowRecovery: false } } });
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "prompt is too long" })]);

		await expect(harness.session.prompt("hello")).resolves.toBeUndefined();

		expect(harness.faux.state.callCount).toBe(1);
		expect(harness.eventsOfType("compaction_start")).toHaveLength(0);
	});

	it("does not recover context-limited length stops when overflow recovery is disabled", async () => {
		const harness = await createHarness({
			models: [{ id: "faux-1", contextWindow: 10_000, maxTokens: 100 }],
			settings: { compaction: { enabled: false, overflowRecovery: false } },
		});
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("partial", { stopReason: "length" })]);

		await expect(harness.session.prompt("hello")).resolves.toBeUndefined();

		expect(harness.faux.state.callCount).toBe(1);
		expect(harness.eventsOfType("compaction_start")).toHaveLength(0);
	});

	it("vetoes an oversized overflow retry before public events and preserves queued messages", async () => {
		const compactWillRetry: boolean[] = [];
		const harness = await createHarness({
			settings: { compaction: { keepRecentTokens: 1, reserveTokens: 0 } },
			models: [{ id: "faux-1", contextWindow: 200, maxTokens: 100 }],
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", (event) => {
						return {
							compaction: {
								summary: "x".repeat(1000),
								firstKeptEntryId: event.preparation.firstKeptEntryId,
								tokensBefore: event.preparation.tokensBefore,
								details: {},
							},
						};
					});
					pi.on("session_compact", (event) => {
						compactWillRetry.push(event.willRetry);
					});
				},
			],
		});
		harnesses.push(harness);
		seedCompactableSession(harness);
		harness.session.agent.followUp({
			role: "custom",
			customType: "test",
			content: [{ type: "text", text: "queued recovery" }],
			display: false,
			timestamp: Date.now(),
		});
		const sessionInternals = harness.session as unknown as SessionWithCompactionInternals;

		await expect(sessionInternals._runAutoCompaction("overflow", true)).resolves.toBe(false);

		expect(harness.eventsOfType("compaction_end").at(-1)?.result?.summary).toBe("x".repeat(1000));
		expect(harness.faux.state.callCount).toBe(0);
		expect(compactWillRetry).toEqual([false]);
		expect(harness.eventsOfType("compaction_end").at(-1)).toMatchObject({
			reason: "overflow",
			willRetry: false,
			errorMessage:
				"Context overflow recovery compacted once, but the retained context still exceeds the model context window; not retrying.",
		});
		expect(harness.session.agent.hasQueuedMessages()).toBe(true);
	});

	it("preserves messages queued during a vetoed overflow compaction without continuing", async () => {
		let queuedMessage = false;
		const harness = await createHarness({
			settings: {
				compaction: { enabled: false, overflowRecovery: true, keepRecentTokens: 1, reserveTokens: 0 },
			},
			models: [{ id: "faux-1", contextWindow: 200, maxTokens: 100 }],
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", (event) => {
						if (!queuedMessage) {
							queuedMessage = true;
							pi.sendMessage(
								{ customType: "test", content: "queued during compaction", display: false },
								{ deliverAs: "followUp", triggerTurn: true },
							);
						}
						return {
							compaction: {
								summary: "x".repeat(1000),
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
		seedCompactableSession(harness);
		harness.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "prompt is too long" })]);

		await expect(harness.session.prompt("overflow request")).resolves.toBeUndefined();

		expect(harness.faux.state.callCount).toBe(1);
		expect(harness.session.agent.hasQueuedMessages()).toBe(true);
		expect(harness.eventsOfType("agent_settled")).toHaveLength(1);
	});

	it("does not veto an overflow retry for retained bash output excluded from provider context", async () => {
		const harness = await createHarness({
			settings: { compaction: { keepRecentTokens: 1, reserveTokens: 0 } },
			models: [{ id: "faux-1", contextWindow: 20_000, maxTokens: 100 }],
			initialActiveToolNames: [],
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", (event) => ({
						compaction: {
							summary: "short summary",
							firstKeptEntryId: event.preparation.firstKeptEntryId,
							tokensBefore: event.preparation.tokensBefore,
							details: {},
						},
					}));
				},
			],
		});
		harnesses.push(harness);
		seedCompactableSession(harness);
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

		await expect(sessionInternals._runAutoCompaction("overflow", true)).resolves.toBe(true);

		expect(harness.eventsOfType("compaction_end").at(-1)).toMatchObject({
			reason: "overflow",
			willRetry: true,
			errorMessage: undefined,
		});
		expect(harness.session.getContextUsage()?.tokens ?? Number.POSITIVE_INFINITY).toBeLessThan(20_000);
	});

	it.each(["system prompt", "tool schema"] as const)(
		"includes a huge %s when vetoing overflow retry and does not continue the provider",
		async (overhead) => {
			const hugeTool = createHugeSchemaTool();
			const harness = await createHarness({
				settings: {
					compaction: { enabled: false, overflowRecovery: true, keepRecentTokens: 1, reserveTokens: 0 },
				},
				models: [{ id: "faux-1", contextWindow: 200, maxTokens: 100 }],
				tools: overhead === "tool schema" ? [hugeTool] : undefined,
				initialActiveToolNames: overhead === "tool schema" ? [hugeTool.name] : [],
				extensionFactories: [
					(pi) => {
						if (overhead === "system prompt") {
							pi.on("before_agent_start", (event) => ({
								systemPrompt: `${event.systemPrompt}\n${"x".repeat(1200)}`,
							}));
						}
						pi.on("session_before_compact", (event) => ({
							compaction: {
								summary: "short summary",
								firstKeptEntryId: event.preparation.firstKeptEntryId,
								tokensBefore: event.preparation.tokensBefore,
								details: {},
							},
						}));
					},
				],
			});
			harnesses.push(harness);
			seedCompactableSession(harness);
			harness.setResponses([
				fauxAssistantMessage("", { stopReason: "error", errorMessage: "prompt is too long" }),
				fauxAssistantMessage("unexpected provider continue"),
			]);

			await expect(harness.session.prompt("trigger overflow")).resolves.toBeUndefined();

			const compactionEnd = harness.eventsOfType("compaction_end").at(-1);
			expect(harness.faux.state.callCount).toBe(1);
			expect(harness.getPendingResponseCount()).toBe(1);
			expect(compactionEnd?.result?.estimatedTokensAfter).toBeLessThan(200);
			expect(compactionEnd).toMatchObject({ reason: "overflow", willRetry: false });
			expect(harness.session.getContextUsage()).toMatchObject({ source: "local-estimate" });
			expect(harness.session.getContextUsage()?.tokens ?? 0).toBeGreaterThan(200);
		},
	);

	it("ignores stale pre-compaction assistant usage on pre-prompt checks", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		const sessionInternals = harness.session as unknown as SessionWithCompactionInternals;
		const staleTimestamp = Date.now() - 10_000;
		const staleAssistant = createAssistant(harness, {
			stopReason: "stop",
			totalTokens: 610_000,
			timestamp: staleTimestamp,
		});

		harness.sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: "before compaction" }],
			timestamp: staleTimestamp - 1000,
		});
		harness.sessionManager.appendMessage(staleAssistant);
		const firstKeptEntryId = harness.sessionManager.getEntries()[0]!.id;
		harness.sessionManager.appendCompaction(
			"summary",
			firstKeptEntryId,
			staleAssistant.usage.totalTokens,
			undefined,
			false,
		);
		harness.sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: "after compaction" }],
			timestamp: Date.now(),
		});

		const runAutoCompactionSpy = vi.spyOn(sessionInternals, "_runAutoCompaction").mockResolvedValue(false);

		await sessionInternals._checkCompaction(staleAssistant, false);

		expect(runAutoCompactionSpy).not.toHaveBeenCalled();
	});

	it("triggers threshold compaction for error messages using the last successful usage", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		const sessionInternals = harness.session as unknown as SessionWithCompactionInternals;
		const successfulAssistant = createAssistant(harness, {
			stopReason: "stop",
			totalTokens: 190_000,
			timestamp: Date.now(),
		});
		const errorAssistant = createAssistant(harness, {
			stopReason: "error",
			errorMessage: "529 overloaded",
			timestamp: Date.now() + 1000,
		});
		harness.session.agent.state.messages = [
			{ role: "user", content: [{ type: "text", text: "hello" }], timestamp: Date.now() - 1000 },
			successfulAssistant,
			{ role: "user", content: [{ type: "text", text: "retry" }], timestamp: Date.now() + 500 },
			errorAssistant,
		];

		const runAutoCompactionSpy = vi.spyOn(sessionInternals, "_runAutoCompaction").mockResolvedValue(false);

		await sessionInternals._checkCompaction(errorAssistant);

		expect(runAutoCompactionSpy).toHaveBeenCalledWith("threshold", false);
	});

	it("does not trigger threshold compaction for error messages when no prior usage exists", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		const sessionInternals = harness.session as unknown as SessionWithCompactionInternals;
		const errorAssistant = createAssistant(harness, {
			stopReason: "error",
			errorMessage: "529 overloaded",
			timestamp: Date.now(),
		});
		harness.session.agent.state.messages = [
			{ role: "user", content: [{ type: "text", text: "hello" }], timestamp: Date.now() - 1000 },
			errorAssistant,
		];

		const runAutoCompactionSpy = vi.spyOn(sessionInternals, "_runAutoCompaction").mockResolvedValue(false);

		await sessionInternals._checkCompaction(errorAssistant);

		expect(runAutoCompactionSpy).not.toHaveBeenCalled();
	});

	it("does not trigger threshold compaction when only kept pre-compaction usage exists", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		const sessionInternals = harness.session as unknown as SessionWithCompactionInternals;
		const preCompactionTimestamp = Date.now() - 10_000;
		const keptAssistant = createAssistant(harness, {
			stopReason: "stop",
			totalTokens: 190_000,
			timestamp: preCompactionTimestamp,
		});

		harness.sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: "before compaction" }],
			timestamp: preCompactionTimestamp - 1000,
		});
		harness.sessionManager.appendMessage(keptAssistant);
		const firstKeptEntryId = harness.sessionManager.getEntries()[0]!.id;
		harness.sessionManager.appendCompaction(
			"summary",
			firstKeptEntryId,
			keptAssistant.usage.totalTokens,
			undefined,
			false,
		);

		const errorAssistant = createAssistant(harness, {
			stopReason: "error",
			errorMessage: "529 overloaded",
			timestamp: Date.now(),
		});
		harness.session.agent.state.messages = [
			{ role: "user", content: [{ type: "text", text: "kept user" }], timestamp: preCompactionTimestamp - 1000 },
			keptAssistant,
			{ role: "user", content: [{ type: "text", text: "new prompt" }], timestamp: Date.now() - 500 },
			errorAssistant,
		];

		const runAutoCompactionSpy = vi.spyOn(sessionInternals, "_runAutoCompaction").mockResolvedValue(false);

		await sessionInternals._checkCompaction(errorAssistant);

		expect(runAutoCompactionSpy).not.toHaveBeenCalled();
	});

	it("does not trigger threshold compaction below the threshold or when disabled", async () => {
		const belowThresholdHarness = await createHarness({
			settings: { compaction: { enabled: true, reserveTokens: 1000 } },
			models: [{ id: "faux-1", contextWindow: 200_000 }],
		});
		harnesses.push(belowThresholdHarness);
		const disabledHarness = await createHarness({
			settings: { compaction: { enabled: false } },
			models: [{ id: "faux-1", contextWindow: 2_000_000 }],
		});
		harnesses.push(disabledHarness);

		const belowThresholdInternals = belowThresholdHarness.session as unknown as SessionWithCompactionInternals;
		const disabledInternals = disabledHarness.session as unknown as SessionWithCompactionInternals;
		const belowThresholdSpy = vi.spyOn(belowThresholdInternals, "_runAutoCompaction").mockResolvedValue(false);
		const disabledSpy = vi.spyOn(disabledInternals, "_runAutoCompaction").mockResolvedValue(false);

		await belowThresholdInternals._checkCompaction(
			createAssistant(belowThresholdHarness, { stopReason: "stop", totalTokens: 1_000, timestamp: Date.now() }),
		);
		await disabledInternals._checkCompaction(
			createAssistant(disabledHarness, { stopReason: "stop", totalTokens: 1_000_000, timestamp: Date.now() }),
		);

		expect(belowThresholdSpy).not.toHaveBeenCalled();
		expect(disabledSpy).not.toHaveBeenCalled();
	});
});
