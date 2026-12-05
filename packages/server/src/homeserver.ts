import { M } from "@katrix/shared";
import { PartialStateService } from "#core/partialstate.ts";
import { InboxService } from "#core/inbox.ts";
import { PolicyServers } from "#core/policy.ts";
import { ThreepidService, type ThreepidOptions } from "#core/threepid.ts";
import { IdentityServers } from "#core/identity.ts";
import { EventEmitter } from "node:events";
import { AuthService } from "#core/auth.ts";
import { loadSigningKey, randomString, type SigningKey } from "#core/crypto.ts";
import { DEFAULT_ROOM_VERSION, SUPPORTED_ROOM_VERSIONS } from "#core/events.ts";
import { KeyService } from "#core/keys.ts";
import { Notifier } from "#core/notifier.ts";
import { assertLeases, localCluster, newInstanceId, StreamManager, type ClusterAdapter } from "#core/cluster.ts";
import { RoomService } from "#core/rooms.ts";
import { MembershipService } from "#core/membership.ts";
import { TypingService } from "#core/typing.ts";
import { PushService } from "#core/push.ts";
import { AdminService, type ServerNoticesOptions } from "#core/admin.ts";
import { OAuthDelegation, type OAuthDelegationOptions } from "#core/oauth.ts";
import { OAuthServer, type OAuthServerOptions } from "#core/oauthserver.ts";
import { SsoService, type SsoOptions } from "#core/sso.ts";
import { FederationService, type FederationOptions } from "#federation/index.ts";
import { DelayedEventService, type DelayedEventsOptions } from "#core/delayed.ts";
import type { RtcOptions } from "#api/rtc.ts";
import { AuditService, type AuditOptions } from "#core/audit.ts";
import { SettingsService } from "#core/settings.ts";
import { AdminRoomService, type AdminRoomOptions } from "#core/adminroom.ts";
import { AppServiceService, type AppServiceRegistration } from "#core/appservices.ts";
import { memoryRateLimiter, RateLimits, type RateLimitAction, type RateLimiter, type RateLimitRule } from "#core/ratelimit.ts";
import { resolveUserAuth, type ResolvedUserAuth, type UserAuthAdapter } from "#adapters/auth.ts";
import { memoryMedia, type MediaAdapter, type Thumbnailer } from "#adapters/media.ts";
import { coalesceReads } from "#storage/batch.ts";
import { ChangeTracker } from "#core/changes.ts";
import { memoryAdapter } from "#storage/memory.ts";
import { schema } from "#storage/schema.ts";
import type { DatabaseAdapter } from "#storage/types.ts";
import { typedDatabase, type Database } from "#storage/database.ts";
import { Router } from "#http/router.ts";
import { registerRoutes } from "#api/index.ts";
import { addressPolicy, policyFetch, type AddressPolicy } from "#core/outbound.ts";

