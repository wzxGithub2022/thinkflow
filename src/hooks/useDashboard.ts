import { useConvexAuth, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";

export function useDashboardStats(userId: string | null | undefined) {
	const { isAuthenticated } = useConvexAuth();
	return useQuery(
		api.dashboard.getDashboardStats,
		isAuthenticated && userId ? { userId } : "skip",
	);
}

export function useSearchConversations(
	userId: string | null | undefined,
	searchQuery: string,
) {
	const { isAuthenticated } = useConvexAuth();
	return useQuery(
		api.dashboard.searchConversations,
		isAuthenticated && userId && searchQuery.trim()
			? { userId, searchQuery: searchQuery.trim() }
			: "skip",
	);
}

export function useRecentConversations(
	userId: string | null | undefined,
	limit = 3,
) {
	const { isAuthenticated } = useConvexAuth();
	return useQuery(
		api.dashboard.getRecentConversationsWithPreview,
		isAuthenticated && userId ? { userId, limit } : "skip",
	);
}
