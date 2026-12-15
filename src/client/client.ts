import makeWASocket, {
  fetchLatestBaileysVersion,
  getContentType,
  initAuthCreds,
  normalizeMessageContent,
  S_WHATSAPP_NET,
  type AuthenticationCreds,
  type UserFacingSocketConfig,
  type WAMessage,
  type WAMessageKey,
} from 'baileys'
import {
  deleteMessage,
  EditBuilder,
  forwardMessage,
  isJid,
  MessageBuilder,
  pinMessage,
  reactToMessage,
  resolveUsername,
  ZaileysBuilderError,
  type BuilderSocketLike,
  type DeleteOptions,
  type PinOptions,
  type TextOptions,
  type UsernameResolveSocketLike,
} from '../builder/index.js'
import {
  CommunityModule,
  GroupModule,
  BusinessModule,
  ChatModule,
  ContactModule,
  NewsletterModule,
  PrivacyModule,
  ProfileModule,
  type DomainSocketLike,
} from '../domain/index.js'
import {
  attachCommandDispatcher,
  CommandRegistry,
  createFloodGuard,
  ConversationRegistry,
  ZaileysCommandError,
  type AskOptions,
  type CommandContext,
  type CommandHandler,
  type CommandSpec,
  type DispatcherHandle,
  type FloodGuard,
  type Middleware,
  type RegisteredCommand,
  type ResolvedCommand,
  type WaitForMessageOptions,
} from '../command/index.js'
import { applyGroupStatusWrap } from '../builder/status-wrap.js'
import { rememberCallerInfo } from '../events/call-metadata.js'
import { PluginRegistry, PluginLoader, type PluginHost } from '../plugin/index.js'
import type { PluginsOptions } from '../plugin/types.js'
import { StickerProcessor } from '../media/index.js'
import {
  AutoDeleteSweeper,
  AutoRejectCallModule,
  createOperationGuard,
  PresenceModule,
  RateLimiter,
  runBroadcast,
  Scheduler,
  type AutoDeleteOptions,
  type AutoRejectCallOptions,
  type AutomationSocketLike,
  type CallSocketLike,
  type BroadcastOptions,
  type BroadcastResult,
  type OperationGuard,
  type PresenceThrottleOptions,
  type ScheduleHandle,
  type ScheduledContentSnapshot,
  ZaileysAutomationError,
} from '../automation/index.js'
import type { CitationConfig, MessageContext } from '../events/context.js'
import { createDownloadFn } from '../events/decoders/_media-download.js'
import { ZaileysDomainError } from '../domain/errors.js'
import { loadVoip, type VoipCallManager } from './voip.js'
import { normalizedUserJid } from '../events/decoders/_shared.js'
import { ephemeralExpirationOf } from '../events/decoders/messages.js'
import type { CallPayload, MediaDownloadResult, MediaKind } from '../events/types.js'
import {
  formatConnectionStatus,
  suppressLibsignalNoise,
  type StatusEvent,
} from '../connection/status-log.js'
import { FileAuthStore } from '../auth/adapters/file.js'
import { makeCacheableAuthStore } from '../auth/cache.js'
import type { AuthStoreBundle } from '../auth/types.js'
import { signalKeyStoreFromAuthStore } from '../connection/auth-adapter.js'
import {
  isFatalDisconnect,
  isRateLimited,
  mapDisconnectReason,
  shouldClearAuth,
  DEFAULT_CLEAR_AUTH_REASONS,
  type DisconnectReasonDomain,
} from '../connection/disconnect-reason.js'
import { createAuthGuard, type AuthGuard } from '../connection/auth-guard.js'
import { ZaileysConnectionError } from '../connection/errors.js'
import { ZaileysStoreError } from '../types/store-error.js'
import { createPairingFlow } from '../connection/pairing-flow.js'
import { printQrToTerminal } from '../connection/qr-terminal.js'
import { createReconnectStrategy, type ReconnectDecision, type ReconnectStrategy } from '../connection/reconnect.js'
import {
  extractDisconnectDetail,
  isLocalNetworkCode,
  type DisconnectDetail,
} from '../connection/disconnect-detail.js'
import { probeNetwork, WHATSAPP_HOST } from '../connection/network-probe.js'
import { createSocketCaches } from '../connection/socket-caches.js'
import {
  attachConnectionWatchdog,
  resolveWatchdogOptions,
  type ResolvedWatchdogOptions,
  type WatchdogHandle,
} from '../connection/watchdog.js'
import {
  createConnectionStateMachine,
  type ConnectionStateMachine,
} from '../connection/state-machine.js'
import type { BaileysSocketLike, MessageStore, SessionHandle } from '../store/types.js'
import { MemoryMessageStore } from '../store/adapters/memory.js'
import { SessionScopes } from '../store/session.js'
import { adoptLogger } from '../utils/logger.js'
import { configureMediaLoading, getMediaLoadingDefaults } from '../builder/media-loader.js'
import { configureMediaLimits } from '../media/ffmpeg/core.js'
import { configureMediaLogger } from '../media/ffmpeg/log.js'
import { sameUser } from '../utils/jid.js'
import {
  attachInboundPipeline,
  type InboundPipelineHandle,
  type PipelineSocketLike,
} from '../events/pipeline.js'
import { TypedEventEmitter } from './event-emitter.js'
import type {
  BaileysSocket,
  ClientEventMap,
  ClientOptions,
  MediaOptions,
  ConnectionAuthType,
  ConnectionEventMap,
  ConnectionState,
  Logger,
  ProviderKind,
  ReconnectOptions,
} from './types.js'
import { validateCloudOptions, type CloudOptions } from '../cloud/types.js'
import { CloudTransport } from '../cloud/transport.js'
import { CloudModule } from '../cloud/module.js'
import { createWebhookHandler, type WebhookHandler } from '../cloud/webhook.js'
import { ZaileysCloudError, ZaileysProviderError } from '../cloud/errors.js'

const DEFAULT_SESSION_ID = 'default'
const DEFAULT_AUTH_TYPE: ConnectionAuthType = 'qr'
const QR_DEFAULT_TTL_MS = 60_000
/** WA emits a spurious 401 right after a good connect; reconnect to confirm before wiping creds (#54). */
const POST_OPEN_LOGOUT_MAX_RETRIES = 2
const POST_OPEN_LOGOUT_RETRY_DELAY_MS = 3_000

interface SocketCleanup {
  off: () => void
}

/**
 * WhatsApp retired the USync `username` protocol baileys still ships — it answers with an empty node
 * for everyone. This GraphQL document is what the official client moved to.
 */
const MEX_FETCH_USERS_QUERY_ID = '29829202653362039'

/** Structural view of the raw socket bits used for GraphQL lookups baileys does not wrap. */
interface MexCapableSocket {
  query?: (node: unknown) => Promise<unknown>
  generateMessageTag?: () => string
}

/**
 * Reads the `<result>` payload of a `w:mex` reply. A jid with no username comes back as an
 * `XWA2ResponseStatus` instead of an `XWA2Username`, so entries without one are skipped.
 */
export const parseMexUsers = (result: unknown): Array<{ jid: string; username: string }> => {
  const children = (result as { content?: unknown })?.content
  if (!Array.isArray(children)) return []
  const body = children.find((c) => (c as { tag?: string })?.tag === 'result')?.content
  if (!Buffer.isBuffer(body)) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(body.toString())
  } catch {
    return []
  }
  const users = (parsed as { data?: { xwa2_fetch_wa_users?: unknown } })?.data?.xwa2_fetch_wa_users
  if (!Array.isArray(users)) return []
  const out: Array<{ jid: string; username: string }> = []
  for (const user of users) {
    const jid = (user as { jid?: unknown })?.jid
    const username = (user as { username_info?: { username?: unknown } })?.username_info?.username
    if (typeof jid === 'string' && typeof username === 'string' && username.length > 0) {
      out.push({ jid, username })
    }
  }
  return out
}

/** Content types that must not carry a disappearing timer; WhatsApp rejects or ignores it there. */
const RELAY_NO_TIMER = new Set<string>([
  'protocolMessage',
  'reactionMessage',
  'encReactionMessage',
  'pinInChatMessage',
  'keepInChatMessage',
  'ephemeralMessage',
  'senderKeyDistributionMessage',
  'messageContextInfo',
])

const CONTROL_CONTENT = ['react', 'delete', 'edit', 'pin', 'keep', 'disappearingMessagesInChat', 'limitSharing']

/** Structural view of baileys' `signalRepository.lidMapping`, which no public socket type exposes. */
interface LidMappingStore {
  getPNForLID?: (lid: string) => Promise<string | null>
  getLIDForPN?: (pn: string) => Promise<string | null>
  getPNsForLIDs?: (lids: string[]) => Promise<Array<{ pn: string; lid: string }> | null>
  getLIDsForPNs?: (pns: string[]) => Promise<Array<{ pn: string; lid: string }> | null>
}

interface ConnectionUpdate {
  connection?: 'open' | 'connecting' | 'close'
  lastDisconnect?: { error?: unknown; date?: Date }
  qr?: string
  isNewLogin?: boolean
}

/** Most chat timers kept in memory; a DM can take two, one under its PN and one under its LID. */
const CHAT_TIMER_MAX = 500

/** Session-value scope that persists learned chat timers; the colon keeps it apart from user jids. */
const CHAT_TIMER_SCOPE = 'zaileys:chat-timers'

/**
 * The default auth store interpolates this straight into a path it later removes recursively, so a
 * value like `../../..` would delete arbitrary directories — reachable wherever the id comes from a
 * request or a database row.
 */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/**
 * Pushes the client's media policy into the process-wide defaults, and always shields a file auth
 * store's directory — otherwise a custom `basePath` left credentials readable as "media".
 */
