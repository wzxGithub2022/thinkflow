import { v } from 'convex/values'
import { mutation, query, type QueryCtx } from './_generated/server'
import type { Doc, Id } from './_generated/dataModel'
import {
  insertQuestion,
  invalid,
  notFound,
  requireOwnedConversation,
  requireOwnedNode,
  requireText,
  requireUserId,
} from './access'
import { ConvexTimer, generateOperationId, logConvexOperation } from './logger'

// Create a new node
export const create = mutation({
  args: {
    conversationId: v.id('conversations'),
    parentId: v.optional(v.id('nodes')),
    userPrompt: v.string(),
    assistantResponse: v.string(),
    model: v.string(),
    tokensUsed: v.number(),
    depth: v.optional(v.number()), // Accepted for compatibility with older clients.
    position: v.object({
      x: v.number(),
      y: v.number(),
    }),
    requestId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const operationId = generateOperationId()
    const timer = new ConvexTimer()
    
    try {
      const { conversationId, parentId, requestId } = args
      const parent = await getChatParent(ctx, conversationId, parentId)
      const nodeId = await ctx.db.insert('nodes', {
        conversationId,
        parentId,
        userPrompt: args.userPrompt,
        assistantResponse: args.assistantResponse,
        model: args.model,
        tokensUsed: args.tokensUsed,
        depth: parent ? parent.depth + 1 : 0,
        position: args.position,
      })
      if (!parent) await ctx.db.patch(conversationId, { rootNodeId: nodeId })
      
      logConvexOperation({
        operation_id: operationId,
        request_id: requestId,
        operation_type: 'mutation',
        operation_name: 'nodes.create',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        conversation_id: args.conversationId,
        document_id: nodeId,
        status: 'success',
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
      
      return nodeId
    } catch (error) {
      logConvexOperation({
        operation_id: operationId,
        request_id: args.requestId,
        operation_type: 'mutation',
        operation_name: 'nodes.create',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        conversation_id: args.conversationId,
        status: 'error',
        error_type: error instanceof Error ? error.name : 'Unknown',
        error_message: error instanceof Error ? error.message : String(error),
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
      throw error
    }
  },
})

export const createChildQuestion = mutation({
  args: { parentId: v.id('nodes'), question: v.string() },
  handler: async (ctx, args) => {
    const { node: parent, conversation } = await requireOwnedNode(ctx, args.parentId)
    const question = requireText(args.question, 'Question', 1000)
    const nodeId = await insertQuestion(ctx, conversation._id, question, parent.depth + 1, parent._id)
    await ctx.db.patch(conversation._id, { lastAccessedAt: Date.now(), lastVisitedNodeId: nodeId })
    return nodeId
  },
})

export const updateQuestion = mutation({
  args: { nodeId: v.id('nodes'), question: v.string() },
  handler: async (ctx, args) => {
    const { node } = await requireOwnedNode(ctx, args.nodeId)
    const question = requireText(args.question, 'Question', 1000)
    await ctx.db.patch(node._id, { question })
  },
})

type ReadContext = Pick<QueryCtx, 'auth' | 'db'>

async function getChatParent(ctx: ReadContext, conversationId: Id<'conversations'>, parentId?: Id<'nodes'>) {
  if (parentId) return (await requireOwnedNode(ctx, parentId, conversationId)).node
  const conversation = await requireOwnedConversation(ctx, conversationId)
  if (conversation.rootNodeId) throw invalid('Select an existing question before continuing this topic.')
  const existingNode = await ctx.db
    .query('nodes')
    .withIndex('conversationId', (q) => q.eq('conversationId', conversationId))
    .first()
  if (existingNode) throw invalid('Select an existing question before continuing this topic.')
  return null
}

async function getAncestorsInternal(ctx: ReadContext, firstNode: Doc<'nodes'>) {
  const ancestors: Doc<'nodes'>[] = []
  const seen = new Set<Id<'nodes'>>()

  let node = firstNode
  for (;;) {
    if (node.conversationId !== firstNode.conversationId || seen.has(node._id)) throw notFound()
    seen.add(node._id)
    ancestors.push(node)
    if (!node.parentId) break
    const parent = await ctx.db.get(node.parentId)
    if (!parent) throw notFound()
    node = parent
  }

  return ancestors.reverse()
}

// Load the context for the authenticated chat target before starting generation.
export const getChatContext = query({
  args: { conversationId: v.id('conversations'), parentId: v.optional(v.id('nodes')) },
  handler: async (ctx, args) => {
    const parent = await getChatParent(ctx, args.conversationId, args.parentId)
    return parent ? getAncestorsInternal(ctx, parent) : []
  },
})

// Get all ancestor nodes (for building context)
export const getAncestors = query({
  args: {
    nodeId: v.optional(v.id('nodes')),
    requestId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const operationId = generateOperationId()
    const timer = new ConvexTimer()
    
    try {
      if (!args.nodeId) {
        await requireUserId(ctx)
        return []
      }
      const { node } = await requireOwnedNode(ctx, args.nodeId)
      const result = await getAncestorsInternal(ctx, node)
      
      logConvexOperation({
        operation_id: operationId,
        request_id: args.requestId,
        operation_type: 'query',
        operation_name: 'nodes.getAncestors',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        document_id: args.nodeId,
        status: 'success',
        records_affected: result.length,
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
      
      return result
    } catch (error) {
      logConvexOperation({
        operation_id: operationId,
        request_id: args.requestId,
        operation_type: 'query',
        operation_name: 'nodes.getAncestors',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        document_id: args.nodeId,
        status: 'error',
        error_type: error instanceof Error ? error.name : 'Unknown',
        error_message: error instanceof Error ? error.message : String(error),
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
      throw error
    }
  },
})

// Get children of a node
export const getChildren = query({
  args: {
    parentId: v.id('nodes'),
    requestId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const operationId = generateOperationId()
    const timer = new ConvexTimer()
    
    try {
      const { node: parent } = await requireOwnedNode(ctx, args.parentId)
      const children = await ctx.db
        .query('nodes')
        .withIndex('parentId', (q) => q.eq('parentId', args.parentId))
        .filter((q) => q.eq(q.field('conversationId'), parent.conversationId))
        .collect()
      
      logConvexOperation({
        operation_id: operationId,
        request_id: args.requestId,
        operation_type: 'query',
        operation_name: 'nodes.getChildren',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        document_id: args.parentId,
        status: 'success',
        records_affected: children.length,
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
      
      return children
    } catch (error) {
      logConvexOperation({
        operation_id: operationId,
        request_id: args.requestId,
        operation_type: 'query',
        operation_name: 'nodes.getChildren',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        document_id: args.parentId,
        status: 'error',
        error_type: error instanceof Error ? error.name : 'Unknown',
        error_message: error instanceof Error ? error.message : String(error),
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
      throw error
    }
  },
})

// Get a single node
export const getNode = query({
  args: {
    nodeId: v.id('nodes'),
    requestId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const operationId = generateOperationId()
    const timer = new ConvexTimer()
    
    try {
      const { node } = await requireOwnedNode(ctx, args.nodeId)
      
      logConvexOperation({
        operation_id: operationId,
        request_id: args.requestId,
        operation_type: 'query',
        operation_name: 'nodes.getNode',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        document_id: args.nodeId,
        status: 'success',
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
      
      return node
    } catch (error) {
      logConvexOperation({
        operation_id: operationId,
        request_id: args.requestId,
        operation_type: 'query',
        operation_name: 'nodes.getNode',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        document_id: args.nodeId,
        status: 'error',
        error_type: error instanceof Error ? error.name : 'Unknown',
        error_message: error instanceof Error ? error.message : String(error),
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
      throw error
    }
  },
})

// Update node position (for React Flow layout persistence)
export const updatePosition = mutation({
  args: {
    nodeId: v.id('nodes'),
    position: v.object({
      x: v.number(),
      y: v.number(),
    }),
    requestId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const operationId = generateOperationId()
    const timer = new ConvexTimer()
    
    try {
      const { nodeId, position } = args
      await requireOwnedNode(ctx, nodeId)
      await ctx.db.patch(nodeId, { position })
      
      logConvexOperation({
        operation_id: operationId,
        request_id: args.requestId,
        operation_type: 'mutation',
        operation_name: 'nodes.updatePosition',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        document_id: nodeId,
        status: 'success',
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
    } catch (error) {
      logConvexOperation({
        operation_id: operationId,
        request_id: args.requestId,
        operation_type: 'mutation',
        operation_name: 'nodes.updatePosition',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        document_id: args.nodeId,
        status: 'error',
        error_type: error instanceof Error ? error.name : 'Unknown',
        error_message: error instanceof Error ? error.message : String(error),
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
      throw error
    }
  },
})

// Update node content after/while streaming
export const updateContent = mutation({
  args: {
    nodeId: v.id('nodes'),
    assistantResponse: v.string(),
    tokensUsed: v.number(),
    model: v.optional(v.string()),
    toolCalls: v.optional(v.array(v.any())),
    toolResults: v.optional(v.array(v.any())),
    requestId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const operationId = generateOperationId()
    const timer = new ConvexTimer()
    
    try {
      const { nodeId, assistantResponse, tokensUsed, model, toolCalls, toolResults } = args
      await requireOwnedNode(ctx, nodeId)
      await ctx.db.patch(nodeId, {
        assistantResponse,
        tokensUsed,
        ...(model !== undefined ? { model } : {}),
        ...(toolCalls !== undefined ? { toolCalls } : {}),
        ...(toolResults !== undefined ? { toolResults } : {}),
      })
      
      logConvexOperation({
        operation_id: operationId,
        request_id: args.requestId,
        operation_type: 'mutation',
        operation_name: 'nodes.updateContent',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        document_id: nodeId,
        status: 'success',
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
    } catch (error) {
      logConvexOperation({
        operation_id: operationId,
        request_id: args.requestId,
        operation_type: 'mutation',
        operation_name: 'nodes.updateContent',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        document_id: args.nodeId,
        status: 'error',
        error_type: error instanceof Error ? error.name : 'Unknown',
        error_message: error instanceof Error ? error.message : String(error),
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
      throw error
    }
  },
})

// Get the full context chain with cumulative tokens
export const getContextChain = query({
  args: {
    nodeId: v.id('nodes'),
    requestId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const operationId = generateOperationId()
    const timer = new ConvexTimer()
    
    try {
      const { node } = await requireOwnedNode(ctx, args.nodeId)
      const ancestors = await getAncestorsInternal(ctx, node)

      let cumulativeTokens = 0
      const chain = ancestors.map((node) => {
        cumulativeTokens += node.tokensUsed
        return {
          ...node,
          cumulativeTokens,
        }
      })

      const result = {
        chain,
        totalTokens: cumulativeTokens,
      }
      
      logConvexOperation({
        operation_id: operationId,
        request_id: args.requestId,
        operation_type: 'query',
        operation_name: 'nodes.getContextChain',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        document_id: args.nodeId,
        status: 'success',
        records_affected: chain.length,
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
      
      return result
    } catch (error) {
      logConvexOperation({
        operation_id: operationId,
        request_id: args.requestId,
        operation_type: 'query',
        operation_name: 'nodes.getContextChain',
        timestamp: Date.now(),
        duration_ms: timer.elapsed(),
        document_id: args.nodeId,
        status: 'error',
        error_type: error instanceof Error ? error.name : 'Unknown',
        error_message: error instanceof Error ? error.message : String(error),
        service_name: 'synapse-convex',
        environment: process.env.NODE_ENV || 'development',
      })
      throw error
    }
  },
})

