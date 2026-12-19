/**
 * Bundle root row for `@bookqaq/dsh-ida-analyst-preset`.
 *
 * This is the row the profile mounts for the package itself, so the package's
 * `dsh.client` declaration attaches to it and the Plugins page can render the
 * bundle's own configuration section. Two volatile settings live here:
 *
 * - `launchCommand` — the command line that starts the IDA Assist MCP bridge
 *   (`assist --mcp`); and
 * - `idaCommand` — the IDA executable `open_in_ida` launches, or `auto` for
 *   the preset's discovery order.
 *
 * The row also registers the bundle's own `ida-assist` skill
 * (`./skill-provider.mjs`), which teaches the MAIN agent what this preset is
 * for and routes it to the `ida_task` delegation tool: the IDA tool surface
 * only ever loads inside the preset's own child agents.
 *
 * Both are declared `.volatile()` so the settings page writes them live. They
 * are published as the `idaAnalystLoader` Context service: the `ida-analyst`
 * preset mounts `./lib/mcp.mjs` (the MCP bridge wrapper) and `./scope.mjs`
 * (the `open_in_ida` tool) in its own scope, and both read the current values
 * through that service. The wrapper restarts the bridge connection when
 * `launchCommand` moves; the tool reads `idaCommand` at call time.
 *
 * @module @bookqaq/dsh-ida-analyst-preset
 */
import z from '@deepseek-ai/schemastery'
import { DEFAULT_LAUNCH_COMMAND, parseLaunchCommand } from './launch.mjs'
import { registerSkillProvider } from './skill-provider.mjs'

/** Plugin name for loader diagnostics. */
export const name = 'ida-analyst-loader'

/**
 * The bundle's own configuration. Both fields are volatile: the Plugins page
 * writes them without a restart, and consumers re-read them live.
 */
export const Config = z.object({
  /** Command line that starts the IDA Assist MCP bridge, `command args...`. */
  launchCommand: z
    .string()
    .default(DEFAULT_LAUNCH_COMMAND)
    .description(
      'The executable and arguments that start the IDA Assist MCP bridge (a stdio MCP server). Quote an argument that contains spaces.',
    )
    .volatile(),
  /** IDA executable for `open_in_ida`, or `auto` to use the discovery order. */
  idaCommand: z
    .string()
    .default('auto')
    .description(
      'The IDA executable `open_in_ida` launches (for example /Applications/IDA Professional 9.5.app/Contents/MacOS/ida). `auto` picks the newest IDA under /Applications or ~/Applications, then common Linux locations.',
    )
    .volatile(),
})

/**
 * Parse the configured launch command, falling back to the shipped default
 * when a stored value cannot be parsed (for example after a hand edit).
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context for logging.
 * @param {{ get(): string }} launchCommand - the live `launchCommand` setting.
 * @returns {{ command: string, args: string[] }} what the MCP client spawns.
 */
function resolveLaunch(ctx, launchCommand) {
  const text = launchCommand.get()
  try {
    return parseLaunchCommand(text)
  } catch (error) {
    ctx.logger.warn(
      `${name}: launchCommand ${JSON.stringify(text)} is not usable (${error instanceof Error ? error.message : String(error)}); falling back to the default`,
    )
    return parseLaunchCommand(DEFAULT_LAUNCH_COMMAND)
  }
}

/**
 * Normalize the configured IDA executable: blank or `auto` means discovery.
 *
 * @param {string} value - the raw `idaCommand` setting.
 * @returns {string} the explicit executable path, or `auto`.
 */
function resolveIdaCommand(value) {
  const trimmed = String(value ?? '').trim()
  return trimmed === '' ? 'auto' : trimmed
}

/**
 * Mount the bundle root row: publish the live settings as the
 * `idaAnalystLoader` service.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {z.infer<typeof Config>} config - validated configuration.
 */
export function apply(ctx, config) {
  registerSkillProvider(ctx)

  /** @type {Set<() => void>} */
  const listeners = new Set()
  /** The settings consumers share; getters stay live across volatile writes. */
  const api = {
    /** @returns {string} the configured bridge command line exactly as stored. */
    commandLine: () => config.launchCommand.get(),
    /** @returns {{ command: string, args: string[] }} the parsed bridge command. */
    launch: () => resolveLaunch(ctx, config.launchCommand),
    /** @returns {string} the configured IDA executable, or `auto`. */
    idaCommand: () => {
      const raw = typeof config.idaCommand?.get === 'function' ? config.idaCommand.get() : config.idaCommand
      return resolveIdaCommand(raw)
    },
    /**
     * Observe settings changes.
     * @param {() => void} listener - invoked after a volatile write commits.
     * @returns {() => void} the disposer removing the listener.
     */
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  ctx.provide('idaAnalystLoader', api)

  ctx.effect(
    () =>
      ctx.on('loader/volatile-update', (paths) => {
        if (!Array.isArray(paths)) return
        const changed = paths.some((path) => Array.isArray(path) && (path[0] === 'launchCommand' || path[0] === 'idaCommand'))
        if (!changed) return
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch (error) {
            ctx.logger.warn(error)
          }
        }
      }),
    `${name}: settings changes`,
  )
}
