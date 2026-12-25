import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  darken,
  getParam,
  getStaticParamKeys,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  blobPoints,
  forkPlaces,
  forkRand,
  paintBlend,
  type Point,
  type Rand,
  tossLayout,
  traceClosedPath,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'washBands', label: 'Wash Bands', min: 2, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'waxWeight', label: 'Wax Line Weight', min: 0.7, max: 1.7, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bleed', label: 'Bleed', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

/** Smooth noise along a line, from -1 to 1. Always draws 32 numbers. */
function wave(rand: Rand): (t: number) => number {
  const table = Array.from({ length: 32 }, () => rand() * 2 - 1);
  return (t) => {
    const i = Math.floor(t);
    const f = t - i;
    const s = f * f * (3 - 2 * f);
    return table[i & 31] * (1 - s) + table[(i + 1) & 31] * s;
  };
}

/** One loaded brush stroke of watery paint: pale in the middle, dark where the water pooled and dried. */
function drawWash(
  ctx: Ctx,
  rand: Rand,
  stroke: { x: number; y: number; length: number; height: number; color: string; other: string; paper: string; bleed: number; fine: boolean },
): void {
  const { x, y, length, height, color, other, paper, bleed, fine } = stroke;
  const [top, bottom, left, right, spine] = Array.from({ length: 5 }, () => wave(rand));
  const frill = 0.02 + 0.055 * bleed;
  const outline = (grow: number, shift: number): Point[] => {
    const points: Point[] = [];
    const steps = fine ? 22 : 12;
    const half = height / 2 + grow;
    const sag = (t: number) => spine(t * 2.4) * height * 0.13;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const taper = Math.min(1, 0.72 + Math.min(t, 1 - t) * 3);
      points.push({ x: x + (t - 0.5) * length, y: y + sag(t) - half * taper * (1 + 0.13 * top(t * 5 + shift) + frill * top(t * 17 + shift)) });
    }
    for (let i = 1; i < 6; i++) {
      const v = i / 6;
      points.push({ x: x + length / 2 + height * (0.16 * Math.sin(v * Math.PI) + 0.12 * right(v * 4 + shift)) + grow, y: y + sag(1) + (v - 0.5) * height * 0.8 });
    }
    for (let i = steps; i >= 0; i--) {
      const t = i / steps;
      const taper = Math.min(1, 0.72 + Math.min(t, 1 - t) * 3);
      points.push({ x: x + (t - 0.5) * length, y: y + sag(t) + half * taper * (1 + 0.13 * bottom(t * 5 + shift) + frill * bottom(t * 17 + shift)) });
    }
    for (let i = 5; i > 0; i--) {
      const v = i / 6;
      points.push({ x: x - length / 2 - height * (0.16 * Math.sin(v * Math.PI) + 0.12 * left(v * 4 + shift)) - grow, y: y + sag(0) + (v - 0.5) * height * 0.8 });
    }
    return points;
  };
  const trace = (grow: number, shift = 0) => {
    ctx.beginPath();
    traceClosedPath(ctx, outline(grow, shift));
  };
  const onLight = contrastRatio(paper, '#000000') > 6;
  const deep = onLight ? darken(color, 0.8) : lighten(color, 0.12);
  // Strong colours are thinned with more water, so overlaps stay see-through.
  const strength = 0.62 - 0.2 * Math.min(1, Math.max(0, (contrastRatio(color, paper) - 3) / 8));

  ctx.save();
  ctx.globalCompositeOperation = paintBlend(color, paper);
  // Wet halo, wider when the paper is wetter.
  ctx.fillStyle = withAlpha(color, 0.09);
  for (let i = fine ? 3 : 1; i > 0; i--) {
    trace(height * 0.09 * i * bleed ** 1.6, i * 0.25);
    ctx.fill();
  }
  trace(0);
  ctx.fillStyle = withAlpha(color, strength);
  ctx.fill();
  ctx.clip();

  // Pigment settles unevenly, and the neighbour's colour runs in.
  for (let i = 0; i < 9; i++) {
    const [px, py, size, tint] = [rand(), rand(), rand(), rand()];
    const cx = x + (px - 0.5) * length;
    const cy = y + (py - 0.5) * height;
    if (!fine && i > 4) continue;
    const r = height * (0.3 + size * 0.5) * (0.6 + bleed * 0.6);
    const pool = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    const tone = tint < 0.45 ? other : deep;
    pool.addColorStop(0, withAlpha(tone, (tint < 0.45 ? 0.85 * bleed : 0.34) * (0.6 + size * 0.4)));
    pool.addColorStop(1, withAlpha(tone, 0));
    ctx.fillStyle = pool;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  }
  // Blooms: water dropped into half-dry paint washes the pigment out into a frilled ring.
  for (let i = 0; i < 2; i++) {
    const [px, py, size] = [rand(), rand(), rand()];
    const r = height * (0.12 + size * 0.24) * (0.1 + bleed * 1.3);
    const cx = x + (px - 0.5) * length * 0.85;
    const cy = y + (py - 0.5) * height * 0.8;
    const ring = blobPoints(rand, { x: cx, y: cy, rx: r * 1.25, ry: r, points: 30, irregularity: 0.12 });
    if (!fine) continue;
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    const pale = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 1.3);
    pale.addColorStop(0, withAlpha(paper, 0.4));
    pale.addColorStop(0.7, withAlpha(paper, 0.22));
    pale.addColorStop(1, withAlpha(paper, 0));
    ctx.fillStyle = pale;
    ctx.beginPath();
    traceClosedPath(ctx, ring);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = withAlpha(deep, 0.1);
    ctx.lineWidth = r * 0.22;
    ctx.stroke();
    ctx.strokeStyle = withAlpha(deep, 0.3);
    ctx.lineWidth = r * 0.035;
    ctx.stroke();
  }
  // Pooled rim.
  trace(0);
  for (const [w, alpha] of [[0.2, 0.11], [0.1, 0.18], [0.03, 0.6]] as const) {
    ctx.strokeStyle = withAlpha(deep, alpha * (1.22 - 0.4 * bleed));
    ctx.lineWidth = height * w;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * A wax crayon. The paint cannot stick to it, so its marks are bare paper, and
 * the paper's tooth leaves holes and crumbs in every line.
 */
class Crayon {
  constructor(
    private readonly ctx: Ctx,
    private readonly rand: Rand,
    readonly weight: number,
    /** Strands of wax side by side in one line. */
    private readonly lanes: number,
  ) {}

  random(): number {
    return this.rand();
  }

  line(points: readonly Point[], scale = 1): void {
    const random = createRandom(Math.floor(this.rand() * 4294967296));
    if (points.length < 2) return;
    const { ctx } = this;
    const width = this.weight * scale;
    const { lanes } = this;
    const grain = width * (lanes > 3 ? 0.42 : 0.7);
    const path = respace(points, grain);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.lineWidth = (width / lanes) * 1.7;
    ctx.beginPath();
    for (let lane = 0; lane < lanes; lane++) {
      const side = (lane / (lanes - 1)) * 2 - 1;
      const hold = 0.93 - 0.42 * Math.abs(side) ** 2.5;
      let drawing = false;
      let on = true;
      for (let i = 0; i < path.length; i++) {
        const { x, y, nx, ny } = path[i];
        // Holes come in short runs, as over the hollows of rough paper.
        if (random() < 0.62) on = random() < hold;
        const off = side * width * 0.42 + (random() - 0.5) * width * 0.13;
        if (on) {
          if (drawing) ctx.lineTo(x + nx * off, y + ny * off);
          else ctx.moveTo(x + nx * off, y + ny * off);
        }
        drawing = on;
      }
    }
    ctx.stroke();
    // Crumbs beside the line.
    ctx.beginPath();
    for (let i = 0; i < path.length; i += 2) {
      const { x, y, nx, ny } = path[i];
      if (random() > 0.3) continue;
      const off = (random() < 0.5 ? -1 : 1) * width * (0.55 + random() * 0.25);
      const size = width * (0.05 + random() * 0.09);
      ctx.rect(x + nx * off, y + ny * off, size, size);
    }
    ctx.fill();
  }

  /** Rub wax over a shape with close strokes. */
  rub(corners: readonly Point[], angle: number): void {
    const { ctx } = this;
    const xs = corners.map((p) => p.x);
    const ys = corners.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const reach = Math.hypot(x1 - x0, y1 - y0) / 2;
    const count = Math.min(40, Math.ceil(reach / (this.weight * 0.95)));
    const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
    const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
    ctx.save();
    ctx.beginPath();
    traceClosedPath(ctx, corners);
    ctx.clip();
    for (let i = -count; i <= count; i++) {
      const off = i * this.weight * 0.95;
      this.line([
        { x: cx - dx * reach - dy * off, y: cy - dy * reach + dx * off },
        { x: cx + dx * reach - dy * off, y: cy + dy * reach + dx * off },
      ]);
    }
    ctx.restore();
  }
}

function respace(points: readonly Point[], gap: number): (Point & { nx: number; ny: number })[] {
  const out: (Point & { nx: number; ny: number })[] = [];
  let carry = 0;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length === 0) continue;
    const [tx, ty] = [(b.x - a.x) / length, (b.y - a.y) / length];
    let at = carry;
    for (; at < length && out.length < 2000; at += gap) out.push({ x: a.x + tx * at, y: a.y + ty * at, nx: -ty, ny: tx });
    carry = at - length;
  }
  return out;
}