const applyMediaOptions = (media: MediaOptions | undefined, auth: AuthStoreBundle): void => {
  const denied = new Set<string>(getMediaLoadingDefaults().deniedDirs ?? [])
  for (const dir of media?.deniedDirs ?? []) denied.add(dir)
  if (auth instanceof FileAuthStore) denied.add(auth.directory)
  configureMediaLoading({
    ...(media?.maxBytes !== undefined ? { maxBytes: media.maxBytes } : {}),
    ...(media?.allowLocalPaths !== undefined ? { allowLocalPaths: media.allowLocalPaths } : {}),
    ...(media?.allowPrivateNetwork !== undefined ? { allowPrivateNetwork: media.allowPrivateNetwork } : {}),
    deniedDirs: [...denied],
  })
  configureMediaLimits({
    ...(media?.maxImagePixels !== undefined ? { maxImagePixels: media.maxImagePixels } : {}),
    ...(media?.maxConcurrentFfmpeg !== undefined ? { maxConcurrent: media.maxConcurrentFfmpeg } : {}),
    ...(media?.maxQueuedFfmpeg !== undefined ? { maxQueued: media.maxQueuedFfmpeg } : {}),
    ...(media?.ffmpegQueueTimeoutMs !== undefined ? { queueTimeoutMs: media.ffmpegQueueTimeoutMs } : {}),
  })
}

const assertSafeSessionId = (sessionId: string): string => {
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new ZaileysConnectionError(
      'INVALID_OPTIONS',
      `invalid sessionId ${JSON.stringify(sessionId)}: use 1-64 characters from A-Z a-z 0-9 _ -`,
    )
  }
  return sessionId
}

/** The lookup hits raw.githubusercontent.com with no timeout; slow or blocked networks must not stall connect(). */
const VERSION_LOOKUP_TIMEOUT_MS = 3_000

export class Client extends TypedEventEmitter<ClientEventMap> {
  readonly sessionId: string
  auth: AuthStoreBundle
  readonly store: MessageStore
  private readonly logger: Logger
  private readonly authType: ConnectionAuthType
  private readonly phoneNumber: string | undefined
  private readonly cacheSignal: boolean
  private readonly qrTerminal: boolean
  private readonly statusLog: boolean
  private readonly reconnectOptions: ReconnectOptions
  private readonly baileysExtra: Partial<UserFacingSocketConfig>
  private readonly machine: ConnectionStateMachine = createConnectionStateMachine()
  private reconnectStrategy: ReconnectStrategy
  private readonly authGuard: AuthGuard
  private readonly clearAuthReasons: readonly DisconnectReasonDomain[]
  private readonly operationGuard: OperationGuard
  private readonly presenceThrottle: PresenceThrottleOptions | undefined
  private readonly scheduleLimiter: RateLimiter | undefined
  private readonly watchdogOptions: ResolvedWatchdogOptions | undefined
  private watchdog: WatchdogHandle | undefined
  private authExhausted = false
  private storesClosedByDisconnect = false
  /** Each chat's disappearing timer, learned from inbound messages so outbound sends can inherit it. */
  private readonly chatExpiration = new Map<string, number>()
  private chatTimersSave: ReturnType<typeof setTimeout> | undefined
  private chatTimersLoaded = false
  /** Chats cleared while the saved timers load; their saved timer is older than that clear. */
  private chatTimersClearedDuringLoad: Set<string> | undefined
  private _socket: BaileysSocket | undefined
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  /** The DNS check a reconnect runs before logging in; aborted with the runtime so its timeout never outlives it. */
  private networkProbe: AbortController | undefined
  /** Lets overlapping `disconnect()` calls, including the library's own, share one teardown. */
  private disconnectInflight: Promise<void> | undefined
  private listenerCleanup: SocketCleanup[] = []
  private inboundHandle: InboundPipelineHandle | undefined
  private connectResolve: (() => void) | undefined
  private connectReject: ((err: Error) => void) | undefined
  private pairingRequested = false
  private cachedSignalWrap = false
  private creds: AuthenticationCreds | undefined
  private credsLoadedAtConnect = false
  private openedThisRun = false
  private credsHintShown = false
  private postOpenLogoutRetries = 0
  /** When the current run of failed connections began; cleared by a successful open. */
  private outageStartedAt: number | undefined
  private stallReported = false
  /** A stalled-outage logout already kept the creds once; the next logout without an open clears them. */
  private stalledLogoutDeferred = false
  private readonly keepCredsOnStalledLogout: boolean
  private disconnectEmittedFor = 0
  private connectAttemptSeq = 0
  private readonly socketCaches = createSocketCaches()
  private pendingDisconnectReason: DisconnectReasonDomain | undefined
  private readonly usernameCache: Map<string, string> = new Map()
  private voip: { socket: BaileysSocket; manager: VoipCallManager } | undefined
  private _sessions?: SessionScopes
  private _group?: GroupModule
  private _privacy?: PrivacyModule
  private _newsletter?: NewsletterModule
  private _community?: CommunityModule
  private _profile?: ProfileModule
  private _chat?: ChatModule
  private _contact?: ContactModule
  private _business?: BusinessModule
  private commandRegistry?: CommandRegistry
  private readonly commandMiddleware: Middleware[] = []
  private readonly commandPrefixes: string[]
  private readonly commandFlood: FloodGuard | undefined
  private readonly citationConfig: CitationConfig | undefined
  private readonly ignoreMe: boolean
  private commandDispatcher: DispatcherHandle | undefined
  private _conversation?: ConversationRegistry
  private _presence?: PresenceModule
  private _scheduler?: Scheduler
  private readonly autoDeleteOptions: AutoDeleteOptions | undefined
  private readonly autoRejectCall: AutoRejectCallModule
  private autoDeleteSweeper: AutoDeleteSweeper | undefined
  private readonly pluginsOptions: PluginsOptions | undefined
  private pluginRegistry: PluginRegistry | undefined
  private pluginLoader: PluginLoader | undefined
  private waVersion?: UserFacingSocketConfig['version']
  private versionWarming?: Promise<void>
  private readonly _provider: ProviderKind
  private readonly cloudOptions: CloudOptions | undefined
  private cloudTransport: CloudTransport | undefined
  private cloudRuntimeReady = false
  private _cloudModule: CloudModule | undefined

  constructor(options: ClientOptions = {}) {
    super({ logger: adoptLogger(options.logger) })
    this._provider = options.provider ?? 'baileys'
    this.cloudOptions = this._provider === 'cloud' ? validateCloudOptions(options.cloud) : undefined
    this.sessionId = assertSafeSessionId(options.sessionId ?? DEFAULT_SESSION_ID)
    this.logger = adoptLogger(options.logger)
    this.authType = options.authType ?? DEFAULT_AUTH_TYPE
    this.phoneNumber = options.phoneNumber
    this.cacheSignal = options.cacheSignal ?? true
    this.qrTerminal = options.qrTerminal ?? true
    this.statusLog = options.statusLog ?? true
    if (this.statusLog) suppressLibsignalNoise()
    this.on('message', (msg) => this.rememberChatExpiration(msg))
    this.on('message', (msg) => void this._conversation?.offer(msg))
    this.reconnectOptions = options.reconnect ?? {}
    this.baileysExtra = options.baileys ?? {}
    this.auth = options.auth ?? new FileAuthStore({ basePath: `./.zaileys/auth/${this.sessionId}` })
    applyMediaOptions(options.media, this.auth)
    configureMediaLogger(this.logger)
    this.store = options.store ?? new MemoryMessageStore()
    this.reconnectStrategy = createReconnectStrategy(this.reconnectOptions)
    this.authGuard = createAuthGuard(options.authGuard)
    this.clearAuthReasons = options.session?.clearAuthOn ?? DEFAULT_CLEAR_AUTH_REASONS
    this.keepCredsOnStalledLogout = options.session?.keepCredsOnStalledLogout ?? true
    this.watchdogOptions = resolveWatchdogOptions(options.watchdog)
    this.operationGuard = createOperationGuard(options.operationGuard)
    this.presenceThrottle = options.presence
    const schedulePerSec = options.scheduleRateLimitPerSec ?? 1
    this.scheduleLimiter = schedulePerSec > 0 ? new RateLimiter({ perSec: schedulePerSec }) : undefined
    this.commandPrefixes = normalizePrefixes(options.commandPrefix)
    this.commandFlood = createFloodGuard(options.commandFlood)
    this.citationConfig = options.citation
    this.ignoreMe = options.ignoreMe ?? true
    this.autoRejectCall = new AutoRejectCallModule(
      () => this._socket as unknown as CallSocketLike | undefined,
      options.autoRejectCall === true
        ? { enabled: true }
        : options.autoRejectCall === false || options.autoRejectCall === undefined
          ? {}
          : options.autoRejectCall,
      this.logger,
    )
    if (this._provider === 'baileys' && this.autoRejectCall.enabled) {
      this.on('call-incoming', (call) => void this.autoRejectCall.handle(call))
    }
    this.autoDeleteOptions =
      options.autoDelete === false
        ? undefined
        : { maxAgeMs: 30 * 24 * 60 * 60 * 1000, ...options.autoDelete }
    this.pluginsOptions = options.plugins
    if (options.sticker) {
      StickerProcessor.setDefaultMetadata(options.sticker)
    }
    this.attachEmitterLogger()
    if (options.autoConnect ?? true) {
      queueMicrotask(() => {
        if (this.machine.state !== 'idle') return
        void this.warmVersion().finally(() => {
          if (this.machine.state !== 'idle') return
          try {
            this.connect().catch((err) => this.emitAutoConnectError(err))
          } catch (err) {
            this.emitAutoConnectError(err)
          }
        })
      })
    }
  }