export interface Logger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export interface HomeserverOptions {
  /** The server name, i.e. the part after the colon in `@user:server`. */
  homeserver: string;
  /** Storage backend. Defaults to an in-memory database. */
  databaseAdapter?: DatabaseAdapter | Record<string, never>;
  /** Authentication customisation. Defaults to built-in password auth. */
  userAuthAdapter?: UserAuthAdapter;
  /** Media byte storage. Defaults to in-memory storage. */
  mediaAdapter?: MediaAdapter | Record<string, never>;
  /** Public URL of the client API, advertised via `/.well-known/matrix/client`. */
  publicBaseUrl?: string;
  /**
   * Federation address ("host" or "host:port") advertised at `/.well-known/matrix/server`, when
   * other servers should reach this server somewhere else than `<server name>:8448`.
   */
  federationAddress?: string;
  /** Contacts and page served at `/.well-known/matrix/support` (e.g. to appeal a locked account). */
  support?: {
    contacts?: { role: typeof M.ROLE.ADMIN | typeof M.ROLE.SECURITY | (string & {}); matrix_id?: string; email_address?: string }[];
    supportPage?: string;
  };
  /**
   * Email addresses and phone numbers (3PIDs): how validation messages are sent, and whether
   * registration needs an email address. 3PID invites through identity servers work without it.
   */
  threepid?: ThreepidOptions;
  /**
   * Lets a logged-in client generate a one-time login token for a new device
   * (`POST /login/get_token`, after re-authentication). Default: true.
   */
  loginViaExistingSession?: boolean;
  /** Enables Synapse-compatible shared-secret registration at `/_synapse/admin/v1/register`. */
  registrationSharedSecret?: string;
  /** Persisted ed25519 signing key. Generated and stored in the database when omitted. */
  signingKey?: { keyId: string; seed: string };
  /** Room version used when clients do not ask for one. Default: "10". */
  defaultRoomVersion?: string;
  /** When set, clients requesting refresh tokens get access tokens that expire after this many ms. */
  accessTokenLifetimeMs?: number;
  /** Maximum `/sync` long-poll duration in ms. Default: 30000. */
  maxSyncTimeoutMs?: number;
  /**
   * How many `/sync` responses one process builds at once (default 16). Requests woken together
   * wait in the process instead of queueing their database reads ahead of everything else.
   */
  maxConcurrentSyncs?: number;
  /**
   * Experimental, a proof of concept: /sync reads per-user inboxes filled at write time (core/inbox.ts). Off by default;
   * incomplete (threads, leaves, restarts, clusters) and may change or go without notice.
   */
  inbox?: boolean;
  /**
   * Enables `/preview_url`. Off by default because it makes the server fetch arbitrary URLs.
   * Private/internal addresses stay blocked unless `allowPrivateAddresses` is set.
   */
  urlPreviews?: boolean | { allowPrivateAddresses?: boolean };
  logger?: Logger;
  /** Custom `fetch` for outgoing HTTP requests. */
  fetch?: typeof globalThis.fetch;
  /**
   * Let requests to addresses that users or remote servers choose (federation, push gateways,
   * identity servers, URL previews, remote media) reach private addresses: localhost, LAN and
   * other non-public ranges. `true` allows all of them, a list allows those ranges only (e.g.
   * `["127.0.0.1/32"]` for a push gateway on the same machine). Default: none.
   */
  allowPrivateAddresses?: boolean | string[];
  /**
   * Rate limiting. `false` disables it; otherwise per-action overrides and an optional
   * shared limiter (defaults to an in-memory token bucket). Admins are never limited.
   */
  /** Delegate authentication to an external OAuth 2.0 / OIDC provider (disables password login and registration). */
  oauth?: OAuthDelegationOptions;
  /**
   * Serve the spec's OAuth 2.0 API: users log in on the server's own web pages, with a password
   * and/or the upstream providers of `sso` (e.g. `githubProvider`). Requires `publicBaseUrl`.
   * Cannot be combined with `oauth`.
   */
  oauthServer?: boolean | OAuthServerOptions;
  /**
   * Upstream identity providers (OpenID Connect, or OAuth 2.0 such as GitHub) for `m.login.sso`
   * and the `oauthServer` login page. Requires `publicBaseUrl`.
   */
  sso?: SsoOptions;
  /**
   * Coordination between instances. The default (`localCluster()`) supports one process;
   * use `postgresCluster()` to scale horizontally.
   */
  cluster?: ClusterAdapter;
  /**
   * Admin room with an admin bot (tuwunel-style); the first registered account becomes
   * a server admin. Pass `true` or options to enable. Default: disabled.
   */
  adminRoom?: boolean | AdminRoomOptions;
  /** Audit log of security-relevant actions. Default: disabled. */
  audit?: AuditOptions;
  /** Application service registrations (bridges, bots). */
  appservices?: AppServiceRegistration[];
  /** VoIP (TURN) and MatrixRTC configuration. */
  rtc?: RtcOptions;
  /** Delayed events (MSC4140) limits. */
  delayedEvents?: DelayedEventsOptions;
  /** Federation (server-server API). Enabled by default. */
  federation?: FederationOptions;
  /** Generates image thumbnails, e.g. `sharpThumbnailer(sharp)`. Without one, originals are served. */
  thumbnailer?: Thumbnailer;
  /** Server notices (system messages to users). */
  serverNotices?: ServerNoticesOptions;
  rateLimits?: false | { limiter?: RateLimiter; rules?: Partial<Record<RateLimitAction, RateLimitRule>> };
  /** Interval for background cleanup of expired data, in ms. Default: 10 minutes. `0` disables it. */
  cleanupIntervalMs?: number;
}

