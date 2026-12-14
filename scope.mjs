/**
 * ida-analyst-scope — confine the agents composed from one preset to the IDA
 * Assist MCP surface, and hand them the `open_in_ida` launch tool.
 *
 * WHY THIS EXISTS
 * A persona can only *ask* a model to stay inside the IDA database. Tool
 * visibility is decided by the tool registry, and in this deployment the
 * profile-level bundles (`dsh-free-search`, `dsh-ssh`, `dsh-mcp-panel`,
 * `mcp-playwright`) register their tools in the GLOBAL layer — every agent
 * inherits them. A preset that wants "analyze the IDA database, and nothing
 * else" therefore has to say so in the registry, not only in its prompt.
 *
 * THE BRIDGE
 * The MCP connection itself is owned by this bundle's preset-scoped wrapper
 * (`./lib/mcp.mjs` mounting `@deepseek-ai/dsh-mcp-client`), so the
 * `mcp__ida-assist__*` tools register only inside this preset. Its whole tool
 * namespace — including the host-side tools (`python`, `execute_command`,
 * `*_file`, …) — is allowed by default: host-side actions are gated per call
 * by IDA Assist's own permission cards (Settings → Permissions → Assist),
 * which is the safety boundary this preset deliberately does not duplicate.
 * `deniedTools` exists for deployments that want the extra registry-level
 * restriction anyway.
 *
 * REGISTRATION SCOPE
 * Both effects are registered from the preset's own scope, which is the
 * standing mount every agent joined to the preset hangs under:
 *  - `ctx.tools.restrict({ deny })` removes the foreign GLOBAL tools from what
 *    this scope inherits. Restrictions never touch the restricting scope's own
 *    registrations, so the preset's `read`/`write`/`edit`/`todo_write`/
 *    `ask_user_question` rows stay visible.
 *  - `ctx.tools.guard(...)` is a monotonic dispatch-time check (no later
 *    listener can turn its denial back into permission). It is what actually
 *    enforces the policy: it also covers tools that register AFTER this preset
 *    mounts — an MCP server that connects later, or a bundle installed later —
 *    which a static deny list cannot see.
 *
 * The deny list is computed from `ctx.tools.schemas()` (the global view) at
 * mount time, never hardcoded: `tools.restrict()` throws on an unknown name, so
 * a fixed list would make the preset fail to mount on a deployment that lacks
 * one of those tools. The reserved `run_code` PTC transport is skipped
 * explicitly, because naming it is refused by `restrict()`.
 *
 * OWN TOOLS
 * `apply()` also registers this preset's two custom tools:
 *  - `read_binary`: a bounded hex-dump window over a user-named binary file.
 *    The `read` tool refuses binary files deep in the fs backend
 *    (`FS_NOT_TEXT`), so an attached sample is unreadable without this escape;
 *    it goes through the same backend's raw byte-range read (same path
 *    resolution and regular-file checks, no UTF-8/binary rejection) and stays
 *    inside the guard's allow list.
 *  - `open_in_ida`: launches the IDA application on a user-named binary or
 *    database so the agent can start an analysis by itself. The executable is
 *    the bundle's `idaCommand` setting (Plugins page, live through the
 *    `idaAnalystLoader` service) or the discovery order in
 *    {@link findIdaExecutable}; the file is resolved and stat-checked through
 *    the fs backend like `read_binary`, and the process is spawned detached
 *    with the file as the only argument — no shell, no extra arguments. A
 *    spawn failure (`ENOENT`, `EACCES`, …) is reported as the tool's error
 *    instead of a false "launched".
 *
 * CONFIG
 *  - `serverName`            MCP server namespace to allow (default
 *                            `ida-assist`).
 *  - `allowedToolPrefixes`   extra model-facing prefixes to keep (default none).
 *  - `allowedTools`          extra exact tool names to keep; an exact name also
 *                            overrides `deniedTools`.
 *  - `deniedTools`           bare tool names (without the `mcp__<server>__`
 *                            prefix) to refuse inside the allowed namespace
 *                            (default none — the whole namespace is allowed).
 *  - `enforce`               register the dispatch guard (default true).
 *  - `hideForeignTools`      also remove foreign global tools from the catalog
 *                            (default true).
 *  - `idaCommand`            fallback IDA executable for `open_in_ida` when the
 *                            `idaAnalystLoader` service is absent; `auto`
 *                            (default) uses the discovery order.
 */

