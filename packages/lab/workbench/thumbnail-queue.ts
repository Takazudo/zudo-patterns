import type { Recipe } from './recipe.ts';
import { isAbort, type RenderClient } from './worker-client.ts';

export type Thumbnail = { bitmap: ImageBitmap } | { error: string };

/**
 * Draws the wanted pictures, the first ones first, on a few workers. A picture
 * that is no longer wanted when its turn comes is never started.
 */
export class ThumbnailQueue {
  private wanted = new Map<string, Recipe>();
  private readonly running = new Map<RenderClient, string>();
  private readonly clients: readonly RenderClient[];
  private readonly onDone: (key: string, thumbnail: Thumbnail) => void;

  constructor(clients: readonly RenderClient[], onDone: (key: string, thumbnail: Thumbnail) => void) {
    this.clients = clients;
    this.onDone = onDone;
  }

  get pending(): number {
    return this.wanted.size + this.running.size;
  }

  /** Replaces everything that has not started yet. */
  want(recipes: ReadonlyMap<string, Recipe>): void {
    const running = new Set(this.running.values());
    this.wanted = new Map([...recipes].filter(([key]) => !running.has(key)));
    this.fill();
  }

  private fill(): void {
    for (const client of this.clients) {
      if (this.running.has(client)) continue;
      const [next] = this.wanted;
      if (!next) return;
      this.wanted.delete(next[0]);
      void this.draw(client, ...next);
    }
  }

  private async draw(client: RenderClient, key: string, recipe: Recipe): Promise<void> {
    this.running.set(client, key);
    let thumbnail: Thumbnail | null;
    try {
      thumbnail = await client.request(recipe);
    } catch (error) {
      thumbnail = isAbort(error) ? null : { error: error instanceof Error ? error.message : String(error) };
    }
    this.running.delete(client);
    this.fill();
    if (thumbnail) this.onDone(key, thumbnail);
  }
}
