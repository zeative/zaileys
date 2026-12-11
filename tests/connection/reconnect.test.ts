import { describe, expect, it, vi } from 'vitest'
import type { DisconnectReasonDomain } from '../../src/connection/disconnect-reason.js'
import { ZaileysConnectionError } from '../../src/connection/errors.js'
import { createReconnectStrategy } from '../../src/connection/reconnect.js'

const NON_FATAL: DisconnectReasonDomain[] = [
  'restart-required',
  'bad-session',
  'connection-closed',
  'connection-lost',
  'multi-device-mismatch',
  'unavailable-service',
  'unknown',
]

const FATAL: DisconnectReasonDomain[] = ['logged-out', 'connection-replaced', 'forbidden']

const noJitter = () => 0.5

describe('createReconnectStrategy — backoff growth', () => {
  it('attempt 1 yields initialDelayMs', () => {
    const s = createReconnectStrategy({ initialDelayMs: 1000, maxDelayMs: 60000, jitterFactor: 0 })
    expect(s.next('connection-lost')).toEqual({ attempt: 1, delayMs: 1000 })
  })

  it('attempt 2 doubles to 2000', () => {
    const s = createReconnectStrategy({ initialDelayMs: 1000, maxDelayMs: 60000, jitterFactor: 0 })
    s.next('connection-lost')
    expect(s.next('connection-lost')).toEqual({ attempt: 2, delayMs: 2000 })
  })

  it('attempt 3 doubles to 4000', () => {
    const s = createReconnectStrategy({ initialDelayMs: 1000, maxDelayMs: 60000, jitterFactor: 0 })
    s.next('connection-lost')
    s.next('connection-lost')
    expect(s.next('connection-lost')).toEqual({ attempt: 3, delayMs: 4000 })
  })

  it('produces 1000-2000-4000-8000-16000-32000 sequence', () => {
    const s = createReconnectStrategy({ initialDelayMs: 1000, maxDelayMs: 60000, jitterFactor: 0 })
    const seq = [1, 2, 3, 4, 5, 6].map(() => s.next('connection-lost')?.delayMs)
    expect(seq).toEqual([1000, 2000, 4000, 8000, 16000, 32000])
  })

  it('caps at maxDelayMs once base exceeds cap', () => {
    const s = createReconnectStrategy({ initialDelayMs: 1000, maxDelayMs: 60000, jitterFactor: 0 })
    for (let i = 0; i < 6; i++) s.next('connection-lost')
    expect(s.next('connection-lost')?.delayMs).toBe(60000)
    expect(s.next('connection-lost')?.delayMs).toBe(60000)
    expect(s.next('connection-lost')?.delayMs).toBe(60000)
  })

  it('uses custom initialDelayMs', () => {
    const s = createReconnectStrategy({ initialDelayMs: 500, maxDelayMs: 60000, jitterFactor: 0 })
    expect(s.next('connection-lost')?.delayMs).toBe(500)
    expect(s.next('connection-lost')?.delayMs).toBe(1000)
    expect(s.next('connection-lost')?.delayMs).toBe(2000)
  })

  it('attempt counter exposed via attempts getter', () => {
    const s = createReconnectStrategy({ jitterFactor: 0 })
    expect(s.attempts).toBe(0)
    s.next('connection-lost')
    expect(s.attempts).toBe(1)
    s.next('connection-lost')
    expect(s.attempts).toBe(2)
  })

  it('initialDelayMs greater than maxDelayMs clamps first delay', () => {
    const s = createReconnectStrategy({ initialDelayMs: 100000, maxDelayMs: 5000, jitterFactor: 0 })
    expect(s.next('connection-lost')?.delayMs).toBe(5000)
  })
})