import { spawn } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'ida-analyst-scope'

/** The tool registry and the fs backend must exist before this plugin runs. */
export const inject = ['tools', 'fs']

/** MCP server namespace of the IDA Assist stdio bridge. */
const DEFAULT_SERVER_NAME = 'ida-assist'

/**
 * Tools this scope keeps besides the IDA namespace: the report export path
 * (`read` for a user-named text input, `write`/`edit` for the report,
 * `read_binary` for a user-named binary input — the fs backend refuses
 * binary files to `read`), the IDA launcher (`open_in_ida`, registered by this
 * plugin), progress tracking, and the one channel for user-owned decisions.
 */
const SUPPORT_TOOLS = ['read', 'read_binary', 'write', 'edit', 'read_image', 'open_in_ida', 'todo_write', 'ask_user_question']

/** Reserved PTC presentation transport; `tools.restrict()` refuses to name it. */
const RESERVED_TRANSPORT = 'run_code'

/** Default `read_binary` window, in bytes. */
export const READ_BINARY_DEFAULT_LENGTH = 4096

/** Largest `read_binary` window, in bytes. */
export const READ_BINARY_MAX_LENGTH = 65536

function stringList(value, field) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || item.length === 0)) {
    throw new TypeError(`${name}: ${field} must be an array of non-empty strings`)
  }
  return [...new Set(value)]
}

/**
 * Read one optional service out of the shared registry, without naming it in
 * `inject`.
 *
 * Cordis resolves `ctx.<service>` by walking the context's ANCESTOR chain, so a
 * service provided by a SIBLING row — the profile's `working-directory` row, or
 * this bundle's own `idaAnalystLoader` row — is unreachable that way, and the
 * context proxy throws `cannot get property "<service>" without inject`
 * instead of reading `undefined`. A lazily read optional service must not take
 * the tool call down when the runtime simply does not provide it, so the lookup
 * goes through `ctx.get()` (the registry lookup every `inject` dependency is
 * satisfied by), which finds the provider wherever it is mounted and yields
 * `undefined` when there is none.
 *
 * @param ctx - preset-scoped Cordis context (a plain object in unit tests).
 * @param serviceName - registry name of the optional service.
 * @returns the service value, or `undefined` when this runtime provides none.
 */
function optionalService(ctx, serviceName) {
  if (typeof ctx?.get !== 'function') return undefined
  try {
    return ctx.get(serviceName) ?? undefined
  } catch {
    return undefined
  }
}

/**
 * The Session's current working directory for one tool call, when the runtime
 * has the `workingDirectory` service.
 *
 * The Agent carries only its id in `exec`; the service (a profile-level sibling
 * row, hence {@link optionalService}) validates the directory and returns it.
 * Since DSH 0.3.0 the service also carries `get(session)` — the raw, unvalidated
 * read — and the model-facing "Current working directory" line moved to the
 * separate `@deepseek-ai/dsh-working-directory-context` plugin. Path resolution
 * here still wants the validated form, so `ensure` stays the primary call and
 * `get` is only the degradation for a service shape that ever drops it.
 * Without any service the fs backend's own directory default applies, which is
 * the documented degradation for a bare environment.
 *
 * @param ctx - preset-scoped Cordis context.
 * @param exec - the tool execution (`agent`, `signal`).
 * @returns the absolute directory, or `undefined` for a backend-default call.
 */
async function sessionWorkingDirectory(ctx, exec) {
  if (exec?.agent === undefined) return undefined
  const service = optionalService(ctx, 'workingDirectory')
  if (service === undefined) return undefined
  if (typeof service.ensure === 'function') return await service.ensure(exec.agent, exec?.signal)
  if (typeof service.get === 'function' && exec.agent?.session !== undefined) {
    return service.get(exec.agent.session)
  }
  return undefined
}

