import { ZaileysDomainError } from '../domain/errors.js'

/**
 * The parts of baileys-voip's `CallManager` zaileys relies on. Cast to
 * `import('baileys-voip').CallManager` for the full typed surface.
 */
export interface VoipCallManager {
  on(event: string, listener: (...args: never[]) => void): unknown
  place(jid: string, options?: { video?: boolean } & Record<string, unknown>): Promise<unknown>
  placeGroupCall(targets: string[] | string, options?: Record<string, unknown>): Promise<unknown>
  createCallLink(media?: unknown): Promise<unknown>
  joinCallLink(link: string, options?: Record<string, unknown>): Promise<unknown>
  destroy(): Promise<void>
}

export type VoipModule = {
  createCallManager(sock: unknown, options?: Record<string, unknown>): VoipCallManager
}

const VOIP_PACKAGE = 'baileys-voip'

let voipPromise: Promise<VoipModule> | undefined

/** Loads the optional baileys-voip package; a clear error tells the user how to install it. */
export const loadVoip = (importer: (name: string) => Promise<unknown> = (name) => import(name)): Promise<VoipModule> => {
  if (!voipPromise) {
    voipPromise = importer(VOIP_PACKAGE)
      .then((m) => {
        const mod = m as Partial<VoipModule>
        if (typeof mod.createCallManager !== 'function') throw new Error('createCallManager export not found')
        return mod as VoipModule
      })
      .catch((err) => {
        voipPromise = undefined
        throw new ZaileysDomainError(
          'FEATURE_UNAVAILABLE',
          'Voice and video calls need the optional baileys-voip package. Run: pnpm add baileys-voip node-datachannel',
          { cause: err },
        )
      })
  }
  return voipPromise
}

/** Test hook: forget the cached module. */
export const resetVoipLoader = (): void => {
  voipPromise = undefined
}
