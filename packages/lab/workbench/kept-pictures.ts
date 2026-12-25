import type { Thumbnail } from './thumbnail-queue.ts';

/** About 50 pictures of the largest size, or 300 of the smallest. */
const MAX_BYTES = 150_000_000;

const bytesOf = (thumbnail: Thumbnail): number =>
  'bitmap' in thumbnail ? thumbnail.bitmap.width * thumbnail.bitmap.height * 4 : 0;

/** Finished pictures by slug, so scrolling back does not draw them again. Limited by memory, not by number. */
export class KeptPictures {
  /** The longest unused one first. */
  private readonly pictures = new Map<string, Thumbnail>();
  private used = 0;
  private readonly maxBytes: number;

  constructor(maxBytes = MAX_BYTES) {
    this.maxBytes = maxBytes;
  }

  get bytes(): number {
    return this.used;
  }

  has(slug: string): boolean {
    return this.pictures.has(slug);
  }

  get(slug: string): Thumbnail | undefined {
    const thumbnail = this.pictures.get(slug);
    if (!thumbnail) return undefined;
    this.pictures.delete(slug);
    this.pictures.set(slug, thumbnail);
    return thumbnail;
  }

  /** Closes the longest unused pictures when there are too many, but none that is on the page. */
  add(slug: string, thumbnail: Thumbnail, onPage: (slug: string) => boolean): void {
    this.drop(slug);
    this.pictures.set(slug, thumbnail);
    this.used += bytesOf(thumbnail);
    for (const old of [...this.pictures.keys()]) {
      if (this.used <= this.maxBytes) return;
      if (!onPage(old)) this.drop(old);
    }
  }

  clear(): void {
    for (const slug of [...this.pictures.keys()]) this.drop(slug);
  }

  private drop(slug: string): void {
    const thumbnail = this.pictures.get(slug);
    if (!thumbnail) return;
    this.used -= bytesOf(thumbnail);
    this.pictures.delete(slug);
    if ('bitmap' in thumbnail) thumbnail.bitmap.close();
  }
}
