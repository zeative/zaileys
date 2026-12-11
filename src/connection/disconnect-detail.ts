/** Coarse origin of a disconnect, so callers can tell a local network fault from a WhatsApp-side one. */
export type DisconnectCategory = 'network' | 'server' | 'session' | 'unknown'

/** Raw facts behind a disconnect. Every field is optional because baileys does not always provide them. */
export interface DisconnectDetail {
  category: DisconnectCategory
  /** HTTP-style status code baileys attached to the close, before mapping to a domain reason. */
  statusCode?: number
  /** `error.name` of the close error or the socket error it wraps. */
  errorName?: string
  /** System or WhatsApp error code, e.g. `ENOTFOUND` or a `Connection Failure` reason. */
  errorCode?: string
  /** Error message with phone numbers and JIDs masked, capped at 200 characters. */
  message?: string
}

/** Errors raised before any byte reaches WhatsApp: the host itself has no usable network. */
const LOCAL_NETWORK_CODES: ReadonlySet<string> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'ENETDOWN',
  'EHOSTUNREACH',
  'ECONNREFUSED',
])

const NETWORK_STATUS: ReadonlySet<number> = new Set([408, 428])
const SESSION_STATUS: ReadonlySet<number> = new Set([401, 403, 411, 440, 500])
const MESSAGE_MAX = 200

/** The masking regexes are superlinear on long runs without spaces, so they only ever see this much. */
const MASK_WINDOW = MESSAGE_MAX * 4

/** A token cut by the window may be half a number too short to mask, so a cut token with digits is dropped. */
function maskWindow(message: string): string {
  if (message.length <= MASK_WINDOW) return message
  const window = message.slice(0, MASK_WINDOW)
  const tail = window.slice(window.search(/\S*$/))
  return /\d/.test(tail) ? window.slice(0, window.length - tail.length) : window
}

interface Loose {
  output?: unknown
  statusCode?: unknown
  data?: unknown
  cause?: unknown
  code?: unknown
  reason?: unknown
  name?: unknown
  message?: unknown
}

const asObject = (value: unknown): Loose | undefined =>
  value && typeof value === 'object' ? (value as Loose) : undefined

const asText = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.length > 0) return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

/** Masks JIDs and long digit runs so logs never carry a phone number. */
export function sanitizeDisconnectMessage(message: string): string {
  const masked = maskWindow(message)
    .replace(/[^\s@()]+@[\w.-]+/g, '<jid>')
    .replace(/\+?\d[\d\s-]{6,}\d/g, '<num>')
  return masked.length > MESSAGE_MAX ? `${masked.slice(0, MESSAGE_MAX - 1)}…` : masked
}

/** True when the code means the host could not reach the network at all. */
export function isLocalNetworkCode(code: string | undefined): boolean {
  return code !== undefined && LOCAL_NETWORK_CODES.has(code)
}

function categorize(statusCode: number | undefined, errorCode: string | undefined): DisconnectCategory {
  if (errorCode !== undefined && /^E[A-Z_]+$/.test(errorCode)) return 'network'
  if (statusCode === undefined) return 'unknown'
  if (NETWORK_STATUS.has(statusCode)) return 'network'
  if (SESSION_STATUS.has(statusCode)) return 'session'
  if (statusCode === 429 || statusCode >= 500) return 'server'
  return 'unknown'
}

/**
 * Pulls what baileys knows about a close out of its Boom error: the status code, the wrapped
 * socket error (`data` for WebSocket errors) and the `Connection Failure` attrs (`data.reason`).
 */
export function extractDisconnectDetail(error: unknown): DisconnectDetail {
  const err = asObject(error)
  if (!err) return { category: 'unknown' }
  const output = asObject(err.output)
  const statusCode = typeof output?.statusCode === 'number' ? output.statusCode : undefined
  const data = asObject(err.data)
  const cause = asObject(err.cause)
  const errorCode = asText(data?.code) ?? asText(err.code) ?? asText(cause?.code) ?? asText(data?.reason)
  const errorName = asText(data?.name) ?? asText(err.name)
  const rawMessage = asText(err.message) ?? asText(data?.message)
  const detail: DisconnectDetail = { category: categorize(statusCode, errorCode) }
  if (statusCode !== undefined) detail.statusCode = statusCode
  if (errorName !== undefined) detail.errorName = errorName
  if (errorCode !== undefined) detail.errorCode = errorCode
  if (rawMessage !== undefined) detail.message = sanitizeDisconnectMessage(rawMessage)
  return detail
}