/**
 * Compile one config object into the policy the matcher reads.
 * @param config - plugin configuration (all fields optional).
 * @returns the frozen policy.
 */
export function buildPolicy(config = {}) {
  const serverName = typeof config.serverName === 'string' && config.serverName.length > 0
    ? config.serverName
    : DEFAULT_SERVER_NAME
  const allowedPrefixes = [
    ...new Set([
      `mcp__${serverName}__`,
      ...stringList(config.allowedToolPrefixes, 'allowedToolPrefixes'),
    ]),
  ]
  const allowedNames = new Set([
    ...SUPPORT_TOOLS,
    ...stringList(config.allowedTools, 'allowedTools'),
  ])
  // Bare names (without the `mcp__<server>__` prefix) refused INSIDE the
  // allowed namespace. Empty by default: IDA Assist's own permission cards are
  // the boundary for host-side tools, and this knob only exists for
  // deployments that want the registry to enforce it as well.
  const deniedTools = new Set(stringList(config.deniedTools, 'deniedTools'))
  return {
    serverName,
    allowedPrefixes,
    allowedNames,
    deniedTools,
    enforce: config.enforce !== false,
    hideForeignTools: config.hideForeignTools !== false,
  }
}

/**
 * Whether one model-facing tool name belongs to this preset's surface.
 *
 * Precedence: an exact `allowedTools` name wins; then a `deniedTools` bare name
 * (checked under every allowed prefix) refuses; then any allowed prefix admits;
 * everything else is foreign.
 * @param toolName - the registered tool name.
 * @param policy - compiled policy from {@link buildPolicy}.
 * @returns true when the tool may run.
 */
export function isAllowedTool(toolName, policy) {
  if (typeof toolName !== 'string' || toolName.length === 0) return false
  if (policy.allowedNames.has(toolName)) return true
  for (const prefix of policy.allowedPrefixes) {
    if (!toolName.startsWith(prefix)) continue
    return !policy.deniedTools.has(toolName.slice(prefix.length))
  }
  return false
}

/**
 * The foreign names a global schema projection would expose.
 * Pure: the caller supplies the schemas, so the rule is testable off-runtime.
 * @param schemas - `ctx.tools.schemas()` output (the global view).
 * @param policy - compiled policy from {@link buildPolicy}.
 * @returns the distinct foreign tool names to deny.
 */
export function foreignToolNames(schemas, policy) {
  const names = []
  for (const schema of Array.isArray(schemas) ? schemas : []) {
    const toolName = schema?.name
    if (typeof toolName !== 'string' || toolName.length === 0) continue
    if (toolName === RESERVED_TRANSPORT) continue
    if (isAllowedTool(toolName, policy)) continue
    names.push(toolName)
  }
  return [...new Set(names)]
}

/**
 * The model-facing denial text. It names the refused tool, states the allowed
 * surface, points at `deniedTools` when that is what refused the call, and
 * sends the model to the user instead of a workaround.
 * @param toolName - refused tool.
 * @param policy - compiled policy.
 * @returns one sentence-safe paragraph.
 */
export function denialReason(toolName, policy) {
  const deniedInside = policy.deniedTools.size > 0
    ? ` Tools restricted by this deployment's \`deniedTools\` (${[...policy.deniedTools].map(item => `\`${item}\``).join(', ')}) are refused on purpose; if one is truly needed, ask the user to adjust the preset.`
    : ''
  return `\`${toolName}\` is not part of the IDA analyst surface. Binary analysis runs through \`mcp__${policy.serverName}__*\`; \`read\`/\`read_binary\`/\`write\`/\`edit\` are only for a user-named input file (text, binary, report) plus \`todo_write\` and \`ask_user_question\`.${deniedInside} Tell the user which tool you need and why instead of working around this refusal.`
}

