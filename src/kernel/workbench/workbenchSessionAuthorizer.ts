import type { IncomingMessage } from 'node:http';

/** Host-supplied access policy for a specific session and operation. */
export type WorkbenchSessionAuthorizer = (
  request: IncomingMessage,
  sessionId: string,
  operation: 'read' | 'answer',
) => boolean | Promise<boolean>;