describe('createReconnectStrategy — jitter math', () => {
  it('jitter 0.2 with random()=0.5 produces no change', () => {
    const s = createReconnectStrategy(
      { initialDelayMs: 1000, maxDelayMs: 60000, jitterFactor: 0.2 },
      { random: noJitter },
    )
    expect(s.next('connection-lost')?.delayMs).toBe(1000)
  })

  it('jitter 0.2 with random()=0 yields base * 0.8', () => {
    const s = createReconnectStrategy(
      { initialDelayMs: 1000, maxDelayMs: 60000, jitterFactor: 0.2 },
      { random: () => 0 },
    )
    expect(s.next('connection-lost')?.delayMs).toBe(800)
  })

  it('jitter 0.2 with random()=1 yields base * 1.2', () => {
    const s = createReconnectStrategy(
      { initialDelayMs: 1000, maxDelayMs: 60000, jitterFactor: 0.2 },
      { random: () => 1 },
    )
    expect(s.next('connection-lost')?.delayMs).toBe(1200)
  })

  it('jitter 0.5 with random()=0 yields base * 0.5', () => {
    const s = createReconnectStrategy(
      { initialDelayMs: 1000, maxDelayMs: 60000, jitterFactor: 0.5 },
      { random: () => 0 },
    )
    expect(s.next('connection-lost')?.delayMs).toBe(500)
  })

  it('jitter 0.5 with random()=1 yields base * 1.5', () => {
    const s = createReconnectStrategy(
      { initialDelayMs: 1000, maxDelayMs: 60000, jitterFactor: 0.5 },
      { random: () => 1 },
    )
    expect(s.next('connection-lost')?.delayMs).toBe(1500)
  })

  it('jitter never pushes delay beyond maxDelayMs', () => {
    const s = createReconnectStrategy(
      { initialDelayMs: 60000, maxDelayMs: 60000, jitterFactor: 0.2 },
      { random: () => 1 },
    )
    expect(s.next('connection-lost')?.delayMs).toBe(60000)
  })

  it('default Math.random produces delay within ±20% of base', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.75)
    const s = createReconnectStrategy({ initialDelayMs: 1000, maxDelayMs: 60000, jitterFactor: 0.2 })
    const decision = s.next('connection-lost')
    expect(decision?.delayMs).toBe(1100)
    vi.restoreAllMocks()
  })

  it('determinism: same seeded RNG yields identical sequence', () => {
    const seq1 = (() => {
      const s = createReconnectStrategy({ jitterFactor: 0.2 }, { random: () => 0.3 })
      return [1, 2, 3].map(() => s.next('connection-lost')?.delayMs)
    })()
    const seq2 = (() => {
      const s = createReconnectStrategy({ jitterFactor: 0.2 }, { random: () => 0.3 })
      return [1, 2, 3].map(() => s.next('connection-lost')?.delayMs)
    })()
    expect(seq1).toEqual(seq2)
  })
})

describe('createReconnectStrategy — fatal short-circuit', () => {
  for (const reason of FATAL) {
    it(`fatal "${reason}" returns null at attempt 0 without incrementing counter`, () => {
      const s = createReconnectStrategy({ jitterFactor: 0 })
      expect(s.next(reason)).toBeNull()
      expect(s.attempts).toBe(0)
    })

    it(`fatal "${reason}" returns null after prior non-fatal call, preserving prior counter`, () => {
      const s = createReconnectStrategy({ jitterFactor: 0 })
      s.next('connection-lost')
      expect(s.attempts).toBe(1)
      expect(s.next(reason)).toBeNull()
      expect(s.attempts).toBe(1)
    })
  }
})

describe('createReconnectStrategy — maxAttempts cap', () => {
  it('cap=3 yields exactly 3 decisions then null', () => {
    const s = createReconnectStrategy({ maxAttempts: 3, jitterFactor: 0 })
    expect(s.next('connection-lost')?.attempt).toBe(1)
    expect(s.next('connection-lost')?.attempt).toBe(2)
    expect(s.next('connection-lost')?.attempt).toBe(3)
    expect(s.next('connection-lost')).toBeNull()
    expect(s.next('connection-lost')).toBeNull()
  })

  it('cap=1 yields 1 then null', () => {
    const s = createReconnectStrategy({ maxAttempts: 1, jitterFactor: 0 })
    expect(s.next('connection-lost')?.attempt).toBe(1)
    expect(s.next('connection-lost')).toBeNull()
  })

  it('cap=0 yields null immediately', () => {
    const s = createReconnectStrategy({ maxAttempts: 0, jitterFactor: 0 })
    expect(s.next('connection-lost')).toBeNull()
    expect(s.attempts).toBe(0)
  })

  it('cap=Infinity yields 100 successive non-null', () => {
    const s = createReconnectStrategy({ jitterFactor: 0 })
    for (let i = 0; i < 100; i++) {
      expect(s.next('connection-lost')).not.toBeNull()
    }
  })

  it('reset() after cap allows fresh sequence', () => {
    const s = createReconnectStrategy({ maxAttempts: 2, jitterFactor: 0 })
    s.next('connection-lost')
    s.next('connection-lost')
    expect(s.next('connection-lost')).toBeNull()
    s.reset()
    expect(s.next('connection-lost')?.attempt).toBe(1)
  })
})

