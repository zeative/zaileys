import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { createMockSocket } from '../_helpers/mock-socket.js'

const { makeWASocketMock, initAuthCredsMock } = vi.hoisted(() => ({
  makeWASocketMock: vi.fn(),
  initAuthCredsMock: vi.fn(() => ({ fake: 'creds' })),
}))

vi.mock('baileys', () => ({
  default: makeWASocketMock,
  makeWASocket: makeWASocketMock,
  initAuthCreds: initAuthCredsMock,
  DisconnectReason: {
    loggedOut: 401,
    forbidden: 403,
    connectionLost: 408,
    multideviceMismatch: 411,
    connectionClosed: 428,
    connectionReplaced: 440,
    badSession: 500,
    unavailableService: 503,
    restartRequired: 515,
    timedOut: 408,
  },
  makeCacheableSignalKeyStore: vi.fn((k: unknown) => k),
  BufferJSON: { replacer: (_k: string, v: unknown) => v, reviver: (_k: string, v: unknown) => v },
}))

vi.mock('../../src/connection/qr-terminal.js', async () => {
  const actual = await vi.importActual<typeof import('../../src/connection/qr-terminal.js')>(
    '../../src/connection/qr-terminal.js',
  )
  return { ...actual, printQrToTerminal: vi.fn(async () => undefined) }
})

import { Client } from '../../src/client/client.js'
import type { AuthStore, AuthStoreBundle } from '../../src/auth/types.js'

interface TrackedAuth extends AuthStoreBundle {
  __wipeSignal: number
  __wipeCreds: number
  __closeSignal: number
}

function memAuth(): TrackedAuth {
  let wipeSignal = 0
  let wipeCreds = 0
  let closeSignal = 0
  const sig: AuthStore = {
    read: async () => ({}),
    write: async () => undefined,
    delete: async () => undefined,
    clear: async () => { wipeSignal += 1 },
    close: async () => { closeSignal += 1 },
  }
  const bundle: TrackedAuth = {
    creds: {
      readCreds: async () => undefined,
      writeCreds: async () => undefined,
      deleteCreds: async () => { wipeCreds += 1 },
    },
    signal: sig,
    get __wipeSignal() { return wipeSignal },
    get __wipeCreds() { return wipeCreds },
    get __closeSignal() { return closeSignal },
  }
  return bundle
}

function boomErr(statusCode: number): Error {
  const e = new Error(`boom ${statusCode}`) as Error & { output?: { statusCode: number } }
  e.output = { statusCode }
  return e
}

const { probeMock, lookupMock } = vi.hoisted(() => ({
  probeMock: vi.fn(async (..._args: unknown[]): Promise<unknown> => null),
  lookupMock: vi.fn(async (): Promise<unknown> => ({ address: '127.0.0.1', family: 4 })),
}))

vi.mock('node:dns/promises', () => ({ lookup: lookupMock, default: { lookup: lookupMock } }))

vi.mock('../../src/connection/network-probe.js', () => ({
  WHATSAPP_HOST: 'web.whatsapp.com',
  probeNetwork: probeMock,
}))

function netErr(code: string): Error {
  const ws = Object.assign(new Error(`getaddrinfo ${code} web.whatsapp.com`), { code })
  return Object.assign(new Error(ws.message), { output: { statusCode: 408 }, data: ws })
}

type Sock = ReturnType<typeof createMockSocket>

function setup(extra: Partial<ConstructorParameters<typeof Client>[0]> = {}) {
  const socks: Sock[] = []
  makeWASocketMock.mockImplementation(() => {
    const s = createMockSocket({ user: { id: 'me' } })
    socks.push(s)
    return s
  })
  const auth = memAuth()
  const backups = { n: 0 }
  auth.creds.backupCreds = async () => { backups.n += 1 }
  const c = new Client({
    auth,
    qrTerminal: false,
    autoConnect: false,
    reconnect: { initialDelayMs: 10, maxDelayMs: 10, jitterFactor: 0, stallThreshold: 3, stalledDelaysMs: [1000] },
    ...extra,
  })
  return { c, auth, socks, backups }
}

async function start(c: Client, socks: Sock[]): Promise<void> {
  const count = socks.length
  void c.connect().catch(() => undefined)
  for (let i = 0; i < 50 && socks.length === count; i++) await vi.advanceTimersByTimeAsync(0)
  expect(socks.length).toBe(count + 1)
}

