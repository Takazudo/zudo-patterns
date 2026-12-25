import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, createRandom, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { enterVisibleFrame, forkRand, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bandWidth', label: 'Band Width', min: 0.22, max: 0.38, step: 0.01, defaultValue: 0.28 },
  { type: 'slider', key: 'stripeCount', label: 'Stripes per Band', min: 3, max: 8, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'bends', label: 'Bends', min: 1, max: 5, step: 1, defaultValue: 3 },
  granularityParam({ min: 0.8 }),
];

type Ctx = CanvasRenderingContext2D;
const GRID = 26;
const CANDIDATES = 90;

interface Route {
  /** Corners of the band's centre line, first and last outside the picture. */
  points: Point[];
  /** Direction of every leg, in steps of 45 degrees. */
  headings: number[];
}

interface Band {
  main: Route;
  /** Where half of the stripes leave the band and run straight on. */
  split: { corner: number; branch: Route } | undefined;
  width: number;
  radius: number;
}

const direction = (heading: number): Point => ({ x: Math.cos((heading * Math.PI) / 4), y: Math.sin((heading * Math.PI) / 4) });

/** What a corner takes off each of its two legs. */
const tangent = (turn: number, radius: number) => radius * Math.tan((Math.abs(turn) * Math.PI) / 8);

/** A walk from the left edge of a `w` by `h` frame around (0, 0) until it leaves the frame again. */
function walk(random: Rand, w: number, h: number, bends: number, radius: number): Route {
  const far = w + h;
  let heading = 0;
  let at: Point = { x: -w / 2, y: (random() - 0.5) * h * 0.86 };
  const points: Point[] = [{ x: at.x - far, y: at.y }];
  const headings = [0];
  let taken = 0;
  for (let i = 0; i < bends; i++) {
    const sharp = random() < 0.62;
    let side = random() < 0.5 ? -1 : 1;
    // Head for the roomier half first, so the band crosses the picture.
    if (i === 0 && Math.abs(at.y) > h * 0.12) side = at.y > 0 ? -1 : 1;
    let turn = side * (sharp ? 2 : 1);
    if (Math.abs(heading + turn) > 4) turn = -turn;
    const need = taken + tangent(turn, radius) + radius * 0.12;
    const length = (i === 0 ? radius * 0.6 : need) + random() ** 1.3 * (heading % 4 === 0 ? w * 0.62 : h * 0.6);
    const step = direction(heading);
    at = { x: at.x + step.x * length, y: at.y + step.y * length };
    points.push(at);
    heading += turn;
    headings.push(heading);
    taken = tangent(turn, radius);
  }
  const out = direction(heading);
  points.push({ x: at.x + out.x * far, y: at.y + out.y * far });
  return { points, headings };
}

function distanceToLeg(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
}

