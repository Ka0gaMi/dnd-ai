// Harness v0's door to the server: the window's HTTP routes and its WebSocket, each reply timed by kind of call.
import WebSocket from 'ws';

/** Every wait has a bound; these are the defaults, generous against a loaded machine. */
export const CALL_TIMEOUT_MS = 30_000;
export const SNAPSHOT_TIMEOUT_MS = 10_000;

export interface Reply {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  ms: number;
}

export interface CallRecord {
  kind: string;
  method: 'GET' | 'POST';
  path: string;
  body?: unknown;
  reply: Reply;
}

export interface ServerEvent {
  campaign_id: number;
  event_id: number | null;
  kind: string;
  text: string;
  ts: string;
  payload: unknown;
}

/** Thrown when a wait passes its bound, so a fight never hangs the run. */
export class Stuck extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Stuck';
  }
}

/** Rejects after ms unless the promise settles first. */
export function bounded<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Stuck(`${what} did not settle within ${ms} ms`)), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/** The HTTP side: one call per method, each timed under its kind and handed to the watcher. */
export class Http {
  readonly timings = new Map<string, number[]>();
  /** Every call goes past this before the caller sees it: the invariants read it here. */
  onCall: (call: CallRecord) => void = () => undefined;

  constructor(readonly base: string) {}

  async get(kind: string, path: string): Promise<Reply> {
    return this.send(kind, 'GET', path);
  }

  async post(kind: string, path: string, body?: unknown): Promise<Reply> {
    return this.send(kind, 'POST', path, body);
  }

  private async send(kind: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Reply> {
    const started = performance.now();
    const res = await fetch(`${this.base}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    const text = await res.text();
    const ms = performance.now() - started;
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { unparsed: text.slice(0, 500) };
    }
    const reply: Reply = { status: res.status, body: parsed, ms };
    const list = this.timings.get(kind) ?? [];
    list.push(ms);
    this.timings.set(kind, list);
    this.onCall({ kind, method, path, ...(body === undefined ? {} : { body }), reply });
    return reply;
  }
}

/** The WebSocket side: one socket, subscribed to one campaign at a time, with every event handed on as it comes. */
export class Feed {
  onEvent: (event: ServerEvent) => void = () => undefined;
  onSnapshot: (data: unknown) => void = () => undefined;
  private waiting: Array<(data: unknown) => void> = [];
  readonly errors: string[] = [];

  private constructor(private readonly socket: WebSocket) {
    socket.on('message', (raw) => {
      let message: { type?: string; data?: unknown; event?: ServerEvent; message?: string };
      try {
        message = JSON.parse(String(raw)) as typeof message;
      } catch {
        this.errors.push(`unparsed WebSocket message: ${String(raw).slice(0, 200)}`);
        return;
      }
      if (message.type === 'snapshot') {
        this.onSnapshot(message.data);
        this.waiting.shift()?.(message.data);
      } else if (message.type === 'event' && message.event) {
        this.onEvent(message.event);
      } else {
        this.errors.push(`unexpected WebSocket message: ${JSON.stringify(message).slice(0, 300)}`);
      }
    });
  }

  static async open(port: number): Promise<Feed> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await bounded(
      new Promise<void>((resolve, reject) => {
        socket.once('open', () => resolve());
        socket.once('error', reject);
      }),
      SNAPSHOT_TIMEOUT_MS,
      'the WebSocket connection',
    );
    return new Feed(socket);
  }

  /** Subscribes (or subscribes again) and answers with the snapshot the server sends back, timed under its kind. */
  async snapshot(campaignId: number, timings?: Map<string, number[]>): Promise<unknown> {
    const started = performance.now();
    const next = new Promise<unknown>((resolve) => this.waiting.push(resolve));
    this.socket.send(JSON.stringify({ type: 'subscribe', campaignId }));
    const data = await bounded(next, SNAPSHOT_TIMEOUT_MS, 'the WebSocket snapshot');
    if (timings) {
      const list = timings.get('ws:snapshot') ?? [];
      list.push(performance.now() - started);
      timings.set('ws:snapshot', list);
    }
    return data;
  }

  close(): void {
    this.socket.terminate();
  }
}
