import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  EVENT_DATA,
  type EventData,
  type EventType,
  type Role,
  type TraceEvent,
} from './events.js';

export interface TraceContext {
  dir: string;
  runId: string;
  role: Role;
  parentRunId?: string;
  meetingId?: string;
}

type Listener = (event: TraceEvent) => void;

/**
 * Appends events to `<dir>/<run_id>.jsonl`, synchronously, so the file order is the event order
 * and a crash loses at most the line being written.
 *
 * Invalid data is a harness bug. Under test it throws so the bug is caught; in normal runs the
 * event is still written, with an `invalid` note, because losing trace data is worse than
 * keeping imperfect data.
 */
export class TraceWriter {
  readonly path: string;
  private seq = 0;
  private sessionId: string | undefined;
  private listeners: Listener[] = [];

  constructor(readonly ctx: TraceContext) {
    mkdirSync(ctx.dir, { recursive: true });
    this.path = join(ctx.dir, `${ctx.runId}.jsonl`);
  }

  get runId(): string {
    return this.ctx.runId;
  }

  setSessionId(id: string): void {
    this.sessionId = id;
  }

  onEvent(listener: Listener): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  emit<T extends EventType>(type: T, data: EventData<T>): TraceEvent {
    const parsed = EVENT_DATA[type].safeParse(data);
    if (!parsed.success && process.env.VITEST) {
      throw new Error(`invalid trace event ${type}: ${parsed.error.message}`);
    }
    const event: TraceEvent & { invalid?: string } = {
      v: 1,
      seq: this.seq++,
      ts: new Date().toISOString(),
      run_id: this.ctx.runId,
      role: this.ctx.role,
      ...(this.ctx.parentRunId && { parent_run_id: this.ctx.parentRunId }),
      ...(this.ctx.meetingId && { meeting_id: this.ctx.meetingId }),
      ...(this.sessionId && { session_id: this.sessionId }),
      type,
      data,
      ...(!parsed.success && { invalid: parsed.error.message }),
    };
    appendFileSync(this.path, `${JSON.stringify(event)}\n`);
    for (const l of this.listeners) l(event);
    return event;
  }
}
