import { useNavigate } from "@tanstack/react-router";
import { QuestionDialog } from "@/components/chat/QuestionDialog";
import { useCreateTopic } from "@/hooks/useConversation";

export function CreateTopicDialog({ onClose }: { onClose: () => void }) {
	const createTopic = useCreateTopic();
	const navigate = useNavigate();

	return (
		<QuestionDialog
			title="New topic"
			description="Enter the first question you want to explore."
			submitLabel="Create topic"
			onClose={onClose}
			onSubmit={async (question) => {
				const { conversationId, nodeId } = await createTopic({
					title: question.slice(0, 120),
					question,
				});
				void navigate({
					to: "/chat/$id",
					params: { id: conversationId },
					search: { fromNode: nodeId },
				});
			}}
		/>
	);
}