export interface ResolvedConfig {
  serverName: string;
  publicBaseUrl: string | null;
  federationAddress: string | null;
  support: { contacts: { role: string; matrix_id?: string; email_address?: string }[]; support_page?: string } | null;
  loginViaExistingSession: boolean;
  threepid: ThreepidOptions & { identityServerProtocol: "https" | "http" };
  registrationSharedSecret: string | null;
  defaultRoomVersion: string;
  accessTokenLifetimeMs: number | null;
  maxSyncTimeoutMs: number;
  maxConcurrentSyncs: number;
  inbox: boolean;
  urlPreviews: { allowPrivateAddresses: boolean } | null;
  serverNotices: Required<ServerNoticesOptions>;
  thumbnailer: Thumbnailer | null;
  rtc: RtcOptions;
}

const consoleLogger: Logger = {
  debug: () => {},
  info: (...a) => console.info("[matrix]", ...a),
  warn: (...a) => console.warn("[matrix]", ...a),
  error: (...a) => console.error("[matrix]", ...a),
};

const STREAM_TABLES = [
  "events",
  "account_data",
  "receipts",
  "to_device",
  "device_keys",
  "cross_signing_keys",
  "device_list_changes",
  "presence",
  "memberships",
] as const;

// https://github.com/k18k/katrix/issues/147: every service was public to applications, so none could change. What
// applications may rely on is `serverName`, `ready`, `auth`, `rooms`, `admin`, the events and `close()`; `db` and `streams`
// stay because applications on 0.4 write rows through them (`admin` has functions for that now). The fields marked
// `@internal` are the library's own wiring and may change in any release.
export class Homeserver extends EventEmitter {
  readonly serverName: string;
  /** @internal */
  readonly config: ResolvedConfig;
  /** The homeserver's tables. Kept for applications that read or write rows themselves; prefer `admin` and `rooms`. */
  readonly db: Database;
  /**
   * Where keys last changed, when this is the only instance on its database (no cluster
   * adapter): /sync skips the reads that would find nothing new (#51). Null in a cluster.
   * @internal
   */
  readonly changes: ChangeTracker | null;
  /** @internal */
  readonly media: MediaAdapter;
  /** @internal */
  readonly userAuth: ResolvedUserAuth;
  /** @internal */
  readonly logger: Logger;
  /** @internal */
  readonly router = new Router();
  /** @internal */
  readonly cluster: ClusterAdapter;
  /** @internal */
  readonly instanceId: string;
  /** Stream positions for rows written through `db`. Kept for the same applications; `admin.setAccountData` needs none. */
  readonly streams: StreamManager;
  /** @internal */
  readonly notifier: Notifier;
  readonly auth: AuthService;
  readonly rooms: RoomService;
  /** @internal */
  readonly membership: MembershipService;
  /** @internal */
  readonly keys: KeyService;
  /** @internal */
  readonly typing: TypingService;
  /** @internal */
  readonly push: PushService;
  /** @internal */
  readonly inbox: InboxService;
  /** @internal */
  readonly rateLimits: RateLimits;
  readonly admin: AdminService;
  /** @internal */
  readonly oauth: OAuthDelegation | null;
  /** @internal */
  readonly oauthServer: OAuthServer | null;
  /** @internal */
  readonly sso: SsoService | null;
  /** @internal */
  readonly federation: FederationService;
  /** @internal */
  readonly delayedEvents: DelayedEventService;
  /** @internal */
  readonly audit: AuditService;
  /** @internal */
  readonly settings: SettingsService;
  /** @internal */
  readonly adminRoom: AdminRoomService | null;
  /** @internal */
  readonly appservices: AppServiceService;
  /** @internal */
  readonly partialState: PartialStateService;
  /** @internal */
  readonly policyServers: PolicyServers;
  /** @internal */
  readonly threepids: ThreepidService;
  /** @internal */
  readonly identityServers: IdentityServers;
  /** `fetch` for requests to addresses the operator configured (OAuth, SSO, application services). @internal */
  readonly fetch: typeof globalThis.fetch;
  /** Which addresses requests to user- or remote-chosen destinations may reach (see `allowPrivateAddresses`). @internal */
  readonly addressPolicy: AddressPolicy;
  /** `fetch` for user- or remote-chosen URLs: refuses private addresses unless allowed, never follows redirects. @internal */
  readonly publicFetch: typeof globalThis.fetch;
  /** Resolves once storage is migrated and the server is ready to serve requests. */
  readonly ready: Promise<void>;
  private _signingKey: SigningKey | null = null;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(options: HomeserverOptions) {
    super();
    if (!options.homeserver) throw new Error("`homeserver` (server name) is required");
    this.serverName = options.homeserver;
    this.logger = options.logger ?? consoleLogger;
    const defaultRoomVersion = options.defaultRoomVersion ?? DEFAULT_ROOM_VERSION;
    if (!SUPPORTED_ROOM_VERSIONS.includes(defaultRoomVersion)) throw new Error(`Unsupported room version ${defaultRoomVersion}`);
    this.config = {
      serverName: options.homeserver,
      publicBaseUrl: options.publicBaseUrl ?? null,
      federationAddress: options.federationAddress ?? null,
      support:
        options.support && (options.support.contacts?.length || options.support.supportPage)
          ? {
              contacts: options.support.contacts ?? [],
              ...(options.support.supportPage ? { support_page: options.support.supportPage } : {}),
            }
          : null,
      loginViaExistingSession: options.loginViaExistingSession ?? true,
      threepid: { ...options.threepid, identityServerProtocol: options.threepid?.identityServerProtocol ?? "https" },
      registrationSharedSecret: options.registrationSharedSecret ?? null,
      defaultRoomVersion,
      accessTokenLifetimeMs: options.accessTokenLifetimeMs ?? null,
      maxSyncTimeoutMs: options.maxSyncTimeoutMs ?? 30000,
      // Measured with the load test (1000 users, 50 messages/s). Before #43, 4, 8 and 16 gave the
      // same sync throughput on Postgres, and 4 the shortest waits for everything else (#35).
      // Since #43–#52, builds need fewer reads and hand over in turns of their own: with 16,
      // delivery p50 went from 1.8 to 1.2 s on Postgres without a cluster and from 1.4 to 1.2 s on
      // SQLite, with sends still at 35 ms and 11 ms.
      // https://github.com/k18k/katrix/issues/52
      maxConcurrentSyncs: Math.max(1, options.maxConcurrentSyncs ?? 16),
      inbox: options.inbox ?? false,
      urlPreviews: options.urlPreviews
        ? { allowPrivateAddresses: typeof options.urlPreviews === "object" && !!options.urlPreviews.allowPrivateAddresses }
        : null,
      thumbnailer: options.thumbnailer ?? null,
      rtc: options.rtc ?? {},
      serverNotices: {
        localpart: options.serverNotices?.localpart ?? "server",
        displayName: options.serverNotices?.displayName ?? "Server Notices",
        roomName: options.serverNotices?.roomName ?? "Server Notices",
      },
    };

    this.changes = options.cluster ? null : new ChangeTracker();
    let db = options.databaseAdapter as DatabaseAdapter | undefined;
    if (!db || typeof db.findOne !== "function") {
      this.logger.warn("No database adapter given; using in-memory storage (data is lost on restart)");
      db = memoryAdapter();
    }
    // https://github.com/k18k/katrix/issues/43: reads issued together by
    // concurrent requests go to the database as one statement.
    this.db = typedDatabase(coalesceReads(this.changes ? this.changes.wrap(db) : db));
    const media = options.mediaAdapter as MediaAdapter | undefined;
    this.media = media && typeof media.put === "function" ? media : memoryMedia();
    this.userAuth = resolveUserAuth(options.userAuthAdapter);
    this.cluster = options.cluster ?? localCluster();
    this.instanceId = newInstanceId();
    this.streams = new StreamManager(this.cluster, this.instanceId, (...args) => this.logger.warn(...args));
    this.notifier = new Notifier(
      this.cluster,
      this.instanceId,
      () => this.streams.lastAllocated,
      (fresh) => this.streams.position(fresh),
    );
    this.notifier.warn = (...args) => this.logger.warn(...args);
    this.streams.onAdvance = () => this.notifier.advanced();

    this.auth = new AuthService(this);
    this.rooms = new RoomService(this, !options.cluster);
    this.membership = new MembershipService(this);
    this.keys = new KeyService(this);
    this.typing = new TypingService(this);
    this.push = new PushService(this);
    this.inbox = new InboxService(this);
    this.admin = new AdminService(this);
    this.oauth = options.oauth ? new OAuthDelegation(this, options.oauth) : null;
    if (options.oauthServer && options.oauth) throw new Error("`oauthServer` and `oauth` (delegated OAuth) cannot be used together");
    if (options.oauthServer && !options.publicBaseUrl) throw new Error("`publicBaseUrl` is required for `oauthServer`");
    this.oauthServer = options.oauthServer
      ? new OAuthServer(this, options.oauthServer === true ? {} : options.oauthServer, options.publicBaseUrl!)
      : null;
    this.fetch = options.fetch ?? globalThis.fetch;
    this.addressPolicy = addressPolicy(options.allowPrivateAddresses);
    this.publicFetch = policyFetch(this.addressPolicy, options.fetch);
    this.federation = new FederationService(this, options.federation);
    this.delayedEvents = new DelayedEventService(this, options.delayedEvents);
    this.audit = new AuditService(this, options.audit);
    this.settings = new SettingsService(this);
    this.appservices = new AppServiceService(this, options.appservices ?? []);
    this.partialState = new PartialStateService(this);
    this.policyServers = new PolicyServers(this);
    this.threepids = new ThreepidService(this);
    this.identityServers = new IdentityServers(this);
    const adminRoom = options.adminRoom === true ? {} : options.adminRoom || null;
    this.adminRoom = adminRoom && adminRoom.enabled !== false ? new AdminRoomService(this, adminRoom) : null;
    // With the OAuth server, `sso` may hold only the client allowlist of legacy SSO logins.
    this.sso = options.sso && (options.sso.providers.length || options.oauthServer) ? new SsoService(this, options.sso) : null;
    if (this.sso && !options.publicBaseUrl) throw new Error("`publicBaseUrl` is required when SSO is configured");
    this.rateLimits =
      options.rateLimits === false
        ? new RateLimits(null)
        : new RateLimits(options.rateLimits?.limiter ?? memoryRateLimiter(), options.rateLimits?.rules);
    const cleanupEvery = options.cleanupIntervalMs ?? 10 * 60_000;
    if (cleanupEvery > 0) {
      this.cleanupTimer = setInterval(() => void this.cleanup().catch((err) => this.logger.warn("Cleanup failed", err)), cleanupEvery);
      this.cleanupTimer.unref?.();
    }
    registerRoutes(this.router);
    this.ready = this.init(options);
    this.ready.catch((err) => this.logger.error("Homeserver failed to start", err));
  }