/** Closes the newest socket without it ever opening, then lets the scheduled reconnect build the next one. */
async function failLatest(socks: Sock[], err: Error, advanceMs: number): Promise<void> {
  const count = socks.length
  socks[count - 1]!.triggerConnectionUpdate({ connection: 'close', lastDisconnect: { error: err } })
  await vi.advanceTimersByTimeAsync(advanceMs)
  expect(socks.length).toBe(count + 1)
}

beforeEach(() => {
  makeWASocketMock.mockReset()
  probeMock.mockReset()
  probeMock.mockResolvedValue(null)
  lookupMock.mockReset()
  lookupMock.mockResolvedValue({ address: '127.0.0.1', family: 4 })
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Client — reconnect escalation', () => {
  it('carries the raw detail on disconnect and reconnecting', async () => {
    const { c, socks } = setup()
    const disconnects: unknown[] = []
    const reconnecting: unknown[] = []
    c.on('disconnect', (e) => disconnects.push(e))
    c.on('reconnecting', (e) => reconnecting.push(e))
    await start(c, socks)
    await failLatest(socks, boomErr(503), 20)
    expect(disconnects[0]).toMatchObject({
      reason: 'unavailable-service',
      willReconnect: true,
      detail: { category: 'server', statusCode: 503, message: 'boom 503' },
    })
    expect(reconnecting[0]).toMatchObject({ attempt: 1, detail: { statusCode: 503 } })
    await c.disconnect()
  })

  it('emits reconnect-stalled exactly once when the slow tiers begin', async () => {
    const { c, socks } = setup()
    const stalled: Array<{ attempts: number; nextDelayMs: number; lastError: { statusCode?: number } }> = []
    c.on('reconnect-stalled', (e) => stalled.push(e))
    await start(c, socks)
    for (let i = 0; i < 3; i++) await failLatest(socks, boomErr(503), 20)
    expect(stalled).toHaveLength(0)
    await failLatest(socks, boomErr(503), 1000)
    await failLatest(socks, boomErr(503), 1000)
    expect(stalled).toHaveLength(1)
    expect(stalled[0]).toMatchObject({ attempts: 3, nextDelayMs: 1000, lastError: { statusCode: 503 } })
    await c.disconnect()
  })

  it('keeps the creds on a logout that ends a stalled run, then clears on a repeat', async () => {
    const { c, auth, socks, backups } = setup()
    const suspected = vi.fn()
    const disconnects: Array<{ reason: string; willReconnect: boolean }> = []
    c.on('logout-suspected', suspected)
    c.on('disconnect', (e) => disconnects.push(e))
    await start(c, socks)
    for (let i = 0; i < 3; i++) await failLatest(socks, boomErr(503), 20)
    socks.at(-1)!.triggerConnectionUpdate({ connection: 'close', lastDisconnect: { error: boomErr(401) } })
    await vi.waitFor(() => expect(c.state).toBe('disconnected'))
    expect(suspected).toHaveBeenCalledWith(expect.objectContaining({ attempts: 3, detail: expect.objectContaining({ statusCode: 401 }) }))
    expect(auth.__wipeCreds).toBe(0)
    expect(auth.__wipeSignal).toBe(0)
    expect(backups.n).toBe(1)
    expect(disconnects.at(-1)).toMatchObject({ reason: 'logged-out', willReconnect: false })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(socks).toHaveLength(4)

    await start(c, socks)
    socks.at(-1)!.triggerConnectionUpdate({ connection: 'close', lastDisconnect: { error: boomErr(401) } })
    await vi.waitFor(() => expect(auth.__wipeCreds).toBe(1))
    expect(suspected).toHaveBeenCalledTimes(1)
    await c.disconnect()
  })

  it('restarts at once on the 515 that follows re-linking after a stalled logout', async () => {
    const { c, auth, socks } = setup()
    const stalled = vi.fn()
    c.on('reconnect-stalled', stalled)
    await start(c, socks)
    for (let i = 0; i < 3; i++) await failLatest(socks, boomErr(503), 20)
    socks.at(-1)!.triggerConnectionUpdate({ connection: 'close', lastDisconnect: { error: boomErr(401) } })
    await vi.waitFor(() => expect(c.state).toBe('disconnected'))
    await start(c, socks)
    socks.at(-1)!.triggerConnectionUpdate({ connection: 'close', lastDisconnect: { error: boomErr(401) } })
    await vi.waitFor(() => expect(auth.__wipeCreds).toBe(1))
    await vi.waitFor(() => expect(c.state).toBe('disconnected'))
    await start(c, socks)
    await failLatest(socks, boomErr(515), 1)
    expect(stalled).not.toHaveBeenCalled()
    await c.disconnect()
  })

  it('a logout without a failure streak still clears as before', async () => {
    const { c, auth, socks } = setup()
    const suspected = vi.fn()
    c.on('logout-suspected', suspected)
    await start(c, socks)
    socks[0]!.triggerConnectionUpdate({ connection: 'close', lastDisconnect: { error: boomErr(401) } })
    await vi.waitFor(() => expect(auth.__wipeCreds).toBe(1))
    expect(suspected).not.toHaveBeenCalled()
    await c.disconnect()
  })

  it('session.keepCredsOnStalledLogout=false restores the old erase', async () => {
    const { c, auth, socks } = setup({ session: { keepCredsOnStalledLogout: false } })
    await start(c, socks)
    for (let i = 0; i < 3; i++) await failLatest(socks, boomErr(503), 20)
    socks.at(-1)!.triggerConnectionUpdate({ connection: 'close', lastDisconnect: { error: boomErr(401) } })
    await vi.waitFor(() => expect(auth.__wipeCreds).toBe(1))
    await c.disconnect()
  })

  it('checks the network before logging in again after a local network fault', async () => {
    const { c, socks } = setup()
    const reconnecting: Array<{ networkDown?: boolean; attempt: number }> = []
    c.on('reconnecting', (e) => reconnecting.push(e))
    await start(c, socks)
    probeMock.mockResolvedValueOnce({ category: 'network', errorCode: 'ENOTFOUND' })
    socks[0]!.triggerConnectionUpdate({ connection: 'close', lastDisconnect: { error: netErr('ENOTFOUND') } })
    await vi.advanceTimersByTimeAsync(15)
    expect(probeMock).toHaveBeenCalledTimes(1)
    expect(socks).toHaveLength(1)
    expect(reconnecting.at(-1)).toMatchObject({ attempt: 2, networkDown: true })
    await vi.advanceTimersByTimeAsync(10)
    expect(probeMock).toHaveBeenCalledTimes(2)
    expect(socks).toHaveLength(2)
    await c.disconnect()
  })

  it('disconnect() during a network check leaves no timers behind', async () => {
    const actual = await vi.importActual<typeof import('../../src/connection/network-probe.js')>(
      '../../src/connection/network-probe.js',
    )
    probeMock.mockImplementation((...args) => actual.probeNetwork(...(args as Parameters<typeof actual.probeNetwork>)))
    lookupMock.mockImplementation(() => new Promise<never>(() => undefined))
    const { c, socks } = setup()
    await start(c, socks)
    socks[0]!.triggerConnectionUpdate({ connection: 'close', lastDisconnect: { error: netErr('ENOTFOUND') } })
    await vi.advanceTimersByTimeAsync(15)
    expect(lookupMock).toHaveBeenCalledTimes(1)
    await c.disconnect()
    expect(c.state).toBe('disconnected')
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(socks).toHaveLength(1)
  })

  it('skips the probe for WhatsApp-side errors and when networkCheck is false', async () => {
    const { c, socks } = setup()
    await start(c, socks)
    await failLatest(socks, boomErr(503), 20)
    expect(probeMock).not.toHaveBeenCalled()
    await c.disconnect()
    const off = setup({ reconnect: { initialDelayMs: 10, jitterFactor: 0, networkCheck: false } })
    await start(off.c, off.socks)
    await failLatest(off.socks, netErr('ENOTFOUND'), 20)
    expect(probeMock).not.toHaveBeenCalled()
    await off.c.disconnect()
  })

  it('keeps reconnecting through a proxy agent even when the host cannot resolve WhatsApp itself', async () => {
    probeMock.mockResolvedValue({ category: 'network', errorCode: 'ENOTFOUND' })
    const { c, socks } = setup({ baileys: { agent: {} as never } })
    await start(c, socks)
    await failLatest(socks, netErr('ECONNREFUSED'), 20)
    expect(probeMock).not.toHaveBeenCalled()
    await c.disconnect()
  })

  it('skips the DNS check when baileys.waWebSocketUrl points the socket at another host', async () => {
    probeMock.mockResolvedValue({ category: 'network', errorCode: 'ENOTFOUND' })
    const { c, socks } = setup({ baileys: { waWebSocketUrl: 'wss://relay.example.test/ws/chat' } })
    await start(c, socks)
    await failLatest(socks, netErr('ENOTFOUND'), 20)
    expect(probeMock).not.toHaveBeenCalled()
    await c.disconnect()
  })
})
