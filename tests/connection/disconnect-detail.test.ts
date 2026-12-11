import { describe, expect, it } from 'vitest'
import {
  extractDisconnectDetail,
  isLocalNetworkCode,
  sanitizeDisconnectMessage,
} from '../../src/connection/disconnect-detail.js'

function boom(statusCode: number, message: string, data?: unknown): Error {
  return Object.assign(new Error(message), { output: { statusCode }, data })
}

describe('extractDisconnectDetail', () => {
  it('keeps the raw status and the wrapped socket error code', () => {
    const ws = Object.assign(new Error('getaddrinfo ENOTFOUND web.whatsapp.com'), { code: 'ENOTFOUND' })
    expect(extractDisconnectDetail(boom(408, 'getaddrinfo ENOTFOUND web.whatsapp.com', ws))).toEqual({
      category: 'network',
      statusCode: 408,
      errorName: 'Error',
      errorCode: 'ENOTFOUND',
      message: 'getaddrinfo ENOTFOUND web.whatsapp.com',
    })
  })

  it('reports an unmapped Connection Failure with its WhatsApp reason instead of a bare unknown', () => {
    const d = extractDisconnectDetail(boom(463, 'Connection Failure', { reason: '463' }))
    expect(d).toMatchObject({ category: 'unknown', statusCode: 463, errorCode: '463' })
  })

  it('categorises server, session and network statuses', () => {
    expect(extractDisconnectDetail(boom(503, 'Stream Errored')).category).toBe('server')
    expect(extractDisconnectDetail(boom(429, 'rate')).category).toBe('server')
    expect(extractDisconnectDetail(boom(401, 'Connection Failure')).category).toBe('session')
    expect(extractDisconnectDetail(boom(428, 'Connection Closed')).category).toBe('network')
  })

  it('reads a code from error.cause', () => {
    const err = Object.assign(new Error('fetch failed'), { cause: { code: 'EAI_AGAIN' } })
    expect(extractDisconnectDetail(err)).toMatchObject({ category: 'network', errorCode: 'EAI_AGAIN' })
  })

  it('returns unknown for missing or non-object errors', () => {
    expect(extractDisconnectDetail(undefined)).toEqual({ category: 'unknown' })
    expect(extractDisconnectDetail('boom')).toEqual({ category: 'unknown' })
  })
})

describe('sanitizeDisconnectMessage', () => {
  it('masks JIDs and phone numbers', () => {
    const out = sanitizeDisconnectMessage('conflict for 6281234567890@s.whatsapp.net from +62 812-3456-7890')
    expect(out).not.toMatch(/\d{6,}/)
    expect(out).toContain('<jid>')
    expect(out).toContain('<num>')
  })

  it('caps the length at 200 characters', () => {
    expect(sanitizeDisconnectMessage('x'.repeat(500))).toHaveLength(200)
  })

  it('bounds the work on a huge message before masking it', () => {
    const started = performance.now()
    const out = sanitizeDisconnectMessage('x'.repeat(100_000))
    expect(out).toHaveLength(200)
    expect(performance.now() - started).toBeLessThan(250)
  })

  it('drops a number cut in half by the masking window instead of leaking its digits', () => {
    const jids = '1234567890@s.whatsapp.net '.repeat(30)
    const out = sanitizeDisconnectMessage(`${jids}abcdefghijklmn 6281234567890 ${'z'.repeat(50)}`)
    expect(out).toContain('<jid>')
    expect(out).not.toContain('62812')
  })
})

describe('isLocalNetworkCode', () => {
  it('only matches host-side network failures', () => {
    expect(isLocalNetworkCode('ENOTFOUND')).toBe(true)
    expect(isLocalNetworkCode('ENETUNREACH')).toBe(true)
    expect(isLocalNetworkCode('ECONNRESET')).toBe(false)
    expect(isLocalNetworkCode(undefined)).toBe(false)
  })
})
