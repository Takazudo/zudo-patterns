import { Worker } from 'node:worker_threads';
import type { PatternMeta } from '../workbench/protocol.ts';
import type { DescribeRequest, DescribeResponse, SeriesLibrary } from './describe-worker.ts';

const TIMEOUT_MS = 5000;

/**
 * Reads what a pattern says about itself. Its file runs in a worker thread, one
 * at a time, so top-level code that never returns cannot stop the server.
 */
export class PatternDescriber {
  private worker: Worker | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly timeoutMs: number;

  constructor(timeoutMs = TIMEOUT_MS) {
    this.timeoutMs = timeoutMs;
  }

  describe(slug: string, code: string): Promise<PatternMeta> {
    return this.enqueue<PatternMeta>({ slug, code });
  }

  /** `code` is the bundle of the series' data files. */
  readLibrary(code: string): Promise<SeriesLibrary> {
    return this.enqueue<SeriesLibrary>({ slug: null, code });
  }

  async close(): Promise<void> {
    const { worker } = this;
    this.worker = null;
    await worker?.terminate();
  }

  private enqueue<T extends PatternMeta | SeriesLibrary>(request: DescribeRequest): Promise<T> {
    const result = this.queue.then(() => this.run(request)) as Promise<T>;
    this.queue = result.catch(() => undefined);
    return result;
  }

  private run(request: DescribeRequest): Promise<PatternMeta | SeriesLibrary> {
    const worker = (this.worker ??= new Worker(new URL('./describe-worker.ts', import.meta.url)));
    return new Promise((resolve, reject) => {
      const settle = () => {
        clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', stop);
        worker.off('exit', onExit);
      };
      const stop = (reason: Error) => {
        settle();
        if (this.worker === worker) this.worker = null;
        void worker.terminate();
        reject(reason);
      };
      const onExit = () => stop(new Error('The worker that reads patterns stopped.'));
      const onMessage = (response: DescribeResponse) => {
        settle();
        if ('error' in response) reject(new Error(response.error));
        else resolve(response.value);
      };
      const timer = setTimeout(
        () => stop(new Error(`The file did not finish loading in ${this.timeoutMs / 1000} seconds.`)),
        this.timeoutMs,
      );
      worker.on('message', onMessage);
      worker.on('error', stop);
      worker.on('exit', onExit);
      worker.postMessage(request);
    });
  }
}
