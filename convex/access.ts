import { ConvexError } from 'convex/values'
import type { Id } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'

type ReadContext = Pick<QueryCtx, 'auth' | 'db'>

export function notFound() {
  return new ConvexError({ code: 'NOT_FOUND', message: 'Topic or node not found.' })
}

export function invalid(message: string) {
  return new ConvexError({ code: 'VALIDATION', message })
}

export async function requireUserId(ctx: Pick<QueryCtx, 'auth'>, assertedUserId?: string) {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity) {
    throw new ConvexError({ code: 'UNAUTHENTICATED', message: 'Sign in to continue.' })
  }
  if (assertedUserId !== undefined && assertedUserId !== identity.subject) {
    throw notFound()
  }
  return identity.subject
}

export async function getOwnedConversation(ctx: ReadContext, id: Id<'conversations'>) {
  const userId = await requireUserId(ctx)
  const conversation = await ctx.db.get(id)
  return conversation?.userId === userId ? conversation : null
}

export async function requireOwnedConversation(ctx: ReadContext, id: Id<'conversations'>) {
  const conversation = await getOwnedConversation(ctx, id)
  if (!conversation) throw notFound()
  return conversation
}

export async function requireOwnedNode(
  ctx: ReadContext,
  id: Id<'nodes'>,
  expectedConversationId?: Id<'conversations'>,
) {
  const userId = await requireUserId(ctx)
  const node = await ctx.db.get(id)
  if (!node || (expectedConversationId !== undefined && node.conversationId !== expectedConversationId)) {
    throw notFound()
  }
  const conversation = await ctx.db.get(node.conversationId)
  if (!conversation || conversation.userId !== userId) throw notFound()
  return { node, conversation }
}

export function requireText(value: string, label: string, maxLength: number) {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw invalid(`${label} must be between 1 and ${maxLength} characters.`)
  }
  return trimmed
}

export async function insertQuestion(
  ctx: Pick<MutationCtx, 'db'>,
  conversationId: Id<'conversations'>,
  question: string,
  depth: number,
  parentId?: Id<'nodes'>,
) {
  return ctx.db.insert('nodes', {
    conversationId,
    parentId,
    question,
    userPrompt: question,
    assistantResponse: '',
    model: '',
    tokensUsed: 0,
    depth,
    position: { x: depth * 300, y: 0 },
  })
}
