import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkRand, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'doilySize', label: 'Doily Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'laceDetail', label: 'Lace Detail', min: 0.6, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'overlap', label: 'Overlap', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

/**
 * Crochet work in polar coordinates inside a circle of radius 1. Every stitch
 * goes into one of two paths: `threads` are stroked, `solids` are filled with
 * their holes left open, so the cloth below stays visible.
 */
class Lace {
  readonly threads = new Path();
  readonly posts = new Path();
  readonly solids = new Path();
  private readonly waves: readonly [number, number, number][];

  constructor(rand: Rand, readonly detail: number) {
    this.waves = [3, 5, 8].map((k) => [k, rand() * TAU, 0.004 + rand() * 0.007]);
  }

  /** Repeats around the circle, more of them for finer lace. */
  count(base: number, multiple = 1): number {
    return Math.max(3, Math.round((base * this.detail) / multiple)) * multiple;
  }

  at(angle: number, r: number): [number, number] {
    let stretch = 1;
    for (const [k, phase, amount] of this.waves) stretch += Math.sin(angle * k + phase) * amount;
    return [Math.cos(angle) * r * stretch, Math.sin(angle) * r * stretch];
  }

  ring(r: number): void {
    const steps = Math.max(24, Math.round(r * 150));
    this.threads.moveTo(...this.at(0, r));
    for (let i = 1; i <= steps; i++) this.threads.lineTo(...this.at((i / steps) * TAU, r));
  }

  /** Radial posts. With `group`, every group is followed by an open space. */
  posted(r0: number, r1: number, count: number, group = 0): void {
    for (let i = 0; i < count; i++) {
      if (group > 0 && i % (group + 1) === group) continue;
      const angle = (i / count) * TAU;
      this.posts.moveTo(...this.at(angle, r0));
      this.posts.lineTo(...this.at(angle, r1));
    }
  }

  /** A loop of thread from one place to another, pulled outwards. */
  loop(path: Path, a0: number, a1: number, r: number, depth: number): void {
    const [x0, y0] = this.at(a0, r);
    const [x1, y1] = this.at(a1, r);
    const [c0x, c0y] = this.at(a0 + (a1 - a0) * 0.12, r + depth * 1.3);
    const [c1x, c1y] = this.at(a0 + (a1 - a0) * 0.88, r + depth * 1.3);
    path.moveTo(x0, y0);
    path.bezierCurveTo(c0x, c0y, c1x, c1y, x1, y1);
  }

  net(r0: number, r1: number, count: number, rows: number): void {
    const depth = (r1 - r0) / rows;
    for (let row = 0; row < rows; row++) {
      for (let i = 0; i < count; i++) {
        const a = ((i + (row % 2) * 0.5) / count) * TAU;
        this.loop(this.threads, a, a + TAU / count, r0 + depth * row, depth);
      }
    }
  }

  /** Fans of posts that spring from one hole, each under a scalloped edge. */
  fans(r0: number, r1: number, count: number, rays: number, picots = false, phase = 0): void {
    const step = TAU / count;
    for (let i = 0; i < count; i++) {
      const centre = (i + phase) * step;
      const [bx, by] = this.at(centre, r0);
      const span = step * 0.44;
      const top = (t: number) => r0 + (r1 - r0) * (0.62 + 0.38 * Math.cos(t * 1.25));
      for (let j = 0; j < rays; j++) {
        const t = (j / (rays - 1)) * 2 - 1;
        this.posts.moveTo(bx + (this.at(centre + t * span * 0.2, r0)[0] - bx), by + (this.at(centre + t * span * 0.2, r0)[1] - by));
        this.posts.lineTo(...this.at(centre + t * span, top(t)));
      }
      for (let j = 0; j <= 10; j++) {
        const t = (j / 10) * 2.16 - 1.08;
        const point = this.at(centre + t * span, top(t) + 0.012);
        if (j === 0) this.threads.moveTo(...point);
        else this.threads.lineTo(...point);
      }
      if (picots) {
        for (const t of [-0.85, -0.42, 0, 0.42, 0.85]) this.picot(centre + t * span, top(t) + 0.03);
      }
    }
  }

  picot(angle: number, r: number): void {
    const [x, y] = this.at(angle, r);
    this.threads.circle(x, y, 0.013);
  }

