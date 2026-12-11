import type { ReconnectOptions } from '../client/types.js'
import { clampTimerDelay } from '../utils/timer.js'
import { ZaileysConnectionError } from './errors.js'
import { isFatalDisconnect, isRateLimited, type DisconnectReasonDomain } from './disconnect-reason.js'

export interface ReconnectDecision {
  attempt: number
  delayMs: number
  /** Absent while backing off normally; `1+` once `stallThreshold` consecutive failures pushed it onto the slow tiers. */
  tier?: number
}

export interface ReconnectStrategy {
  next(reason: DisconnectReasonDomain): ReconnectDecision | null
  reset(): void
  readonly attempts: number
  /** Consecutive failures after which delays move to `stalledDelaysMs`. */
  readonly stallThreshold: number
}

export interface ReconnectStrategyDeps {
  random?: () => number
}

const DEFAULTS = {
  enabled: true,
  maxAttempts: Number.POSITIVE_INFINITY,
  initialDelayMs: 3000,
  maxDelayMs: 60000,
  jitterFactor: 0.2,
  rateLimitedDelayMs: 300000,
  stallThreshold: 10,
  stalledDelaysMs: [300000, 900000, 1800000] as readonly number[],
} as const

const assertDelayMs = (name: string, value: number): number => {
  if (!Number.isFinite(value) || value < 0) {
    throw new ZaileysConnectionError(
      'INVALID_OPTIONS',
      `reconnect.${name} must be a finite number of milliseconds >= 0, got ${String(value)}`,
    )
  }
  return value
}

const assertJitterFactor = (value: number): number => {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new ZaileysConnectionError(
      'INVALID_OPTIONS',
      `reconnect.jitterFactor must be a number from 0 to 1, got ${String(value)}`,
    )
  }
  return value
}

/** A fractional threshold makes the tier index fractional, which reads no delay and retries at once. */
const assertStallThreshold = (value: number): number => {
  if (!(Number.isInteger(value) || value === Number.POSITIVE_INFINITY) || value < 1) {
    throw new ZaileysConnectionError(
      'INVALID_OPTIONS',
      `reconnect.stallThreshold must be a whole number >= 1 (Infinity disables the slow tiers), got ${String(value)}`,
    )
  }
  return value
}

const assertStalledDelays = (value: readonly number[]): readonly number[] => {
  if (value.length === 0) {
    throw new ZaileysConnectionError('INVALID_OPTIONS', 'reconnect.stalledDelaysMs must list at least one delay')
  }
  return value.map((v, i) => clampTimerDelay(assertDelayMs(`stalledDelaysMs[${i}]`, v)))
}

/** Throws INVALID_OPTIONS naming the option when a delay is negative or non-finite or jitterFactor is outside 0-1. */
export function createReconnectStrategy(
  options?: ReconnectOptions,
  deps?: ReconnectStrategyDeps,
): ReconnectStrategy {
  const enabled = options?.enabled ?? DEFAULTS.enabled
  const maxAttempts = options?.maxAttempts ?? DEFAULTS.maxAttempts
  const initialDelayMs = assertDelayMs('initialDelayMs', options?.initialDelayMs ?? DEFAULTS.initialDelayMs)
  const maxDelayMs = clampTimerDelay(assertDelayMs('maxDelayMs', options?.maxDelayMs ?? DEFAULTS.maxDelayMs))
  const jitterFactor = assertJitterFactor(options?.jitterFactor ?? DEFAULTS.jitterFactor)
  const rateLimitedDelayMs = clampTimerDelay(
    assertDelayMs('rateLimitedDelayMs', options?.rateLimitedDelayMs ?? DEFAULTS.rateLimitedDelayMs),
  )
  const stallThreshold = assertStallThreshold(options?.stallThreshold ?? DEFAULTS.stallThreshold)
  const stalledDelaysMs = assertStalledDelays(options?.stalledDelaysMs ?? DEFAULTS.stalledDelaysMs)
  const random = deps?.random ?? Math.random
  const withJitter = (base: number): number => {
    const jitter = 1 + (random() * 2 - 1) * jitterFactor
    return clampTimerDelay(base * jitter)
  }

  let attempts = 0
  let restartFastPathUsed = false

  const next = (reason: DisconnectReasonDomain): ReconnectDecision | null => {
    if (!enabled) return null
    if (isFatalDisconnect(reason)) return null
    const nextAttempt = attempts + 1
    if (nextAttempt > maxAttempts) return null
    attempts = nextAttempt
    /** WhatsApp sends 515 right after pairing and wants an immediate restart, stalled or not; a repeat backs off. */
    if (reason === 'restart-required' && !restartFastPathUsed) {
      restartFastPathUsed = true
      return { attempt: nextAttempt, delayMs: 0 }
    }
    /**
     * Past the threshold the outage is long, not a blip: retrying every `maxDelayMs` forever only
     * hammers WhatsApp (an earlier 12-hour outage ran 750 logins and ended with the device unlinked).
     */
    if (nextAttempt > stallThreshold) {
      const tier = nextAttempt - stallThreshold
      const base = stalledDelaysMs[Math.min(tier, stalledDelaysMs.length) - 1]!
      const slow = Math.round(withJitter(base))
      const delayMs = isRateLimited(reason) ? Math.max(slow, rateLimitedDelayMs) : slow
      return { attempt: nextAttempt, delayMs, tier }
    }
    if (isRateLimited(reason)) {
      return { attempt: nextAttempt, delayMs: rateLimitedDelayMs }
    }
    const exponent = Math.pow(2, nextAttempt - 1)
    const base = Math.min(maxDelayMs, initialDelayMs * exponent)
    const clamped = Math.min(maxDelayMs, withJitter(base))
    return { attempt: nextAttempt, delayMs: Math.round(clamped) }
  }

  const reset = (): void => {
    attempts = 0
    restartFastPathUsed = false
  }

  return {
    next,
    reset,
    get attempts(): number {
      return attempts
    },
    stallThreshold,
  }
}
