import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { timeId } from '../ids.js';
import type { TraceWriter } from '../trace/writer.js';

export type InputSource = 'user' | 'app' | 'builder' | 'transcript';

export interface InboxMessage {
  source: InputSource;
  text: string;
  lineId?: string;
  /**
   * Pictures that go with the text (a screenshot the person sent, ADR-081), as content blocks.
   * `id` is what the trace records; the bytes never go into it.
   */
  images?: { id: string; mediaType: 'image/jpeg' | 'image/png'; data: string }[];
  /** The person's own words in `text`, when it's their turn (a voice host says them as audio). */
  spoken?: string;
}

/** One message as the host gets it, for any provider (ADR-097). */
export interface InboxItem {
  /** The `input` event's id. */
  id: string;
  source: InputSource;
  /** The meeting state (and context) that goes before it. */
  prefix: string;
  /** The message as the host reads it, after the prefix: `[app] …` for the app's. */
  body: string;
  lineId?: string;
  images?: InboxMessage['images'];
  spoken?: string;
  /** The same message in the Agent SDK's shape. */
  sdk: SDKUserMessage;
}

/** One consumer of the inbox: a host provider's session. Stopping it leaves the queue as it is. */
export interface InboxReader extends AsyncIterable<InboxItem> {
  stop(): void;
}

/**
 * The single, ordered stream of messages into the host's session (Codex review #7). Every
 * message has a source and an id and is traced as an `input` event. Replay (M2) feeds these
 * same events back in.
 *
 * Only real user input is stamped `origin: human`. App and builder messages arrive as channel
 * messages, so neither the model nor the harness can mistake "[builder] done" for something the
 * person said.
 *
 * One reader at a time: a host that fails hands the rest of the queue to the next one (ADR-097).
 */
export class Inbox implements AsyncIterable<SDKUserMessage> {
  private queue: InboxItem[] = [];
  private waiting: { resolve: (r: IteratorResult<InboxItem>) => void; reader: object } | undefined;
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
      ...(msg.images?.length && { image: msg.images.map((i) => i.id).join(',') }),
    });
    this.enqueue(item(id, msg, prefix));
    return id;
  }

  /**
   * A message for the next reader, ahead of everything queued: what a host taking over is told
   * (ADR-097). Traced like any input.
   */
  pushFirst(msg: InboxMessage, prefix = ''): string {
    if (this.closed) throw new Error('inbox is closed');
    const id = timeId('msg');
    this.trace.emit('input', { id, source: msg.source, text: msg.text });
    const it = item(id, msg, prefix);
    if (this.waiting) this.enqueue(it);
    else this.queue.unshift(it);
    return id;
  }

  private enqueue(it: InboxItem): void {
    if (this.waiting) {
      const { resolve } = this.waiting;
      this.waiting = undefined;
      resolve({ value: it, done: false });
    } else {
      this.queue.push(it);
    }
  }

  close(): void {
    this.closed = true;
    if (this.waiting) {
      this.waiting.resolve({ value: undefined, done: true });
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

  /** A reader for one host session. */
  reader(): InboxReader {
    const self = {};
    let stopped = false;
    return {
      stop: () => {
        stopped = true;
        if (this.waiting?.reader === self) {
          this.waiting.resolve({ value: undefined, done: true });
          this.waiting = undefined;
        }
      },
      [Symbol.asyncIterator]: () => ({
        next: (): Promise<IteratorResult<InboxItem>> => {
          if (stopped) return Promise.resolve({ value: undefined, done: true });
          const value = this.queue.shift();
          if (value) return Promise.resolve({ value, done: false });
          if (this.closed) return Promise.resolve({ value: undefined, done: true });
          return new Promise((resolve) => {
            this.waiting = { resolve, reader: self };
          });
        },
      }),
    };
  }

  /** The Agent SDK's view: its user messages, in order. */
  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return sdkMessages(this.reader())[Symbol.asyncIterator]();
  }
}

/** A reader's messages as the Agent SDK takes them. */
export function sdkMessages(reader: InboxReader): AsyncIterable<SDKUserMessage> {
  return {
    [Symbol.asyncIterator]: () => {
      const it = reader[Symbol.asyncIterator]();
      return {
        next: async () => {
          const r = await it.next();
          return r.done ? { value: undefined, done: true } : { value: r.value.sdk, done: false };
        },
      };
    },
  };
}

function item(id: string, msg: InboxMessage, prefix: string): InboxItem {
  const label = msg.source === 'user' || msg.source === 'transcript' ? '' : `[${msg.source}] `;
  const body = `${label}${msg.text}`;
  const text = `${prefix}${body}`;
  const sdk: SDKUserMessage = {
    type: 'user',
    message: {
      role: 'user',
      content: msg.images?.length
        ? [
            { type: 'text', text },
            ...msg.images.map((i) => ({
              type: 'image' as const,
              source: { type: 'base64' as const, media_type: i.mediaType, data: i.data },
            })),
          ]
        : text,
    },
    parent_tool_use_id: null,
    origin: msg.source === 'user' ? { kind: 'human' } : { kind: 'channel', server: 'inloop' },
  };
  return {
    id,
    source: msg.source,
    prefix,
    body,
    ...(msg.lineId && { lineId: msg.lineId }),
    ...(msg.images?.length && { images: msg.images }),
    ...(msg.spoken && { spoken: msg.spoken }),
    sdk,
  };
}