const curve = (steps: number, at: (t: number) => Point) => Array.from({ length: steps + 1 }, (_, i) => at(i / steps));

/** Leaf outline from its base at (0, 0) along +x. */
const leafSide = (length: number, width: number, side: number, bend = 0) => (t: number): Point => ({
  x: t * length,
  y: side * width * Math.sin(Math.PI * t ** 0.85) + bend * t * t,
});

// Motifs fill a circle of radius 1 around (0, 0).

function drawBigLeaf(crayon: Crayon): void {
  const bend = (crayon.random() - 0.5) * 0.5;
  const place = (p: Point): Point => ({ x: p.x - 0.92, y: p.y - bend * 0.35 });
  const at = (side: number) => curve(22, (t) => place(leafSide(1.8, 0.56, side, bend)(t)));
  crayon.line(at(1), 1.1);
  crayon.line(at(-1), 1.1);
  crayon.line(curve(14, (t) => place({ x: -0.14 + t * 1.9, y: bend * t * t })), 1.3);
  for (let i = 0; i < 6; i++) {
    const t = 0.14 + i * 0.125;
    for (const side of [-1, 1]) {
      const base = leafSide(1.8, 0, side, bend)(t);
      const tip = leafSide(1.8, 0.56, side, bend)(Math.min(0.97, t + 0.16));
      const reach = 0.86;
      crayon.line(
        curve(6, (s) =>
          place({ x: base.x + (tip.x - base.x) * s * reach, y: base.y + (tip.y - base.y) * reach * (s + 0.25 * Math.sin(s * Math.PI)) }),
        ),
        0.85,
      );
    }
  }
}