/** How well a band sits in the frame, and the cells it covers. */
function judge(band: Band, w: number, h: number, bends: number, taken: Uint8Array): { score: number; cells: Uint8Array } {
  const { points } = band.main;
  const cells = new Uint8Array(GRID * GRID);
  let score = 0;
  const seen = new Set<number>();
  for (let k = 1; k < points.length - 1; k++) {
    const p = points[k];
    const room = Math.min(w / 2 - Math.abs(p.x), h / 2 - Math.abs(p.y)) / band.width;
    if (room > 0.3) seen.add(k);
    else score -= 3;
    score -= (Math.max(0, 0.9 - room) * 2.5) / bends;
  }
  score += (seen.size / bends) * 3;

  const branch = band.split?.branch.points;
  let covered = 0;
  let crossed = 0;
  let clash = 0;
  let alone = 0;
  for (let row = 0; row < GRID; row++) {
    for (let col = 0; col < GRID; col++) {
      const p = { x: ((col + 0.5) / GRID - 0.5) * w, y: ((row + 0.5) / GRID - 0.5) * h };
      let near = -1;
      for (let k = 0; k < points.length - 1; k++) {
        if (distanceToLeg(p, points[k], points[k + 1]) > band.width * 0.62) continue;
        // Two legs that do not follow each other must not touch.
        if (near >= 0 && k - near > 1) clash++;
        near = k;
      }
      let hit = near >= 0;
      if (branch && band.split && distanceToLeg(p, branch[branch.length - 2], branch[branch.length - 1]) < band.width * 0.4) {
        if (near > band.split.corner || (near >= 0 && near < band.split.corner - 1)) clash++;
        if (!hit) alone++;
        hit = true;
      }
      if (!hit) continue;
      cells[row * GRID + col] = 1;
      covered++;
      if (taken[row * GRID + col]) crossed++;
    }
  }
  const share = covered / (GRID * GRID);
  // The band should travel through the whole picture instead of hiding in one corner.
  let columns = 0;
  let rows = 0;
  for (let i = 0; i < GRID; i++) {
    if (cells.some((cell, at) => cell && at % GRID === i)) columns++;
    if (cells.some((cell, at) => cell && Math.floor(at / GRID) === i)) rows++;
  }
  score += ((columns * w + rows * h) / (GRID * (w + h))) * 7;
  score += Math.min(1, alone / GRID) * 3;
  score -= clash * 0.35 + crossed * 0.4;
  score -= Math.max(0, share - 0.5) * 30 + Math.max(0, Math.min(0.26, band.width) - share) * 14;

  // The largest empty rectangle is where a title goes.
  let largest = 0;
  const heights = new Array<number>(GRID).fill(0);
  for (let row = 0; row < GRID; row++) {
    for (let col = 0; col < GRID; col++) heights[col] = cells[row * GRID + col] ? 0 : heights[col] + 1;
    for (let from = 0; from < GRID; from++) {
      let low = Infinity;
      for (let to = from; to < GRID && low > 0; to++) {
        low = Math.min(low, heights[to]);
        largest = Math.max(largest, low * (to - from + 1));
      }
    }
  }
  score += Math.min(0.34, largest / (GRID * GRID)) * 9;
  return { score, cells };
}

/** The point that all arcs of a corner turn around. */
function cornerCentre({ points, headings }: Route, k: number, radius: number): Point {
  const from = direction(headings[k - 1]);
  const to = direction(headings[k]);
  const reach = radius / Math.abs(from.x * to.y - from.y * to.x);
  return { x: points[k].x + (to.x - from.x) * reach, y: points[k].y + (to.y - from.y) * reach };
}

/** Trace the band's centre line, moved sideways by `offset`. */
function traceRoute(ctx: Ctx, route: Route, offset: number, radius: number): void {
  const { points, headings } = route;
  const last = points.length - 1;
  const start = direction(headings[0]);
  const end = direction(headings[last - 1]);
  ctx.beginPath();
  ctx.moveTo(points[0].x - start.y * offset, points[0].y + start.x * offset);
  for (let k = 1; k < last; k++) {
    const side = Math.sign(headings[k] - headings[k - 1]);
    const centre = cornerCentre(route, k, radius);
    const angle = (heading: number) => ((heading - side * 2) * Math.PI) / 4;
    ctx.arc(centre.x, centre.y, Math.max(0, radius - side * offset), angle(headings[k - 1]), angle(headings[k]), side < 0);
  }
  ctx.lineTo(points[last].x - end.y * offset, points[last].y + end.x * offset);
}

/** Relative stripe widths, the same for all or running from broad to narrow. */
function stripeWidths(count: number, style: number): number[] {
  const widths = Array.from({ length: count }, (_, i) => {
    if (style < 0.45) return 1;
    const t = i / (count - 1);
    return style < 0.75 ? 1.7 - t * 1.25 : 0.55 + Math.sin(t * Math.PI) * 1.1;
  });
  const total = widths.reduce((sum, value) => sum + value, 0);
  return widths.map((value) => value / total);
}

