import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }))

vi.mock('node:dns/promises', () => ({ lookup: lookupMock, default: { lookup: lookupMock } }))

import { probeNetwork } from '../../src/connection/network-probe.js'

beforeEach(() => {
  lookupMock.mockReset()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('probeNetwork', () => {
  it('returns null when the host resolves and the lookup error detail when it does not', async () => {
    lookupMock.mockResolvedValueOnce({ address: '127.0.0.1', family: 4 })
    await expect(probeNetwork('web.whatsapp.com')).resolves.toBeNull()
    lookupMock.mockRejectedValueOnce(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }))
    await expect(probeNetwork('web.whatsapp.com')).resolves.toMatchObject({ errorCode: 'ENOTFOUND' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports EAI_AGAIN when the lookup hangs past the timeout', async () => {
    lookupMock.mockImplementation(() => new Promise<never>(() => undefined))
    const result = probeNetwork('web.whatsapp.com', 1000)
    await vi.advanceTimersByTimeAsync(1000)
    await expect(result).resolves.toMatchObject({ errorCode: 'EAI_AGAIN' })
  })

  it('settles on abort and clears its timeout while the lookup still hangs', async () => {
    lookupMock.mockImplementation(() => new Promise<never>(() => undefined))
    const controller = new AbortController()
    const result = probeNetwork('web.whatsapp.com', 5000, controller.signal)
    expect(vi.getTimerCount()).toBe(1)
    controller.abort()
    await expect(result).resolves.toMatchObject({ errorCode: 'ABORT_ERR' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('skips the lookup when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(probeNetwork('web.whatsapp.com', 5000, controller.signal)).resolves.toMatchObject({
      errorCode: 'ABORT_ERR',
    })
    expect(lookupMock).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