function drawSprig(crayon: Crayon): void {
  const bend = (crayon.random() - 0.5) * 0.7;
  const pairs = 5;
  const stem = (t: number): Point => ({ x: -0.95 + t * 1.6, y: bend * (t * t - 0.4) });
  crayon.line(curve(12, stem), 1.1);
  const leaf = (x: number, y: number, angle: number, length: number, solid: boolean) => {
    const turn = (p: Point): Point => ({ x: x + p.x * Math.cos(angle) - p.y * Math.sin(angle), y: y + p.x * Math.sin(angle) + p.y * Math.cos(angle) });
    const rim = [...curve(8, (t) => turn(leafSide(length, length * 0.27, 1)(t))), ...curve(8, (t) => turn(leafSide(length, length * 0.27, -1)(1 - t)))];
    if (solid) crayon.rub(rim, angle);
    else {
      crayon.line(rim);
      crayon.line([turn({ x: 0, y: 0 }), turn({ x: length * 0.7, y: 0 })], 0.8);
    }
  };
  for (let i = 0; i < pairs; i++) {
    const p = stem(0.14 + i * 0.18);
    const slope = Math.atan2(2 * bend * (0.14 + i * 0.18), 1.6);
    const length = 0.62 - i * 0.055;
    leaf(p.x, p.y, slope - 0.85, length, i % 2 === 0);
    leaf(p.x + 0.06, p.y, slope + 0.85, length, i % 2 === 1);
  }
  const tip = stem(1);
  leaf(tip.x, tip.y, Math.atan2(2 * bend, 1.6), 0.36, true);
}

