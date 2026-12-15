import { afterEach, describe, expect, it, vi } from 'vitest'
import { BusinessModule } from '../../src/domain/business.js'
import { GroupModule } from '../../src/domain/group.js'
import type { DomainSocketLike } from '../../src/domain/socket-like.js'
import { decodeAgentUpdate, decodeChatAssignment } from '../../src/events/decoders/business.js'
import { decodeGroupNumberChange } from '../../src/events/decoders/groups.js'
import { loadVoip, resetVoipLoader } from '../../src/client/voip.js'

const sock = (over: Record<string, unknown>) => over as unknown as DomainSocketLike
const GROUP = '123-456@g.us'
const AGENT = { id: 'agent-1', name: 'Rina', deviceId: 3, deleted: false, removed: false, isMe: false }

describe('BusinessModule — agents & chat assignment (Baileys 7.2.2)', () => {
  it('forwards agent and assignment calls', async () => {
    const m = {
      getAgents: vi.fn(async () => [AGENT]),
      getChatAssignment: vi.fn(async () => AGENT),
      getAssignedChats: vi.fn(async () => ['c@s.whatsapp.net']),
      assignChat: vi.fn(async () => undefined),
      unassignChat: vi.fn(async () => undefined),
    }
    const b = new BusinessModule(() => sock(m))
    expect(await b.agents()).toEqual([AGENT])
    expect(await b.chatAssignment('c@s.whatsapp.net')).toEqual(AGENT)
    expect(await b.assignedChats(AGENT)).toEqual(['c@s.whatsapp.net'])
    expect(m.getAssignedChats).toHaveBeenCalledWith(AGENT)
    await b.assignChat('c@s.whatsapp.net', 'agent-1')
    expect(m.assignChat).toHaveBeenCalledWith('c@s.whatsapp.net', 'agent-1')
    await b.unassignChat('c@s.whatsapp.net')
    expect(m.unassignChat).toHaveBeenCalledWith('c@s.whatsapp.net')
  })

  it('throws NOT_CONNECTED without socket', async () => {
    const b = new BusinessModule(() => undefined)
    await expect(b.agents()).rejects.toMatchObject({ code: 'NOT_CONNECTED' })
  })
})

describe('GroupModule — group history (Baileys 7.2.0)', () => {
  it('create keeps the old two-argument call when no option is given', async () => {
    const groupCreate = vi.fn(async () => ({ id: GROUP }))
    const g = new GroupModule(() => sock({ groupCreate }))
    await g.create('Team', ['a@s.whatsapp.net'])
    expect(groupCreate).toHaveBeenCalledWith('Team', ['a@s.whatsapp.net'])
  })

  it('create passes the share-history mode', async () => {
    const groupCreate = vi.fn(async () => ({ id: GROUP }))
    const g = new GroupModule(() => sock({ groupCreate }))
    await g.create('Team', ['a@s.whatsapp.net'], { shareHistory: 'all' })
    expect(groupCreate).toHaveBeenCalledWith('Team', ['a@s.whatsapp.net'], {
      memberShareGroupHistoryMode: 'all_member_share',
    })
  })

  it('shareHistoryMode / shareHistory / importHistory forward', async () => {
    const m = {
      groupMemberShareHistoryMode: vi.fn(async () => undefined),
      sendGroupHistory: vi.fn(async () => ({ sent: 2 })),
      importGroupHistoryBundle: vi.fn(async () => [{ key: { id: 'm1' } }]),
    }
    const g = new GroupModule(() => sock(m))
    await g.shareHistoryMode(GROUP, 'admins')
    expect(m.groupMemberShareHistoryMode).toHaveBeenCalledWith(GROUP, 'admin_share')
    const msgs = [{ key: { id: 'm1' } }] as never
    expect(await g.shareHistory(GROUP, ['b@s.whatsapp.net'], msgs)).toEqual({ sent: 2 })
    expect(m.sendGroupHistory).toHaveBeenCalledWith(GROUP, ['b@s.whatsapp.net'], msgs, undefined)
    expect(await g.importHistory({ key: { id: 'bundle' } } as never)).toHaveLength(1)
  })
})

describe('event decoders', () => {
  it('decodeGroupNumberChange maps modify entries', () => {
    const out = decodeGroupNumberChange({
      id: GROUP,
      action: 'modify',
      author: 'admin@s.whatsapp.net',
      participants: [{ id: '111@lid', phoneNumber: '62811@s.whatsapp.net', username: 'rina' }],
    } as never)
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({
      groupId: GROUP,
      jid: '111@lid',
      phoneNumber: '62811@s.whatsapp.net',
      username: 'rina',
      by: 'admin@s.whatsapp.net',
    })
  })

  it('decodeGroupNumberChange ignores other actions', () => {
    expect(decodeGroupNumberChange({ id: GROUP, action: 'add', participants: [{ id: 'a' }] } as never)).toEqual([])
  })

  it('decodeAgentUpdate normalises fields', () => {
    expect(decodeAgentUpdate({ id: 'agent-1', name: 'Rina', deviceId: 3 })).toEqual({
      ...AGENT,
    })
    expect(decodeAgentUpdate({})).toBeNull()
  })

  it('decodeChatAssignment turns an empty agent into null', () => {
    expect(decodeChatAssignment({ jid: 'c@s.whatsapp.net', agentId: '' })).toEqual({
      jid: 'c@s.whatsapp.net',
      agentId: null,
    })
    expect(decodeChatAssignment({ jid: 'c@s.whatsapp.net', agentId: 'agent-1' })?.agentId).toBe('agent-1')
    expect(decodeChatAssignment({})).toBeNull()
  })
})

describe('loadVoip (optional baileys-voip)', () => {
  afterEach(() => resetVoipLoader())

  it('throws FEATURE_UNAVAILABLE with the install command when the package is missing', async () => {
    const importer = vi.fn(async () => {
      throw new Error("Cannot find package 'baileys-voip'")
    })
    await expect(loadVoip(importer)).rejects.toMatchObject({
      code: 'FEATURE_UNAVAILABLE',
      message: expect.stringContaining('pnpm add baileys-voip node-datachannel'),
    })
  })

  it('loads and caches the module', async () => {
    const mod = { createCallManager: vi.fn() }
    const importer = vi.fn(async () => mod)
    expect(await loadVoip(importer)).toBe(mod)
    await loadVoip(importer)
    expect(importer).toHaveBeenCalledTimes(1)
  })

  it('retries after a failed load', async () => {
    await expect(loadVoip(async () => ({}))).rejects.toMatchObject({ code: 'FEATURE_UNAVAILABLE' })
    const mod = { createCallManager: vi.fn() }
    expect(await loadVoip(async () => mod)).toBe(mod)
  })
})
