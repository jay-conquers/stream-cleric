import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpPublicState } from "../shared/mcp";
import type { Logger } from "./logger";
import { createMcpRouteHandler, syncMcpRoute, type McpReadDesk } from "./mcp-server";
import { McpStore } from "./mcp-store";
import type { OverlayServer } from "./server";

/**
 * The desk's MCP door. The route is registered only while the switch is on.
 * This object does not open a port.
 */
export class McpService {
  private readonly store: McpStore;
  private readonly handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>;

  constructor(private readonly options: {
    dir: string;
    log: Logger;
    server: OverlayServer;
    version: string;
    desk: () => McpReadDesk;
  }) {
    this.store = new McpStore(options.dir);
    this.handle = createMcpRouteHandler({
      desk: {
        status: () => options.desk().status(),
        liveValues: () => options.desk().liveValues(),
        events: () => options.desk().events(),
        chat: () => options.desk().chat(),
        layouts: () => options.desk().layouts(),
        actions: () => options.desk().actions(),
        redeems: () => options.desk().redeems(),
        soundTimers: () => options.desk().soundTimers(),
        tts: () => options.desk().tts(),
        bot: () => options.desk().bot(),
        audit: () => options.desk().audit(),
      },
      tokens: () => this.store.records(),
      log: options.log,
      version: options.version,
    });
  }

  /** Put the route on the overlay server that is already listening, or take it off. */
  attach(): void {
    syncMcpRoute(this.options.server, this.store.enabled(), this.handle);
  }

  state(): McpPublicState {
    return this.store.state();
  }

  async setEnabled(enabled: boolean): Promise<McpPublicState> {
    const state = await this.store.setEnabled(enabled);
    this.attach();
    return state;
  }

  async generate(label: string): Promise<{ secret: string; state: McpPublicState }> {
    return this.store.create(label);
  }

  async revoke(id: string): Promise<McpPublicState> {
    return this.store.revoke(id);
  }
}