function drawFern(crayon: Crayon): void {
  const bend = (crayon.random() - 0.5) * 0.9;
  const stem = (t: number): Point => ({ x: -0.95 + t * 1.9, y: bend * (t * t - 0.35) });
  crayon.line(curve(14, stem), 1.15);
  for (let i = 0; i < 13; i++) {
    const t = 0.1 + (i / 12) * 0.84;
    const p = stem(t);
    const slope = Math.atan2(2 * bend * t, 1.9);
    const length = 0.52 * Math.sin(Math.PI * (0.16 + t * 0.8)) + 0.06;
    for (const side of [-1, 1]) {
      const angle = slope + side * 1.02;
      crayon.line(
        curve(5, (s) => ({
          x: p.x + Math.cos(angle - side * s * 0.45) * length * s,
          y: p.y + Math.sin(angle - side * s * 0.45) * length * s,
        })),
        1.15,
      );
    }
  }
}

function drawDots(crayon: Crayon): void {
  const count = 7;
  const turn = crayon.random() * TAU;
  for (let i = 0; i < count; i++) {
    const angle = turn + (i / (count - 1)) * TAU;
    const reach = i === 0 ? 0 : 0.62;
    const r = i === 0 ? 0.24 : 0.14 + crayon.random() * 0.08;
    const [x, y] = [Math.cos(angle) * reach, Math.sin(angle) * reach];
    crayon.rub(
      curve(9, (t) => ({ x: x + Math.cos(t * TAU * 0.9) * r, y: y + Math.sin(t * TAU * 0.9) * r })),
      0.5,
    );
  }
}

function drawRings(crayon: Crayon): void {
  for (const r of [0.86, 0.54, 0.22]) {
    const [from, squash] = [crayon.random() * TAU, 0.92 + crayon.random() * 0.12];
    crayon.line(curve(26, (t) => ({ x: Math.cos(from + t * TAU * 1.03) * r, y: Math.sin(from + t * TAU * 1.03) * r * squash })), 1.1);
  }
}

function drawRipples(crayon: Crayon): void {
  const phase = crayon.random() * TAU;
  for (let row = 0; row < 4; row++) {
    const half = [0.72, 0.95, 0.9, 0.6][row];
    crayon.line(curve(30, (t) => ({ x: (t * 2 - 1) * half, y: -0.48 + row * 0.32 + Math.sin(t * half * 13 + phase + row * 0.5) * 0.1 })), 1.1);
  }
}