describe('createReconnectStrategy — enabled flag', () => {
  it('enabled: false yields null on first call', () => {
    const s = createReconnectStrategy({ enabled: false })
    expect(s.next('connection-lost')).toBeNull()
  })

  it('enabled: false yields null for every reason', () => {
    const s = createReconnectStrategy({ enabled: false })
    for (const r of [...FATAL, ...NON_FATAL]) {
      expect(s.next(r)).toBeNull()
    }
    expect(s.attempts).toBe(0)
  })

  it('enabled undefined defaults to true', () => {
    const s = createReconnectStrategy({ jitterFactor: 0 })
    expect(s.next('connection-lost')).not.toBeNull()
  })
})

describe('createReconnectStrategy — reset', () => {
  it('reset after partial run resets counter to 0', () => {
    const s = createReconnectStrategy({ jitterFactor: 0 })
    s.next('connection-lost')
    s.next('connection-lost')
    expect(s.attempts).toBe(2)
    s.reset()
    expect(s.attempts).toBe(0)
    expect(s.next('connection-lost')?.attempt).toBe(1)
  })

  it('reset after fatal short-circuit is a no-op for counter', () => {
    const s = createReconnectStrategy({ jitterFactor: 0 })
    s.next('logged-out')
    s.reset()
    expect(s.attempts).toBe(0)
  })

  it('reset before first call is a safe no-op', () => {
    const s = createReconnectStrategy({ jitterFactor: 0 })
    s.reset()
    expect(s.attempts).toBe(0)
    expect(s.next('connection-lost')?.attempt).toBe(1)
  })

  it('reset restores backoff exponent (not just counter)', () => {
    const s = createReconnectStrategy({ initialDelayMs: 1000, jitterFactor: 0 })
    s.next('connection-lost')
    s.next('connection-lost')
    s.next('connection-lost')
    s.reset()
    expect(s.next('connection-lost')?.delayMs).toBe(1000)
  })
})

describe('createReconnectStrategy — reason coverage', () => {
  for (const reason of NON_FATAL) {
    it(`non-fatal "${reason}" continues reconnect`, () => {
      const s = createReconnectStrategy({ jitterFactor: 0 })
      const decision = s.next(reason)
      expect(decision).not.toBeNull()
      expect(decision?.attempt).toBe(1)
    })
  }

  for (const reason of FATAL) {
    it(`fatal "${reason}" blocks reconnect`, () => {
      const s = createReconnectStrategy({ jitterFactor: 0 })
      expect(s.next(reason)).toBeNull()
    })
  }
})

describe('createReconnectStrategy — fake timer compatibility', () => {
  it('strategy is pure — fake timers do not affect delay computation', () => {
    vi.useFakeTimers()
    const s = createReconnectStrategy({ initialDelayMs: 1000, jitterFactor: 0 })
    const d1 = s.next('connection-lost')
    vi.advanceTimersByTime(50000)
    const d2 = s.next('connection-lost')
    expect(d1?.delayMs).toBe(1000)
    expect(d2?.delayMs).toBe(2000)
    vi.useRealTimers()
  })
})