  /** Dense leaf-shaped petals with a row of eyelets along the middle. */
  petals(r0: number, r1: number, count: number, plump: number, phase = 0): void {
    const step = TAU / count;
    const length = r1 - r0;
    for (let i = 0; i < count; i++) {
      const a = (i + phase) * step;
      const wide = Math.min(step * plump, 0.9);
      this.solids.moveTo(...this.at(a, r0));
      this.solids.bezierCurveTo(...this.at(a - wide * 0.75, r0 + length * 0.35), ...this.at(a - wide * 0.62, r0 + length * 0.86), ...this.at(a, r1));
      this.solids.bezierCurveTo(...this.at(a + wide * 0.62, r0 + length * 0.86), ...this.at(a + wide * 0.75, r0 + length * 0.35), ...this.at(a, r0));
      this.solids.closePath();
      const eyelets = Math.floor((length * 0.55) / 0.055);
      for (let j = 0; j < eyelets; j++) {
        const t = 0.36 + (0.48 * (j + 0.5)) / eyelets;
        const r = r0 + length * t;
        const [x, y] = this.at(a, r);
        this.solids.circle(x, y, Math.min(0.017, r * wide * 0.14), true);
      }
    }
  }

  /** The pineapple: a solid fan at the foot, then ever shorter rows of loops up to the tip. */
  pineapple(centre: number, r0: number, r1: number, half: number): void {
    const foot = r0 + (r1 - r0) * 0.34;
    const rays = 7;
    for (let j = 0; j < rays; j++) {
      const t = (j / (rays - 1)) * 2 - 1;
      this.posts.moveTo(...this.at(centre + t * half * 0.22, r0));
      this.posts.lineTo(...this.at(centre + t * half * 0.86, foot - Math.abs(t) * 0.02));
    }
    const rows = Math.max(4, Math.round(5 * this.detail));
    const depth = (r1 - foot) / rows;
    for (let row = 0; row < rows; row++) {
      const loops = rows - row;
      const width = (half * 1.8 * loops) / rows;
      for (let j = 0; j < loops; j++) {
        const a = centre - width / 2 + (width * j) / loops;
        this.loop(this.threads, a, a + width / loops, foot + depth * row, depth);
      }
    }
    for (const side of [-1, 1]) {
      this.threads.moveTo(...this.at(centre + side * half * 0.3, r0));
      this.threads.bezierCurveTo(
        ...this.at(centre + side * half * 1.2, foot - 0.03),
        ...this.at(centre + side * half * 0.95, foot + (r1 - foot) * 0.4),
        ...this.at(centre, r1 + 0.015),
      );
    }
  }
}

/** Path commands that can be drawn more than once. */
class Path {
  private readonly commands: number[] = [];
  moveTo(x: number, y: number) {
    this.commands.push(0, x, y);
  }
  lineTo(x: number, y: number) {
    this.commands.push(1, x, y);
  }
  bezierCurveTo(a: number, b: number, c: number, d: number, x: number, y: number) {
    this.commands.push(2, a, b, c, d, x, y);
  }
  circle(x: number, y: number, r: number, hole = false) {
    this.commands.push(hole ? 4 : 3, x, y, r);
  }
  closePath() {
    this.commands.push(5);
  }
  trace(ctx: Ctx): void {
    const c = this.commands;
    ctx.beginPath();
    for (let i = 0; i < c.length; ) {
      const kind = c[i];
      if (kind === 0) ctx.moveTo(c[i + 1], c[i + 2]);
      else if (kind === 1) ctx.lineTo(c[i + 1], c[i + 2]);
      else if (kind === 2) ctx.bezierCurveTo(c[i + 1], c[i + 2], c[i + 3], c[i + 4], c[i + 5], c[i + 6]);
      else if (kind === 5) ctx.closePath();
      else {
        ctx.moveTo(c[i + 1] + c[i + 3], c[i + 2]);
        ctx.arc(c[i + 1], c[i + 2], c[i + 3], 0, TAU, kind === 4);
        ctx.closePath();
      }
      i += kind === 2 ? 7 : kind >= 5 ? 1 : kind >= 3 ? 4 : 3;
    }
  }
}

function pineappleDoily(lace: Lace): void {
  lace.ring(0.045);
  lace.petals(0.05, 0.25, 8, 0.52);
  lace.ring(0.26);
  lace.net(0.265, 0.34, lace.count(24), 1);
  lace.posted(0.345, 0.39, lace.count(48));
  lace.ring(0.345);
  lace.ring(0.39);
  const count = Math.max(6, Math.round(8 * Math.sqrt(lace.detail)));
  const step = TAU / count;
  for (let i = 0; i < count; i++) lace.pineapple(i * step, 0.395, 0.86, step * 0.4);
  // Rows of loops widen between the pineapples as these get narrower.
  [0.5, 0.58, 0.66, 0.74, 0.82].forEach((r, row) => {
    const edge = step * 0.4 * 0.98 * Math.min(1, (0.93 - r) / 0.36);
    const loops = row < 2 ? 1 : row < 4 ? 2 : 3;
    for (let i = 0; i < count; i++) {
      const width = (step - edge * 2) / loops;
      for (let j = 0; j < loops; j++) {
        const a = i * step + edge + j * width;
        lace.loop(lace.threads, a, a + width, r, 0.05);
      }
    }
  });
  lace.ring(0.875);
  lace.fans(0.88, 0.975, count * 3, 5, true);
}