  private warmVersion(): Promise<void> {
    if (this._provider === 'cloud') return Promise.resolve()
    if (this.waVersion) return Promise.resolve()
    if (this.versionWarming) return this.versionWarming
    try {
      if (typeof fetchLatestBaileysVersion !== 'function') return Promise.resolve()
      const lookup = fetchLatestBaileysVersion()
        .then(({ version }) => {
          this.waVersion = version
        })
        .catch((err) => {
          this.logger.warn(err, 'fetchLatestBaileysVersion failed; using bundled version')
        })
      let timer: ReturnType<typeof setTimeout> | undefined
      const deadline = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          this.logger.warn(
            { timeoutMs: VERSION_LOOKUP_TIMEOUT_MS },
            'WhatsApp version lookup is slow; connecting with the bundled version',
          )
          resolve()
        }, VERSION_LOOKUP_TIMEOUT_MS)
      })
      this.versionWarming = Promise.race([lookup, deadline]).finally(() => clearTimeout(timer))
      return this.versionWarming
    } catch {
      return Promise.resolve()
    }
  }

  private emitAutoConnectError(err: unknown): void {
    const error = err instanceof Error ? err : new Error(String(err))
    this.logger.error(error, 'auto-connect failed')
    if (this.listenerCount('error') > 0) {
      this.emit('error', { sessionId: this.sessionId, error })
    }
  }

  private logStatus(event: StatusEvent): void {
    if (!this.statusLog) return
    const line = formatConnectionStatus(event)
    if (line) process.stderr.write(`${line}\n`)
  }

  private resolveMe(): ConnectionEventMap['connect']['me'] {
    const user = this._socket?.user
    if (user && typeof user.id === 'string' && user.id.length > 0) {
      return user as ConnectionEventMap['connect']['me']
    }
    const credsMe = this.creds?.me
    if (credsMe && typeof credsMe.id === 'string' && credsMe.id.length > 0) {
      return credsMe as ConnectionEventMap['connect']['me']
    }
    return { id: '' }
  }

  get provider(): ProviderKind {
    return this._provider
  }

  get state(): ConnectionState {
    return this.machine.state
  }

  get socket(): BaileysSocket | undefined {
    return this._socket
  }

  /**
   * Voice and video calls through the optional `baileys-voip` package (Baileys 7.2.0+).
   * Resolves the call manager for the current socket; a reconnect gets a fresh one.
   * Throws `FEATURE_UNAVAILABLE` with the install command when the package is missing.
   */
  async calls(options?: Record<string, unknown>): Promise<VoipCallManager> {
    this.assertWebProvider('calls()')
    const socket = this._socket
    if (!socket) throw new ZaileysDomainError('NOT_CONNECTED', 'client not connected')
    if (this.voip?.socket === socket) return this.voip.manager
    const { createCallManager } = await loadVoip()
    this.releaseVoip()
    const manager = createCallManager(socket, options)
    this.voip = { socket, manager }
    return manager
  }

  private releaseVoip(): void {
    const current = this.voip
    this.voip = undefined
    current?.manager.destroy().catch((err) => this.logger.warn({ err }, 'voip call manager destroy failed'))
  }

  /** Web-only surfaces fail loud on the cloud provider instead of dying deeper with a vague error. */
  private assertWebProvider(feature: string): void {
    if (this._provider === 'cloud') throw new ZaileysProviderError(feature)
  }

  get group(): GroupModule {
    this.assertWebProvider('group')
    return (this._group ??= new GroupModule(
      () => this._socket as unknown as DomainSocketLike | undefined,
      this.operationGuard,
    ))
  }

  get privacy(): PrivacyModule {
    this.assertWebProvider('privacy')
    return (this._privacy ??= new PrivacyModule(
      () => this._socket as unknown as DomainSocketLike | undefined,
    ))
  }

  get newsletter(): NewsletterModule {
    this.assertWebProvider('newsletter')
    return (this._newsletter ??= new NewsletterModule(
      () => this._socket as unknown as DomainSocketLike | undefined,
      this.operationGuard,
    ))
  }

  get community(): CommunityModule {
    this.assertWebProvider('community')
    return (this._community ??= new CommunityModule(
      () => this._socket as unknown as DomainSocketLike | undefined,
      this.operationGuard,
    ))
  }

  get profile(): ProfileModule {
    this.assertWebProvider('profile')
    return (this._profile ??= new ProfileModule(
      () => this._socket as unknown as DomainSocketLike | undefined,
    ))
  }

  get chat(): ChatModule {
    this.assertWebProvider('chat')
    return (this._chat ??= new ChatModule(
      () => this._socket as unknown as DomainSocketLike | undefined,
      async (jid) => {
        try {
          const msgs = await this.store.listMessages(jid, { limit: 1 })
          const toSeconds = (ts: unknown): number => {
            if (typeof ts === 'number') return ts
            if (ts != null && typeof (ts as { toNumber?: unknown }).toNumber === 'function') {
              return (ts as { toNumber(): number }).toNumber()
            }
            const n = Number(ts ?? 0)
            return Number.isFinite(n) ? n : 0
          }
          return msgs
            .filter((m) => m.key != null)
            .map((m) => ({ key: m.key, messageTimestamp: toSeconds(m.messageTimestamp) }))
            .filter((m) => m.messageTimestamp > 0)
        } catch {
          return []
        }
      },
    ))
  }

  get contact(): ContactModule {
    this.assertWebProvider('contact')
    return (this._contact ??= new ContactModule(
      () => this._socket as unknown as DomainSocketLike | undefined,
      (input) => (isJid(input) ? input : `${input.replace(/\D/g, '')}@s.whatsapp.net`),
    ))
  }

  get business(): BusinessModule {
    this.assertWebProvider('business')
    return (this._business ??= new BusinessModule(
      () => this._socket as unknown as DomainSocketLike | undefined,
    ))
  }

  get presence(): PresenceModule {
    this.assertWebProvider('presence')
    return (this._presence ??= new PresenceModule(
      () => this._socket as unknown as AutomationSocketLike | undefined,
      this.presenceThrottle,
    ))
  }

  async broadcast(
    jids: string[],
    build: (b: MessageBuilder<'init'>) => MessageBuilder<'content-set'>,
    options?: BroadcastOptions,
  ): Promise<BroadcastResult> {
    this.requireSocket()
    return runBroadcast(jids, build, { sendTo: (jid) => this.send(jid) }, options)
  }

  async scheduleAt(
    date: Date,
    build: (b: MessageBuilder<'init'>) => MessageBuilder<'content-set'>,
  ): Promise<ScheduleHandle> {
    return this.ensureScheduler().scheduleAt(date, build)
  }

  private ensureScheduler(): Scheduler {
    return (this._scheduler ??= new Scheduler({
      store: this.store,
      sendSnapshot: (snapshot: ScheduledContentSnapshot) => this.dispatchSnapshot(snapshot),
      logger: this.logger,
      ...(this.scheduleLimiter ? { acquire: () => this.scheduleLimiter!.acquire() } : {}),
    }))
  }

  private async dispatchSnapshot(snapshot: ScheduledContentSnapshot): Promise<void> {
    const socket = this.requireSocket()
    await socket.sendMessage(snapshot.recipient, snapshot.content, snapshot.options)
  }

  async connect(): Promise<void> {
    if (this._provider === 'cloud') return this.connectCloud()
    if (this.authType === 'pairing' && !this.phoneNumber) {
      throw new ZaileysConnectionError('INVALID_OPTIONS', 'phoneNumber is required when authType is "pairing"')
    }
    if (this.machine.state === 'connecting' || this.machine.state === 'connected') {
      return
    }
    if (
      this.machine.state !== 'idle' &&
      this.machine.state !== 'disconnected' &&
      this.machine.state !== 'reconnecting'
    ) {
      return
    }
    if (this._socket) {
      for (const c of this.listenerCleanup) c.off()
      this.listenerCleanup = []
      this._socket = undefined
    }
    if (this.storesClosedByDisconnect) await this.reopenStores()
    const fromReconnect = this.machine.state === 'reconnecting'
    if (!fromReconnect) {
      this.authGuard.reset()
      this.authExhausted = false
    }
    this.machine.transition('connecting')
    this.connectAttemptSeq += 1
    const attempt = this.connectAttemptSeq
    this.pairingRequested = false
    this.openedThisRun = false
    if (!fromReconnect) this.logStatus({ kind: 'connecting', sessionId: this.sessionId })
    if (this.cacheSignal && !this.cachedSignalWrap) {
      this.auth = makeCacheableAuthStore(this.auth, { logger: this.logger as never })
      this.cachedSignalWrap = true
    }
    void this.warmVersion()
    /**
     * Load before the socket exists. Baileys reads `creds.routingInfo` synchronously and decides
     * register-vs-login from `creds.me` on open, so a socket built on an empty object loses the
     * routing hint and can re-register the device — silently replacing a valid session.
     */
    let loaded: AuthenticationCreds | undefined
    try {
      loaded = await this.auth.creds.readCreds()
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      if (this.machine.canTransition('disconnected')) this.machine.transition('disconnected')
      const message = 'failed to read stored credentials; aborting connect to protect the session'
      this.logger.error(error, message)
      /** Store errors keep their class so code branching on STORE_* codes from connect() still matches. */
      if (err instanceof ZaileysStoreError) throw err
      throw new ZaileysConnectionError('CREDS_READ_FAILED', message, { cause: err })
    }
    /** A disconnect() during the read already closed the stores; a socket now would outlive it. */
    if (attempt !== this.connectAttemptSeq || this.state !== 'connecting') {
      throw new ZaileysConnectionError('CONNECT_ABORTED', 'disconnected before connect resolved')
    }
    /** Not awaited: the socket opens long after this resolves, and fresh timers win over saved ones anyway. */
    void this.loadChatTimers()
    this.credsLoadedAtConnect = Boolean(loaded)
    const creds = Object.assign({} as AuthenticationCreds, loaded ?? initAuthCreds())
    this.creds = creds
    const keys = signalKeyStoreFromAuthStore(this.auth.signal, this.logger)
    const config: UserFacingSocketConfig = {
      markOnlineOnConnect: false,
      syncFullHistory: false,
      qrTimeout: QR_DEFAULT_TTL_MS,
      ...this.socketCaches,
      cachedGroupMetadata: (jid) => this.group.cachedMetadata(jid).catch(() => undefined),
      ...(this.waVersion ? { version: this.waVersion } : {}),
      ...this.baileysExtra,
      auth: { creds, keys },
      logger: this.logger as never,
      getMessage: (key) => this.resolveMessageForResend(key),
      patchMessageBeforeSending: this.patchOutgoing as never,
    }
    /** Armed before the socket so an immediate close cannot land with no rejection handler. */
    const promise = new Promise<void>((resolve, reject) => {
      const prevResolve = this.connectResolve
      const prevReject = this.connectReject
      this.connectResolve = () => {
        prevResolve?.()
        resolve()
      }
      this.connectReject = (err) => {
        prevReject?.(err)
        reject(err)
      }
    })
    const socket = makeWASocket(config)
    this._socket = socket
    this.applyChatTimerByDefault(socket)
    this.store.bind(socket as unknown as BaileysSocketLike)
    this.wireSocket(socket)
    return promise
  }

  /** Create the cloud transport + attach the inbound pipeline exactly once — independent of connect(). */
  private ensureCloudRuntime(): CloudTransport {
    const transport = (this.cloudTransport ??= new CloudTransport(this.cloudOptions as CloudOptions))
    if (!this.cloudRuntimeReady) {
      this.cloudRuntimeReady = true
      this.store.bind(transport as unknown as BaileysSocketLike)
      this.attachCloudPipeline(transport, (this.cloudOptions as CloudOptions).phoneNumberId)
    }
    return transport
  }

  private async connectCloud(): Promise<void> {
    if (this.machine.state === 'connecting' || this.machine.state === 'connected') return
    this.machine.transition('connecting')
    this.logStatus({ kind: 'connecting', sessionId: this.sessionId })
    const transport = this.ensureCloudRuntime()
    try {
      const me = await transport.connect()
      this.machine.transition('connected')
      this.logStatus({ kind: 'connected', id: me.id })
      this.emit('connect', { sessionId: this.sessionId, me })
    } catch (err) {
      this.machine.transition('disconnected')
      throw err
    }
  }

  private attachCloudPipeline(transport: CloudTransport, meId: string): void {
    const selfJid = meId.includes('@') ? meId : `${meId}@s.whatsapp.net`
    this.inboundHandle?.detach()
    this.inboundHandle = attachInboundPipeline(this, transport as unknown as PipelineSocketLike, {
      selfJid,
      channelId: this.sessionId,
      receiverId: selfJid,
      prefixes: this.commandPrefixes,
      logger: this.logger,
      ...(this.citationConfig != null ? { citationConfig: this.citationConfig } : {}),
      receiverName: () => Promise.resolve(null),
      resolveQuoted: (id, remoteJid) => this.lookupQuoted(id, remoteJid),
      resolveLidToPn: () => Promise.resolve(null),
      sendReply: async (target, content, opts, quoted) =>
        await this.replyWithSameLifetime(target, content, opts, quoted),
      react: (key, emoji) => this.react(key, emoji),
      ignoreMe: this.ignoreMe,
    })
    transport.ev.on('cloud.status', (status: unknown) => {
      this.emit('message-status', status as ClientEventMap['message-status'])
    })
    transport.ev.on('cloud.template-status', (tpl: unknown) => {
      this.emit('template-status', tpl as ClientEventMap['template-status'])
    })
    transport.ev.on('cloud.flow-response', (flow: unknown) => {
      this.emit('flow-response', flow as ClientEventMap['flow-response'])
    })
    transport.ev.on('cloud.order', (order: unknown) => {
      this.emit('order', order as ClientEventMap['order'])
    })
    this.attachCommandsIfReady()
  }

  /**
   * Framework-agnostic Meta webhook endpoint (cloud provider only): handles the GET
   * verification challenge and signed POST deliveries, then feeds events into the client.
   */
  webhook(): WebhookHandler {
    if (this._provider !== 'cloud') {
      throw new ZaileysCloudError('CONFIG', 'webhook() is only available on the cloud provider')
    }
    const cloud = this.cloudOptions as CloudOptions
    return createWebhookHandler({
      ...(cloud.verifyToken !== undefined ? { verifyToken: cloud.verifyToken } : {}),
      ...(cloud.appSecret !== undefined ? { appSecret: cloud.appSecret } : {}),
      ...(cloud.allowUnsigned === true ? { allowUnsigned: true } : {}),
      onPayload: (payload) => {
        this.ensureCloudRuntime().ingest(payload)
      },
    })
  }

  private async disconnectCloud(): Promise<void> {
    if (this.machine.state === 'idle' || this.machine.state === 'disconnected') return
    if (this.machine.canTransition('disconnecting')) this.machine.transition('disconnecting')
    await this.cloudTransport?.disconnect()
    this._conversation?.cancelAll()
    this.machine.transition('disconnected')
    this.emit('disconnect', { sessionId: this.sessionId, reason: 'unknown', willReconnect: false })
  }

  async disconnect(): Promise<void> {
    if (this._provider === 'cloud') return this.disconnectCloud()
    if (this.disconnectInflight) return this.disconnectInflight
    if (this.machine.state === 'idle') return
    if (this.machine.state === 'disconnected') {
      /** A close that did not reconnect already released the runtime; only the stores stay open. */
      if (this.connectAttemptSeq === 0 || this.storesClosedByDisconnect) return
      this.disconnectInflight = this.closeStores()
    } else {
      this.disconnectInflight = this.teardown()
    }
    const inflight = this.disconnectInflight.finally(() => {
      this.disconnectInflight = undefined
    })
    this.disconnectInflight = inflight
    return inflight
  }

  /** Stops every timer, watcher and listener a connection started, so nothing fires on a dead socket. */
  private async releaseRuntime(): Promise<void> {
    this.releaseVoip()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    this.networkProbe?.abort()
    this.networkProbe = undefined
    this.stopWatchdog()
    this.inboundHandle?.detach()
    this.inboundHandle = undefined
    this.detachCommands()
    this.autoDeleteSweeper?.stop()
    this.autoDeleteSweeper = undefined
    const loader = this.pluginLoader
    this.pluginLoader = undefined
    this.pluginRegistry = undefined
    this._scheduler?.dispose()
    this._presence?.dispose()
    this._conversation?.cancelAll()
    for (const c of this.listenerCleanup) c.off()
    this.listenerCleanup = []
    await loader?.stop().catch(() => undefined)
  }

  private async closeStores(): Promise<void> {
    await this.saveChatTimers()
    try {
      await this.auth.signal.close()
    } catch (err) {
      this.logger.warn(err, 'auth.signal.close failed')
    }
    try {
      await this.store.close()
    } catch (err) {
      this.logger.warn(err, 'store.close failed')
    }
    this.storesClosedByDisconnect = true
  }

  private async teardown(): Promise<void> {
    this.machine.transition('disconnecting')
    const socket = this._socket
    this._socket = undefined
    await this.releaseRuntime()
    if (socket) {
      try {
        socket.end(undefined)
      } catch (err) {
        this.logger.warn(err, 'socket.end threw')
      }
    }
    await this.closeStores()
    this.machine.transition('disconnected')
    if (this.disconnectEmittedFor !== this.connectAttemptSeq) {
      const reason: DisconnectReasonDomain = this.pendingDisconnectReason ?? 'unknown'
      this.pendingDisconnectReason = undefined
      this.disconnectEmittedFor = this.connectAttemptSeq
      this.emit('disconnect', { sessionId: this.sessionId, reason, willReconnect: false })
    }
    this.rejectPendingConnect(new ZaileysConnectionError('CONNECT_ABORTED', 'disconnected before connect resolved'))
  }

  async logout(): Promise<void> {
    this.pendingDisconnectReason = 'logged-out'
    if (this._socket) {
      try {
        await this._socket.logout()
      } catch (err) {
        this.logger.warn(err, 'socket.logout failed')
      }
    }
    await this.quarantineCreds()
    try {
      await this.auth.signal.clear()
    } catch (err) {
      this.logger.warn(err, 'auth.signal.clear failed')
    }
    try {
      await this.auth.creds.deleteCreds()
    } catch (err) {
      this.logger.warn(err, 'auth.creds.deleteCreds failed')
    }
    if (this.machine.state === 'idle' || this.machine.state === 'disconnected') {
      if (this.disconnectEmittedFor !== this.connectAttemptSeq) {
        this.disconnectEmittedFor = this.connectAttemptSeq
        this.emit('disconnect', {
          sessionId: this.sessionId,
          reason: 'logged-out',
          willReconnect: false,
        })
      }
      this.pendingDisconnectReason = undefined
      return
    }
    await this.disconnect()
  }

  command(spec: string | CommandSpec, handler: CommandHandler): this {
    ;(this.commandRegistry ??= new CommandRegistry()).register(spec, handler)
    this.attachCommandsIfReady()
    return this
  }

  unregisterCommand(spec: string | CommandSpec): this {
    this.commandRegistry?.unregister(spec)
    return this
  }

  /** Every registered command with its description and guards — build a help menu from this. */
  commands(): RegisteredCommand[] {
    return this.commandRegistry?.describe() ?? []
  }

  use(middleware: Middleware): this {
    this.commandMiddleware.push(middleware)
    return this
  }

  unuse(middleware: Middleware): this {
    const idx = this.commandMiddleware.indexOf(middleware)
    if (idx >= 0) this.commandMiddleware.splice(idx, 1)
    return this
  }

  /** Next matching inbound message in `chat`. Rejects `ASK_TIMEOUT`, `ASK_CANCELLED`, or `ASK_LIMIT` past 1000 waits. */
  waitForMessage(options: WaitForMessageOptions): Promise<MessageContext> {
    if (this.machine.state === 'disconnecting' || this.machine.state === 'disconnected') {
      return Promise.reject(
        new ZaileysCommandError('ASK_CANCELLED', 'waitForMessage() was cancelled: the client is disconnected'),
      )
    }
    return (this._conversation ??= new ConversationRegistry()).wait(options)
  }

  private attachCommandsIfReady(): void {
    if (this.commandDispatcher) return
    if (this.commandPrefixes.length === 0) return
    if (this.commandRegistry === undefined || this.commandRegistry.list().length === 0) return
    if (!this._socket) return
    const registry = this.commandRegistry
    this.commandDispatcher = attachCommandDispatcher({
      registry,
      middleware: this.commandMiddleware,
      prefixes: this.commandPrefixes,
      logger: this.logger,
      ...(this.commandFlood ? { flood: this.commandFlood } : {}),
      /**
       * `message` rather than `text`: a command is just as often a media caption (`.sticker` on a
       * photo), and the `text` event deliberately excludes captions.
       */
      onText: (handler) => {
        const wrapped = (msg: MessageContext): void => handler(msg)
        this.on('message', wrapped)
        return () => this.off('message', wrapped)
      },
      buildContext: (resolved, msg) => this.buildCommandContext(resolved, msg),
      isAwaited: (msg) => this._conversation?.offer(msg) === true,
      isAdmin: (groupJid, senderJid) => this.isGroupAdmin(groupJid, senderJid),
      onError: (error, ctx) => {
        if (this.listenerCount('command-error') === 0) return false
        this.emit('command-error', { command: ctx.command, error, ctx })
        return true
      },
      onNotFound: (name, msg) => {
        if (this.listenerCount('command-not-found') === 0) return
        this.emit('command-not-found', { command: name, message: msg })
      },
      onBlocked: (block, ctx) => {
        this.emit('command-blocked', {
          command: ctx.command,
          reason: block.reason,
          ...(block.retryIn !== undefined ? { retryIn: block.retryIn } : {}),
          ctx,
        })
      },
    })
  }

  /** Replies inherit the quoted message's disappearing timer, so an answer never outlives its thread. */
  private async replyWithSameLifetime(
    target: string,
    content: string,
    opts: TextOptions | undefined,
    quoted: WAMessage,
  ): Promise<WAMessageKey> {
    const builder = this.send(target).text(content, opts)
    const expiration = ephemeralExpirationOf(quoted)
    const withLifetime = expiration !== undefined ? builder.disappearing(expiration) : builder
    return withLifetime.reply(quoted)
  }

  /** Admin lookup for the `admin` guard. Never throws — an unreachable group means "not an admin". */
  private async isGroupAdmin(groupJid: string, senderJid: string): Promise<boolean> {
    try {
      const meta = await this.group.metadata(groupJid)
      /** Namespace-aware: a LID must never satisfy an admin entry stored as a phone number. */
      return (meta.participants ?? []).some((p) => {
        const entry = p as unknown as Record<string, unknown>
        const ids = [p.id, entry['phoneNumber'], entry['jid']].filter(
          (v): v is string => typeof v === 'string',
        )
        return ids.some((id) => sameUser(id, senderJid)) && p.admin != null
      })
    } catch {
      return false
    }
  }

  private buildCommandContext(resolved: ResolvedCommand, msg: MessageContext): CommandContext {
    let lastSentKey: WAMessageKey | undefined
    const reply = async (content: string, opts?: TextOptions): Promise<WAMessageKey> => {
      const target = msg.message().key.remoteJid ?? msg.roomId ?? msg.senderId
      const key = await this.replyWithSameLifetime(target, content, opts, msg.message())
      lastSentKey = key
      return key
    }
    return {
      ...msg,
      raw: resolved.raw,
      command: resolved.command,
      args: resolved.args,
      flags: resolved.flags,
      json: resolved.json,
      client: this,
      send: (to?: string) => this.send(to ?? msg.roomId ?? msg.senderId),
      reply,
      react: (emoji: string): Promise<WAMessageKey> => this.react(msg.message().key, emoji),
      edit: async (content: string): Promise<void> => {
        if (lastSentKey === undefined) {
          throw new ZaileysCommandError('NO_SENT_MESSAGE', 'ctx.edit requires a prior ctx.reply')
        }
        await this.edit(lastSentKey).text(content)
      },
      session: this.session(msg.senderId),
      ask: (question: string, options?: AskOptions): Promise<MessageContext> =>
        this.askInContext(msg, reply, question, options),
    }
  }

  /** The wait starts before the question is sent, so an answer typed while it is in flight still counts. */
  private async askInContext(
    msg: MessageContext,
    reply: (content: string) => Promise<WAMessageKey>,
    question: string,
    options: AskOptions = {},
  ): Promise<MessageContext> {
    const stop = new AbortController()
    const answer = this.waitForMessage({
      chat: msg.roomId ?? msg.senderId,
      from: msg.senderId,
      signal: stop.signal,
      ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
      ...(options.filter === undefined ? {} : { filter: options.filter }),
    })
    /** Handled at once, so a rejection while the question is still sending never counts as unhandled. */
    answer.catch(() => undefined)
    try {
      await reply(question)
    } catch (err) {
      stop.abort()
      throw err
    }
    try {
      return await answer
    } catch (err) {
      const timeoutMessage = options.timeoutMessage
      if (timeoutMessage !== undefined && err instanceof ZaileysCommandError && err.code === 'ASK_TIMEOUT') {
        await reply(timeoutMessage).catch((sendErr: unknown) => this.logger.warn(sendErr, 'ctx.ask timeoutMessage failed'))
      }
      throw err
    }
  }

  /** The same per-user values as `ctx.session`, for code outside commands; `jid` may be a phone number. */
  session(jid: string): SessionHandle {
    this._sessions ??= new SessionScopes(this.store, this.logger)
    return this._sessions.handle(jid)
  }

  private detachCommands(): void {
    this.commandDispatcher?.detach()
    this.commandDispatcher = undefined
  }

  send(to: string): MessageBuilder<'init'> {
    const socket = this.requireBuilderSocket()
    const recordSent = (message: WAMessage): void => {
      void this.store.saveMessage(message).catch((err) => this.logger.warn(err, 'recordSent failed'))
    }
    const inherit = (jid: string): number | undefined => this.chatTimerOf(jid)
    if (this._provider === 'cloud' || isJid(to)) {
      return MessageBuilder.create(socket, to, undefined, recordSent, inherit)
    }
    return MessageBuilder.create(
      socket,
      to,
      (raw) => this.resolveRecipient(raw),
      recordSent,
      inherit,
    )
  }

  private rememberChatExpiration(msg: MessageContext): void {
    const room = msg.roomId
    /** A status reports its poster as the room, but it never carries that chat's timer. */
    if (room === null || msg.isStory) return
    /** baileys flushes a catch-up batch's chats.update before its messages, so their timers may be stale. */
    if (msg.isOld) return
    /** Own messages may predate the timer; our own sends echo back as old upserts and are skipped above. */
    if (msg.isFromMe && msg.ephemeralDuration === null) return
    this.setChatTimer(room, msg.ephemeralDuration)
  }

  private chatTimerOf(jid: string): number | undefined {
    return this.chatExpiration.get(normalizedUserJid(jid))
  }

  /** Records a chat's disappearing timer under both its PN and LID so either addressing form inherits it. */
  private setChatTimer(jid: string, seconds: number | null | undefined): void {
    const apply = (key: string): boolean => {
      if (!seconds || seconds <= 0) {
        const cleared = this.chatTimersClearedDuringLoad
        if (cleared !== undefined && cleared.size < CHAT_TIMER_MAX) cleared.add(key)
        if (!this.chatExpiration.delete(key)) return false
        this.saveChatTimersSoon()
        return true
      }
      if (this.chatExpiration.get(key) === seconds) return false
      if (this.chatExpiration.size >= CHAT_TIMER_MAX && !this.chatExpiration.has(key)) {
        const oldest = this.chatExpiration.keys().next().value
        if (oldest !== undefined) this.chatExpiration.delete(oldest)
      }
      this.chatExpiration.set(key, seconds)
      this.saveChatTimersSoon()
      return true
    }
    const key = normalizedUserJid(jid)
    const changed = apply(key)
    const mapping = this.lidMapping()
    /** getLIDForPN falls back to a USync query, so asking for every untimed chat or repeat message floods WhatsApp. */
    const alias = key.endsWith('@lid')
      ? mapping?.getPNForLID
      : key.endsWith('@s.whatsapp.net') && changed
        ? mapping?.getLIDForPN
        : undefined
    if (alias === undefined) return
    void Promise.resolve()
      .then(() => alias.call(mapping, key))
      .then((other) => {
        if (other) apply(normalizedUserJid(other))
      })
      .catch((err) => this.logger.debug(err, 'chat timer alias lookup failed'))
  }

  /** Timers live in the store's session values so a restart does not forget them until the chat speaks again. */
  private saveChatTimersSoon(): void {
    if (!this.store.setSessionValue || this.chatTimersSave) return
    this.chatTimersSave = setTimeout(() => void this.saveChatTimers(), 1000)
    this.chatTimersSave.unref?.()
  }

  private async saveChatTimers(): Promise<void> {
    if (!this.chatTimersSave) return
    clearTimeout(this.chatTimersSave)
    this.chatTimersSave = undefined
    try {
      await this.store.setSessionValue?.(CHAT_TIMER_SCOPE, 'timers', Object.fromEntries(this.chatExpiration))
    } catch (err) {
      this.logger.warn(err, 'saving chat timers failed')
    }
  }

  /** Once per client: after that memory is newer than the store, whose save may still trail a clear. */
  private async loadChatTimers(): Promise<void> {
    if (!this.store.getSessionValue || this.chatTimersLoaded) return
    this.chatTimersLoaded = true
    const cleared = new Set<string>()
    this.chatTimersClearedDuringLoad = cleared
    try {
      const saved = await this.store.getSessionValue(CHAT_TIMER_SCOPE, 'timers')
      if (!saved || typeof saved !== 'object') return
      for (const [jid, seconds] of Object.entries(saved as Record<string, unknown>)) {
        /** A timer learned or cleared this run is newer than the saved one. */
        if (typeof seconds === 'number' && seconds > 0 && !this.chatExpiration.has(jid) && !cleared.has(jid)) {
          this.chatExpiration.set(jid, seconds)
        }
      }
    } catch (err) {
      this.logger.warn(err, 'loading chat timers failed')
    } finally {
      this.chatTimersClearedDuringLoad = undefined
    }
  }

  /**
   * Raw socket sends skip the builder, so without this WhatsApp marks them "sender may be using an
   * older WhatsApp" in chats with disappearing messages on. Fills the chat's timer unless the caller set one.
   */
  private applyChatTimerByDefault(socket: BaileysSocket): void {
    const timerFor = (jid: string): number | undefined =>
      typeof jid !== 'string' || jid.endsWith('@newsletter') || jid === 'status@broadcast' ? undefined : this.chatTimerOf(jid)
    if (typeof socket.sendMessage === 'function') {
      socket.sendMessage = new Proxy(socket.sendMessage, {
        apply: (target, thisArg, args: Parameters<BaileysSocket['sendMessage']>) => {
          const [jid, content, options = {}] = args
          const c = (content ?? {}) as Record<string, unknown>
          const control = CONTROL_CONTENT.some((k) => k in c)
          const timer = options.ephemeralExpiration === undefined && !control ? timerFor(jid) : undefined
          if (timer !== undefined) args = [jid, content, { ...options, ephemeralExpiration: timer }]
          const sent: unknown = Reflect.apply(target, thisArg, args)
          if (typeof jid !== 'string' || !('disappearingMessagesInChat' in c)) return sent
          const v = c['disappearingMessagesInChat']
          /** Recorded only once accepted: a refused toggle (not a group admin) leaves the chat's timer as it was. */
          return Promise.resolve(sent).then((result) => {
            this.setChatTimer(jid, v === true ? 604800 : typeof v === 'number' ? v : null)
            return result
          })
        },
      })
    }
    if (typeof socket.relayMessage === 'function') {
      socket.relayMessage = new Proxy(socket.relayMessage, {
        apply: (target, thisArg, args: Parameters<BaileysSocket['relayMessage']>) => {
          const [jid, message, opts] = args
          const timer = opts?.statusJidList ? undefined : timerFor(jid)
          const inner = timer === undefined || !message ? undefined : normalizeMessageContent(message)
          const type = inner ? getContentType(inner) : undefined
          if (inner && type && !RELAY_NO_TIMER.has(type)) {
            if (type === 'conversation') {
              inner.extendedTextMessage = { text: inner.conversation ?? '' }
              delete inner.conversation
            }
            const body = inner[type === 'conversation' ? 'extendedTextMessage' : type] as
              | { contextInfo?: { expiration?: number | null } | null }
              | null
              | undefined
            if (body && typeof body === 'object') {
              body.contextInfo ??= {}
              body.contextInfo.expiration ??= timer ?? null
            }
          }
          return Reflect.apply(target, thisArg, args)
        },
      })
    }
  }

  edit(key: WAMessageKey): EditBuilder {
    this.assertWebProvider('edit')
    return new EditBuilder(this.requireSocket() as unknown as BuilderSocketLike, key)
  }

  async delete(key: WAMessageKey, opts?: DeleteOptions): Promise<void> {
    this.assertWebProvider('delete')
    await deleteMessage(this.requireSocket() as unknown as BuilderSocketLike, key, opts)
  }

  async react(key: WAMessageKey, emoji: string): Promise<WAMessageKey> {
    return reactToMessage(this.requireBuilderSocket(), key, emoji)
  }

  /**
   * Reject an incoming call (🔗 unofficial only — the Cloud API has no calls). Pass the
   * `call-incoming` payload directly, or the raw `callId` + caller jid.
   */
  async rejectCall(call: Extract<CallPayload, { kind: 'incoming' }>): Promise<void>
  async rejectCall(callId: string, from: string): Promise<void>
  async rejectCall(
    callOrId: Extract<CallPayload, { kind: 'incoming' }> | string,
    from?: string,
  ): Promise<void> {
    this.assertWebProvider('rejectCall')
    if (typeof callOrId === 'string') {
      if (typeof from !== 'string' || from.length === 0) {
        throw new ZaileysAutomationError('NOT_CONNECTED', 'rejectCall(callId, from) requires the caller jid')
      }
      return this.autoRejectCall.reject(callOrId, from)
    }
    return this.autoRejectCall.reject(callOrId.callId, callOrId.from)
  }

  /** Cloud provider only: management surface (templates, profile, flows, blocklist, qr, analytics, phone). */
  get cloud(): CloudModule {
    if (this._provider !== 'cloud') {
      throw new ZaileysCloudError('CONFIG', "wa.cloud requires provider: 'cloud'")
    }
    return (this._cloudModule ??= new CloudModule(
      this.cloudOptions as CloudOptions,
      () => (this.cloudTransport ??= new CloudTransport(this.cloudOptions as CloudOptions)),
    ))
  }

  /** Cloud provider only: send an approved Meta message template by name + language. */
  async sendTemplate(
    to: string,
    name: string,
    languageCode: string,
    components?: Array<Record<string, unknown>>,
  ): Promise<WAMessageKey> {
    if (this._provider !== 'cloud' || !this.cloudTransport) {
      throw new ZaileysCloudError('CONFIG', 'sendTemplate() is only available on the cloud provider')
    }
    const sent = await this.cloudTransport.sendTemplate(to, name, languageCode, components)
    return sent.key
  }

  /** Cloud provider only: mark an inbound message read (optionally showing a typing indicator). */
  async markRead(messageId: string, opts?: { typing?: boolean }): Promise<void> {
    if (this._provider !== 'cloud' || !this.cloudTransport) {
      throw new ZaileysCloudError('CONFIG', 'markRead(messageId) is only available on the cloud provider')
    }
    await this.cloudTransport.markRead(messageId, opts)
  }

  async forward(key: WAMessageKey, to: string): Promise<WAMessageKey> {
    const socket = this.requireSocket()
    const recipient = await this.resolveRecipient(to)
    return forwardMessage(socket as unknown as BuilderSocketLike, this.store, key, recipient)
  }

  async pin(key: WAMessageKey, opts?: PinOptions): Promise<WAMessageKey> {
    this.assertWebProvider('pin')
    return pinMessage(this.requireSocket() as unknown as BuilderSocketLike, key, true, opts)
  }

  async unpin(key: WAMessageKey): Promise<WAMessageKey> {
    this.assertWebProvider('unpin')
    return pinMessage(this.requireSocket() as unknown as BuilderSocketLike, key, false)
  }

  async setDisappearing(to: string, seconds: number): Promise<void> {
    this.assertWebProvider('setDisappearing')
    const recipient = await this.resolveRecipient(to)
    const socket = this.requireSocket() as unknown as BuilderSocketLike
    await socket.sendMessage(recipient, { disappearingMessagesInChat: seconds } as never)
  }

  /** Group status media must be wrapped after baileys computes the stanza's mediatype; see status-wrap. */
  private readonly patchOutgoing = async (message: object, jids?: string[]): Promise<object> => {
    const wrapped = applyGroupStatusWrap(message)
    const userPatch = (
      this.baileysExtra as { patchMessageBeforeSending?: (m: object, j?: string[]) => unknown }
    ).patchMessageBeforeSending
    if (typeof userPatch !== 'function') return wrapped
    return (await userPatch(wrapped, jids)) as object
  }

  private resolveRecipient(to: string): Promise<string> {
    return resolveUsername(this.requireSocket() as unknown as UsernameResolveSocketLike, to, this.usernameCache)
  }

  private requireSocket(): BaileysSocket {
    if (!this._socket) {
      throw new ZaileysBuilderError('INVALID_OPTIONS', 'client not connected')
    }
    return this._socket
  }

  /** Messaging seam: baileys socket or the cloud transport, whichever the provider dictates. */
  private requireBuilderSocket(): BuilderSocketLike {
    if (this._provider === 'cloud') {
      if (!this.cloudTransport || this.machine.state !== 'connected') {
        throw new ZaileysBuilderError('INVALID_OPTIONS', 'client not connected')
      }
      return this.cloudTransport
    }
    return this.requireSocket() as unknown as BuilderSocketLike
  }

  private attachEmitterLogger(): void {
    void this.logger
  }

  private wireSocket(socket: BaileysSocket): void {
    const onConnection = (update: ConnectionUpdate): void => {
      void this.handleConnectionUpdate(update)
    }
    const onCreds = (update: Partial<AuthenticationCreds>): void => {
      /** Never let an update walk a registered identity back to unpaired — that is session loss. */
      if (this.creds?.registered === true) {
        const dropsRegistration = 'registered' in update && update.registered !== true
        const dropsIdentity = 'me' in update && update.me == null
        if (dropsRegistration || dropsIdentity) {
          this.logger.error(
            { sessionId: this.sessionId },
            'refusing a creds update that would de-register the stored session',
          )
          return
        }
      }
      const merged = this.creds ? Object.assign(this.creds, update) : (update as AuthenticationCreds)
      this.creds = merged
      void this.auth.creds.writeCreds(merged).catch((err) => {
        this.logger.warn(err, 'auth.creds.writeCreds failed')
      })
    }
    const onRawCall = (node: unknown): void => {
      try {
        rememberCallerInfo(node)
      } catch (err) {
        this.logger.warn(err, 'rememberCallerInfo failed')
      }
    }
    const onGroupsUpdate = (updates: Array<{ id?: string | null; ephemeralDuration?: number | null }>): void => {
      for (const update of updates) {
        if (!update.id) continue
        this._group?.invalidateMetadata(update.id)
        if ('ephemeralDuration' in update) this.setChatTimer(update.id, update.ephemeralDuration)
      }
    }
    const onChats = (chats: Array<{ id?: string | null; ephemeralExpiration?: number | null }>): void => {
      for (const chat of chats) if (chat.id && 'ephemeralExpiration' in chat) this.setChatTimer(chat.id, chat.ephemeralExpiration)
    }
    const onHistory = (sync: { chats?: Array<{ id?: string | null; ephemeralExpiration?: number | null }> }): void => {
      if (sync.chats) onChats(sync.chats)
    }
    const onParticipantsUpdate = (update: { id: string }): void => {
      this._group?.invalidateMetadata(update.id)
    }
    socket.ev.on('connection.update', onConnection)
    socket.ev.on('creds.update', onCreds)
    socket.ev.on('groups.update', onGroupsUpdate)
    socket.ev.on('groups.upsert', onGroupsUpdate)
    socket.ev.on('chats.upsert', onChats)
    socket.ev.on('chats.update', onChats)
    socket.ev.on('messaging-history.set', onHistory)
    socket.ev.on('group-participants.update', onParticipantsUpdate)
    const ws = (socket as { ws?: { on?: unknown; off?: unknown } }).ws
    if (ws !== undefined && typeof ws.on === 'function' && typeof ws.off === 'function') {
      const raw = ws as { on: (e: string, f: (n: unknown) => void) => void; off: (e: string, f: (n: unknown) => void) => void }
      raw.on('CB:call', onRawCall)
      this.listenerCleanup.push({ off: () => raw.off('CB:call', onRawCall) })
    }
    this.listenerCleanup.push({
      off: () => socket.ev.off('connection.update', onConnection),
    })
    this.listenerCleanup.push({
      off: () => socket.ev.off('creds.update', onCreds),
    })
    this.listenerCleanup.push({ off: () => socket.ev.off('groups.update', onGroupsUpdate) })
    this.listenerCleanup.push({ off: () => socket.ev.off('groups.upsert', onGroupsUpdate) })
    this.listenerCleanup.push({ off: () => socket.ev.off('chats.upsert', onChats) })
    this.listenerCleanup.push({ off: () => socket.ev.off('chats.update', onChats) })
    this.listenerCleanup.push({ off: () => socket.ev.off('messaging-history.set', onHistory) })
    this.listenerCleanup.push({ off: () => socket.ev.off('group-participants.update', onParticipantsUpdate) })
  }

  private async handleConnectionUpdate(update: ConnectionUpdate): Promise<void> {
    if (update.qr) {
      await this.handleQrUpdate(update.qr)
    }
    if (update.connection === 'open') {
      this.handleOpen()
      return
    }
    if (update.connection === 'close') {
      await this.handleClose(update.lastDisconnect)
    }
  }

  private async handleQrUpdate(qr: string): Promise<void> {
    if (this.authExhausted) return
    /**
     * A QR for an already-registered identity means the socket took the registration path — pairing
     * again would overwrite a working session. Stop instead, and keep the stored creds intact.
     */
    if (this.creds?.registered === true) {
      const error = new ZaileysConnectionError(
        'SESSION_PROTECTED',
        'WhatsApp asked to pair again while a registered session is stored; aborting to protect it',
      )
      this.logger.error({ sessionId: this.sessionId }, error.message)
      if (this.listenerCount('error') > 0) this.emit('error', { sessionId: this.sessionId, error })
      void this.disconnect()
      return
    }
    if (this.authType === 'pairing' && this.phoneNumber) {
      if (this.pairingRequested) return
      const now = Date.now()
      const decision = this.authGuard.evaluate('pairing', now)
      if (!decision.allowed) {
        if (decision.reason === 'budget-exhausted') {
          this.handleAuthExhausted('pairing', decision.attempts, decision.max)
        }
        return
      }
      this.pairingRequested = true
      this.authGuard.record('pairing', now)
      if (this.machine.canTransition('pairing-pending')) {
        this.machine.transition('pairing-pending')
      }
      try {
        const flow = createPairingFlow({ phoneNumber: this.phoneNumber })
        const socket = this._socket
        if (!socket) return
        const result = await flow.requestCode(socket)
        this.logStatus({ kind: 'pairing-code', code: result.code })
        this.emit('pairing-code', {
          sessionId: this.sessionId,
          code: result.code,
          expiresAt: result.expiresAt,
        })
      } catch (err) {
        this.logger.warn(err, 'pairing-code request failed')
      }
      return
    }
    const now = Date.now()
    const decision = this.authGuard.evaluate('qr', now)
    if (!decision.allowed) {
      this.handleAuthExhausted('qr', decision.attempts, decision.max)
      return
    }
    this.authGuard.record('qr', now)
    if (this.machine.canTransition('qr-pending')) {
      this.machine.transition('qr-pending')
    }
    if (this.qrTerminal) {
      try {
        await printQrToTerminal(qr)
      } catch (err) {
        this.logger.warn(err, 'printQrToTerminal failed')
      }
    }
    this.logStatus({ kind: 'qr' })
    this.emit('qr', {
      sessionId: this.sessionId,
      qrString: qr,
      expiresAt: now + QR_DEFAULT_TTL_MS,
    })
  }

  private handleAuthExhausted(kind: ConnectionAuthType, attempts: number, max: number): void {
    if (this.authExhausted) return
    this.authExhausted = true
    this.logger.warn(
      { sessionId: this.sessionId, kind, attempts, max },
      `auth attempts exhausted (${attempts}/${max} ${kind}); stopping to avoid WhatsApp spam restriction — call connect() to retry`,
    )
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    this.emit('auth-exhausted', { sessionId: this.sessionId, kind, attempts, max })
    void this.disconnect()
  }

  private handleOpen(): void {
    if (this.machine.canTransition('connected')) {
      this.machine.transition('connected')
    }
    this.openedThisRun = true
    this.credsHintShown = false
    this.postOpenLogoutRetries = 0
    this.authExhausted = false
    this.authGuard.reset()
    this.reconnectStrategy.reset()
    this.outageStartedAt = undefined
    this.stallReported = false
    this.stalledLogoutDeferred = false
    /** Group events sent while offline never arrive, so nothing cached before this open can be trusted. */
    this._group?.invalidateMetadata()
    const me = this.resolveMe()
    this.logStatus({ kind: 'connected', id: typeof me.id === 'string' ? me.id : '' })
    this.emit('connect', { sessionId: this.sessionId, me: me as ConnectionEventMap['connect']['me'] })
    const socket = this._socket
    if (socket) {
      this.inboundHandle?.detach()
      this.inboundHandle = attachInboundPipeline(this, socket as unknown as PipelineSocketLike, {
        selfJid: typeof me.id === 'string' ? me.id : '',
        ...(typeof me.lid === 'string' && me.lid.length > 0 ? { selfLid: me.lid } : {}),
        ...(typeof me.name === 'string' && me.name.length > 0 ? { selfName: me.name } : {}),
        channelId: this.sessionId,
        receiverId: typeof me.id === 'string' ? me.id : '',
        prefixes: this.commandPrefixes,
        logger: this.logger,
        ...(this.baileysExtra.fetchAgent != null ? { mediaAgent: this.baileysExtra.fetchAgent } : {}),
        ...(this.citationConfig != null ? { citationConfig: this.citationConfig } : {}),
        groupMetadata: (groupId) => this.group.cachedMetadata(groupId).catch(() => null),
        receiverName: () => Promise.resolve(this.resolveMe().name ?? null),
        resolveQuoted: (id, remoteJid) => this.lookupQuoted(id, remoteJid),
        resolveLidToPn: (lid) => this.lidToPn(lid),
        sendReply: async (target, content, opts, quoted) =>
          await this.replyWithSameLifetime(target, content, opts, quoted),
        react: (key, emoji) => this.react(key, emoji),
        ignoreMe: this.ignoreMe,
      })
    }
    this.attachCommandsIfReady()
    this.startWatchdog()
    void this.ensureScheduler()
      .loadPending()
      .catch((err) => this.logger.warn(err, 'scheduler loadPending failed'))
    if (this.autoDeleteOptions) {
      this.autoDeleteSweeper?.stop()
      this.autoDeleteSweeper = new AutoDeleteSweeper({
        store: this.store,
        options: this.autoDeleteOptions,
        logger: this.logger,
      })
      this.autoDeleteSweeper.start()
    }
    if (this.pluginsOptions && !this.pluginLoader) {
      this.pluginRegistry = new PluginRegistry({
        client: this as unknown as PluginHost,
        logger: this.logger,
      })
      this.pluginLoader = new PluginLoader({
        registry: this.pluginRegistry,
        options: this.pluginsOptions,
        logger: this.logger,
      })
      void this.pluginLoader.start().catch((err) =>
        this.logger.error(err, 'plugin loader start failed'),
      )
    }
    const resolve = this.connectResolve
    this.connectResolve = undefined
    this.connectReject = undefined
    if (resolve) resolve()
  }

  private startWatchdog(): void {
    this.stopWatchdog()
    const socket = this._socket
    if (!this.watchdogOptions || !socket) return
    this.watchdog = attachConnectionWatchdog(socket, this.watchdogOptions, {
      logger: this.logger,
      sessionId: this.sessionId,
    })
  }

  private stopWatchdog(): void {
    this.watchdog?.stop()
    this.watchdog = undefined
  }

  /**
   * Retry receipts may only re-send our own messages (baileys 7.0.2 advisory): a forged receipt for
   * an inbound id would otherwise re-encrypt someone else's message to the requester. Custom stores
   * may ignore `fromMe` in the lookup, so both the key and the stored copy must be ours.
   */
  private async resolveMessageForResend(key: WAMessageKey): Promise<NonNullable<WAMessage['message']> | undefined> {
    if (!key.fromMe) return undefined
    try {
      const found = await this.store.getMessage(key)
      if (!found?.key?.fromMe) return undefined
      return found.message ?? undefined
    } catch (err) {
      this.logger.warn(err, 'getMessage resend lookup failed')
      return undefined
    }
  }

  private lidMapping(): LidMappingStore | undefined {
    return (this._socket as { signalRepository?: { lidMapping?: LidMappingStore } } | undefined)?.signalRepository
      ?.lidMapping
  }

  /** One round trip for many jids, so resolving a whole participant list is not N lookups. */
  private async lidMapBulk(
    method: 'getLIDsForPNs' | 'getPNsForLIDs',
    jids: string[],
    key: 'pn' | 'lid',
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    if (jids.length === 0) return out
    try {
      const fn = this.lidMapping()?.[method]
      if (typeof fn !== 'function') return out
      for (const pair of (await fn(jids)) ?? []) {
        if (pair?.pn != null && pair?.lid != null) out.set(pair[key], key === 'pn' ? pair.lid : pair.pn)
      }
    } catch {
      return out
    }
    return out
  }

  /** Resolve a `@lid` JID to its phone-number JID (uses WhatsApp's LID mapping; may hit the network). */
  async lidToPn(lid: string): Promise<string | null> {
    try {
      const fn = this.lidMapping()?.getPNForLID
      return typeof fn === 'function' ? await fn(lid) : null
    } catch {
      return null
    }
  }

  /** Resolve a phone-number JID to its `@lid` JID (uses WhatsApp's LID mapping; may hit the network). */
  async pnToLid(pn: string): Promise<string | null> {
    try {
      const fn = this.lidMapping()?.getLIDForPN
      return typeof fn === 'function' ? await fn(pn) : null
    } catch {
      return null
    }
  }

  /** Bulk {@link lidToPn}. Returns a `lid -> pn` map; jids WhatsApp could not resolve are simply absent. */
  async lidToPns(lids: string[]): Promise<Map<string, string>> {
    return this.lidMapBulk('getPNsForLIDs', lids, 'lid')
  }

  /** Bulk {@link pnToLid}. Returns a `pn -> lid` map; jids WhatsApp could not resolve are simply absent. */
  async pnToLids(pns: string[]): Promise<Map<string, string>> {
    return this.lidMapBulk('getLIDsForPNs', pns, 'pn')
  }

  /**
   * Looks up WhatsApp usernames (`@handle`) for many jids in one round trip. Returns a `jid -> username`
   * map; jids whose owner has not set a username are simply absent. Works best with `@lid` jids.
   */
  async usernames(jids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    if (jids.length === 0) return out
    const socket = this._socket as MexCapableSocket | undefined
    const send = socket?.query
    const nextTag = socket?.generateMessageTag
    if (typeof send !== 'function' || typeof nextTag !== 'function') return out

    const variables = {
      input: { query_input: jids.map((jid) => ({ jid })), telemetry: { context: 'INTERACTIVE' } },
      include_username: true,
      include_about_status: false,
      include_country_code: false,
    }
    try {
      const result = await send({
        tag: 'iq',
        attrs: { id: nextTag(), type: 'get', to: S_WHATSAPP_NET, xmlns: 'w:mex' },
        content: [
          {
            tag: 'query',
            attrs: { query_id: MEX_FETCH_USERS_QUERY_ID },
            content: Buffer.from(JSON.stringify({ variables }), 'utf-8'),
          },
        ],
      })
      for (const entry of parseMexUsers(result)) out.set(entry.jid, entry.username)
    } catch {
      return out
    }
    return out
  }

  /** Single-jid {@link usernames}. `null` when the account has no username or the lookup fails. */
  async getUsername(jid: string): Promise<string | null> {
    return (await this.usernames([jid])).get(jid) ?? null
  }

  /**
   * Download media bytes for a message stored in the message store (by key).
   * Tries both `fromMe` variants. `null` when the message is unknown or carries no media.
   */
  async downloadMedia(key: WAMessageKey): Promise<MediaDownloadResult | null> {
    const kinds: MediaKind[] = ['image', 'video', 'audio', 'document', 'sticker']
    const fields: Record<MediaKind, string> = {
      image: 'imageMessage',
      video: 'videoMessage',
      audio: 'audioMessage',
      document: 'documentMessage',
      sticker: 'stickerMessage',
    }
    for (const fromMe of [key.fromMe === true, key.fromMe !== true]) {
      const stored = await this.store.getMessage({ ...key, fromMe }).catch(() => undefined)
      const content = stored?.message as Record<string, unknown> | undefined
      if (stored == null || content == null) continue
      const kind = kinds.find((k) => content[fields[k]] != null)
      if (kind === undefined) return null
      if (this._provider === 'cloud') {
        const node = content[fields[kind]] as { cloudMediaId?: string } | undefined
        const mediaId = node?.cloudMediaId
        if (typeof mediaId !== 'string' || !this.cloudTransport) return null
        return this.cloudTransport.downloadMedia(mediaId)
      }
      const agent = this.baileysExtra.fetchAgent
      return createDownloadFn(stored, kind, this.logger, agent != null ? { agent } : undefined)()
    }
    return null
  }

  private async lookupQuoted(id: string, remoteJid: string): Promise<WAMessage | null> {
    for (const fromMe of [false, true]) {
      try {
        const found = await this.store.getMessage({ id, remoteJid, fromMe })
        if (found != null) return found
      } catch {
        continue
      }
    }
    return null
  }

  private async handleClose(lastDisconnect: ConnectionUpdate['lastDisconnect']): Promise<void> {
    this.stopWatchdog()
    this.inboundHandle?.detach()
    this.inboundHandle = undefined
    this.detachCommands()
    const detail = extractDisconnectDetail(lastDisconnect?.error)
    const reason = mapDisconnectReason(detail.statusCode)
    this.outageStartedAt ??= Date.now()
    let willReconnect = false
    /** Post-open logged-out is likely spurious; reconnect to confirm — a real logout won't re-open and clears then. */
    const spuriousLogout =
      reason === 'logged-out' &&
      this.openedThisRun &&
      !this.authExhausted &&
      this.postOpenLogoutRetries < POST_OPEN_LOGOUT_MAX_RETRIES
    if (spuriousLogout) {
      this.postOpenLogoutRetries += 1
      this.logger.warn(
        { sessionId: this.sessionId, attempt: this.postOpenLogoutRetries },
        'logged-out right after connect; treating as spurious and reconnecting instead of clearing session',
      )
    }
    /**
     * A logout that ends a long run of failed logins is usually WhatsApp reacting to the retries,
     * not the user unlinking. Keep the creds once; never reconnect on our own, so revoked creds
     * cannot loop. The next connect() that gets logged-out again without opening clears them.
     */
    const stalledLogout =
      reason === 'logged-out' &&
      !spuriousLogout &&
      !this.openedThisRun &&
      this.keepCredsOnStalledLogout &&
      !this.stalledLogoutDeferred &&
      this.reconnectStrategy.attempts >= this.reconnectStrategy.stallThreshold
    if (stalledLogout) {
      this.stalledLogoutDeferred = true
      const attempts = this.reconnectStrategy.attempts
      await this.quarantineCreds()
      this.logger.warn(
        { sessionId: this.sessionId, attempts, detail },
        'logged-out after a stalled reconnect run; keeping credentials and stopping instead of erasing them',
      )
      this.logStatus({ kind: 'logout-suspected', attempts })
      this.emit('logout-suspected', {
        sessionId: this.sessionId,
        attempts,
        sinceMs: Date.now() - this.outageStartedAt,
        detail,
      })
    }
    if (shouldClearAuth(reason, this.clearAuthReasons) && !spuriousLogout && !stalledLogout) {
      await this.quarantineCreds()
      try {
        await this.auth.signal.clear()
      } catch (err) {
        this.logger.warn(err, 'auth.signal.clear failed (post-close)')
      }
      try {
        await this.auth.creds.deleteCreds()
      } catch (err) {
        this.logger.warn(err, 'auth.creds.deleteCreds failed (post-close)')
      }
    }
    if ((spuriousLogout || !isFatalDisconnect(reason)) && !this.authExhausted) {
      if (isRateLimited(reason)) {
        this.logger.warn(
          { sessionId: this.sessionId },
          'WhatsApp returned rate-limited (429); backing off before reconnect to avoid restriction',
        )
      }
      const decision = spuriousLogout
        ? { attempt: this.postOpenLogoutRetries, delayMs: POST_OPEN_LOGOUT_RETRY_DELAY_MS }
        : this.reconnectStrategy.next(reason)
      if (decision !== null) {
        willReconnect = true
        if (this.machine.canTransition('reconnecting')) {
          this.machine.transition('reconnecting')
        }
        this.armReconnect(decision, reason, detail, false)
      }
    }
    this.disconnectEmittedFor = this.connectAttemptSeq
    this.logStatus({ kind: 'disconnect', reason, willReconnect, detail })
    this.emit('disconnect', { sessionId: this.sessionId, reason, willReconnect, detail })
    if (!willReconnect) this.settleDisconnected(reason)
  }

  /** Announces and schedules one reconnect attempt, reporting the stall once when the slow tiers begin. */
  private armReconnect(
    decision: ReconnectDecision,
    reason: DisconnectReasonDomain,
    detail: DisconnectDetail,
    networkDown: boolean,
  ): void {
    const invalidCredsSuspected =
      !networkDown &&
      this.credsLoadedAtConnect &&
      !this.openedThisRun &&
      decision.attempt >= 2 &&
      !this.credsHintShown
    if (invalidCredsSuspected) this.credsHintShown = true
    this.logStatus({
      kind: 'reconnecting',
      attempt: decision.attempt,
      delayMs: decision.delayMs,
      reason,
      invalidCredsSuspected,
      detail,
      networkDown,
    })
    this.emit('reconnecting', {
      sessionId: this.sessionId,
      attempt: decision.attempt,
      delayMs: decision.delayMs,
      reason,
      detail,
      ...(networkDown ? { networkDown } : {}),
    })
    if ((decision.tier ?? 0) >= 1 && !this.stallReported) {
      this.stallReported = true
      const stall = {
        attempts: decision.attempt - 1,
        sinceMs: Date.now() - (this.outageStartedAt ?? Date.now()),
        nextDelayMs: decision.delayMs,
        lastError: detail,
      }
      this.logger.warn({ sessionId: this.sessionId, ...stall }, 'reconnect stalled; switching to slow retry tiers')
      this.logStatus({ kind: 'stalled', ...stall })
      this.emit('reconnect-stalled', { sessionId: this.sessionId, ...stall })
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      void this.runReconnect(reason, detail)
    }, decision.delayMs)
  }

  /** Local network faults are re-checked with a DNS lookup first, so a dead uplink never reaches WhatsApp. */
  private async runReconnect(reason: DisconnectReasonDomain, detail: DisconnectDetail): Promise<void> {
    /** Through a proxy agent or a custom socket URL, a local lookup of the WhatsApp host says nothing about the route. */
    const directRoute = this.baileysExtra.agent === undefined && this.baileysExtra.waWebSocketUrl === undefined
    const checkNetwork = (this.reconnectOptions.networkCheck ?? true) && directRoute
    if (checkNetwork && isLocalNetworkCode(detail.errorCode)) {
      const probe = new AbortController()
      this.networkProbe = probe
      const failure = await probeNetwork(WHATSAPP_HOST, undefined, probe.signal)
      if (this.networkProbe === probe) this.networkProbe = undefined
      /** disconnect() or a new connect() during the lookup owns the client now. */
      if (probe.signal.aborted || this.machine.state !== 'reconnecting' || this.reconnectTimer) return
      if (failure) {
        const decision = this.reconnectStrategy.next(reason)
        if (decision) {
          this.armReconnect(decision, reason, failure, true)
          return
        }
        this.logStatus({ kind: 'disconnect', reason, willReconnect: false, detail: failure })
        this.emit('disconnect', { sessionId: this.sessionId, reason, willReconnect: false, detail: failure })
        this.settleDisconnected(reason)
        return
      }
    }
    this.connect().catch((err) => {
      this.logger.warn(err, 'reconnect attempt failed')
    })
  }

  private settleDisconnected(reason: DisconnectReasonDomain): void {
    this._socket = undefined
    void this.releaseRuntime()
    if (this.machine.canTransition('disconnected')) {
      this.machine.transition('disconnected')
    }
    this.rejectPendingConnect(new ZaileysConnectionError('CONNECTION_CLOSED', `connection closed (${reason})`))
  }

  /**
   * disconnect() still releases connections, so a script that disconnects can exit. Reconnecting
   * re-opens what it closed; before this, connect() after disconnect() failed with STORE_CLOSED.
   */
  private async reopenStores(): Promise<void> {
    const signalReopen = this.auth.signal.reopen
    const storeReopen = this.store.reopen
    if (typeof signalReopen !== 'function' || typeof storeReopen !== 'function') {
      throw new ZaileysConnectionError(
        'STORE_NOT_REOPENABLE',
        'this auth or message store adapter cannot be reopened after disconnect(); implement reopen() or create a new Client',
      )
    }
    await signalReopen.call(this.auth.signal)
    await storeReopen.call(this.store)
    this.storesClosedByDisconnect = false
  }

  /** Snapshot the credentials before any erase, so a wrong wipe stays recoverable. */
  private async quarantineCreds(): Promise<void> {
    try {
      await this.auth.creds.backupCreds?.()
    } catch (err) {
      this.logger.warn(err, 'auth.creds.backupCreds failed; continuing with the erase')
    }
  }

  private rejectPendingConnect(err: Error): void {
    const reject = this.connectReject
    this.connectResolve = undefined
    this.connectReject = undefined
    if (reject) reject(err)
  }
}

function normalizePrefixes(prefix: string | string[] | undefined): string[] {
  if (prefix === undefined) return []
  const list = Array.isArray(prefix) ? prefix : [prefix]
  return list.filter((p) => p.length > 0)
}