/**
 * Validate `read_binary` arguments the schema DSL cannot express.
 * @param args - raw tool arguments (`file_path`, optional `offset`/`length`).
 * @returns the validated input with `offset` defaulted to 0 and `length` to
 *   {@link READ_BINARY_DEFAULT_LENGTH}.
 */
export function parseReadBinaryArgs(args = {}) {
  if (typeof args.file_path !== 'string' || args.file_path.trim().length === 0) {
    throw new Error('file_path must be a non-empty string')
  }
  const offset = args.offset === undefined ? 0 : nonNegativeInteger(args.offset, 'offset')
  if (args.length === undefined) return { filePath: args.file_path, offset, length: READ_BINARY_DEFAULT_LENGTH }
  const length = positiveInteger(args.length, 'length')
  if (length > READ_BINARY_MAX_LENGTH) throw new Error(`length must be less than or equal to ${READ_BINARY_MAX_LENGTH}`)
  return { filePath: args.file_path, offset, length }
}

/** Non-negative integer or a thrown Error. */
function nonNegativeInteger(value, name) {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`)
  return value
}

/** Positive integer or a thrown Error. */
function positiveInteger(value, name) {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`)
  return value
}

/** One hexdump row: 16 bytes as two 8-byte groups plus the ASCII column. */
function hexdumpRow(bytes, base) {
  const hex = []
  for (let index = 0; index < 16; index += 1) {
    if (index === 8) hex.push('')
    hex.push(index < bytes.length ? bytes[index].toString(16).padStart(2, '0') : '  ')
  }
  let ascii = ''
  for (const byte of bytes) ascii += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.'
  return `${base.toString(16).padStart(8, '0')}  ${hex.join(' ')}  |${ascii}|`
}

/**
 * Render bytes as a canonical 16-bytes-per-line hex dump with an ASCII column.
 * Pure: testable off-runtime against any array-like of bytes.
 * @param bytes - the window's bytes.
 * @param baseOffset - the absolute file offset of `bytes[0]`.
 * @returns the dump text, one line per 16 bytes.
 */
export function formatHexDump(bytes, baseOffset = 0) {
  const lines = []
  for (let offset = 0; offset < bytes.length; offset += 16) {
    lines.push(hexdumpRow(bytes.subarray(offset, offset + 16), baseOffset + offset))
  }
  return lines.join('\n')
}

/**
 * Register the preset-scoped `read_binary` tool: a bounded hex-dump window
 * over a user-named binary file, on the same fs backend `read` uses (so the
 * same path resolution and regular-file checks apply) but through its raw
 * byte-range read, which has no UTF-8/binary rejection.
 * @param ctx - preset-scoped Cordis context carrying `tools` and `fs`.
 */
export function registerReadBinaryTool(ctx) {
  ctx.tools.register({
    name: 'read_binary',
    description: 'Read a window of a binary file as a 16-bytes-per-line hex dump with an ASCII column. Use offset (0-based byte) and length to page through the file.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        file_path: {
          type: 'string',
          description: 'Path to the binary file, resolved by the filesystem backend.',
        },
        offset: {
          type: 'number',
          description: '0-based first byte to return. Defaults to 0.',
        },
        length: {
          type: 'number',
          description: `Maximum number of bytes to return. Defaults to ${READ_BINARY_DEFAULT_LENGTH}, at most ${READ_BINARY_MAX_LENGTH}.`,
        },
      },
      required: ['file_path'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          offset: { type: 'integer' },
          length: { type: 'integer' },
          size: { type: 'integer' },
          eof: { type: 'boolean' },
          dump: { type: 'string' },
        },
        required: ['path', 'offset', 'length', 'size', 'eof', 'dump'],
      },
      render: (args, value) => [{
        type: 'text',
        text: `${value.path} — ${value.size} bytes, window [${value.offset}, ${value.offset + value.length})${value.eof ? ', EOF' : `, next offset ${value.offset + value.length}`}\n${value.dump}`,
      }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const input = parseReadBinaryArgs(args)
      // The Agent carries only its id; the session working directory
      // lives on the `workingDirectory` service (as `sessionResolveOptions` in
      // dsh-tool-fs does). Resolve at use time through the registry lookup: the
      // service mounts on the host plane as a sibling row, never as an ancestor,
      // so a `ctx.workingDirectory` property read would throw.
      const cwd = await sessionWorkingDirectory(ctx, exec)
      const target = await ctx.fs.resolve(input.filePath, {
        ...(cwd !== undefined ? { cwd } : {}),
        ...(exec?.signal !== undefined ? { signal: exec.signal } : {}),
      })
      const info = await ctx.fs.stat(target, exec?.signal)
      if (info === undefined) throw new Error(`cannot read "${target.displayPath}": not found`)
      if (info.type !== 'file') throw new Error(`cannot read "${target.displayPath}": not a regular file`)
      const data = await ctx.fs.readByteRange(target, { offset: input.offset, length: input.length }, exec?.signal)
      const size = info.size ?? input.offset + data.length
      return {
        path: target.displayPath,
        offset: input.offset,
        length: data.length,
        size,
        eof: input.offset + data.length >= size,
        dump: data.length === 0 ? '' : formatHexDump(data, input.offset),
      }
    },
  })
}

