import type { FormEvent } from "react";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";

interface QuestionDialogProps {
	title: string;
	description: string;
	initialQuestion?: string;
	submitLabel: string;
	onClose: () => void;
	onSubmit: (question: string) => Promise<void>;
}

export function QuestionDialog({
	title,
	description,
	initialQuestion = "",
	submitLabel,
	onClose,
	onSubmit,
}: QuestionDialogProps) {
	const fieldId = useId();
	const submitting = useRef(false);
	const [question, setQuestion] = useState(initialQuestion);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState(false);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const text = question.trim();
		if (submitting.current || !text || text.length > 1000) return;
		submitting.current = true;
		setPending(true);
		setError(false);
		try {
			await onSubmit(text);
			onClose();
		} catch {
			setError(true);
		} finally {
			submitting.current = false;
			setPending(false);
		}
	}

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !submitting.current) onClose();
			}}
		>
			<DialogContent showCloseButton={!pending}>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>
				<form className="space-y-4" onSubmit={submit}>
					<div className="space-y-2">
						<label className="text-sm font-medium" htmlFor={fieldId}>
							Question
						</label>
						<Textarea
							id={fieldId}
							value={question}
							onChange={(event) => setQuestion(event.target.value)}
							maxLength={1000}
							required
							disabled={pending}
						/>
					</div>
					{error && (
						<p role="alert" className="text-sm text-destructive">
							Could not save this question. Please try again.
						</p>
					)}
					<DialogFooter>
						<Button
							variant="outline"
							type="button"
							onClick={onClose}
							disabled={pending}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={pending || !question.trim()}>
							{pending ? "Saving…" : submitLabel}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