function fanDoily(lace: Lace): void {
  lace.ring(0.05);
  lace.posted(0.05, 0.17, 16);
  lace.ring(0.175);
  const inner = lace.count(9);
  lace.fans(0.19, 0.36, inner, 6);
  lace.net(0.33, 0.45, inner, 1);
  lace.ring(0.47);
  lace.posted(0.475, 0.54, lace.count(60, 4), 3);
  lace.ring(0.545);
  const outer = lace.count(14);
  lace.fans(0.56, 0.78, outer, 7);
  lace.net(0.72, 0.85, outer, 1);
  lace.fans(0.83, 0.97, outer, 6, true, 0.5);
}

function netDoily(lace: Lace): void {
  lace.ring(0.05);
  lace.petals(0.06, 0.42, 6, 0.5);
  lace.petals(0.2, 0.4, 6, 0.24, 0.5);
  lace.ring(0.43);
  lace.posted(0.435, 0.49, lace.count(60));
  lace.ring(0.495);
  lace.net(0.5, 0.78, lace.count(26), Math.max(3, Math.round(4 * lace.detail)));
  lace.ring(0.785);
  lace.posted(0.79, 0.85, lace.count(84, 6), 5);
  lace.ring(0.855);
  lace.fans(0.86, 0.975, lace.count(20), 6, true);
}

function petalDoily(lace: Lace): void {
  lace.ring(0.06);
  lace.posted(0.06, 0.13, 12);
  lace.ring(0.135);
  const count = lace.count(12);
  lace.petals(0.14, 0.52, count, 0.5);
  lace.net(0.44, 0.56, count, 1);
  lace.ring(0.57);
  lace.posted(0.575, 0.62, lace.count(72));
  lace.ring(0.625);
  lace.petals(0.63, 0.86, count * 2, 0.5);
  lace.net(0.8, 0.9, count * 2, 1);
  for (let i = 0; i < count * 2; i++) {
    for (const t of [-0.26, 0, 0.26]) lace.picot(((i + 0.5 + t) / (count * 2)) * TAU, 0.925 - Math.abs(t) * 0.05);
  }
}

function wheelDoily(lace: Lace): void {
  const spokes = 12;
  lace.ring(0.07);
  lace.ring(0.035);
  lace.posted(0.07, 0.4, spokes);
  for (const r of [0.13, 0.19, 0.25]) {
    for (let i = 0; i < spokes; i++) lace.loop(lace.threads, (i / spokes) * TAU, ((i + 1) / spokes) * TAU, r, -0.018);
  }
  lace.fans(0.27, 0.4, spokes, 5, false, 0.5);
  lace.ring(0.42);
  lace.posted(0.425, 0.5, lace.count(64));
  lace.ring(0.505);
  const arches = lace.count(12);
  for (const [r, depth] of [[0.51, 0.09], [0.51, 0.15], [0.51, 0.21]] as const) {
    for (let i = 0; i < arches; i++) lace.loop(lace.threads, (i / arches) * TAU, ((i + 1) / arches) * TAU, r, depth);
  }
  lace.petals(0.52, 0.66, arches, 0.3, 0.5);
  lace.ring(0.735);
  lace.posted(0.74, 0.8, lace.count(80, 5), 4);
  lace.ring(0.805);
  lace.fans(0.81, 0.97, lace.count(16), 7, true);
}

/** Small round motifs joined into a wreath. */
function motifDoily(lace: Lace): void {
  lace.ring(0.05);
  lace.petals(0.055, 0.3, 10, 0.5);
  lace.ring(0.31);
  lace.posted(0.315, 0.37, lace.count(48));
  lace.ring(0.375);
  lace.net(0.38, 0.47, lace.count(20), 1);
  const count = 9;
  const size = 0.225;
  for (let i = 0; i < count; i++) {
    const [x, y] = lace.at((i / count) * TAU, 0.7);
    for (const r of [0.05, 0.62, 0.9]) lace.threads.circle(x, y, size * r);
    for (let j = 0; j < 8; j++) {
      const a = (j / 8) * TAU + i;
      const leaf = (angle: number, r: number) => [x + Math.cos(angle) * size * r, y + Math.sin(angle) * size * r] as const;
      lace.solids.moveTo(...leaf(a, 0.08));
      lace.solids.bezierCurveTo(...leaf(a - 0.62, 0.36), ...leaf(a - 0.3, 0.62), ...leaf(a, 0.62));
      lace.solids.bezierCurveTo(...leaf(a + 0.3, 0.62), ...leaf(a + 0.62, 0.36), ...leaf(a, 0.08));
      lace.solids.closePath();
    }
    for (let j = 0; j < 26; j++) {
      const a = (j / 26) * TAU;
      lace.posts.moveTo(x + Math.cos(a) * size * 0.63, y + Math.sin(a) * size * 0.63);
      lace.posts.lineTo(x + Math.cos(a) * size * 0.9, y + Math.sin(a) * size * 0.9);
    }
  }
  lace.fans(0.76, 0.93, count, 5, false, 0.5);
  lace.net(0.9, 0.95, count * 4, 1);
  for (let i = 0; i < count * 4; i++) lace.picot(((i + 0.5) / (count * 4)) * TAU, 0.965);
}

