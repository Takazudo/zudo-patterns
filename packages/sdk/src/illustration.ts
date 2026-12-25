import {
  contrastRatio,
  createRandom,
  getOversampleScale,
  hexToRgb,
  rgbToHsl,
  type PatternOptions,
} from './index.js';

/**
 * Drawing helpers for illustrated, hand-made looking patterns.
 *
 * Randomness: every helper that takes `rand` draws exactly ONE number from it
 * and works from its own forked stream. A pattern that uses only these helpers
 * and `forkRand` therefore draws the same amount for every control value.
 */

export type Rand = () => number;

export interface Point {
  x: number;
  y: number;
}

const TAU = Math.PI * 2;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (from: number, to: number, value: number) => {
  const t = clamp01((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};

/**
 * For patterns whose shapes sit on the picture's edges: move the origin to the
 * part of the canvas that stays visible, and return that part's size. An
 * oversampled render crops the centre, so edges of the full canvas would be
 * cut away. Such a pattern uses the `none` oversample compensation. Calls
 * `ctx.save()`; the pattern calls `ctx.restore()` when it has finished.
 */
export function enterVisibleFrame(
  ctx: CanvasRenderingContext2D,
  options: PatternOptions,
): { width: number; height: number } {
  const scale = getOversampleScale(options);
  const width = options.width / scale;
  const height = options.height / scale;
  ctx.save();
  ctx.translate((options.width - width) / 2, (options.height - height) / 2);
  return { width, height };
}

/**
 * Tells whether a circle in a drawing plane can show in the picture. The plane
 * is turned by `angle` and scaled by `unit` about the canvas centre. Use it to
 * skip what lies outside: a turned plane has to cover a full circle, and on a
 * banner nearly all of that circle is off the canvas.
 */
export function pictureTest(
  { width, height }: { width: number; height: number },
  { unit, angle = 0 }: { unit: number; angle?: number },
): (x: number, y: number, radius: number) => boolean {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
  return (x, y, radius) =>
    Math.abs(x * cos - y * sin) <= halfX + radius && Math.abs(x * sin + y * cos) <= halfY + radius;
}

/** Split off an independent random stream. Draws one number from `rand`. */
export function forkRand(rand: Rand): Rand {
  return createRandom(Math.floor(rand() * 4294967296));
}

/** Mix integers into a 32-bit seed, so a place in the plane always gets the same stream. */
function hashInts(...values: number[]): number {
  let hash = 0x811c9dc5;
  for (const value of values) {
    hash = Math.imul(hash ^ (value | 0), 0x01000193);
    hash ^= hash >>> 15;
  }
  return Math.imul(hash ^ (hash >>> 13), 0x5bd1e995) >>> 0;
}

/**
 * Streams for the places of an endless plane, such as a column and a row. A
 * place keeps its stream on a larger canvas and at a higher granularity, so both
 * show more of the same arrangement. Draws one number from `rand`.
 */
export function forkPlaces(rand: Rand): (...place: number[]) => Rand {
  const seed = Math.floor(rand() * 4294967296);
  return (...place) => createRandom(hashInts(seed, ...place));
}

/** Smooth value noise along a line, from 0 to 1. */
function lineNoise(seed: number): (t: number) => number {
  const at = (i: number) => createRandom(hashInts(seed, i))();
  return (t) => {
    const i = Math.floor(t);
    return mix(at(i), at(i + 1), smoothstep(0, 1, t - i));
  };
}

// ── Colour ──────────────────────────────────────────────────────────────────

/**
 * `colors` without `reserved`. Palettes can repeat one colour, for example after
 * a strong lightness tweak; the list comes back whole when nothing else is left.
 */
export function withoutColor(colors: readonly string[], reserved: string): string[] {
  const rest = colors.filter((color) => color !== reserved);
  return rest.length > 0 ? rest : [...colors];
}

/**
 * The colour closest to `hue` (0 to 360), so leaves, water or sand look right
 * where the palette allows it. A grey is picked only when there is nothing else.
 */
export function nearestHue(colors: readonly string[], hue: number): string {
  const distance = (color: string) => {
    const { h, s } = rgbToHsl(...hexToRgb(color));
    const turn = Math.abs(h - hue) % 360;
    return Math.min(turn, 360 - turn) + (s < 15 ? 180 : 0);
  };
  return colors.reduce((best, color) => (distance(color) < distance(best) ? color : best));
}

/**
 * Whether a palette holds a warm, strong colour: a red, an orange or a brown.
 * Natural skin tones look foreign beside any other palette.
 */
export function hasWarmth(colors: readonly string[]): boolean {
  return colors.some((color) => {
    const [r, g, b] = hexToRgb(color);
    const { h } = rgbToHsl(r, g, b);
    return Math.max(r, g, b) - Math.min(r, g, b) >= 48 && (h >= 345 || h <= 50);
  });
}

/** Blend mode for see-through paint: it deepens a lighter paper and glows on a darker one. */
export function paintBlend(color: string, paper: string): 'multiply' | 'screen' {
  return contrastRatio(color, '#000000') <= contrastRatio(paper, '#000000') ? 'multiply' : 'screen';
}

/**
 * The first candidate that stands out from `base`, or the one that stands out
 * most. Pass the preferred colours first and end with the background, so details
 * inside a shape survive a palette with a single foreground colour.
 */
export function contrastingColor(base: string, candidates: readonly string[], minRatio = 1.8): string {
  let best = candidates[0];
  let bestRatio = 0;
  for (const candidate of candidates) {
    const ratio = contrastRatio(base, candidate);
    if (ratio >= minRatio) return candidate;
    if (ratio > bestRatio) {
      best = candidate;
      bestRatio = ratio;
    }
  }
  return best;
}

// ── Tossed layout ───────────────────────────────────────────────────────────

export interface TossTier {
  /** Radius of the circle that holds one motif, as a share of the canvas's short side. */
  radius: number;
  /** Radius variation: 0.2 means 80% to 120%. Default 0.15. */
  jitter?: number;
  /** Share of the possible places that get used, 0 to 1. Default 1. */
  fill?: number;
}

export interface TossOptions {
  width: number;
  height: number;
  /** Higher means more and smaller motifs, zoomed about the canvas centre. */
  granularity: number;
  /** Largest first: hero, supporting, filler. Later tiers fill the gaps left by earlier ones. */
  tiers: readonly TossTier[];
  /** Empty space between circles, as a share of the short side. Default 0.01. */
  gap?: number;
  /** Return false to keep a circle (in pixels) out, for example out of a quiet area. */
  accept?: (x: number, y: number, r: number) => boolean;
}

export interface TossItem {
  x: number;
  y: number;
  r: number;
  /** Random angle, 0 to 2π. */
  rotation: number;
  /** Index into `tiers`. */
  tier: number;
  /** This motif's own stream. Other motifs do not move when it draws more or fewer numbers. */
  rand: Rand;
}

const TOSS_ATTEMPTS = 6;
/** Cells three apart never touch each other, so each of the nine classes can be placed at once. */
const TOSS_CLASSES = 9;
/** A place can depend on others through at most eight class steps of two cells each. */
const TOSS_MARGIN_CELLS = (TOSS_CLASSES - 1) * 2;

/**
 * Scatter motifs with no overlaps and no visible rows. Items come back tier by
 * tier, largest tier first, and always cover the canvas edges.
 *
 * The layout belongs to an endless plane centred on the canvas: a larger canvas
 * or a higher granularity shows more of the same arrangement instead of a new
 * one. That also makes the oversample law `mul` exact, as long as `accept`
 * depends only on places relative to the centre.
 */
export function tossLayout(rand: Rand, options: TossOptions): TossItem[] {
  const seed = Math.floor(rand() * 4294967296);
  const { width, height, accept } = options;
  const unit = Math.min(width, height) / options.granularity;
  const gap = options.gap ?? 0.01;
  // Tiers too small to see are dropped, which also bounds the number of places.
  const tiers = options.tiers
    .map((tier, index) => ({ ...tier, index, jitter: Math.min(0.9, tier.jitter ?? 0.15), cell: 2 * tier.radius + gap }))
    .filter((tier) => tier.radius * unit >= 0.5)
    .map((tier) => ({ ...tier, maxRadius: tier.radius * (1 + tier.jitter), extent: 0 }));
  if (tiers.length === 0) return [];

  // How far past the canvas each tier has to be placed for the visible part to
  // be final. A tier also has to be final everywhere the next tier looks.
  const lean = 1.5;
  let extent = 0;
  for (const tier of [...tiers].reverse()) {
    extent = Math.max(extent, lean * tier.maxRadius) + TOSS_MARGIN_CELLS * tier.cell;
    tier.extent = extent;
    extent += 2 * tiers[0].maxRadius + gap;
  }

  const bucketSize = 2 * Math.max(...tiers.map((tier) => tier.maxRadius)) + gap;
  const buckets = new Map<number, { x: number; y: number; r: number }[]>();
  const bucketOf = (value: number) => Math.floor(value / bucketSize);
  const bucketKey = (bx: number, by: number) => bx * 65536 + by;
  const isFree = (x: number, y: number, r: number) => {
    for (let by = bucketOf(y) - 1; by <= bucketOf(y) + 1; by++) {
      for (let bx = bucketOf(x) - 1; bx <= bucketOf(x) + 1; bx++) {
        for (const other of buckets.get(bucketKey(bx, by)) ?? []) {
          const dx = other.x - x;
          const dy = other.y - y;
          const reach = other.r + r + gap;
          if (dx * dx + dy * dy < reach * reach) return false;
        }
      }
    }
    return true;
  };

  const items: TossItem[] = [];
  for (const tier of tiers) {
    const cols = Math.ceil((width / unit / 2 + tier.extent) / tier.cell);
    const rows = Math.ceil((height / unit / 2 + tier.extent) / tier.cell);
    const classes = shuffled(Array.from({ length: TOSS_CLASSES }, (_, i) => i), createRandom(hashInts(seed, tier.index)));
    for (const cellClass of classes) {
      const firstCol = firstOfClass(-cols, cellClass % 3);
      const firstRow = firstOfClass(-rows, Math.floor(cellClass / 3));
      for (let cy = firstRow; cy <= rows; cy += 3) {
        for (let cx = firstCol; cx <= cols; cx += 3) {
          const random = createRandom(hashInts(seed, tier.index, cx, cy));
          if (random() >= (tier.fill ?? 1)) continue;
          const r = tier.radius * (1 + (random() * 2 - 1) * tier.jitter);
          const rotation = random() * TAU;
          const itemSeed = Math.floor(random() * 4294967296);
          for (let attempt = 0; attempt < TOSS_ATTEMPTS; attempt++) {
            const x = (cx + random() - 0.5) * tier.cell;
            const y = (cy + random() - 0.5) * tier.cell;
            if (!isFree(x, y, r)) continue;
            const px = width / 2 + x * unit;
            const py = height / 2 + y * unit;
            const pr = r * unit;
            if (accept && !accept(px, py, pr)) break;
            const key = bucketKey(bucketOf(x), bucketOf(y));
            const bucket = buckets.get(key);
            if (bucket) bucket.push({ x, y, r });
            else buckets.set(key, [{ x, y, r }]);
            // Motifs may lean out of their circle a little, so keep near misses.
            const visible = pr * lean;
            if (px > -visible && px < width + visible && py > -visible && py < height + visible) {
              items.push({ x: px, y: py, r: pr, rotation, tier: tier.index, rand: createRandom(itemSeed) });
            }
            break;
          }
        }
      }
    }
  }
  return items;
}

/** The first integer from `start` on that leaves `remainder` when divided by 3. */
function firstOfClass(start: number, remainder: number): number {
  return start + ((((remainder - start) % 3) + 3) % 3);
}

function shuffled<T>(values: T[], random: Rand): T[] {
  for (let i = values.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}

// ── Closed shapes ───────────────────────────────────────────────────────────

/** Points of an uneven round shape. Pass them to `traceClosedPath`. */
export function blobPoints(
  rand: Rand,
  blob: { x: number; y: number; rx: number; ry?: number; points?: number; irregularity?: number },
): Point[] {
  const random = forkRand(rand);
  const { x, y, rx, ry = rx, points = 9, irregularity = 0.2 } = blob;
  const turn = random() * TAU;
  return Array.from({ length: points }, (_, i) => {
    const angle = turn + ((i + (random() - 0.5) * irregularity) / points) * TAU;
    const scale = 1 + (random() * 2 - 1) * irregularity;
    return { x: x + Math.cos(angle) * rx * scale, y: y + Math.sin(angle) * ry * scale };
  });
}

/** Add a closed path through `points` to the current path: curved, or straight like scissor cuts. */
export function traceClosedPath(ctx: CanvasRenderingContext2D, points: readonly Point[], smooth = true): void {
  if (points.length < 3) return;
  const count = points.length;
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 0; i < count; i++) {
    const end = points[(i + 1) % count];
    if (smooth) {
      const start = points[i];
      const before = points[(i - 1 + count) % count];
      const after = points[(i + 2) % count];
      ctx.bezierCurveTo(
        start.x + (end.x - before.x) / 6,
        start.y + (end.y - before.y) / 6,
        end.x - (after.x - start.x) / 6,
        end.y - (after.y - start.y) / 6,
        end.x,
        end.y,
      );
    } else {
      ctx.lineTo(end.x, end.y);
    }
  }
  ctx.closePath();
}

/**
 * Redraw a polygon as if by hand: corners stay where they are, edges bend by up
 * to `amount` pixels. Returns points for `traceClosedPath(ctx, points, false)`.
 */
export function wobblyPolygon(rand: Rand, corners: readonly Point[], amount: number): Point[] {
  const seed = Math.floor(rand() * 4294967296);
  return corners.flatMap((from, edge) => {
    const to = corners[(edge + 1) % corners.length];
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    if (length === 0) return [];
    const noise = lineNoise(hashInts(seed, edge));
    const steps = Math.max(2, Math.min(24, Math.ceil(length / Math.max(amount * 3, 2))));
    const waves = Math.min(4, steps / 2);
    return Array.from({ length: steps }, (_, i) => {
      const t = i / steps;
      const bend = (noise(t * waves) - 0.5) * 2 * amount * Math.sin(t * Math.PI);
      return {
        x: mix(from.x, to.x, t) - ((to.y - from.y) / length) * bend,
        y: mix(from.y, to.y, t) + ((to.x - from.x) / length) * bend,
      };
    });
  });
}

// ── Brush ───────────────────────────────────────────────────────────────────

export interface BristleStrokeOptions {
  width: number;
  color: string;
  /** 0 is a full wet stroke, 1 breaks into streaks almost at once. Default 0.5. */
  dryness?: number;
  /** Number of bristles, 4 to 80. By default it follows the width. */
  bristles?: number;
}

/**
 * One brush stroke along `path`: a loaded start, then streaks that run dry
 * towards the end. The path is smoothed, so a few points are enough.
 */
export function bristleStroke(
  ctx: CanvasRenderingContext2D,
  rand: Rand,
  path: readonly Point[],
  options: BristleStrokeOptions,
): void {
  const seed = Math.floor(rand() * 4294967296);
  const { width, color, dryness = 0.5 } = options;
  if (path.length < 2 || !(width > 0)) return;
  const spine = resample(path, Math.max(1, width * 0.08));
  const last = spine.length - 1;
  if (last < 1) return;
  const length = spine[last].distance;
  const bristles = Math.round(Math.max(4, Math.min(80, options.bristles ?? width / 1.6)));

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i < bristles; i++) {
    const random = createRandom(hashInts(seed, i));
    const side = bristles === 1 ? 0 : (i / (bristles - 1)) * 2 - 1;
    const offset = (side + ((random() - 0.5) * 1.2) / bristles) * width * 0.5;
    const start = random() * random() * 0.35 * width * (0.4 + Math.abs(side));
    const end = length - random() * width * (0.2 + dryness * 1.6) - Math.abs(side) * width * 0.15;
    const ink = 0.75 + random() * 0.5 - Math.abs(side) * 0.15;
    const noise = lineNoise(hashInts(seed, i, 1));
    ctx.lineWidth = (width / bristles) * (1.3 + random() * 0.9);
    ctx.beginPath();
    let drawing = false;
    for (let s = 0; s <= last; s++) {
      const point = spine[s];
      const t = point.distance / length;
      const drained = dryness * smoothstep(0.1, 1, t) * 1.5;
      const wet =
        point.distance >= start &&
        point.distance <= end &&
        ink - drained > noise(point.distance / (width * 0.9)) * (0.15 + dryness * 0.85);
      if (wet) {
        const spread = offset * (0.86 + 0.14 * Math.sin(Math.min(1, t * 3) * (Math.PI / 2)));
        const x = point.x - point.ty * spread;
        const y = point.y + point.tx * spread;
        if (drawing) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      drawing = wet;
    }
    ctx.stroke();
  }
  ctx.restore();
}

interface SpinePoint extends Point {
  distance: number;
  /** Unit tangent. */
  tx: number;
  ty: number;
}

/** Smooth a path and return evenly spaced points on it, 400 at most. */
function resample(path: readonly Point[], spacing: number): SpinePoint[] {
  const dense: Point[] = [];
  const perSegment = Math.max(4, Math.min(24, Math.ceil(240 / path.length)));
  for (let i = 0; i < path.length - 1; i++) {
    const p0 = path[Math.max(0, i - 1)];
    const p1 = path[i];
    const p2 = path[i + 1];
    const p3 = path[Math.min(path.length - 1, i + 2)];
    for (let s = 0; s < perSegment; s++) {
      const t = s / perSegment;
      const spline = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
      dense.push({ x: spline(p0.x, p1.x, p2.x, p3.x), y: spline(p0.y, p1.y, p2.y, p3.y) });
    }
  }
  dense.push(path[path.length - 1]);

  const lengths = [0];
  for (let i = 1; i < dense.length; i++) {
    lengths.push(lengths[i - 1] + Math.hypot(dense[i].x - dense[i - 1].x, dense[i].y - dense[i - 1].y));
  }
  const total = lengths[lengths.length - 1];
  if (total === 0) return [];
  const steps = Math.max(2, Math.min(400, Math.ceil(total / spacing)));
  const result: SpinePoint[] = [];
  let segment = 1;
  for (let i = 0; i <= steps; i++) {
    const distance = (i / steps) * total;
    while (segment < dense.length - 1 && lengths[segment] < distance) segment++;
    const from = dense[segment - 1];
    const to = dense[segment];
    const span = lengths[segment] - lengths[segment - 1] || 1;
    const t = clamp01((distance - lengths[segment - 1]) / span);
    result.push({
      x: mix(from.x, to.x, t),
      y: mix(from.y, to.y, t),
      distance,
      tx: (to.x - from.x) / span,
      ty: (to.y - from.y) / span,
    });
  }
  return result;
}

// ── Paper ───────────────────────────────────────────────────────────────────

export interface TornEdge {
  /** The coloured side of the tear, from start to end. */
  edge: Point[];
  /** The outer rim of the pale fibre that shows beyond the coloured side. */
  fibre: Point[];
}

/**
 * Tear along a line. The fibre lies on the left of the direction of travel, so
 * a left-to-right tear shows its fibre above the paper that hangs below it.
 */
export function tornEdge(
  rand: Rand,
  line: { from: Point; to: Point; roughness: number; fibreWidth: number },
): TornEdge {
  const seed = Math.floor(rand() * 4294967296);
  const { from, to, roughness, fibreWidth } = line;
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  if (length === 0) return { edge: [from, to], fibre: [from, to] };
  const nx = (to.y - from.y) / length;
  const ny = -(to.x - from.x) / length;
  const grain = Math.max(1, roughness, fibreWidth);
  const steps = Math.max(8, Math.min(600, Math.ceil(length / Math.max(1.5, grain * 0.3))));
  const [wave, tooth, nick, rim, fray] = [0, 1, 2, 3, 4].map((i) => lineNoise(hashInts(seed, i)));
  const edge: Point[] = [];
  const fibre: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const distance = (i / steps) * length;
    const x = mix(from.x, to.x, i / steps);
    const y = mix(from.y, to.y, i / steps);
    const offset =
      ((wave(distance / (grain * 9)) - 0.5) * 1.3 +
        (tooth(distance / (grain * 2.2)) - 0.5) * 0.6 +
        (nick(distance / (grain * 0.6)) - 0.5) * 0.25) *
      roughness;
    const pale = fibreWidth * (0.25 + 0.9 * rim(distance / (grain * 3)) + 0.35 * fray(distance / (grain * 0.5)));
    edge.push({ x: x + nx * offset, y: y + ny * offset });
    fibre.push({ x: x + nx * (offset + pale), y: y + ny * (offset + pale) });
  }
  return { edge, fibre };
}

/**
 * Add paper grain to everything drawn so far. Call it last and at most once: it
 * reads the whole canvas back, and it ignores clipping.
 *
 * `size` is the grain size in pixels. Derive it from the pattern's own unit so
 * the grain follows granularity.
 *
 * `scripts/gen-viewport-safety-manifest.mjs` looks for this function's name: it
 * works on raw pixels, so a cropped render cannot use the canvas transform.
 */
export function paperGrain(
  ctx: CanvasRenderingContext2D,
  rand: Rand,
  options: { width: number; height: number; strength: number; size?: number },
): void {
  const seed = Math.floor(rand() * 4294967296);
  const { width, height, strength, size = 1.5 } = options;
  if (!(strength > 0)) return;
  const image = ctx.getImageData(0, 0, width, height);
  const { data } = image;
  const cell = Math.max(1, size);
  // A repeating tile of random lightness is much faster than hashing each pixel.
  const tileSize = 256;
  const random = createRandom(seed);
  const tile = Float32Array.from({ length: tileSize * tileSize }, () => (random() + random() - 1) * strength * 255);
  const columns = Int32Array.from({ length: width }, (_, x) => Math.floor((x - width / 2) / cell) & (tileSize - 1));
  for (let y = 0; y < height; y++) {
    const row = (Math.floor((y - height / 2) / cell) & (tileSize - 1)) * tileSize;
    for (let x = 0; x < width; x++) {
      const delta = tile[row + columns[x]];
      const i = (y * width + x) * 4;
      data[i] += delta;
      data[i + 1] += delta;
      data[i + 2] += delta;
    }
  }
  ctx.putImageData(image, 0, 0);
}
