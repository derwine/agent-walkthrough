import { Session } from '../core/session';

/** Any agent that can drive a Session. Add other backends (for example over MCP) here. */
export interface Agent {
  run(ticket: string, session: Session, signal: AbortSignal): Promise<void>;
}
