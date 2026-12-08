import { type UIMessage, useChat } from "@ai-sdk/react";
import { useAuth } from "@clerk/clerk-react";
import { useNavigate } from "@tanstack/react-router";
import { TextStreamChatTransport } from "ai";
import { Home, Pencil, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import {
	useConversation,
	useCreateChildQuestion,
	useNodeAncestors,
	useUpdateDefaultModel,
	useUpdateQuestion,
} from "@/hooks/useConversation";
import { DEFAULT_MODEL, MODELS, type ModelId } from "@/lib/constants/models";
import type { Id } from "../../../convex/_generated/dataModel";
import { FlowMiniMap } from "./FlowMiniMap";
import { InputBar } from "./InputBar";
import { MessageList } from "./MessageList";
import { ModelSelector } from "./ModelSelector";
import { QuestionDialog } from "./QuestionDialog";
import { ResizableLayout } from "./ResizableLayout";
import { TreeViewButton } from "./TreeViewButton";

interface ChatInterfaceProps {
	conversationId: Id<"conversations">;
	fromNodeId?: Id<"nodes">;
	question?: string;
}

export function ChatInterface({
	conversationId,
	fromNodeId,
	question,
}: ChatInterfaceProps) {
	const navigate = useNavigate();
	const { getToken } = useAuth();
	const conversation = useConversation(conversationId);
	const ancestors = useNodeAncestors(fromNodeId);
	const updateDefaultModel = useUpdateDefaultModel();
	const createChildQuestion = useCreateChildQuestion();
	const updateQuestion = useUpdateQuestion();
	const [questionDialog, setQuestionDialog] = useState<"child" | "edit">();
	const [responseNodeId, setResponseNodeId] = useState<string>();
	const [saveTimedOut, setSaveTimedOut] = useState(false);

	const [selectedModel, setSelectedModel] = useState<ModelId>(DEFAULT_MODEL);
	useEffect(() => {
		const model = conversation?.defaultModel as ModelId | undefined;
		if (model && Object.hasOwn(MODELS, model)) setSelectedModel(model);
	}, [conversation?.defaultModel]);

	const handleModelChange = (model: ModelId) => {
		setSelectedModel(model);
		void updateDefaultModel({ conversationId, model }).catch(() => {
			// Keep the selected model available locally if saving the preference fails.
		});
	};

	const history = useMemo(() => {
		const messages: UIMessage[] = [];
		for (const node of ancestors ?? []) {
			if (node.userPrompt.trim()) {
				messages.push({
					id: `${node._id}-u`,
					role: "user",
					parts: [{ type: "text", text: node.userPrompt }],
				});
			}
			if (node.assistantResponse.trim()) {
				messages.push({
					id: `${node._id}-a`,
					role: "assistant",
					parts: [{ type: "text", text: node.assistantResponse }],
				});
			}
		}
		return messages;
	}, [ancestors]);

	const transport = useMemo(
		() =>
			new TextStreamChatTransport({
				api: "/api/chat",
				headers: async () => {
					const token = await getToken({ template: "convex" });
					return token
						? new Headers({ Authorization: `Bearer ${token}` })
						: new Headers();
				},
				fetch: async (input, init) => {
					const response = await fetch(input, init);
					if (response.ok) {
						setResponseNodeId(
							response.headers.get("X-Thinkflow-Node-Id") ?? undefined,
						);
					}
					return response;
				},
				body: { conversationId, nodeId: fromNodeId, model: selectedModel },
			}),
		[conversationId, fromNodeId, getToken, selectedModel],
	);

	const { error, messages, sendMessage, setMessages, status } = useChat({
		id: `${conversationId}:${fromNodeId ?? "root"}:${selectedModel}`,
		transport,
	});
	const isLoading = status === "submitted" || status === "streaming";
	const savedNode = conversation?.nodes.find(
		(node) => node._id === responseNodeId && node.assistantResponse.trim(),
	);
	const savedNodeId = savedNode?._id;
	const waitingToSave = Boolean(
		responseNodeId && !savedNodeId && !isLoading && !error && !saveTimedOut,
	);

	// This component is keyed by source node. A stream completed after leaving it cannot navigate the new view.
	useEffect(() => {
		if (isLoading || error || !savedNodeId) return;
		void navigate({
			to: "/chat/$id",
			params: { id: conversationId },
			search: { fromNode: savedNodeId },
		});
	}, [conversationId, error, isLoading, navigate, savedNodeId]);

	useEffect(() => {
		if (!waitingToSave) return;
		const timer = setTimeout(() => setSaveTimedOut(true), 8000);
		return () => clearTimeout(timer);
	}, [waitingToSave]);

	const displayMessages = useMemo(
		() => [...history, ...messages],
		[history, messages],
	);
	const handleSend = (text: string) => {
		setResponseNodeId(undefined);
		setSaveTimedOut(false);
		setMessages([]);
		void sendMessage({ role: "user", parts: [{ type: "text", text }] });
	};

	function openNode(nodeId: string) {
		void navigate({
			to: "/chat/$id",
			params: { id: conversationId },
			search: { fromNode: nodeId },
		});
	}

	const busy = isLoading || waitingToSave;
	const leftPanel = conversation ? (
		<FlowMiniMap
			nodes={conversation.nodes}
			conversationId={conversationId}
			currentNodeId={fromNodeId}
			onNodeClick={openNode}
		/>
	) : null;

	const rightPanel = (
		<div className="flex h-screen flex-col">
			<div className="shrink-0 border-b bg-background/80 px-4 py-2 backdrop-blur-sm">
				<div className="flex items-center justify-between">
					<div className="flex items-center gap-2">
						<SidebarTrigger />
						<Button
							aria-label="Back to dashboard"
							variant="ghost"
							size="icon"
							onClick={() => void navigate({ to: "/" })}
						>
							<Home className="h-4 w-4" />
						</Button>
					</div>
					<ModelSelector
						selectedModel={selectedModel}
						onModelChange={handleModelChange}
						disabled={busy}
					/>
				</div>
				{fromNodeId && question && (
					<div className="flex flex-wrap items-center justify-between gap-2 py-2">
						<h1 className="min-w-0 flex-1 wrap-anywhere text-sm font-semibold">
							{question}
						</h1>
						<div className="flex flex-wrap items-center gap-1">
							<Button
								variant="ghost"
								size="icon"
								aria-label="Edit question"
								onClick={() => setQuestionDialog("edit")}
							>
								<Pencil className="h-4 w-4" />
							</Button>
							<Button
								variant="outline"
								size="sm"
								onClick={() => setQuestionDialog("child")}
							>
								<Plus className="h-4 w-4" /> Subquestion
							</Button>
						</div>
					</div>
				)}
			</div>

			<MessageList
				messages={displayMessages}
				isLoading={isLoading}
				isThinkingModel={MODELS[selectedModel]?.thinking ?? false}
			/>

			<div className="shrink-0 border-t border-border/30 bg-background p-4">
				<div className="mx-auto max-w-3xl space-y-2">
					{error && (
						<p role="alert" className="text-sm text-destructive">
							The response could not be completed. Please try again.
						</p>
					)}
					{waitingToSave && (
						<output className="block text-sm text-muted-foreground">
							Saving response…
						</output>
					)}
					{saveTimedOut && !savedNodeId && (
						<p role="alert" className="text-sm text-destructive">
							The response has not been confirmed as saved. Check the branch
							before sending again.
						</p>
					)}
					<InputBar
						onSend={handleSend}
						isLoading={busy}
						placeholder={
							fromNodeId ? "Explore a new branch with AI" : "Enter a question"
						}
					/>
				</div>
			</div>

			<div className="md:hidden">
				<TreeViewButton conversationId={conversationId} nodeId={fromNodeId} />
			</div>
			{questionDialog && fromNodeId && (
				<QuestionDialog
					title={
						questionDialog === "edit" ? "Edit question" : "New subquestion"
					}
					description={
						questionDialog === "edit"
							? "Update the question shown on this node."
							: "Create a branch under the current question."
					}
					initialQuestion={questionDialog === "edit" ? question : undefined}
					submitLabel={
						questionDialog === "edit" ? "Save question" : "Create subquestion"
					}
					onClose={() => setQuestionDialog(undefined)}
					onSubmit={async (text) => {
						if (questionDialog === "edit") {
							await updateQuestion({ nodeId: fromNodeId, question: text });
						} else {
							const nodeId = await createChildQuestion({
								parentId: fromNodeId,
								question: text,
							});
							openNode(nodeId);
						}
					}}
				/>
			)}
		</div>
	);

	return <ResizableLayout left={leftPanel} right={rightPanel} />;
}
