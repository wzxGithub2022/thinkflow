import { anthropic } from "@ai-sdk/anthropic";
import { google } from "@ai-sdk/google";
import { openai } from "@ai-sdk/openai";
import { xai } from "@ai-sdk/xai";
import { createFileRoute } from "@tanstack/react-router";
import { type LanguageModel, streamText } from "ai";
import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { z } from "zod";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { SYSTEM_PROMPT } from "../lib/constants";
import {
	DEFAULT_MODEL,
	MODELS,
	type ModelId,
	type ModelProvider,
} from "../lib/constants/models";
import {
	type ChatRequestLog,
	generateRequestId,
	logger,
	Timer,
} from "../lib/logger";
import { calculateTotalTokens, type TokenUsage } from "../lib/tokens";

/**
 * Convex HTTP client for server-side database operations
 */
const CONVEX_URL = import.meta.env.VITE_CONVEX_URL || "";
if (!CONVEX_URL) {
	throw new Error("VITE_CONVEX_URL environment variable is not set");
}
const chatInput = z.object({
	conversationId: z.string().min(1).max(128),
	nodeId: z.string().min(1).max(128).optional(),
	model: z.string().max(128).optional(),
	messages: z.array(z.unknown()).min(1),
});

const latestMessage = z.object({
	role: z.literal("user"),
	parts: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});

function chatError(status: number, error: string, requestId: string) {
	return Response.json({ error, request_id: requestId }, { status });
}

/**
 * Get the appropriate model instance based on provider and model ID
 */
function getModelInstance(modelId: ModelId): LanguageModel {
	const config = MODELS[modelId];
	if (!config) {
		return openai(DEFAULT_MODEL);
	}

	const provider = config.provider as ModelProvider;

	switch (provider) {
		case "openai":
			return openai(modelId);
		case "anthropic":
			return anthropic(modelId);
		case "xai":
			return xai(modelId);
		case "google":
			return google(modelId);
		default:
			return openai(modelId);
	}
}

/**
 * API route for handling chat requests with streaming responses
 * Fetches conversation context, streams model responses, and saves to database
 */
