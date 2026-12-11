import { lookup } from 'node:dns/promises'
import { extractDisconnectDetail, type DisconnectDetail } from './disconnect-detail.js'

/** Host baileys opens its WebSocket to. */
export const WHATSAPP_HOST = 'web.whatsapp.com'

const PROBE_TIMEOUT_MS = 5000

const abortedError = (): Error => Object.assign(new Error('dns lookup aborted'), { code: 'ABORT_ERR' })

/**
 * Resolves the WhatsApp host without touching WhatsApp itself. Returns `null` when the network
 * looks usable, or the failure detail so the caller can skip opening a socket that would fail.
 * Aborting `signal` settles it at once and clears its timeout, so a disconnect leaves no timer behind.
 */
export async function probeNetwork(
  host: string = WHATSAPP_HOST,
  timeoutMs: number = PROBE_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<DisconnectDetail | null> {
  if (signal?.aborted) return extractDisconnectDetail(abortedError())
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('dns lookup timed out'), { code: 'EAI_AGAIN' })), timeoutMs)
    onAbort = () => reject(abortedError())
    signal?.addEventListener('abort', onAbort, { once: true })
  })
  try {
    await Promise.race([lookup(host), timeout])
    return null
  } catch (err) {
    return extractDisconnectDetail(err)
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort) signal?.removeEventListener('abort', onAbort)
  }
}
