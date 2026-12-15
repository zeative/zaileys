import type {
  GroupJoinPayload,
  GroupLeavePayload,
  GroupNumberChangePayload,
  GroupParticipantInfo,
  GroupUpdatePayload,
  MemberTagPayload,
} from '../types.js'

export interface GroupMetadataUpdate {
  id?: string
  subject?: string
  desc?: string
  announce?: boolean
  restrict?: boolean
  ephemeralDuration?: number
}

export interface RawGroupParticipant {
  id: string
  lid?: string
  pn?: string
  phoneNumber?: string
  username?: string
  admin?: 'admin' | 'superadmin' | null
}

export interface GroupParticipantsUpdate {
  id?: string
  author?: string
  authorPn?: string
  authorUsername?: string
  participants: RawGroupParticipant[]
  action: string
}

export interface MemberTagUpdate {
  groupId?: string
  participant?: string
  participantAlt?: string
  label?: string
  messageTimestamp?: number
}

const isNonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0

const pickDefined = (item: GroupMetadataUpdate): GroupUpdatePayload['update'] => {
  const update: GroupUpdatePayload['update'] = {}
  if (typeof item.subject === 'string') update.subject = item.subject
  if (typeof item.desc === 'string') update.description = item.desc
  if (typeof item.announce === 'boolean') update.announce = item.announce
  if (typeof item.restrict === 'boolean') update.restrict = item.restrict
  if (typeof item.ephemeralDuration === 'number') update.ephemeralDuration = item.ephemeralDuration
  return update
}

const mapParticipants = (
  raw: RawGroupParticipant[],
  authorPn: string | undefined,
  authorUsername: string | undefined,
): GroupParticipantInfo[] =>
  raw
    .filter((p): p is RawGroupParticipant => isNonEmpty(p?.id))
    .map((p) => {
      const info: GroupParticipantInfo = { jid: p.id }
      const alt = p.lid ?? p.pn ?? p.phoneNumber
      if (isNonEmpty(alt)) info.participantAlt = alt
      if (isNonEmpty(authorPn)) info.authorPn = authorPn
      if (isNonEmpty(authorUsername)) info.authorUsername = authorUsername
      info.isAdmin = p.admin === 'admin' || p.admin === 'superadmin'
      return info
    })

export const decodeGroupUpdate = (item: GroupMetadataUpdate): GroupUpdatePayload | null => {
  if (!isNonEmpty(item?.id)) return null
  return { groupId: item.id, update: pickDefined(item), timestamp: Date.now() }
}

export const decodeMemberTag = (item: MemberTagUpdate): MemberTagPayload | null => {
  if (!isNonEmpty(item?.groupId) || !isNonEmpty(item?.participant)) return null
  const payload: MemberTagPayload = {
    groupId: item.groupId,
    participant: item.participant,
    label: typeof item.label === 'string' ? item.label : '',
    timestamp: typeof item.messageTimestamp === 'number' ? item.messageTimestamp : Date.now(),
  }
  if (isNonEmpty(item.participantAlt)) payload.participantAlt = item.participantAlt
  return payload
}

const JOIN_ACTIONS = new Set(['add', 'invite', 'invite-link'])
const LEAVE_ACTIONS = new Set(['remove', 'leave'])

export const decodeGroupJoin = (item: GroupParticipantsUpdate): GroupJoinPayload | null => {
  if (!isNonEmpty(item?.id)) return null
  if (!JOIN_ACTIONS.has(item.action)) return null
  if (!Array.isArray(item.participants) || item.participants.length === 0) return null
  const participants = mapParticipants(item.participants, item.authorPn, item.authorUsername)
  if (participants.length === 0) return null
  const payload: GroupJoinPayload = {
    groupId: item.id,
    participants,
    action: item.action as GroupJoinPayload['action'],
    timestamp: Date.now(),
  }
  if (isNonEmpty(item.author)) payload.by = item.author
  return payload
}

export const decodeGroupLeave = (item: GroupParticipantsUpdate): GroupLeavePayload | null => {
  if (!isNonEmpty(item?.id)) return null
  if (!LEAVE_ACTIONS.has(item.action)) return null
  if (!Array.isArray(item.participants) || item.participants.length === 0) return null
  const participants = mapParticipants(item.participants, item.authorPn, item.authorUsername)
  if (participants.length === 0) return null
  const payload: GroupLeavePayload = {
    groupId: item.id,
    participants,
    action: item.action as GroupLeavePayload['action'],
    timestamp: Date.now(),
  }
  if (isNonEmpty(item.author)) payload.by = item.author
  return payload
}

/** Baileys reports a number change as action `modify`, one entry per changed member. */
export const decodeGroupNumberChange = (item: GroupParticipantsUpdate): GroupNumberChangePayload[] => {
  if (!isNonEmpty(item?.id) || item.action !== 'modify' || !Array.isArray(item.participants)) return []
  const groupId = item.id
  const timestamp = Date.now()
  return item.participants
    .filter((p): p is RawGroupParticipant => isNonEmpty(p?.id))
    .map((p) => {
      const payload: GroupNumberChangePayload = { groupId, jid: p.id, timestamp }
      if (isNonEmpty(p.phoneNumber ?? p.pn)) payload.phoneNumber = (p.phoneNumber ?? p.pn) as string
      if (isNonEmpty(p.lid)) payload.lid = p.lid
      if (isNonEmpty(p.username)) payload.username = p.username
      if (isNonEmpty(item.author)) payload.by = item.author
      return payload
    })
}
