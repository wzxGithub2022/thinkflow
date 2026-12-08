import { useUser } from "@clerk/clerk-react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useConvexAuth } from "convex/react";
import { useEffect, useState } from "react";
import { ChatInterface } from "@/components/chat/ChatInterface";
import { AppSidebar } from "@/components/navigation/AppSidebar";
import { Button } from "@/components/ui/button";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import {
	useConversation,
	useUpdateLastAccessed,
} from "@/hooks/useConversation";
import type { Id } from "../../convex/_generated/dataModel";

export const Route = createFileRoute("/chat/$id")({
	component: ChatPage,
	validateSearch: (search: Record<string, unknown>) => {
		return {
			fromNode:
				typeof search.fromNode === "string" ? search.fromNode : undefined,
		};
	},
});

function ChatPage() {
	const { id } = Route.useParams();
	const { fromNode } = Route.useSearch();
	const { isLoaded, isSignedIn } = useUser();
	const { isAuthenticated, isLoading: isConvexLoading } = useConvexAuth();
	const navigate = useNavigate();
	const conversation = useConversation(id as Id<"conversations">);
	const updateLastAccessed = useUpdateLastAccessed();
	const currentNode = conversation?.nodes.find((node) => node._id === fromNode);
	const currentNodeId = currentNode?._id;
	const hasConversation = Boolean(conversation);
	const [emptyTopicId, setEmptyTopicId] = useState<string>();
	const isLegacyEmptyEntry = emptyTopicId === id;

	useEffect(() => {
		if (isLoaded && !isSignedIn) {
			void navigate({ to: "/" });
		}
	}, [isLoaded, isSignedIn, navigate]);

	useEffect(() => {
		if (!isAuthenticated || !hasConversation || (fromNode && !currentNodeId))
			return;
		void updateLastAccessed({
			conversationId: id as Id<"conversations">,
			nodeId: currentNodeId,
		}).catch(() => {
			// The selected URL remains usable if saving the visit fails.
		});
	}, [
		currentNodeId,
		fromNode,
		hasConversation,
		id,
		isAuthenticated,
		updateLastAccessed,
	]);

	// Restore the last selected node when returning to a topic from the list.
	useEffect(() => {
		if (!conversation) return;
		if (fromNode) {
			setEmptyTopicId(undefined);
			return;
		}
		if (conversation.nodes.length === 0) {
			setEmptyTopicId(id);
			return;
		}
		// For an old empty topic, let the stream finish and select its own first node.
		if (isLegacyEmptyEntry) return;
		const previous = conversation.nodes.find(
			(node) => node._id === conversation.lastVisitedNodeId,
		);
		const target =
			previous ??
			conversation.nodes.reduce((a, b) =>
				a._creationTime > b._creationTime ? a : b,
			);
		if (target) {
			void navigate({
				to: "/chat/$id",
				params: { id },
				search: { fromNode: target._id },
				replace: true,
			});
		}
	}, [conversation, fromNode, id, isLegacyEmptyEntry, navigate]);

	if (
		!isLoaded ||
		isConvexLoading ||
		(isAuthenticated && conversation === undefined)
	) {
		return (
			<div className="flex items-center justify-center h-screen">
				<div className="text-muted-foreground">Loading conversation...</div>
			</div>
		);
	}

	if (!isAuthenticated || !conversation || (fromNode && !currentNode)) {
		return (
			<div className="flex h-screen flex-col items-center justify-center gap-4 text-muted-foreground">
				<p>
					{conversation && fromNode
						? "This question is unavailable."
						: "This topic is unavailable."}
				</p>
				<Button
					variant="outline"
					onClick={() => {
						if (conversation && fromNode) {
							void navigate({
								to: "/chat/$id",
								params: { id },
								search: { fromNode: undefined },
							});
						} else {
							void navigate({ to: "/" });
						}
					}}
				>
					{conversation && fromNode ? "Open topic" : "Back to dashboard"}
				</Button>
			</div>
		);
	}

	if (!fromNode && conversation.nodes.length > 0 && !isLegacyEmptyEntry) {
		return <div className="p-6 text-muted-foreground">Opening question…</div>;
	}

	return (
		<SidebarProvider defaultOpen={false}>
			<AppSidebar />
			<SidebarInset>
				<ChatInterface
					key={`${id}:${currentNodeId ?? "root"}`}
					conversationId={id as Id<"conversations">}
					fromNodeId={currentNodeId}
					question={currentNode?.question ?? currentNode?.userPrompt}
				/>
			</SidebarInset>
		</SidebarProvider>
	);
}