  get signingKey() {
    if (!this._signingKey) throw new Error("Homeserver not ready");
    return this._signingKey;
  }

  private async init(options: HomeserverOptions) {
    // The storage contract (#58, see DatabaseAdapter): without transactions, writes are applied one by one.
    if (!this.db.transaction)
      this.logger.warn("The database adapter has no transaction(): a crash during a write can leave a room event half stored");
    // Several instances may start at once: migrate and create the signing key under a cluster lock.
    await this.cluster.lock("startup", async () => {
      await this.db.migrate?.(schema);
      if (options.signingKey) {
        this._signingKey = loadSigningKey(options.signingKey.keyId, options.signingKey.seed);
      } else {
        const row = await this.db.findOne("server_keys", []);
        if (row) {
          this._signingKey = loadSigningKey(row.key_id, row.seed);
        } else {
          this._signingKey = loadSigningKey(`a_${randomString(4)}`);
          await this.db.create("server_keys", { key_id: this._signingKey.keyId, seed: this._signingKey.seed });
        }
      }
    });
    for (const table of STREAM_TABLES) {
      const max = await this.db.max(table, "stream");
      if (max !== null) await this.streams.advanceTo(max);
    }
    const snap = await this.db.max("state_snapshots", "id");
    if (snap !== null) await this.streams.advanceTo(snap);
    // Changes up to here happened before the tracker saw every write (a previous run).
    this.changes?.start(await this.streams.position(true));
    const oldest = await this.db.findMany("events", { sortBy: { field: "stream", direction: "asc" }, limit: 1 });
    if (oldest[0] && oldest[0].stream < 0) await this.streams.lowerBackfillTo(oldest[0].stream);
    const oldestSnap = await this.db.findMany("state_snapshots", { sortBy: { field: "id", direction: "asc" }, limit: 1 });
    if (oldestSnap[0] && oldestSnap[0].id < 0) await this.streams.lowerBackfillTo(oldestSnap[0].id);
    // https://github.com/k18k/katrix/issues/70: only the federation outbox was
    // moved past the IDs already stored, so after a restart on the in-process cluster (its
    // sequences start at 0) audit entries, reports and appservice transactions reused IDs and
    // failed on the primary key. Every sequence that numbers rows starts past them now.
    for (const model of ["federation_outbox", "audit_log", "event_reports", "user_reports", "appservice_outbox"] as const)
      await this.cluster.advance(model, (await this.db.max(model, "id")) ?? 0);
    if (this.federation.enabled) this.federation.sender.start();
    this.delayedEvents.start();
    this.appservices.start();
    if (this.federation.enabled) await this.partialState.resume();
  }