// ── open_in_ida ──────────────────────────────────────────────────────────────

/**
 * Validate `open_in_ida` arguments.
 * @param args - raw tool arguments (`file_path`).
 * @returns the validated input.
 */
export function parseOpenInIdaArgs(args = {}) {
  if (typeof args.file_path !== 'string' || args.file_path.trim().length === 0) {
    throw new Error('file_path must be a non-empty string')
  }
  return { filePath: args.file_path }
}

/**
 * Rank `.app` bundle directory names so the newest full IDA comes first.
 * Pure over the names list; IDA Free/Demo/Eval builds are skipped because the
 * Assist plugin needs a full IDA.
 * @param names - directory entries of an Applications folder.
 * @returns the matching names, best first.
 */
export function rankIdaAppNames(names) {
  const parsed = []
  for (const name of Array.isArray(names) ? names : []) {
    if (typeof name !== 'string') continue
    if (/free|demo|eval/i.test(name)) continue
    const match = /^IDA(?:\s+(Professional|Pro))?\s+(\d+(?:\.\d+)*)\.app$/i.exec(name)
    if (match === null) continue
    parsed.push({
      name,
      professional: match[1] !== undefined,
      version: match[2].split('.').map(part => Number.parseInt(part, 10)),
    })
  }
  parsed.sort((a, b) => {
    const length = Math.max(a.version.length, b.version.length)
    for (let index = 0; index < length; index += 1) {
      const delta = (b.version[index] ?? 0) - (a.version[index] ?? 0)
      if (delta !== 0) return delta
    }
    if (a.professional !== b.professional) return a.professional ? -1 : 1
    return 0
  })
  return parsed.map(entry => entry.name)
}

/**
 * The default filesystem probes discovery uses; separated so tests can inject.
 */
function defaultIdaDeps() {
  return {
    homeDir: homedir(),
    platform: process.platform,
    readdir: (dir) => {
      try {
        return readdirSync(dir)
      } catch {
        return null
      }
    },
    isFile: (path) => {
      try {
        return existsSync(path) && statSync(path).isFile()
      } catch {
        return false
      }
    },
  }
}

/**
 * Discover an IDA executable with the discovery order: on macOS the newest
 * `IDA (Professional) x.y.app` under `/Applications` then `~/Applications`;
 * elsewhere the common Linux install locations. Windows has no discovery —
 * configure the `idaCommand` setting instead. Pure over injected probes.
 * @param deps - injectable `{ homeDir, platform, readdir, isFile }`.
 * @returns the first existing executable path, or `undefined`.
 */
