import type { Recipe } from './recipe.ts';
import type { RenderMode, RenderRequest, RenderResponse } from './render-worker.ts';
import { SITE_LABEL } from './site.ts';

export type RenderResult = Extract<RenderResponse, { bitmap: ImageBitmap }>;

interface Task {
  request: RenderRequest;
  resolve: (result: RenderResult) => void;
  reject: (reason: Error) => void;
}

type WorkerLike = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>;

/** On the site this also holds the download of the pattern and the SDK over a slow line. */
const TIMEOUT_MS = SITE_LABEL === undefined ? 5000 : 30_000;

export const isAbort = (error: unknown): boolean => error instanceof DOMException && error.name === 'AbortError';

/**
 * Draws in a worker, one picture at a time. While one is running, only the
 * newest waiting request is kept. A picture that takes too long stops the
 * worker, and the waiting or next request starts a new one.
 */
export class RenderClient {
  private worker: WorkerLike | null = null;
  private current: Task | null = null;
  private waiting: Task | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sequence = 0;
  private readonly timeoutMs: number;
  private readonly createWorker: () => WorkerLike;

  constructor(
    timeoutMs = TIMEOUT_MS,
    createWorker: () => WorkerLike = () => new Worker('/render-worker.js', { type: 'module' }),
  ) {
    this.timeoutMs = timeoutMs;
    this.createWorker = createWorker;
  }

  get busy(): boolean {
    return this.current !== null;
  }

  request(recipe: Recipe, mode: RenderMode = 'cpu'): Promise<RenderResult> {
    return new Promise((resolve, reject) => {
      const request = { id: ++this.sequence, recipe: structuredClone(recipe), mode };
      const task: Task = { request, resolve, reject };
      if (!this.current) return this.start(task);
      this.waiting?.reject(new DOMException('Replaced by a newer picture', 'AbortError'));
      this.waiting = task;
    });
  }

  dispose(): void {
    const { waiting } = this;
    this.waiting = null;
    const reason = new DOMException('Preview closed', 'AbortError');
    this.stop(reason);
    waiting?.reject(reason);
  }

  private start(task: Task): void {
    this.current = task;
    if (!this.worker) {
      this.worker = this.createWorker();
      this.worker.onmessage = ({ data }: MessageEvent<RenderResponse>) => this.finish(data);
      this.worker.onerror = (event) => this.stop(new Error(event.message || 'The render worker failed to start.'));
    }
    this.worker.postMessage(task.request);
    this.timer = setTimeout(
      () => this.stop(new Error(`The picture took longer than ${this.timeoutMs / 1000} seconds, so it was stopped.`)),
      this.timeoutMs,
    );
  }

  private finish(response: RenderResponse): void {
    const task = this.current;
    if (!task || response.id !== task.request.id) return;
    clearTimeout(this.timer);
    this.current = null;
    if ('error' in response) task.reject(new Error(response.error));
    else task.resolve(response);
    this.startWaiting();
  }

  private startWaiting(): void {
    const next = this.waiting;
    this.waiting = null;
    if (next) this.start(next);
  }

  private stop(reason: Error): void {
    clearTimeout(this.timer);
    this.worker?.terminate();
    const task = this.current;
    this.worker = this.current = null;
    task?.reject(reason);
    this.startWaiting();
  }
}