/** A coaster: too small for fine work, so bold petals and one row of fans. */
function coaster(lace: Lace): void {
  lace.ring(0.09);
  lace.petals(0.12, 0.56, 8, 0.56);
  lace.ring(0.6);
  lace.fans(0.61, 0.94, 10, 5);
}

const DOILIES = [pineappleDoily, fanDoily, netDoily, petalDoily, wheelDoily, motifDoily];

function drawLace(ctx: Ctx, lace: Lace, color: string, thread: number, extra: number): void {
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  lace.solids.trace(ctx);
  ctx.fill();
  if (extra > 0) {
    ctx.lineWidth = extra * 2;
    ctx.stroke();
  }
  lace.threads.trace(ctx);
  ctx.lineWidth = thread + extra * 2;
  ctx.stroke();
  lace.posts.trace(ctx);
  ctx.lineWidth = thread * 1.35 + extra * 2;
  ctx.stroke();
}

// scheme-mode: semantic — one strong colour is the cloth, the palest colours are the lace
export const laceDoilyOverlap: PatternGenerator = {
  name: 'lace-doily-overlap',
  displayName: 'Lace Doily Overlap',
  description:
    'Round crocheted lace doilies with pineapples, fans, nets, eyelet petals and picot edges, laid over each other on a coloured tablecloth that shows through the holes. Vintage crochet.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const doilySize = getParam(options, paramDefs, 'doilySize');
    const laceDetail = getParam(options, paramDefs, 'laceDetail');
    const overlap = getParam(options, paramDefs, 'overlap');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const unit = Math.min(width, height) / granularity;
    const table = forkRand(rand);
    const clothRoll = table();

    const all = [bg, ...fgColors];
    const palest = all.reduce((best, color) => (contrastRatio(color, '#000000') > contrastRatio(best, '#000000') ? color : best));
    const cloths = all.filter((color) => contrastRatio(color, palest) >= 3);
    const cloth = cloths.length > 0 ? cloths[Math.floor(clothRoll * cloths.length)] : fgColors[0];
    const tints = all.filter((color) => color !== palest && contrastRatio(color, cloth) >= 2.2 && contrastRatio(color, '#000000') > contrastRatio(cloth, '#000000'));
    const yarns = [palest, palest, ...tints, lerpColor(palest, cloth, 0.2)];
    const shade = darken(cloth, 0.5);

    ctx.fillStyle = cloth;
    ctx.fillRect(0, 0, width, height);

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0,
      tiers: [
        { radius: 0.3 * doilySize, jitter: 0.1 },
        { radius: 0.18 * doilySize, jitter: 0.12 },
        { radius: 0.09 * doilySize, jitter: 0.15, fill: 0.85 },
      ],
    });
    const reach = 1.04 + overlap * 0.42;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const item of items) {
      const random = item.rand;
      const kind = random();
      const color = yarns[Math.floor(random() * yarns.length)];
      const r = item.r * reach;
      if (r < 8) {
        // No stitch can show at this size.
        ctx.beginPath();
        ctx.arc(item.x, item.y, r * 0.75, 0, TAU);
        ctx.strokeStyle = color;
        ctx.lineWidth = r * 0.4;
        ctx.stroke();
        continue;
      }
      // Smaller doilies are worked with the same yarn, so they have fewer stitches.
      const lace = new Lace(random, laceDetail * [1, 0.72, 0.6][item.tier]);
      (item.tier === 2 ? coaster : DOILIES[Math.floor(kind * DOILIES.length)])(lace);
      const thread = Math.max([0.011, 0.016, 0.034][item.tier] / Math.sqrt(laceDetail), 1 / r);
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.rotate(item.rotation);
      ctx.scale(r, r);
      ctx.save();
      const drop = (0.006 * unit) / r;
      ctx.translate(Math.sin(item.rotation + 0.8) * drop, Math.cos(item.rotation + 0.8) * drop);
      drawLace(ctx, lace, withAlpha(shade, 0.55), thread, thread * 0.45);
      ctx.restore();
      drawLace(ctx, lace, color, thread, 0);
      ctx.restore();
    }
  },
};