export function findIdaExecutable(deps = defaultIdaDeps()) {
  const candidates = []
  if (deps.platform === 'darwin') {
    for (const dir of ['/Applications', `${deps.homeDir}/Applications`]) {
      const names = deps.readdir(dir)
      if (names === null) continue
      for (const name of rankIdaAppNames(names)) {
        candidates.push(`${dir}/${name}/Contents/MacOS/ida`)
      }
    }
  } else {
    candidates.push(
      '/opt/ida/ida',
      '/opt/idapro/ida',
      `${deps.homeDir}/idapro/ida`,
      `${deps.homeDir}/ida/ida`,
    )
  }
  return candidates.find(candidate => deps.isFile(candidate))
}

/**
 * Turn the effective `idaCommand` setting into an executable to launch.
 * @param configured - the setting value; `auto` (or blank) means discovery.
 * @param deps - injectable probes for {@link findIdaExecutable} and the
 *   configured-path check.
 * @returns `{ executable, via }` with `via` being `configured` or `discovery`.
 * @throws {Error} when a configured path is not a file, or nothing is found.
 */
export function resolveIdaExecutable(configured, deps = defaultIdaDeps()) {
  const trimmed = String(configured ?? 'auto').trim()
  if (trimmed !== '' && trimmed !== 'auto') {
    if (!deps.isFile(trimmed)) {
      throw new Error(`idaCommand "${trimmed}" is not an existing file; fix the IDA executable on the Plugins settings page, or set it back to auto`)
    }
    return { executable: trimmed, via: 'configured' }
  }
  const executable = findIdaExecutable(deps)
  if (executable === undefined) {
    throw new Error('no IDA executable found automatically; set the IDA executable on the Plugins settings page')
  }
  return { executable, via: 'discovery' }
}

/**
 * Spawn one detached process and report whether it actually started.
 *
 * `child_process.spawn()` does not throw when the executable cannot be run: it
 * returns a ChildProcess and emits `error` (`ENOENT`, `EACCES`, …) on a later
 * tick. A bare `try { spawn() } catch` around it therefore never sees that
 * failure and reports a launch that never happened. Wait for the first of
 * `spawn` (the process now exists) and `error` (it does not), then detach the
 * child from the Host's event loop; `spawn`/`error` are mutually exclusive, so
 * exactly one arrives.
 *
 * @param executable - absolute path of the program to start.
 * @param args - the program's arguments, passed through without a shell.
 * @returns `undefined` once the process exists, otherwise the error to throw.
 */
async function launchDetached(executable, args) {
  let child
  try {
    child = spawn(executable, args, { detached: true, stdio: 'ignore', windowsHide: true })
  } catch (error) {
    // Thrown for an unusable spawn option (bad cwd/stdio), not for a missing
    // executable; keep one message shape so the model reads the same report.
    return new Error(`failed to launch IDA (${executable}): ${String(error?.message ?? error)}`)
  }
  const failure = await new Promise((resolve) => {
    let settled = false
    // The `error` listener stays attached for the child's lifetime: the process
    // is detached but still reachable, and an unhandled `error` event would take
    // the Host down.
    child.on('error', (error) => {
      if (settled) return
      settled = true
      resolve(error)
    })
    child.once('spawn', () => {
      if (settled) return
      settled = true
      resolve(undefined)
    })
  })
  child.unref()
  return failure === undefined
    ? undefined
    : new Error(`failed to launch IDA (${executable}): ${String(failure?.message ?? failure)}`)
}

/**
 * Register the preset-scoped `open_in_ida` tool: launch the IDA application on
 * a user-named binary or database, detached, so a fresh analysis can start
 * from a file path alone. The executable comes from the bundle's `idaCommand`
 * setting (live through the `idaAnalystLoader` service when the root row is
 * up) or the discovery order; the file is resolved and stat-checked through
 * the fs backend, and the spawn passes the file as the only argument — no
 * shell, no extra arguments.
 * @param ctx - preset-scoped Cordis context carrying `tools` and `fs`.
 * @param config - the scope plugin configuration (`idaCommand` fallback).
 * @param deps - injectable filesystem probes for {@link resolveIdaExecutable};
 *   tests substitute these so no real IDA launches.
 */
