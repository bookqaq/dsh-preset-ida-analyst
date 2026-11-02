/**
 * ida-analyst-scope — confine the agents composed from one preset to the IDA
 * Pro MCP surface.
 *
 * WHY THIS EXISTS
 * A persona can only *ask* a model to stay inside the IDA database. Tool
 * visibility is decided by the tool registry, and in this deployment the
 * profile-level bundles (`dsh-free-search`, `dsh-ssh`, `dsh-mcp-panel`,
 * `mcp-playwright`) register their tools in the GLOBAL layer — every agent
 * inherits them. A preset that wants "analyze the IDA database, and nothing
 * else" therefore has to say so in the registry, not only in its prompt.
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
 * OWN TOOL
 * `apply()` also registers this preset's one custom tool, `read_binary`: a
 * bounded hex-dump window over a user-named binary file. The `read` tool
 * refuses binary files deep in the fs backend (`FS_NOT_TEXT`), so an attached
 * sample is unreadable without this escape; it goes through the same backend's
 * raw byte-range read (same path resolution and regular-file checks, no
 * UTF-8/binary rejection) and stays inside the guard's allow list.
 *
 * CONFIG
 *  - `serverName`            MCP server namespace to allow (default `ida-pro`).
 *  - `allowedToolPrefixes`   extra model-facing prefixes to keep (default none).
 *  - `allowedTools`          extra exact tool names to keep.
 *  - `enforce`               register the dispatch guard (default true).
 *  - `hideForeignTools`      also remove foreign global tools from the catalog
 *                            (default true).
 */

/** Cordis plugin name used by loader diagnostics. */
export const name = 'ida-analyst-scope'

/** The tool registry and the fs backend must exist before this plugin runs. */
export const inject = ['tools', 'fs']

/** MCP server namespace of the IDA Pro bridge. */
const DEFAULT_SERVER_NAME = 'ida-pro'

/**
 * Tools this scope keeps besides the IDA namespace: the report export path
 * (`read` for a user-named text input, `write`/`edit` for the report,
 * `read_binary` for a user-named binary input — the fs backend refuses
 * binary files to `read`), progress tracking, and the one channel for
 * user-owned decisions.
 */
const SUPPORT_TOOLS = ['read', 'read_binary', 'write', 'edit', 'read_image', 'todo_write', 'ask_user_question']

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
  return {
    serverName,
    allowedPrefixes,
    allowedNames,
    enforce: config.enforce !== false,
    hideForeignTools: config.hideForeignTools !== false,
  }
}

/**
 * Whether one model-facing tool name belongs to this preset's surface.
 * @param toolName - the registered tool name.
 * @param policy - compiled policy from {@link buildPolicy}.
 * @returns true when the tool may run.
 */
export function isAllowedTool(toolName, policy) {
  if (typeof toolName !== 'string' || toolName.length === 0) return false
  if (policy.allowedNames.has(toolName)) return true
  return policy.allowedPrefixes.some(prefix => toolName.startsWith(prefix))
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
 * surface, and sends the model to the user instead of a workaround.
 * @param toolName - refused tool.
 * @param policy - compiled policy.
 * @returns one sentence-safe paragraph.
 */
export function denialReason(toolName, policy) {
  return `\`${toolName}\` is not part of the IDA analyst surface. Binary analysis runs through \`mcp__${policy.serverName}__*\`; \`read\`/\`read_binary\`/\`write\`/\`edit\` are only for a user-named input file (text, binary, report) plus \`todo_write\` and \`ask_user_question\`. Tell the user which tool you need and why instead of working around this refusal.`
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
      // DSH 0.2.x: the Agent carries only its id; the session working directory
      // lives on the `workingDirectory` service (as `sessionResolveOptions` in
      // dsh-tool-fs does). Resolve at use time: the service mounts on the host
      // plane, so an environment without it degrades to backend-default paths.
      const cwd = exec?.agent !== undefined && ctx.workingDirectory !== undefined
        ? await ctx.workingDirectory.ensure(exec.agent, exec?.signal)
        : undefined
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

/**
 * Register the catalog restriction, the dispatch guard, and the preset's own
 * `read_binary` tool for this preset scope.
 * @param ctx - preset-scoped Cordis context carrying `tools` and `fs`.
 * @param config - plugin configuration.
 */
export function apply(ctx, config = {}) {
  const policy = buildPolicy(config)
  const log = ctx?.logger

  // Own-scope registration first: restrictions never touch the restricting
  // scope's own registrations, but registering before the projection is read
  // keeps that ordering explicit and the tool inside the guard's allow list.
  registerReadBinaryTool(ctx)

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