describe('createReconnectStrategy — restart-required fast path', () => {
  it('reconnects at once on the first restart-required, then backs off as usual', () => {
    const s = createReconnectStrategy({ initialDelayMs: 1000, jitterFactor: 0 }, { random: noJitter })
    expect(s.next('restart-required')).toEqual({ attempt: 1, delayMs: 0 })
    expect(s.next('restart-required')).toEqual({ attempt: 2, delayMs: 2000 })
  })

  it('offers the fast path again after reset(), which runs on every open', () => {
    const s = createReconnectStrategy({ initialDelayMs: 1000, jitterFactor: 0 }, { random: noJitter })
    s.next('restart-required')
    s.reset()
    expect(s.next('restart-required')).toEqual({ attempt: 1, delayMs: 0 })
  })

  it('still honours enabled: false and maxAttempts', () => {
    expect(createReconnectStrategy({ enabled: false }).next('restart-required')).toBeNull()
    const capped = createReconnectStrategy({ maxAttempts: 1 }, { random: noJitter })
    capped.next('connection-lost')
    expect(capped.next('restart-required')).toBeNull()
  })

  it('keeps the regular delay for other reasons', () => {
    const s = createReconnectStrategy({ initialDelayMs: 1000, jitterFactor: 0 }, { random: noJitter })
    expect(s.next('connection-lost')).toEqual({ attempt: 1, delayMs: 1000 })
  })
})

describe('createReconnectStrategy — Node timer ceiling', () => {
  const TIMER_MAX = 2_147_483_647

  it('caps an exponential delay at the Node setTimeout maximum when maxDelayMs exceeds it', () => {
    const s = createReconnectStrategy({ initialDelayMs: 1_000_000_000, maxDelayMs: 10_000_000_000, jitterFactor: 0 })
    s.next('connection-lost')
    s.next('connection-lost')
    expect(s.next('connection-lost')?.delayMs).toBe(TIMER_MAX)
  })

  it('caps rateLimitedDelayMs at the Node setTimeout maximum', () => {
    const s = createReconnectStrategy({ rateLimitedDelayMs: 3_000_000_000 })
    expect(s.next('rate-limited')?.delayMs).toBe(TIMER_MAX)
  })

  it('caps an initialDelayMs above the Node maximum when it is also the cap', () => {
    const s = createReconnectStrategy({ initialDelayMs: 5_000_000_000, maxDelayMs: 5_000_000_000, jitterFactor: 0 })
    expect(s.next('connection-lost')?.delayMs).toBe(TIMER_MAX)
  })
})

describe('createReconnectStrategy — option validation', () => {
  const bad = [Number.NaN, -1, Number.POSITIVE_INFINITY]
  for (const key of ['initialDelayMs', 'maxDelayMs', 'rateLimitedDelayMs'] as const) {
    for (const value of bad) {
      it(`throws INVALID_OPTIONS naming reconnect.${key} when it is ${value}`, () => {
        expect(() => createReconnectStrategy({ [key]: value })).toThrowError(ZaileysConnectionError)
        expect(() => createReconnectStrategy({ [key]: value })).toThrowError(
          `reconnect.${key} must be a finite number of milliseconds >= 0, got ${String(value)}`,
        )
        expect(() => createReconnectStrategy({ [key]: value })).toThrow(
          expect.objectContaining({ code: 'INVALID_OPTIONS', name: 'ZaileysConnectionError' }),
        )
      })
    }
  }

  for (const value of [Number.NaN, -0.1, 1.5]) {
    it(`throws INVALID_OPTIONS naming reconnect.jitterFactor when it is ${value}`, () => {
      expect(() => createReconnectStrategy({ jitterFactor: value })).toThrowError(ZaileysConnectionError)
      expect(() => createReconnectStrategy({ jitterFactor: value })).toThrowError(
        `reconnect.jitterFactor must be a number from 0 to 1, got ${String(value)}`,
      )
      expect(() => createReconnectStrategy({ jitterFactor: value })).toThrow(
        expect.objectContaining({ code: 'INVALID_OPTIONS', name: 'ZaileysConnectionError' }),
      )
    })
  }

  it('accepts zero delays and a zero jitter factor', () => {
    const s = createReconnectStrategy({ initialDelayMs: 0, maxDelayMs: 0, rateLimitedDelayMs: 0, jitterFactor: 0 })
    expect(s.next('connection-lost')).toEqual({ attempt: 1, delayMs: 0 })
  })
})

