import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { timeId } from '../ids.js';
import type { TraceWriter } from '../trace/writer.js';

export type InputSource = 'user' | 'app' | 'builder' | 'transcript';

export interface InboxMessage {
  source: InputSource;
  text: string;
  lineId?: string;
}

/**
 * The single, ordered stream of messages into the host's session (Codex review #7). Every
 * message has a source and an id and is traced as an `input` event. Replay (M2) feeds these
 * same events back in.
 *
 * Only real user input is stamped `origin: human`. App and builder messages arrive as channel
 * messages, so neither the model nor the harness can mistake "[builder] done" for something the
 * person said.
 */
export class Inbox implements AsyncIterable<SDKUserMessage> {
  private queue: SDKUserMessage[] = [];
  private waiting: ((r: IteratorResult<SDKUserMessage>) => void) | undefined;
  private closed = false;

  constructor(private trace: TraceWriter) {}

  push(msg: InboxMessage, prefix = ''): string {
    if (this.closed) throw new Error('inbox is closed');
    const id = timeId('msg');
    this.trace.emit('input', {
      id,
      source: msg.source,
      text: msg.text,
      ...(msg.lineId && { line_id: msg.lineId }),
    });
    const label = msg.source === 'user' || msg.source === 'transcript' ? '' : `[${msg.source}] `;
    const sdk: SDKUserMessage = {
      type: 'user',
      message: { role: 'user', content: `${prefix}${label}${msg.text}` },
      parent_tool_use_id: null,
      origin: msg.source === 'user' ? { kind: 'human' } : { kind: 'channel', server: 'inloop' },
    };
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = undefined;
      resolve({ value: sdk, done: false });
    } else {
      this.queue.push(sdk);
    }
    return id;
  }

  close(): void {
    this.closed = true;
    if (this.waiting) {
      this.waiting({ value: undefined, done: true });
      this.waiting = undefined;
    }
  }

  /** Messages pushed but not yet read by the session. */
  get pending(): number {
    return this.queue.length;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const value = this.queue.shift();
        if (value) return Promise.resolve({ value, done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => {
          this.waiting = resolve;
        });
      },
    };
  }
}
