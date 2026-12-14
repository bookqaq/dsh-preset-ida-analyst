/**
 * IDA Assist MCP wrapper mounted inside the `ida-analyst` agent preset.
 *
 * The preset needs the official `@deepseek-ai/dsh-mcp-client` bridge in its
 * OWN scope, so `mcp__ida-assist__*` tools register for this preset's sessions
 * only and no other preset sees them. The bridge reads its command once, when
 * it activates, so mounting it directly from YAML would freeze the launch
 * command at startup.
 *
 * This row mounts the bridge itself and subscribes to the bundle's
 * `idaAnalystLoader` service: when the settings page writes a new bridge
 * command line, the old bridge instance is disposed and a new one starts with
 * the new `command` / `args`. Tool names stay stable across that swap.
 *
 * @module @bookqaq/dsh-ida-analyst-preset/mcp
 */
import z from '@deepseek-ai/schemastery'

/** Plugin name for loader diagnostics. */
export const name = 'ida-analyst-mcp'

/** The bundle's settings row publishes the live launch command. */
export const inject = ['idaAnalystLoader']

/**
 * Connection settings this wrapper owns. The launch command itself is not part
 * of this config: it lives in the bundle's settings row.
 */
export const Config = z.object({
  /** Namespace for this server's model-facing tool names. */
  serverName: z.string().default('ida-assist'),
  /** Timeout per `tools/call` or resource request, in milliseconds. */
  toolCallTimeoutMs: z.number().default(120_000),
  /** Fail preset activation when the initial connection fails. */
  failOnStartupError: z.boolean().default(false),
  /** Automatic reconnect policy handed to the bridge unchanged. */
  reconnect: z.object({
    /** First reconnect delay, doubling per consecutive failed attempt. */
    initialDelayMs: z.number().default(1_000),
    /** Backoff ceiling; also the uptime that resets the attempt budget. */
    maxDelayMs: z.number().default(10_000),
    /**
     * Consecutive failed reconnect attempts before the tools are unregistered.
     * IDA may stay closed for a while, so this budget is larger than the bridge
     * default; saving the settings or toggling the row restarts it either way.
     */
    maxAttempts: z.number().default(100),
  }),
})

/**
 * Mount the IDA Assist MCP bridge and keep it in step with the launch setting.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - preset-scoped plugin context.
 * @param {z.infer<typeof Config>} config - validated wrapper configuration.
 * @returns {Promise<void>} settles after the first bridge instance activates.
 */
export async function apply(ctx, config) {
  const bridge = await import('@deepseek-ai/dsh-mcp-client')

  /** The running bridge instance, or `undefined` while it restarts. */
  let current
  /** Serializes restarts so two quick saves cannot overlap connections. */
  let queue = Promise.resolve()
  /** Set once this fiber is disposed, so an in-flight restart stops. */
  let disposed = false

  /** Build the bridge configuration from the current launch setting. */
  const bridgeConfig = () => {
    const launch = ctx.idaAnalystLoader.launch()
    return {
      transport: 'stdio',
      serverName: config.serverName,
      command: launch.command,
      args: launch.args,
      toolCallTimeoutMs: config.toolCallTimeoutMs,
      failOnStartupError: config.failOnStartupError,
      reconnect: config.reconnect,
    }
  }

  /** Start one bridge instance and return its fiber. */
  const start = () => (current = ctx.plugin(bridge, bridgeConfig()))

  /**
   * Dispose the old bridge and start one with the current setting.
   * @returns {Promise<void>} settlement of this restart.
   */
  const restart = () => {
    const run = async () => {
      const previous = current
      current = undefined
      if (previous !== undefined) {
        try {
          await Promise.resolve(previous.dispose())
        } catch (error) {
          ctx.logger.warn(error)
        }
      }
      if (disposed) return
      try {
        await Promise.resolve(start())
      } catch (error) {
        ctx.logger.error(error)
      }
    }
    queue = queue.then(run, run)
    return queue
  }

  const unsubscribe = ctx.idaAnalystLoader.subscribe(() => {
    void restart()
  })

  ctx.effect(
    () => () => {
      disposed = true
      unsubscribe()
      const previous = current
      current = undefined
      return previous === undefined ? undefined : Promise.resolve(previous.dispose())
    },
    `${name}: bridge connection`,
  )

  await Promise.resolve(start())
}