describe('createReconnectStrategy — stalled tiers', () => {
  const opts = { initialDelayMs: 1000, maxDelayMs: 60_000, jitterFactor: 0 }

  it('switches to 5, 15 and 30 minute retries after 10 straight failures by default', () => {
    const s = createReconnectStrategy(opts)
    for (let i = 1; i <= 10; i++) expect(s.next('unknown')?.tier).toBeUndefined()
    expect(s.next('unknown')).toEqual({ attempt: 11, delayMs: 300_000, tier: 1 })
    expect(s.next('unknown')).toEqual({ attempt: 12, delayMs: 900_000, tier: 2 })
    expect(s.next('unknown')).toEqual({ attempt: 13, delayMs: 1_800_000, tier: 3 })
    expect(s.next('unknown')).toEqual({ attempt: 14, delayMs: 1_800_000, tier: 4 })
  })

  it('a 12-hour outage now costs a few dozen logins instead of hundreds', () => {
    const s = createReconnectStrategy(opts)
    let elapsed = 0
    let tries = 0
    while (elapsed < 12 * 3_600_000) {
      elapsed += s.next('unknown')!.delayMs
      tries += 1
    }
    expect(tries).toBeLessThan(40)
  })

  it('applies jitter to the slow tiers', () => {
    const s = createReconnectStrategy({ ...opts, jitterFactor: 0.2, stallThreshold: 1 }, { random: () => 1 })
    s.next('unknown')
    expect(s.next('unknown')?.delayMs).toBe(360_000)
  })

  it('keeps the rate-limit floor on the slow tiers', () => {
    const s = createReconnectStrategy({ ...opts, stallThreshold: 1, stalledDelaysMs: [1000], rateLimitedDelayMs: 90_000 })
    s.next('rate-limited')
    expect(s.next('rate-limited')).toEqual({ attempt: 2, delayMs: 90_000, tier: 1 })
  })

  it('still reconnects at once on the first restart-required after the slow tiers began', () => {
    const s = createReconnectStrategy({ ...opts, stallThreshold: 2, stalledDelaysMs: [5000] })
    s.next('unknown')
    s.next('unknown')
    expect(s.next('unknown')).toEqual({ attempt: 3, delayMs: 5000, tier: 1 })
    expect(s.next('restart-required')).toEqual({ attempt: 4, delayMs: 0 })
    expect(s.next('restart-required')).toEqual({ attempt: 5, delayMs: 5000, tier: 3 })
  })

  it('honours custom tiers, Infinity disables them, and reset() starts over', () => {
    const s = createReconnectStrategy({ ...opts, stallThreshold: 2, stalledDelaysMs: [5000] })
    s.next('unknown')
    s.next('unknown')
    expect(s.next('unknown')).toEqual({ attempt: 3, delayMs: 5000, tier: 1 })
    s.reset()
    expect(s.next('unknown')?.tier).toBeUndefined()
    const off = createReconnectStrategy({ ...opts, stallThreshold: Infinity })
    for (let i = 0; i < 50; i++) expect(off.next('unknown')?.delayMs).toBeLessThanOrEqual(60_000)
  })

  it('rejects invalid tier options', () => {
    expect(() => createReconnectStrategy({ stallThreshold: 0 })).toThrow(ZaileysConnectionError)
    expect(() => createReconnectStrategy({ stalledDelaysMs: [] })).toThrow(ZaileysConnectionError)
    expect(() => createReconnectStrategy({ stalledDelaysMs: [-1] })).toThrow(ZaileysConnectionError)
  })

  it('throws INVALID_OPTIONS for a fractional stallThreshold instead of retrying with no delay', () => {
    let err: unknown
    try {
      const s = createReconnectStrategy({ ...opts, stallThreshold: 2.5, stalledDelaysMs: [5000] })
      for (let i = 0; i < 4; i++) expect(s.next('unknown')?.delayMs).toBeGreaterThan(0)
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(ZaileysConnectionError)
    expect((err as ZaileysConnectionError).code).toBe('INVALID_OPTIONS')
    expect((err as Error).message).toContain('reconnect.stallThreshold')
  })
})
