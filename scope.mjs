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

/** The tool registry must exist before this plugin can constrain it. */
export const inject = ['tools']

/** MCP server namespace of the IDA Pro bridge. */
const DEFAULT_SERVER_NAME = 'ida-pro'

/**
 * Tools this scope keeps besides the IDA namespace: the report export path
 * (`read` for a user-named input, `write`/`edit` for the report), progress
 * tracking, and the one channel for user-owned decisions.
 */
const SUPPORT_TOOLS = ['read', 'write', 'edit', 'read_image', 'todo_write', 'ask_user_question']

/** Reserved PTC presentation transport; `tools.restrict()` refuses to name it. */
const RESERVED_TRANSPORT = 'run_code'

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
  return `\`${toolName}\` is not part of the IDA analyst surface. Binary analysis runs through \`mcp__${policy.serverName}__*\`; \`read\`/\`write\`/\`edit\` are only for a user-named input file and the exported report, plus \`todo_write\` and \`ask_user_question\`. Tell the user which tool you need and why instead of working around this refusal.`
}

/**
 * Register the catalog restriction and the dispatch guard for this preset scope.
 * @param ctx - preset-scoped Cordis context carrying `tools`.
 * @param config - plugin configuration.
 */
export function apply(ctx, config = {}) {
  const policy = buildPolicy(config)
  const log = ctx?.logger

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