  /** Remove expired tokens, abandoned uploads and old notifications. */
  async cleanup() {
    const now = Date.now();
    // https://github.com/k18k/katrix/issues/67: every row expired for a week
    // was deleted, with its refresh token, which does not expire; only spent ones go now.
    await this.db.delete("access_tokens", [
      { field: "expires_ts", operator: "lt", value: now - 7 * 24 * 3600_000 },
      { field: "refresh_used", value: true },
    ]);
    await this.oauthServer?.prune();
    await this.db.delete("login_tokens", [{ field: "expires_ts", operator: "lt", value: now }]);
    for (const m of await this.db.findMany("media", {
      where: [
        { field: "pending", value: true },
        { field: "created_ts", operator: "lt", value: now - 24 * 3600_000 },
      ],
    })) {
      await this.media.delete?.(m.media_id);
      await this.db.delete("media", [{ field: "media_id", value: m.media_id }]);
    }
    await this.db.delete("notifications", [{ field: "ts", operator: "lt", value: now - 30 * 24 * 3600_000 }]);
    await this.audit.prune();
  }

  /** Stop background work and release long-polling requests. Call before shutting down your HTTP server. */
  async close() {
    if (this.closed) return;
    this.closed = true;
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.federation.sender.stop();
    this.delayedEvents.stop();
    this.appservices.stop();
    this.partialState.stop();
    await this.streams.stop();
    await this.cluster.close?.();
    this.notifier.notifyAll();
    this.emit("close");
  }

