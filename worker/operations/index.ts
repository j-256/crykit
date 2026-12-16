import { WorkerEntrypoint } from 'cloudflare:workers'
import { runOperation, type OperationsEnv } from './commands'
import { monitorLaunch } from './monitor'

// No HTTP transport or browser session can invoke the signed command channel
export default {
  fetch() { return new Response(null, { status: 404 }) },
  async scheduled(_event: ScheduledController, env: OperationsEnv) { await monitorLaunch(env) },
}

export class Operations extends WorkerEntrypoint<OperationsEnv> {
  async command(envelope: unknown) {
    return runOperation(this.env, envelope)
  }
}