export function registerOpenInIdaTool(ctx, config = {}, deps = defaultIdaDeps()) {
  ctx.tools.register({
    name: 'open_in_ida',
    description: 'Launch the local IDA application on a user-named binary or .i64/.idb database so analysis can start. After the call, poll mcp__ida-assist__list_databases for the new database and select it with use_database. The first opening of a new file may show a load dialog that needs a click in the IDA GUI.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        file_path: {
          type: 'string',
          description: 'Path to the binary or IDA database to open, resolved by the filesystem backend.',
        },
      },
      required: ['file_path'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          launched: { type: 'boolean' },
          file: { type: 'string' },
          idaCommand: { type: 'string' },
          via: { type: 'string' },
          hint: { type: 'string' },
        },
        required: ['launched', 'file', 'idaCommand', 'via', 'hint'],
      },
      render: (args, value) => [{
        type: 'text',
        text: `launched IDA (${value.via}) on ${value.file}\n${value.hint}`,
      }],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const input = parseOpenInIdaArgs(args)
      const cwd = await sessionWorkingDirectory(ctx, exec)
      const target = await ctx.fs.resolve(input.filePath, {
        ...(cwd !== undefined ? { cwd } : {}),
        ...(exec?.signal !== undefined ? { signal: exec.signal } : {}),
      })
      const info = await ctx.fs.stat(target, exec?.signal)
      if (info === undefined) throw new Error(`cannot open "${target.displayPath}": not found`)
      if (info.type !== 'file') throw new Error(`cannot open "${target.displayPath}": not a regular file`)
      // The service is provided by the bundle root row (a sibling of this
      // preset's rows); read it lazily through the registry so this plugin still
      // mounts — and the guard still works — when that row is off.
      const loader = optionalService(ctx, 'idaAnalystLoader')
      const configured = typeof loader?.idaCommand === 'function' ? loader.idaCommand() : config.idaCommand
      const { executable, via } = resolveIdaExecutable(configured, deps)
      // displayPath is the local backend's real path; it is what IDA receives.
      const outcome = await launchDetached(executable, [target.displayPath])
      if (outcome !== undefined) throw outcome
      return {
        launched: true,
        file: target.displayPath,
        idaCommand: executable,
        via,
        hint: 'IDA is starting with this file. Poll mcp__ida-assist__list_databases until the new database appears (first analysis of a new file can take a while, and a load dialog may need one click in the IDA GUI), then pin it with use_database.',
      }
    },
  })
}

/**
 * Register the catalog restriction, the dispatch guard, and the preset's own
 * `read_binary` and `open_in_ida` tools for this preset scope.
 * @param ctx - preset-scoped Cordis context carrying `tools` and `fs`.
 * @param config - plugin configuration.
 */
export function apply(ctx, config = {}) {
  const policy = buildPolicy(config)
  const log = ctx?.logger

  // Own-scope registration first: restrictions never touch the restricting
  // scope's own registrations, but registering before the projection is read
  // keeps that ordering explicit and the tools inside the guard's allow list.
  registerReadBinaryTool(ctx)
  registerOpenInIdaTool(ctx, config)

  if (policy.hideForeignTools) {
    try {
      const foreign = foreignToolNames(ctx.tools.schemas(), policy)
      if (foreign.length === 0) {
        log?.info?.(`${name}: no foreign global tools to hide`)
      } else {
        ctx.tools.restrict({ deny: foreign })
        log?.info?.(`${name}: hid ${foreign.length} foreign global tool(s): ${foreign.join(', ')}`)
      }
    } catch (error) {
      // A failed restriction must never take the preset down: the guard below
      // still refuses every foreign call, and the refusal text tells the user
      // what happened instead of leaving a silently restricted agent.
      log?.warn?.(`${name}: could not hide foreign tools (${String(error?.message ?? error)}); the dispatch guard still refuses them`)
    }
  }

  if (policy.enforce) {
    ctx.tools.guard(execution => (
      isAllowedTool(execution?.name, policy) ? undefined : denialReason(execution?.name, policy)
    ))
  }
}