export const Route = createFileRoute("/api/chat")({
	server: {
		handlers: {
			POST: async ({ request }) => {
				// Initialize request tracking
				const requestId = generateRequestId();
				const timer = new Timer();
				const logContext: Partial<ChatRequestLog> = {
					request_id: requestId,
					timestamp: Date.now(),
					service_name: "synapse-api",
					environment: import.meta.env.DEV ? "development" : "production",
					vite_mode: import.meta.env.MODE,
					streaming: true,
				};

				try {
					const token = request.headers
						.get("authorization")
						?.match(/^Bearer (\S+)$/i)?.[1];
					if (!token) return chatError(401, "Sign in to continue.", requestId);
					// Convex validates the Clerk token. Each request carries its own identity.
					const convexClient = new ConvexHttpClient(CONVEX_URL);
					convexClient.setAuth(token);
					const body = chatInput.safeParse(
						await request.json().catch(() => null),
					);
					if (!body.success)
						return chatError(400, "Invalid chat request.", requestId);
					const {
						messages: incomingMessages,
						nodeId: inputNodeId,
						conversationId: inputConversationId,
						model: requestedModel,
					} = body.data;
					const nodeId = inputNodeId as Id<"nodes"> | undefined;
					const conversationId = inputConversationId as Id<"conversations">;

					// Validate and use the requested model, or fall back to default
					const modelId: ModelId =
						requestedModel && Object.hasOwn(MODELS, requestedModel)
							? (requestedModel as ModelId)
							: DEFAULT_MODEL;

					const modelConfig = MODELS[modelId];

					// Add model info to log context
					logContext.model = modelId;
					logContext.model_provider = modelConfig.provider;
					logContext.conversation_id = conversationId;
					logContext.parent_node_id = nodeId;

					// Extract the latest user message
					const lastMessage = latestMessage.safeParse(incomingMessages.at(-1));
					if (!lastMessage.success)
						return chatError(400, "A user message is required.", requestId);
					const prompt = lastMessage.data.parts
						.filter((part) => part.type === "text")
						.map((part) => part.text ?? "")
						.join("")
						.trim();
					if (!prompt || prompt.length > 16000) {
						return chatError(
							400,
							"Enter a message of up to 16,000 characters.",
							requestId,
						);
					}

					logContext.prompt_length = prompt.length;

					// 1. Fetch context from Convex if nodeId exists
					timer.mark("convex_query_start");
					const ancestors = await convexClient.query(api.nodes.getChatContext, {
						conversationId,
						parentId: nodeId,
					});
					timer.mark("convex_query_end");

					logContext.ancestor_count = ancestors.length;
					logContext.convex_query_duration_ms = timer.duration(
						"convex_query_start",
						"convex_query_end",
					);

					// 2. Build messages array
					const messages: Array<{
						role: "user" | "assistant";
						content: string;
					}> = [];

					// Add ancestor context
					for (const ancestor of ancestors) {
						if (ancestor.userPrompt)
							messages.push({ role: "user", content: ancestor.userPrompt });
						if (ancestor.assistantResponse)
							messages.push({
								role: "assistant",
								content: ancestor.assistantResponse,
							});
						if (
							ancestor.question &&
							ancestor.question !== ancestor.userPrompt
						) {
							messages.push({
								role: "user",
								content: `Updated question: ${ancestor.question}`,
							});
						}
					}

					// Add new prompt
					messages.push({ role: "user", content: prompt });

					// 3. Calculate node position for the tree layout
					const depth = nodeId ? ancestors.length : 0;
					const position = {
						x: depth * 300,
						y: Math.random() * 100,
					};

					logContext.depth = depth;
					logContext.is_fork = Boolean(nodeId);
					logContext.is_root = !nodeId;

					// Bind this request to a specific saved node before starting generation.
					const newNodeId = await convexClient.mutation(api.nodes.create, {
						conversationId,
						parentId: nodeId,
						userPrompt: prompt,
						assistantResponse: "",
						model: modelId,
						tokensUsed: 0,
						depth,
						position,
					});

					// Get the model instance based on provider
					const modelInstance = getModelInstance(modelId);

					timer.mark("model_request_start");

					const result = streamText({
						model: modelInstance,
						system: SYSTEM_PROMPT,
						messages,
						maxOutputTokens: 4096,
						temperature: modelConfig.thinking ? undefined : 0.7, // Thinking models often don't support temperature
						async onFinish({ text, usage, response }) {
							try {
								timer.mark("model_complete");

								// Extract tool data from response if available
								const responseData = response as unknown as {
									toolCalls?: unknown[];
									toolResults?: unknown[];
								};
								const toolCalls = responseData.toolCalls || undefined;
								const toolResults = responseData.toolResults || undefined;

								// Calculate total tokens including thinking tokens for thinking models
								const tokenData = calculateTotalTokens(
									usage as TokenUsage,
									modelConfig,
								);

								// Update log context with response data
								logContext.response_length = text.length;
								logContext.tokens_prompt = tokenData.prompt;
								logContext.tokens_completion = tokenData.completion;
								logContext.tokens_thinking = tokenData.thinking || undefined;
								logContext.tokens_total = tokenData.total;

								timer.mark("convex_mutation_start");
								// Final patch with complete text, token usage, and tool data
								await convexClient.mutation(api.nodes.updateContent, {
									nodeId: newNodeId,
									assistantResponse: text,
									tokensUsed: tokenData.total,
									model: modelId,
									toolCalls,
									toolResults,
								});

								// Update last accessed time
								await convexClient.mutation(
									api.conversations.updateLastAccessed,
									{
										conversationId,
									},
								);
								timer.mark("convex_mutation_end");

								logContext.convex_mutation_duration_ms = timer.duration(
									"convex_mutation_start",
									"convex_mutation_end",
								);
								logContext.duration_ms = timer.elapsed();
								logContext.status = "success";
								logContext.node_id = newNodeId;

								// Emit wide event log
								logger.logChatRequest(logContext as ChatRequestLog);
							} catch (error) {
								logContext.status = "error";
								logContext.duration_ms = timer.elapsed();
								logContext.error_type =
									error instanceof Error ? error.name : "Unknown";
								logContext.error_message =
									error instanceof Error ? error.message : String(error);
								logContext.error_stack =
									error instanceof Error ? error.stack : undefined;

								logger.logChatRequest(logContext as ChatRequestLog);
								throw new Error("Could not save the generated answer.");
							}
						},
					});

					return result.toTextStreamResponse({
						headers: { "X-Thinkflow-Node-Id": newNodeId },
					});
				} catch (error) {
					if (
						error instanceof ConvexError &&
						typeof error.data === "object" &&
						error.data !== null &&
						"code" in error.data
					) {
						if (error.data.code === "UNAUTHENTICATED")
							return chatError(401, "Sign in to continue.", requestId);
						if (error.data.code === "NOT_FOUND")
							return chatError(
								404,
								"Topic or question unavailable.",
								requestId,
							);
						if (error.data.code === "VALIDATION")
							return chatError(
								400,
								"Select a valid question to continue.",
								requestId,
							);
					}
					logContext.status = "error";
					logContext.duration_ms = timer.elapsed();
					logContext.error_type =
						error instanceof Error ? error.name : "Unknown";
					logContext.error_message =
						error instanceof Error ? error.message : String(error);
					logContext.error_stack =
						error instanceof Error ? error.stack : undefined;

					// Log the error with full context
					logger.logChatRequest(logContext as ChatRequestLog);

					return chatError(500, "Could not complete this message.", requestId);
				}
			},
		},
	},
});
