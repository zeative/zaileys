import type { AgentUpdatePayload, ChatAssignmentPayload } from '../types.js'

const isNonEmpty = (value: unknown): value is string => typeof value === 'string' && value.length > 0

export const decodeAgentUpdate = (raw: unknown): AgentUpdatePayload | null => {
  const item = raw as Partial<AgentUpdatePayload> | undefined
  if (!isNonEmpty(item?.id)) return null
  return {
    id: item.id,
    name: typeof item.name === 'string' ? item.name : '',
    deviceId: typeof item.deviceId === 'number' ? item.deviceId : -1,
    deleted: item.deleted === true,
    removed: item.removed === true,
    isMe: item.isMe === true,
  }
}

export const decodeChatAssignment = (raw: unknown): ChatAssignmentPayload | null => {
  const item = raw as { jid?: unknown; agentId?: unknown } | undefined
  if (!isNonEmpty(item?.jid)) return null
  return { jid: item.jid, agentId: isNonEmpty(item.agentId) ? item.agentId : null }
}