  get isClosed() {
    return this.closed;
  }

  /**
   * Effective registration mode: an admin's runtime setting overrides the configuration.
   * "open" | "token" | "closed".
   */
  async registrationMode() {
    const setting = await this.settings.get<string>("registration");
    if (setting === "open" || setting === "token" || setting === "closed") return setting;
    if (!this.userAuth.registrationEnabled) return "closed";
    return this.userAuth.registrationRequiresToken ? "token" : "open";
  }

  /** Whether `/register` is allowed right now, including the first-user exception. */
  async registrationAllowed() {
    if ((await this.registrationMode()) !== "closed") return true;
    return !!this.adminRoom?.options.firstUserCanRegister && (await this.adminRoom.noUsersYet());
  }

  /** Run `fn` atomically when the database adapter supports transactions. */
  transaction<T>(fn: (db: Database) => Promise<T>) {
    // A transaction under a cluster lock whose lease was lost neither starts nor commits (#57).
    const fenced = async (db: Database) => {
      assertLeases();
      const out = await fn(db);
      assertLeases();
      return out;
    };
    return this.db.transaction ? this.db.transaction(fenced) : fenced(this.db);
  }

  /** The user's current profile, as included in member events. */
  async profile(userId: string) {
    const user = await this.db.findOne("users", [{ field: "user_id", value: userId }]);
    const out: { displayname?: string; avatar_url?: string } = {};
    if (user?.displayname) out.displayname = user.displayname;
    if (user?.avatar_url) out.avatar_url = user.avatar_url;
    return out;
  }

  isLocalUser(userId: string) {
    return userId.endsWith(`:${this.serverName}`);
  }
}

export function createHomeserver(options: HomeserverOptions) {
  return new Homeserver(options);
}