function drawSpeck(crayon: Crayon): void {
  const kind = crayon.random();
  if (kind < 0.6) crayon.rub(curve(9, (t) => ({ x: Math.cos(t * TAU * 0.9) * 0.62, y: Math.sin(t * TAU * 0.9) * 0.62 })), 0.7);
  else {
    const angle = crayon.random() * TAU;
    for (let i = 0; i < 3; i++) {
      const a = angle + (i * Math.PI) / 3;
      crayon.line([{ x: -Math.cos(a) * 0.85, y: -Math.sin(a) * 0.85 }, { x: Math.cos(a) * 0.85, y: Math.sin(a) * 0.85 }]);
    }
  }
}

const HEROES = [drawBigLeaf, drawSprig, drawFern];
const SUPPORT = [drawRipples, drawDots, drawRings, drawSprig, drawBigLeaf];

// scheme-mode: semantic — bg is bare paper and wax, the washes are foreground colours
export const waxResistWash: PatternGenerator = {
  name: 'wax-resist-wash',
  displayName: 'Wax Resist Wash',
  description:
    'Crayon resist painting: pale wax leaves, ferns, dots and ripples stay bare where loose watercolor washes run over them, with pooled dark rims, blooms and crumbly wax lines.',
  paramDefs,

  generate(ctx: Ctx, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const washBands = Math.round(getParam(options, paramDefs, 'washBands'));
    const waxWeight = getParam(options, paramDefs, 'waxWeight');
    const bleed = getParam(options, paramDefs, 'bleed');
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);
    const places = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const tilt = (setting() - 0.5) * 0.24;
    const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = visible.length > 0 ? visible : fgColors;
    const reach = Math.hypot(width, height) / 2 / unit;
    const pitch = 1.04 / washBands;
    const stride = 1.75;
    const rows = Math.ceil(reach / pitch) + 1;
    const cols = Math.ceil(reach / stride) + 1;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(tilt);
    ctx.scale(unit, unit);
    for (let row = -rows; row <= rows; row++) {
      const start = Math.floor(places(row, 9999)() * pool.length);
      for (let col = -cols; col <= cols; col++) {
        const random = places(row, col);
        const [dx, dy, long, tall, hue, gone] = Array.from({ length: 6 }, random);
        const color = pool[(((start + (hue < 0.55 ? 0 : 1) + col) % pool.length) + pool.length) % pool.length];
        const other = pool[(((start + 2 + col) % pool.length) + pool.length) % pool.length];
        drawWash(ctx, random, {
          x: (col + (row % 2 === 0 ? 0 : 0.5) + (dx - 0.5) * 0.5) * stride,
          y: (row + (dy - 0.5) * 0.24) * pitch,
          length: stride * (gone < 0.2 ? 0.66 : 0.95 + long * 0.22),
          height: pitch * (0.98 + tall * 0.26),
          color,
          other,
          paper: bg,
          bleed,
          fine: unit * pitch > 70,
        });
      }
    }
    ctx.restore();

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.006,
      tiers: [
        { radius: 0.27, jitter: 0.12 },
        { radius: 0.105, jitter: 0.2 },
        { radius: 0.024, jitter: 0.35, fill: 0.7 },
      ],
    });
    const order = Math.floor(setting() * HEROES.length);
    ctx.fillStyle = bg;
    ctx.strokeStyle = bg;
    for (const { x, y, r, rotation, tier, rand: random } of items) {
      const pick = random();
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(r, r);
      const weight = unit * 0.0135 * waxWeight * (tier === 0 ? 1.2 : tier === 1 ? 0.92 : 0.8);
      const crayon = new Crayon(ctx, random, weight / r, weight < 3 ? 3 : 6);
      if (tier === 0) {
        ctx.rotate(rotation);
        HEROES[(Math.floor(pick * HEROES.length) + order) % HEROES.length](crayon);
      } else if (tier === 1) {
        const draw = SUPPORT[Math.floor(pick * SUPPORT.length)];
        ctx.rotate(draw === drawRipples ? tilt + (rotation / TAU - 0.5) * 0.5 : rotation);
        draw(crayon);
      } else {
        drawSpeck(crayon);
      }
      ctx.restore();
    }
  },
};