// scheme-mode: semantic — one fgColor per stripe on empty bg
export const supergraphicStripeBends: PatternGenerator = {
  name: 'supergraphic-stripe-bends',
  displayName: 'Supergraphic Stripe Bends',
  description:
    'Huge 1970s wall graphic: a broad band of parallel stripes crosses the picture, turns corners in smooth arcs, splits in two and runs off the edge, with plenty of empty space for a title.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const stripeCount = Math.round(getParam(options, paramDefs, 'stripeCount'));
    const bends = Math.round(getParam(options, paramDefs, 'bends'));
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const frame = enterVisibleFrame(ctx, options);

    const unit = Math.min(frame.width, frame.height);
    const random = forkRand(rand);
    const swap = random() < 0.35;
    const flipX = random() < 0.5 ? -1 : 1;
    const flipY = random() < 0.5 ? -1 : 1;
    const style = random();
    const gapRoll = random();
    const dotRoll = random();
    const layoutSeed = Math.floor(random() * 4294967296);

    ctx.translate(frame.width / 2, frame.height / 2);
    ctx.scale(unit * flipX, unit * flipY);
    if (swap) ctx.transform(0, 1, 1, 0, 0, 0);
    const w = (swap ? frame.height : frame.width) / unit;
    const h = (swap ? frame.width : frame.height) / unit;

    const colors = [...new Set(withoutColor(fgColors, bg))];
    const visible = colors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const inks = visible.length > 0 ? visible : colors;
    const widths = stripeWidths(stripeCount, style);
    // Stripes of one colour need space between them.
    const gap = inks.length < 3 ? 0.34 : gapRoll < 0.4 ? 0.16 : 0;

    const count = Math.max(1, Math.min(5, Math.round(granularity)));
    const shrink = granularity ** 0.6;
    const taken = new Uint8Array(GRID * GRID);
    ctx.lineCap = 'butt';
    for (let b = 0; b < count; b++) {
      const own = createRandom((layoutSeed ^ Math.imul(b + 1, 0x9e3779b1)) >>> 0);
      const width = (bandWidth / shrink) * (b === 0 ? 1 : 0.62 + own() * 0.3);
      const radius = width * (0.72 + own() * 0.28);
      const splitRoll = own();
      const colorShift = Math.floor(own() * inks.length);
      let best: { score: number; cells: Uint8Array; band: Band } | undefined;
      for (let c = 0; c < CANDIDATES; c++) {
        const walker = createRandom((layoutSeed ^ Math.imul(b * CANDIDATES + c + 1, 0x85ebca6b)) >>> 0);
        const main = walk(walker, w, h, bends, radius);
        const corner = 1 + Math.floor(splitRoll * bends * 0.999);
        const straight = direction(main.headings[corner - 1]);
        const from = main.points[corner];
        const branch: Route = {
          points: [...main.points.slice(0, corner), { x: from.x + straight.x * (w + h), y: from.y + straight.y * (w + h) }],
          headings: main.headings.slice(0, corner),
        };
        const band: Band = { main, split: { corner, branch }, width, radius };
        const { score, cells } = judge(band, w, h, bends, taken);
        if (!best || score > best.score) best = { score, cells, band };
      }
      if (!best) continue;
      const { band, cells } = best;
      cells.forEach((cell, i) => {
        if (cell) taken[i] = 1;
      });

      const split = band.split;
      // The stripes on the outer side of the corner run straight on.
      const outer = split ? -Math.sign(band.main.headings[split.corner] - band.main.headings[split.corner - 1]) : 0;
      let edge = -0.5;
      const stripes = widths.map((share, i) => {
        const offset = (edge + share / 2) * band.width;
        edge += share;
        return { offset, line: share * band.width * (1 - gap), color: inks[(i + colorShift) % inks.length] };
      });
      const half = Math.floor(stripeCount / 2);
      const routeOf = (i: number) => {
        const leaves = outer > 0 ? i >= stripeCount - half : i < half;
        return split && outer !== 0 && leaves ? split.branch : band.main;
      };
      if (b > 0) {
        ctx.strokeStyle = bg;
        stripes.forEach((stripe, i) => {
          traceRoute(ctx, routeOf(i), stripe.offset, band.radius);
          ctx.lineWidth = stripe.line + band.width * 0.16;
          ctx.stroke();
        });
      }
      stripes.forEach((stripe, i) => {
        traceRoute(ctx, routeOf(i), stripe.offset, band.radius);
        ctx.strokeStyle = stripe.color;
        // A hair wider, so no background shows between touching stripes.
        ctx.lineWidth = stripe.line + (gap === 0 ? 1.2 / unit : 0);
        ctx.stroke();
      });

      // A solid disc sits in the bend, on the centre of its arcs.
      const { points, headings } = band.main;
      for (let k = 1; k < points.length - 1; k++) {
        const turn = headings[k] - headings[k - 1];
        if (Math.abs(turn) !== 2 || (k + Math.floor(dotRoll * 2)) % 2 === 0) continue;
        const centre = cornerCentre(band.main, k, band.radius);
        const r = band.radius - band.width / 2;
        ctx.beginPath();
        ctx.arc(centre.x, centre.y, r * 0.62, 0, Math.PI * 2);
        ctx.fillStyle = inks[(colorShift + stripeCount) % inks.length];
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
