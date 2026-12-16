import type { Server as HttpServer } from 'node:http';
import type { Server as HttpsServer } from 'node:https';
import { type Express } from 'express';
import { McpServer as McpSdkServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { type McpPermissions } from './types';
import { createInProcessMcp } from './inProcessClient';
/**
 * An open session as written to the state `<prefix>.clients` (JSON array), see the option `activityStates`
 * of {@link McpServer}.
 */
export interface McpClientInfo {
    /** The ioBroker user of the session, without `system.user.`, e.g. `admin` */
    user: string;
    /** The MCP client as it introduced itself, e.g. `claude-ai` or `Claude Code` */
    client: string;
    /** The version of the MCP client, if it gave one */
    version?: string;
    /** When the session was opened (ms) */
    since: number;
    /** When the client last called a tool, read or subscribed a resource or got a prompt (ms); null if not yet */
    lastRequest: number | null;
}
export default class McpServer {
    private readonly adapter;
    /** The Express app we attach routes to. Undefined in embedded in-process mode (no HTTP). */
    private readonly app?;
    /** Active sessions keyed by session id. */
    private readonly sessions;
    /** Closes the idle sessions, started with the first session. */
    private sessionTimer?;
    /**
     * Where the sessions and the last access are reported: `<prefix>.sessions`, `<prefix>.lastRequest` and
     * `<prefix>.clients`. Undefined: not reported, e.g. in embedded in-process mode.
     */
    private readonly activityPrefix?;
    /** The pending write of the activity states. */
    private activityTimer?;
    /** When the activity states were written last (ms). */
    private activityWritten;
    /** When any client last accessed ioBroker (ms), see {@link ACCESS_METHODS}. */
    private lastRequest?;
    /** The value of {@link lastRequest} that was written last. */
    private lastRequestWritten?;
    /** The writes of the activity states, one after the other; starts with the creation of their objects. */
    private activityQueue;
    /** Set by {@link unload}: closing the sessions must not write the states any more. */
    private unloaded;
    /** Ref-count of adapter-level subscriptions across all sessions, keyed by "<type>:<address>" or "log". */
    private readonly subscriptionCounts;
    /** Recent log lines kept for `ioblog://` resource reads (filled while there are log subscribers). */
    private readonly logBuffer;
    /** Tools turned off in the settings (`disabledTools`) */
    private readonly disabledTools;
    /** The tools of every server created by {@link createServer}, for {@link hideToolsWithoutRights}. */
    private readonly registeredTools;
    private config;
    private readonly extension;
    private readonly routerPrefix;
    /** The ioBroker user whose permissions MCP requests run with when no user is logged in. */
    private readonly defaultUser;
    /** The user of the MCP request being processed, set by {@link runAs} for each HTTP request. */
    private readonly requestUser;
    /** Default language used to localize device/room/function names. */
    private readonly language;
    /**
     * Whether this instance has to authenticate incoming MCP requests itself. True only in standalone
     * mode with authentication enabled; as a web extension the host `web` adapter guards the routes.
     */
    private readonly authRequired;
    /**
     * Whether *we* run the OAuth2 authorization server (login and consent pages, token issuance).
     * Standalone mode only — as a web extension the host `web` instance owns those endpoints.
     */
    private readonly oauthProvider;
    /**
     * Whether the MCP endpoint is an OAuth-protected resource: we publish its metadata (RFC 9728),
     * point clients at the authorization server in the `401`, and reject tokens minted for something
     * else. True in standalone mode and as a web extension alike.
     */
    private readonly oauthResource;
    /** OAuth2 login/token server, created only when {@link authRequired} is true. */
    private oauth2?;
    /** Installations started by `install_package`, keyed by the `cmdExec` session id. */
    private readonly cmdSessions;
    /** Path of the MCP endpoint, e.g. `/mcp`. */
    private readonly mcpPath;
    /**
     * Whether tools may hand out download/upload links (`<mcp>/transfer/<token>`). Needs our own HTTP
     * routes; not as a web extension with authentication, where the web adapter asks for a login first.
     */
    private readonly linksAvailable;
    /** Why links are not available, for the answer of the tools. */
    private readonly linksUnavailableReason;
    /** Active download and upload links, keyed by their token. */
    private readonly transfers;
    /** Temporary folder for the files of the links, created on first use. */
    private transferDir?;
    private transferTimer?;
    /** `ts` of the last object this server wrote */
    private lastWrittenTs;
    constructor(server: HttpServer | HttpsServer | null, webSettings: {
        secure?: boolean;
        port?: number | string;
        defaultUser?: string;
        auth?: boolean;
        language?: ioBroker.Languages;
        /**
         * Where to report the open sessions and the last access of a client: `<prefix>.sessions`,
         * `<prefix>.lastRequest` and `<prefix>.clients`, e.g. `admin.0.info.mcp`; `false` for nowhere. Default:
         * `info` of the mcp instance, e.g. `mcp.0.info`, also as a web extension. Only with an HTTP endpoint.
         */
        activityStates?: string | false;
        /** Notes of the administrator about the installation; overrides `installationNotes` of the config. */
        installationNotes?: string;
    } & Partial<McpPermissions>, adapter: ioBroker.Adapter, instanceSettings: ioBroker.InstanceObject | null, app?: Express);
    /**
     * Where to report the sessions and the last access: the prefix given by the host, otherwise `info` of the mcp
     * instance - the one whose settings a web extension gets, or the adapter itself in standalone mode.
     *
     * @param option the option `activityStates` of the host
     * @param adapter the adapter this server runs in
     * @param instanceSettings the mcp instance object as a web extension, otherwise null
     */
    private static getActivityPrefix;
    /**
     * Create the objects of the activity states if they are missing. As a web extension they belong to the mcp
     * instance, not to the web instance this server runs in.
     *
     * @param prefix the ID of the channel of the states
     */
    private createActivityStates;
    /**
     * Write the activity states: at once for an opened or closed session, otherwise at most every
     * {@link ACTIVITY_WRITE_INTERVAL}, so that a client calling many tools does not write a state for each call.
     *
     * @param immediate write without waiting for the interval
     */
    private scheduleActivityWrite;
    /** Write the open sessions and the last access to the activity states. */
    private writeActivity;
    /**
     * Note the time if the client accesses ioBroker with this request, see {@link ACCESS_METHODS}.
     *
     * @param session the session of the request
     * @param body the JSON-RPC message or batch of messages of the request
     */
    private noteAccess;
    /**
     * Build a fresh MCP SDK server with all ioBroker tools registered, ready to be connected to an
     * arbitrary transport. Used for in-process embedding (e.g. by ioBroker.admin) over an
     * InMemoryTransport, where there is no HTTP server/session layer. The caller owns the lifecycle
     * of the returned server (connect it to a transport, and `close()` it when done). Call
     * {@link hideToolsWithoutRights} before connecting it to offer only the tools the user may use.
     */
    createInProcessServer(): McpSdkServer;
    /**
     * Do not offer the tools the user cannot use, because its groups lack a general right the tool needs (e.g.
     * `install_package` without "execute"), so the client does not try them in vain. Administrators get all
     * tools. The rights are read once, before the server is connected: changed rights apply to new sessions,
     * and every call is checked anyway.
     *
     * @param server a server returned by {@link createInProcessServer}
     * @param user the ioBroker user of the session (default: the configured default user)
     * @returns the names of the hidden tools
     */
    hideToolsWithoutRights(server: McpSdkServer, user?: `system.user.${string}`): Promise<string[]>;
    /**
     * Convenience factory for embedding the MCP server inside another adapter's process (no HTTP).
     * The returned instance is not wired to any Express app; obtain a tool server via
     * {@link createInProcessServer} and connect it to an in-memory transport.
     *
     * @param options embedding options (host adapter, default user, language, permission toggles)
     * @param options.adapter The host adapter into which the MCP server is embedded. Used for receiving state/object changes and logs, and for performing actions with the host adapter's permissions.
     * @param options.defaultUser Default user
     * @param options.language Language
     */
    static createEmbedded(options: {
        adapter: ioBroker.Adapter;
        defaultUser?: `system.user.${string}`;
        language?: ioBroker.Languages;
        installationNotes?: string;
    } & Partial<McpPermissions>): McpServer;
    private initRoutes;
    /**
     * Guard for the MCP endpoint when authentication is enabled (standalone mode). By the time this
     * runs, the global OAuth2 `authorize` middleware installed by {@link createOAuth2Server} has
     * already populated `req.user` from a Bearer token, an `access_token` cookie or HTTP Basic auth
     * — and answered with 401 itself if a *wrong* credential was supplied. A request with *no*
     * credential, however, falls through `authorize` with `req.user` still unset, so here we reject
     * anything that could not be tied to an authenticated ioBroker user.
     */
    private authGuard;
    /**
     * Log the address and the User-Agent of a request with a rejected password (HTTP Basic auth or the
     * password grant of `POST /oauth/token`), so a client that keeps retrying can be found. Rejected tokens
     * (e.g. expired ones, which clients refresh) are only logged in debug.
     */
    private logFailedLogin;
    /**
     * The actual work behind {@link authGuard}: reject unauthenticated requests, and — when OAuth is
     * enabled — additionally reject tokens that were issued for a different resource.
     *
     * @param req The incoming request
     * @param res The response to write to
     * @param next Passed on when the request may proceed
     */
    private checkAuthentication;
    /**
     * Read the stored record of an access token.
     *
     * Deliberately goes through the adapter's session storage rather than through an `OAuth2Model`:
     * as a web extension we have no model of our own, but `this.adapter` *is* the host `web` adapter
     * there, so this reads exactly the store its authorization server writes to.
     *
     * @param accessToken The Bearer token presented by the client
     */
    private getTokenInfo;
    /**
     * Build the `WWW-Authenticate` challenge. With OAuth enabled it carries `resource_metadata`
     * (RFC 9728), which is how an MCP client discovers where to log in — without it, clients cannot
     * start the flow on their own.
     *
     * @param req The incoming request, used to derive the public URL
     * @param error Optional RFC 6750 error code
     * @param description Optional human-readable detail for the error
     */
    private buildAuthenticateHeader;
    /**
     * Whether an access token's audience refers to this MCP endpoint.
     *
     * @param aud The `resource` the token was issued for
     * @param req The incoming request, used to derive the public URL
     */
    private isOurAudience;
    /**
     * The externally reachable base URL, without a trailing slash. Behind a reverse proxy the
     * request-derived value is wrong, which is what the `publicUrl` setting is for.
     *
     * @param req The incoming request
     */
    private getBaseUrl;
    /**
     * Called by the ioBroker web adapter to list this extension on its welcome/intro page.
     * Only relevant when running embedded.
     */
    welcomePage(): {
        link: string;
        name: string;
        img: string;
        color: string;
        order: number;
        pro: boolean;
    };
    /** Normalize a plain user name or a `system.user.*` id to the full id. */
    private static toUserId;
    /**
     * The ioBroker user a request runs as: the logged-in user when the request was authenticated (by
     * us or, as a web extension, by the host `web` instance), otherwise the default user.
     */
    private getRequestUser;
    /** The user the current tool call runs as. Outside a request (embedded mode) the default user. */
    private get user();
    /**
     * Who wrote an object: the instance this server runs in with `.mcp` appended, e.g. `system.adapter.web.0.mcp`
     * or `system.adapter.admin.0.mcp`, like the CLI writes `system.host.<host>.cli`. js-controller logs it in the
     * audit log, so that a change made over MCP can be told apart from one made in admin or by the adapter.
     */
    private get objectFrom();
    /**
     * `from`, `user` and `ts` of an object written now. js-controller sets them only if the object has none, so
     * they are always given: an object read before, or one sent by the client, must not keep the old or a made-up
     * author. `ts` grows with every write, also within one millisecond, so that `expectedTs` notices each change.
     */
    private writtenBy;
    /** Create or overwrite an object as the user of the call, marked as written over MCP */
    private writeObject;
    /**
     * Merge a change into an object as the user of the call, marked as written over MCP. An empty change rewrites
     * the object unchanged, which restarts an instance.
     */
    private extendObject;
    /**
     * Throws if the object was changed or deleted since the caller read it, i.e. if its `ts` is not `expectedTs`.
     *
     * @param id ID of the object
     * @param existing the object as read now
     * @param expectedTs `ts` of the object when the caller read it; nothing is checked without it
     */
    private static assertUnchanged;
    /**
     * Process a request of a session with the permissions of the session's user. The SDK dispatches the
     * contained messages within this call, so every tool reached from here sees that user in {@link user}.
     */
    private runAs;
    /**
     * Get the session of a request. A session is bound to the user that opened it: requests of another
     * user are answered like an unknown session, so that a leaked session id gives no access.
     */
    private getSession;
    /**
     * Close the sessions without an open request that got no request for {@link SESSION_IDLE_TIMEOUT}.
     *
     * @param now the current time (ms)
     */
    private closeIdleSessions;
    /** Handle client -> server messages (initialize, tools/call, ...). */
    private handleMcpPost;
    /** Handle server -> client SSE stream (GET) and session termination (DELETE). */
    private handleMcpSessionRequest;
    /**
     * Answer a request of an unknown session, e.g. after a restart of the adapter or when the session was closed.
     * The Streamable HTTP specification requires 404 here: only then the client starts a new session with
     * "initialize". With 400 the client keeps using the dead session and every further request fails.
     */
    private sendSessionNotFound;
    /**
     * Forward an ioBroker state change to subscribed sessions.
     *
     * Called by our own adapter (standalone) or by the host web adapter (extension mode), which
     * invokes `stateChange` on every web extension that defines it.
     */
    stateChange(id: string, _state: ioBroker.State | null | undefined): void;
    /**
     * Forward an ioBroker object change to subscribed sessions. Called by our own adapter
     * (standalone) or automatically by the host web adapter (extension mode).
     */
    objectChange(id: string, _obj: ioBroker.Object | null | undefined): void;
    /** Push `resources/updated` to every session subscribed to the given state/object id. */
    private notifySubscribers;
    /** Receive an ioBroker log line: buffer it and push `resources/updated` to ioblog subscribers. */
    private onLog;
    /** Receive the progress of a `cmdExec` started by `install_package` (`cmdStdout`/`cmdStderr`/`cmdExit`). */
    private onMessage;
    /** Classify a resource URI into its subscription kind, address and ref-count key. */
    private uriKind;
    /** Add an adapter-level subscription, subscribing on the adapter only on the first reference. */
    private refSubscribe;
    /** Drop an adapter-level subscription, unsubscribing on the adapter when the last reference goes. */
    private refUnsubscribe;
    /** Release all subscriptions held by a session (on close). */
    private cleanupSession;
    /**
     * Remember every tool registered on `server` afterwards (for {@link hideToolsWithoutRights}) and log its
     * calls: a failed call as a warning with the tool and its arguments, a successful call of a writing tool
     * (not `readOnlyHint`) at info level, so the log shows who changed what.
     *
     * @param server the server whose `registerTool` is wrapped
     */
    private trackTools;
    /**
     * The arguments of a tool call for the log: long values are shortened, and contents that may hold secrets
     * or large data (file contents, script code, message payloads) are replaced by their size.
     *
     * @param tool name of the tool
     * @param args arguments of the call
     */
    private static describeArgs;
    /**
     * Create a new MCP SDK server with all ioBroker tools registered.
     *
     * @param subscriptions the per-session set of subscribed state ids (mutated by subscribe/unsubscribe)
     * @param baseUrl public address of this server, for download/upload links (none in-process)
     */
    private createServer;
    /** Build the result entry for one state. */
    private static stateEntry;
    private getStates;
    /** Build the result entry for an ID without a state: tell a missing object from a state without a value. */
    private missingStateEntry;
    /**
     * Write multiple states as one operation: the write permission of every state is verified first, so a
     * batch containing a single state the user may not write fails as a whole and nothing is
     * written. Other failures of single states are reported per item and do not abort the rest.
     */
    private setStates;
    /**
     * Verify a right of the "other" category of the user, like admin does for `cmdExec` (`execute`) and
     * `sendTo` (`sendto`). js-controller does not check them for messages, so without this an MCP user
     * could run what the ioBroker user may not.
     *
     * @param operation `execute` for CLI commands on a host, `sendto` for messages to adapters
     * @param action what was denied, for the error message (e.g. `run "iobroker url ..." on host "x"`)
     * @throws {Error} a permissionError before anything was done
     */
    private assertOtherPermission;
    /**
     * Verify that the user of the request may write every given state, mirroring the checks js-controller runs in
     * `setForeignState`: the user must be able to read the object (needed for the type coercion in
     * {@link setState}) and the state ACL must allow writing — for an alias also on its write target.
     *
     * @param ids state IDs to check
     * @throws {Error} when at least one state may not be written; the message lists all of them
     */
    private assertStatesWritable;
    /**
     * The state ACL check of js-controller for `setState` on a single object.
     *
     * @param obj the state object (objects without ACL are not restricted by js-controller)
     * @param permissions the merged group permissions of the user
     */
    private isStateWritable;
    /**
     * The ACL bit check of js-controller: the owner, owner-group or everyone bits of `bits`, depending on
     * who the user of the request is.
     *
     * @param acl the ACL of the object (owner and owner group)
     * @param bits the `object` or `state` bits of the ACL
     * @param flag {@link ACL_READ} or {@link ACL_WRITE} (as the "everyone" bit)
     * @param permissions the merged group permissions of the user
     */
    private aclGrants;
    /**
     * What the user of the request may do: the general rights of its groups and, per object, the result of
     * the ACL checks js-controller runs for reading, writing and deleting the object and its state.
     *
     * @param ids object IDs to check
     */
    private checkPermissions;
    /**
     * Parse the raw log-file lines returned by the host `getLogs` into structured entries.
     *
     * The host replies with an array of raw strings (the file size is appended as the last, numeric
     * element). Lines carry ANSI color codes and look like
     * `2026-06-12 11:46:39.802  - error: hm-rpc.0 (1234) Init not possible…`. This mirrors the admin
     * `LogsWorker` parsing: strip the color codes, then split timestamp / level / rest, and treat lines
     * without a leading timestamp as continuations (e.g. stack traces) of the previous entry.
     */
    private parseLogLines;
    /**
     * Read the log of this host and filter it.
     *
     * The tail of the current log file is read first. If it does not reach back to `from_ts` and holds fewer than
     * `limit` matching lines, the older entries are taken from the rotated log files with the host command
     * `searchLogs` - only on js-controller 8.0.0 or newer, older hosts do not answer it at all.
     *
     * @returns the matching lines plus the time of the newest line in the read window and the file size, so a
     *          log file that is no longer written (e.g. the host still reads the one before a rotation) shows, and
     *          `rotated`: whether the rotated files were searched and what is missing. `oldestTs`: from this time on
     *          the lines read are complete - the first line of the tail, or with the rotated files from_ts, the day of
     *          the oldest log file or the oldest entry `searchLogs` returned when it had to leave out older ones.
     */
    private getLogs;
    /**
     * Search the rotated log files of this host with the host command `searchLogs` (js-controller 8.0.0 or newer).
     *
     * `searchLogs` knows no end of the window and returns at most {@link SEARCH_LOGS_MAX_ROWS} entries, the newest
     * ones. So every filter that it can apply exactly is sent along; the rest is filtered by the caller.
     *
     * @param params the filters of `get_logs`
     * @param fromTs start of the window (ms)
     * @param limit how many lines the caller returns
     * @param tailMatches how many lines of the tail of the current file match already
     * @param searchIsText `search` is a plain text, not a regular expression
     * @returns the entries, or none if the host cannot search, and what the caller should tell about it
     */
    private searchRotatedLogs;
    /**
     * The day of the oldest log file of a host, from the names of the files (`iobroker.2026-12-09.log.gz`).
     *
     * @param host name of the host
     * @returns that day as written in the name and its start in local time, or nothing if the host does not list
     *          its files
     */
    private oldestLogFileDay;
    /**
     * Diagnose whether a network device/service is reachable: an ICMP ping to `host` and, if `port`
     * is given, a TCP connect to that port. Used to investigate adapter connection errors.
     */
    private pingHost;
    /** ICMP ping via the OS `ping` command (no elevated privileges needed). */
    private icmpPing;
    /**
     * Locate the `ping` executable. On Linux the adapter process sometimes runs with a minimal `PATH`
     * (e.g. only `/usr/bin`) while `ping` lives in `/bin` or `/sbin`, which makes a bare `ping` fail with
     * ENOENT. Probe the common absolute locations and fall back to the bare name otherwise.
     */
    private resolvePingBinary;
    /**
     * Build a distro-appropriate command to install the `ping` tool, used in the recommendation when the
     * binary is missing. The distro is detected from the package manager / release files present on disk.
     */
    private suggestPingInstall;
    /**
     * Reachability fallback when ICMP is unavailable/blocked: try a TCP connect to a handful of ports
     * that are commonly open on routers/devices. The host counts as reachable as soon as one port either
     * accepts the connection or actively refuses it (a RST also proves the host is up).
     */
    private tcpReachable;
    /** TCP connect probe — tests whether a specific service port accepts connections. */
    private tcpProbe;
    private getSystemInfo;
    private searchObjects;
    private listDevices;
    private historyQuery;
    /** A time as ISO 8601 in the time zone of the host, e.g. "2026-12-16T03:00:12+01:00". */
    private static localTime;
    /**
     * The instance whose device or service a state belongs to, e.g. "hue.0" for "hue.0.light.on". None for
     * aliases, user data, the states of scripts and system states: nobody confirms a command to them.
     */
    private static ownerInstance;
    /**
     * Who wrote a state, from its `from`, `user` and `c`: an instance, the MCP, the command line, a script (the
     * javascript adapter puts the ID of the script into `c`) or a user interface.
     *
     * @param scriptNames the names of the scripts by their ID
     */
    private static describeWriter;
    /**
     * Why a state changed or did not change around a time: who wrote it, its history, commands that were not
     * confirmed, the instance of the device, the scripts, scenes and aliases that use it and the log of that time.
     */
    private explainState;
    private listInstances;
    /** List installed adapters (system.adapter.<name> objects, no instances). */
    private listAdapters;
    /**
     * Search the adapter repository (all installable adapters) by keyword. Reads the already-downloaded
     * repository object `system.repositories` — fast, no network — and matches against name, title,
     * description and keywords, with an optional category `type` filter and an `installed` flag.
     */
    private searchAdapterRepository;
    private listHosts;
    /**
     * Read the rooms/functions enums with localized names and details about each member object
     * (ported from the ioBroker n8n node's `readIobEnums`).
     */
    private readEnums;
    /** Write a state, coercing the value to the state's declared type (boolean/number/string). */
    private setState;
    /**
     * Read a state until `reached` accepts it, the time is up or the client cancels the call.
     *
     * @param id state ID
     * @param reached the condition
     * @param timeoutSeconds how long to wait at most
     * @param signal aborted when the client cancels the call
     * @returns whether the condition was met, the last read state and how long it took (ms)
     */
    private waitForState;
    /**
     * Whether a state value is the expected one, also if one of them is stored as a string ("21.5" and 21.5,
     * '{"a":1}' and {a: 1}).
     */
    private static sameValue;
    /**
     * Who an object or state belongs to, for `storage_usage`: the adapter instance ("hue.0", also for
     * "system.adapter.hue.0.alive"), the host, "script.js", "enum" or the first part of the ID.
     */
    private static storageOwner;
    /** Count and size per owner, and the largest single entries, of objects or states. */
    private static storageTally;
    /**
     * What fills the databases: objects and states per owner with the largest ones, and the statistics of the
     * history adapters. A part that fails is named in `failed`, the others are still measured.
     *
     * @param scopes what to measure; none: objects and states
     * @param top how many of the largest to list
     */
    private storageUsage;
    /**
     * The statistics of a history instance (message `getDpStatistics` of history, sql and influxdb): how many logged
     * states, values and bytes, and the states with the most of them. sql estimates the bytes, influxdb has none.
     */
    private historyStatistics;
    /** The backitup instance to use: the given one, or the first one (an enabled one before a disabled one). */
    private backupInstance;
    /**
     * The backups of backitup: whether one runs, the last and next runs, the history of the runs and, with `stored`
     * or `storage`, the backup files in the storages (message `list`).
     */
    private listBackups;
    /** Start a backup of backitup by its state `oneClick.<type>`, as the button in its tab does. */
    private startBackup;
    /**
     * The states without object. For a pattern, js-controller returns only the states of existing state objects,
     * except in its maintenance mode (only for the admin user), which reads the keys of the states database. The
     * objects are read with the rights of the adapter, as an object the user may not see is still an object. A
     * state without object has no ACL, so js-controller lets every user read it anyway.
     *
     * @param pattern IDs of the states to check, wildcards allowed
     * @returns how many states were checked, and the states without object
     */
    private findOrphanStates;
    /**
     * The states without object among the given IDs, for deleting them. A pattern selects its states without object
     * like {@link findOrphanStates}; an ID without wildcard is skipped, with the reason, if it is no such state.
     *
     * @param ids IDs of the states, wildcards allowed
     * @returns the sorted IDs of the states without object, and the skipped IDs
     */
    private selectOrphanStates;
    /**
     * Delete states without object. Each one is checked once more right before, as an adapter may have created its
     * object meanwhile, e.g. while the user was asked for confirmation.
     *
     * @param ids IDs of the states without object
     */
    private deleteOrphanStates;
    /** Coerce an arbitrary value to the given ioBroker state type. */
    private static coerceValue;
    /**
     * Read a (window of a) file from an adapter file storage.
     *
     * At most `length` bytes starting at byte `offset` are returned, so files of any size can be fetched in chunks
     * without exceeding the tool-result size limit of MCP clients. For UTF-8 text the window edges are moved to
     * character boundaries, so a multibyte character is never split; `nextOffset` always points at the first byte
     * that was not returned and can be passed as `offset` of the next call.
     */
    private readFile;
    /** Write a file to an adapter file storage. */
    /** Size and SHA-256 of a file, or null if it does not exist. */
    private fileDigest;
    private writeFile;
    /** List a directory in an adapter file storage. */
    private listFiles;
    /** Rename/move a file within the same adapter file storage. */
    private renameFile;
    /**
     * Create or update an object (n8n `setIobObject`). An existing object gets the given `common` and `native`: each
     * of their keys replaces the old value as a whole, the other keys stay; the other fields of `obj` are ignored.
     *
     * js-controller hides the `protectedNative` fields (passwords, keys) of instances and adapters from the other
     * adapters: they are missing in `native` of what this adapter reads. Written back whole, such an object would
     * lose them. So it is changed with `extendForeignObject`, which merges the change into the stored object. That
     * merge goes deep; a change it cannot make as asked (a shorter list, a key less in a nested object) is refused.
     *
     * A new value of an `encryptedNative` field is encrypted, as admin stores it.
     */
    private setObject;
    /**
     * The values that `set_object` replaces, to undo the change: `previous` with the old value of each given key of
     * `common` and `native`, `newKeys` with the given keys the object did not have. The old values of
     * `encryptedNative` fields (passwords) are not returned but listed in `previousOmitted`.
     *
     * @param existing the object before the change
     * @param obj the change
     */
    private static previousValues;
    /**
     * May js-controller have hidden fields of this object from the adapter? It removes the `protectedNative` fields
     * from `native` of `system.adapter.*` objects for all adapters but the own one, admin, iot, cloud and discovery.
     *
     * @param id ID of the object
     * @param obj the object as read
     */
    private static mayHideNative;
    /**
     * Throws if the deep merge of js-controller (`extend(true, old, change)`) would not give the replacement
     * `set_object` stands for: if it would keep a key of a nested object or an element of a list that the new
     * value has not. The keys of `common` and `native` themselves are merged anyway. `common.members` and
     * `native.repositories`, `native.certificates` and `native.devices` are replaced by js-controller.
     *
     * @param id ID of the object
     * @param part "common" or "native"
     * @param oldPart the part as read
     * @param newPart the given part
     */
    private static assertDeepMergeReplaces;
    /**
     * Where the deep merge of js-controller would keep a part of the old value that the new value has not: a key
     * of an object or an element of a list behind its end. Undefined if the merge gives the new value.
     *
     * @param path path of the value, for the message
     * @param oldValue the value as read
     * @param newValue the given value
     */
    private static keptByDeepMerge;
    private static isPlainObject;
    /**
     * The given `native` with each new value of an `encryptedNative` field encrypted with the system secret, as
     * admin stores it and the adapter expects it. A value that is the stored one stays: it is encrypted already
     * (e.g. copied from `get_object`).
     *
     * @param existing the object as read
     * @param native the given `native`
     */
    private encryptNative;
    /** Split a file path "<adapter>/<dir>/<file>" into adapter name and file name. */
    private static parseFilePath;
    /** Split a directory path "<adapter>[/<dir>]" into adapter name and (possibly empty) directory. */
    private static parseDirPath;
    /** Delete an object, optionally with all its children. */
    private deleteObject;
    /** Create a new state object; refuses to overwrite an existing object. */
    private createState;
    /** Create or update a scene object for the ioBroker "scenes" adapter. */
    private createScene;
    /**
     * Install an adapter package on a host via `cmdExec` (`iobroker url ...`), the same way
     * ioBroker.admin installs from a custom URL or a .tgz file, and wait for the result.
     */
    private installPackage;
    /**
     * Wait until restarted instances report `alive` again, then collect their first log lines since the restart.
     * Instances that are not daemons (schedule, once, ...) do not stay alive and are not waited for.
     *
     * @param ids instance ids like `hue.0`
     * @param since time of the restart (ms); only an `alive` and log lines after it count
     * @param timeoutSeconds how long to wait for all instances together
     */
    private waitForStart;
    /** Normalize a host name (with or without `system.host.`) and check that the host exists. */
    private resolveHost;
    /**
     * Run an ioBroker CLI command on a host via `cmdExec` and wait for its exit code. The host reports
     * the output and the exit code as messages to this instance, see {@link onMessage}.
     *
     * @param host host name without `system.host.`
     * @param command the CLI arguments, e.g. `upgrade hue@3.9.0`
     * @param timeoutSeconds how long to wait; the command keeps running on the host after that
     * @param files files sent along with the command (the command refers to them by name)
     */
    private runHostCommand;
    /** Request something from a host (`getNotifications`, ...) and wait for the answer. */
    private hostRequest;
    /**
     * Like admin after an installation: touching the instance objects makes the controller restart them.
     *
     * @param adapterName adapter whose enabled instances are restarted
     * @param restarted receives the ids of the restarted instances, also those before an error
     */
    private restartAdapterInstances;
    /** Read an instance object by its short id (`hue.0`) or full id (`system.adapter.hue.0`). */
    private getInstance;
    /** Start (enable) or stop (disable) an instance. */
    private setInstanceEnabled;
    /** Restart a running instance. */
    private restartInstance;
    /**
     * Change the log level of an instance: temporarily via its `logLevel` state (no restart, until the
     * next start), or persistently in the instance object (restarts the instance).
     */
    private setLogLevel;
    /** Check an adapter name, as the CLI receives it as an argument. */
    private static checkAdapterName;
    /** Create an instance of an adapter (installs the adapter from the repository if necessary). */
    private addInstance;
    /** Delete an instance with its objects and states (on the host it runs on). */
    private deleteInstance;
    /** Upgrade an installed adapter to the repository version (or the given one). */
    private upgradeAdapter;
    /**
     * List the installed adapters that have a newer version in the active repository, with the release notes
     * of the versions in between and the requirements of the available version.
     *
     * @param params filter and options
     * @param params.adapter only this adapter
     * @param params.news include the release notes (default true)
     * @param params.language language of titles and release notes
     */
    private listAdapterUpdates;
    /**
     * Read the JSON of the active repositories from `system.repositories` (or of all repositories if none
     * is marked active). An adapter present in several repos is kept once (first/active repo wins). This
     * matters when the user has custom repos active next to the default one.
     */
    private getRepositoryJson;
    /**
     * The content of one repository. js-controller 7 keeps it in `json` of its entry in `system.repositories`;
     * js-controller 8 keeps it as a gzipped file of `system.repositories.files`, named in `file` of the entry,
     * and `json` stays `null`.
     *
     * @param entry the entry of the repository in `system.repositories`
     * @returns the content, or null if the repository was not read yet or its file cannot be read
     */
    private readRepositoryContent;
    /**
     * Find common problems of the installation. A check that fails is named in `failed`, the others still run.
     *
     * @param scopes the checks to run; none: all but "orphans"
     */
    private diagnose;
    /** The states of the given IDs, read in parts; a missing state is absent from the result. */
    private readStates;
    /** Whether the instance of an object ID (e.g. "hue.0" of "hue.0.light.state") is enabled; true if unknown. */
    private static instanceEnabled;
    /** The name of the device, channel or object an ID belongs to, e.g. for "zigbee.0.00158d.available". */
    private deviceName;
    /** Enabled instances that do not run (daemons) or report no connection to their device or service. */
    private diagnoseInstances;
    /**
     * Devices that cannot be reached or whose battery is low, of enabled instances. The `info` states of an instance
     * (e.g. `info.connection`) are left out: they tell about the instance, which {@link diagnoseInstances} checks.
     */
    private diagnoseDevices;
    /** Aliases whose target (or read/write target) does not exist. */
    private static diagnoseAliases;
    /** Enabled scripts that had an error, or whose javascript instance does not run. */
    private diagnoseScripts;
    /** Members of rooms and functions that no longer exist. */
    private diagnoseEnums;
    /** Settings (`common.custom`) for instances that no longer exist, one finding per instance. */
    private static diagnoseCustom;
    /** Hosts that do not run, or are low on disk space or memory. */
    private diagnoseHosts;
    /** Whether the backup adapter (backitup) is there, enabled and made an ioBroker backup recently. */
    private diagnoseBackup;
    /** The system notifications of the hosts. */
    private diagnoseNotifications;
    /** The sources that logged errors in the last hours, with their count and last message. */
    private diagnoseLogs;
    /** Whether the user of the request is an administrator: `admin` or a member of the group administrator. */
    private isAdministrator;
    /** Whether only the host itself can reach this address. */
    private static isLoopback;
    /** Whether a bind address means all interfaces. */
    private static isAnyAddress;
    /** The first {@link SECURITY_LIST_COUNT} names and how many more there are. */
    private static nameList;
    /**
     * The security of the installation: web servers, certificates, databases, users, OAuth clients and MCP sessions.
     * It reads the settings of the hosts and checks the password of `admin`, so it is only for administrators. No
     * password, key or token is returned.
     */
    private diagnoseSecurity;
    /**
     * Enabled instances with a web server of their own (`bind` and `port` in their settings, and `auth` or `secure`)
     * that can be reached from the network without login, or with login but without HTTPS. An instance that runs in
     * a web instance (`webInstance`) is checked with that one. An address made public (`publicUrl`, for OAuth) at
     * the instance or at an extension that runs in it makes the finding more severe.
     */
    private static securityWebServers;
    /**
     * Certificates of the enabled instances with HTTPS that expired or expire soon: the one named in `certPublic`,
     * or with `leCollection` the collections of Let's Encrypt (acme adapter), both in `system.certificates`.
     * A certificate given as a path to a file is not checked.
     */
    private static securityCertificates;
    /**
     * The databases of objects and states in the settings of each running host (`iobroker.json`, read with the host
     * command `readBaseSettings`). The database server of js-controller (jsonl, file) knows no password, so one that
     * listens on the network lets everybody there read and change everything; a Redis that is not on the host
     * itself should have a password. Only whether a password is set is looked at.
     */
    private securityDatabases;
    /** The members of the group administrator, and whether the user admin still has the default password. */
    private securityUsers;
    /**
     * The OAuth clients registered at the web servers (`<instance>.oauth.clients.<id>`), and the open MCP sessions
     * the MCP servers report in `<prefix>.clients`.
     */
    private securitySessions;
    /** States without object (left over from deleted objects or instances). */
    private diagnoseOrphans;
    /**
     * Where an ID is used: in the sources of scripts, aliases, scenes, rooms and functions, the views of vis and
     * vis-2 projects and the settings of other objects. The objects are read once; a vis project that cannot be read
     * is reported in `failed`.
     *
     * @param id the ID, wildcards "*" allowed
     * @param children whether the IDs below it count as well
     * @param scopes where to look (empty: everywhere)
     */
    private findUsages;
    /** The files of the projects of a vis or vis-2 instance, e.g. "vis-2.0/main/vis-views.json". */
    private visProjectFiles;
    /** The content of a file of an adapter file storage as text. */
    private readTextFile;
    /** How many usages each scope has. */
    private static usageSummary;
    /** "script.js.lights (line 3), alias.0.lamp and 2 more" for a confirmation. */
    private static usagePlaces;
    /**
     * Where an object that is about to be deleted is still used (with `recursive`, also its children). Empty if
     * that cannot be found out: the deletion does not depend on it.
     */
    private usagesBeforeDelete;
    /**
     * What `replace_id` changes: the usages of the ID grouped by object or file, and the usages it does not change
     * (in the settings of other objects, or in scripts without "Allow changing scripts").
     *
     * @param id the ID to replace
     * @param newId the new ID
     * @param children whether the IDs below it are replaced too
     * @param scopes where to replace (empty: everywhere it can)
     */
    private planReplacement;
    /** The result of `replace_id` with dryRun, or when there is nothing to replace. */
    private static planResult;
    /**
     * Replace the ID as planned. Each object and file is read again just before it is changed, so a change made since
     * the plan is kept; one that fails is reported in `failed` and the others are still changed.
     *
     * @param plan what to change
     * @param newId the new ID
     */
    private applyReplacement;
    /**
     * Replace the ID in one script, alias, scene, room or function, or vis project.
     *
     * @returns how many IDs were replaced
     */
    private replaceIn;
    /** Read the current notifications of one or all hosts, one entry per category and instance. */
    private listNotifications;
    /** Acknowledge (delete) notifications on a host, optionally only of one scope/category/instance. */
    private clearNotifications;
    /**
     * Normalize a script id: `script.js.common.lights`, `common.lights` or `lights` (folder `common`).
     * A full id like `script.js.lights` addresses the root folder.
     * Every segment is reduced to the characters the javascript editor uses for ids.
     */
    private static scriptId;
    /** Summary of a script object, optionally with its source. */
    private scriptInfo;
    /** Read a script object, failing if it is missing or not a script. */
    private getScriptObject;
    /** List the scripts of the javascript adapter (without their source). */
    private listScripts;
    /**
     * Create a script or change the source of an existing one. Blockly and Rules scripts keep their
     * blocks in the source, so they are not changed. New scripts start disabled unless `enabled` is given.
     */
    private setScript;
    /** Enable (start) or disable (stop) a script. */
    private enableScript;
    /** Delete a script. */
    private deleteScript;
    /**
     * Run code once in the javascript adapter (its `execute` message) and return what it logged. Nothing
     * is stored; timers and subscriptions are cleaned up after `timeout`.
     */
    /**
     * Check a script without saving or running it: with the message `checkScript` of the javascript adapter if it
     * has it (its answer to `help` names it), else a JavaScript for its syntax here and a TypeScript not at all.
     *
     * @param params the script
     * @param params.source the source
     * @param params.engineType the language (default JavaScript)
     * @param params.instance the javascript instance (default javascript.0)
     */
    private checkScript;
    /**
     * Whether an instance answers a message: it announces `help` (common.supportedMessages) and its answer to `help`
     * lists the command. False if the user may not send messages.
     *
     * @param instance the instance
     * @param instance.id its ID, e.g. "javascript.0"
     * @param instance.obj its object
     * @param command the command
     */
    private answersCommand;
    /**
     * The check of a script before `set_script` saves it: throws if it finds errors, unless `force` is set. Blockly
     * and Rules scripts are refused by `setScript` anyway, so they are not checked.
     *
     * @param params the arguments of set_script
     * @param params.id the script ID
     * @param params.source the new source
     * @param params.engineType the language of a new script
     * @param params.instance the javascript instance of a new script
     * @param params.force save also with errors
     * @returns what the check found, if it found a problem or could not check; else nothing
     */
    private checkScriptBeforeSaving;
    private runScript;
    /** A time of the history as ISO 8601 in the time zone of the host, e.g. "2026-12-16T03:00:12+01:00". */
    private static historyTime;
    /** A time given as ISO 8601 (without a time zone in the one of the host, a day alone at midnight), in ms. */
    private static parseTime;
    /** a + b without the noise of floating point numbers: rounded to the decimals of the two. */
    private static addNumbers;
    /**
     * The history instance whose values of a state are repaired: the given one, or the one that logs the state.
     *
     * @param obj the object of the state
     * @param instance the instance given in the request
     */
    private repairInstance;
    /** Throw if the history instance does not support a command of `features`, e.g. "update". */
    private assertHistoryFeature;
    /**
     * The stored values of a state between start and end (without the values around them that are added for
     * charts), oldest first; `more` if there are more than {@link REPAIR_MAX_VALUES}.
     */
    private readHistoryValues;
    /** The newest stored number of a state before a time, if any. */
    private lastHistoryNumberBefore;
    /** What `repair_history` would change: the values in the range that are deleted or shifted. */
    private planHistoryRepair;
    /** The answer of `repair_history` without changing anything: the range and some of the values. */
    private static repairPreview;
    /** Delete or shift the values of the plan, in parts; an error tells how many were done before. */
    private applyHistoryRepair;
    /** Whether `send_to` may address this instance (by adapter name, instance or `*`). */
    private isSendToAllowed;
    /** Send a message to an adapter instance (`sendTo`) and return its answer. */
    private sendToInstance;
    /**
     * Create an alias (`alias.0.*`) that points to another state. Type, role, unit and limits are copied
     * from the target unless given.
     */
    private createAlias;
    /**
     * Create a download link for `data`, or an upload link when `data` is undefined, and return its
     * token. The file lives in a temporary folder until the link expires (or the upload is used).
     */
    private createTransfer;
    /**
     * Remove the transfer folders that a process left behind when it was killed. Other MCP servers on this
     * host (web extension, standalone, admin) use the same temp folder, so only folders unchanged for longer
     * than a link lives are removed: every new link creates a subfolder and so touches its folder.
     */
    private removeStaleTransferDirs;
    /** The public URL of a download or upload link. */
    private transferUrl;
    /** Remove a link and its file. */
    private removeTransfer;
    /** Remove the expired links. */
    private cleanupTransfers;
    /** `GET <mcp>/transfer/<token>`: send the file of a download link. */
    private handleDownload;
    /** `PUT`/`POST <mcp>/transfer/<token>`: receive the file of an upload link (raw body, e.g. `curl -T`). */
    private handleUpload;
    /** Write the raw body of a request to a file and return its size. */
    private static receiveBody;
    /**
     * Get a received upload by its id, failing if it is unknown, expired or still empty. An upload of
     * another user is reported as unknown, so a leaked id gives neither access nor a hint that it exists.
     */
    private getUpload;
    /** Resolve the member ids of a room/function enum matched by id or (localized) name. */
    private getEnumMembers;
    /** Normalize an ioBroker name (string or {en, de, ...}) to a plain string. */
    private getName;
    /** Parse an interval like "15m", "1h", "30s" into milliseconds. */
    private parseInterval;
    unload(): void;
}
export { McpServer, createInProcessMcp };
export type { McpConfig } from './types';
export type { InProcessMcp, InProcessMcpOptions, InProcessToolAnnotations, InProcessToolInfo, InProcessToolResult, } from './inProcessClient';
