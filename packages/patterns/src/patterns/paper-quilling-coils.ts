import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkRand, nearestHue, type Point, type Rand, tossLayout, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'coilSize', label: 'Coil Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'turns', label: 'Coil Turns', min: 3, max: 9, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'looseness', label: 'Looseness', min: 0.1, max: 1, step: 0.05, defaultValue: 0.45 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** Outer edge of a pinched coil, for an angle from 0 to 2π. The pinch is at angle 0. */
type Pinch = (angle: number) => Point;

const round: Pinch = (a) => ({ x: Math.cos(a), y: Math.sin(a) });
const teardrop: Pinch = (a) => ({ x: Math.cos(a), y: 0.98 * Math.sin(a) * Math.abs(Math.sin(a / 2)) ** 1.25 });
const eye: Pinch = (a) => ({ x: Math.cos(a), y: 0.5 * Math.sign(Math.sin(a)) * Math.sin(a) ** 2 });
const heart: Pinch = (a) => ({
  x: (-(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) - 2) / 15,
  y: (16 * Math.sin(a) ** 3) / 16,
});

interface Strip {
  points: Point[];
  color: string;
}

/** Collects the paper strips of one motif, then draws them as one layer of standing paper. */
class Quilling {
  readonly strips: Strip[] = [];
  constructor(
    readonly rand: Rand,
    /** Strip thickness in the motif's units. */
    readonly thick: number,
    readonly turns: number,
    readonly looseness: number,
    /** Strip thickness in pixels. Tiny motifs get fewer points and passes. */
    private readonly pixels: number,
  ) {}

  /** One rolled strip, tight in the middle and pinched at its outer turns. */
  coil(pinch: Pinch, x: number, y: number, size: number, angle: number, color: string, squash = 1): void {
    const start = this.rand() * TAU;
    // Paper has a thickness, so a small coil cannot hold many turns. More turns are still packed closer.
    const room = (size / (this.thick * 2.6)) * (0.72 + this.turns * 0.056);
    const turns = Math.max(2.2, Math.min(this.turns, room));
    const perTurn = Math.round(Math.max(pinch === heart ? 26 : 14, Math.min(34, 10 + (size / this.thick) * this.pixels * 0.35)));
    const steps = Math.ceil(turns * perTurn);
    const spread = 0.7 + this.looseness * 2.1;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const points = Array.from({ length: steps + 1 }, (_, i) => {
      // The end of the strip is glued down, so the outer turn is closed and full size.
      const t = Math.max(0, (i / steps) * turns - 1) / (turns - 1);
      const a = (pinch === round ? start : 0) + (i / steps) * turns * TAU;
      const reach = (1 - t) ** spread * 0.95 + 0.05;
      const shape = pinch(((a % TAU) + TAU) % TAU);
      // Inner turns spring back to a circle that rests at the round end.
      const relax = pinch === round || pinch === heart ? 0 : t ** (1.05 - this.looseness * 0.9);
      const rest = pinch === teardrop ? -0.27 - this.looseness * 0.28 : 0;
      const px = (shape.x * (1 - relax) + Math.cos(a) * 0.55 * relax) * reach + rest * relax;
      const py = (shape.y * (1 - relax) + Math.sin(a) * 0.55 * relax) * reach * squash;
      return { x: x + (px * cos - py * sin) * size, y: y + (px * sin + py * cos) * size };
    });
    this.strips.push({ points, color });
  }

  /** A curled ribbon: S-shaped when `mirror` is -1, C-shaped when it is 1. */
  scroll(x: number, y: number, angle: number, length: number, curls: number, mirror: 1 | -1, color: string, from = -1, to = 1): void {
    const steps = 110;
    const raw: Point[] = [{ x: 0, y: 0 }];
    for (let i = 0; i < steps; i++) {
      const s = from + ((i + 0.5) / steps) * (to - from);
      const heading = curls * TAU * 0.5 * Math.abs(s) ** 2.3 * (s < 0 && mirror > 0 ? -1 : 1);
      const last = raw[i];
      raw.push({ x: last.x + (Math.cos(heading) * length * (to - from)) / steps, y: last.y + (Math.sin(heading) * length * (to - from)) / steps });
    }
    const origin = raw[Math.round(((0 - from) / (to - from)) * steps)];
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const points = raw.map((p) => {
      const [px, py] = [p.x - origin.x, p.y - origin.y];
      return { x: x + px * cos - py * sin, y: y + px * sin + py * cos };
    });
    this.strips.push({ points, color });
  }

  line(points: Point[], color: string): void {
    this.strips.push({ points, color });
  }

  draw(ctx: Ctx, light: Point, shadow: string): void {
    const { thick } = this;
    const stroke = (strip: Strip, reach: number, width: number, color: string) => {
      const [dx, dy] = [-light.x * thick * reach, -light.y * thick * reach];
      ctx.beginPath();
      strip.points.forEach((p, i) => (i ? ctx.lineTo(p.x + dx, p.y + dy) : ctx.moveTo(p.x + dx, p.y + dy)));
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    const coarse = this.pixels < 1.3;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    for (const strip of this.strips) {
      stroke(strip, 5.6, thick * 2.6, shadow);
      if (!coarse) stroke(strip, 4.4, thick * 1.8, shadow);
    }
    // The strip stands on edge: a tall wall in shade, and a thin top edge that catches the light.
    for (const strip of this.strips) {
      const wall = darken(strip.color, 0.56);
      for (const reach of coarse ? [1.4] : [3.2, 2.4, 1.6, 0.8]) stroke(strip, reach, thick * 1.05, wall);
    }
    for (const strip of this.strips) {
      const dark = contrastRatio(strip.color, '#000000') < 2.2;
      stroke(strip, 0, thick * 1.1, dark ? lighten(strip.color, 0.22) : strip.color);
      if (this.pixels > 1.5) stroke(strip, -0.3, thick * 0.36, lighten(strip.color, dark ? 0.45 : 0.5));
    }
  }
}

interface Colors {
  petal: string;
  second: string;
  heart: string;
  leaf: string;
}

// Motifs fill a circle of radius 1 around (0, 0).
type Motif = (q: Quilling, colors: Colors) => void;

function ring(q: Quilling, x: number, y: number, r: number, count: number, turn: number, pinch: Pinch, color: string, squash: number): void {
  // Petals reach from the centre coil to the rim and touch their neighbours.
  const inner = r * 0.27;
  const free = (r - inner) / 2;
  const size = pinch === round ? Math.min(free, Math.sin(Math.PI / count) * (inner + free)) : free;
  for (let i = 0; i < count; i++) {
    const angle = turn + (i / count) * TAU;
    const reach = inner + free;
    q.coil(pinch, x + Math.cos(angle) * reach, y + Math.sin(angle) * reach, size, angle + Math.PI, color, squash);
  }
}

const rosette: Motif = (q, { petal, second, heart: middle, leaf }) => {
  const count = 6 + Math.floor(q.rand() * 3);
  const turn = q.rand() * TAU;
  const kind = q.rand();
  for (let i = 0; i < count; i++) {
    const angle = turn + ((i + 0.5) / count) * TAU;
    if (kind < 0.5) q.coil(eye, Math.cos(angle) * 0.74, Math.sin(angle) * 0.74, 0.24, angle, leaf, 0.9);
    else q.coil(round, Math.cos(angle) * 0.84, Math.sin(angle) * 0.84, 0.13, 0, second);
  }
  ring(q, 0, 0, 0.82, count, turn, teardrop, petal, 7.6 / count);
  q.coil(round, 0, 0, 0.21, 0, middle);
};

const sprig: Motif = (q, { petal, second, heart: middle, leaf }) => {
  const side = q.rand() < 0.5 ? -1 : 1;
  const stem = Array.from({ length: 24 }, (_, i) => {
    const t = i / 23;
    return { x: side * (0.34 * t * t - 0.12), y: -0.3 + t * 1.26 };
  });
  q.line(stem, leaf);
  q.coil(eye, side * 0.31, 0.36, 0.33, side > 0 ? -0.75 : Math.PI + 0.75, leaf);
  q.coil(eye, side * -0.36, 0.52, 0.3, side > 0 ? Math.PI + 0.5 : -0.5, leaf);
  q.scroll(side * 0.12, 0.68, side > 0 ? -0.35 : Math.PI + 0.35, 0.86, side > 0 ? -2.6 : 2.6, -1, second, 0, 1);
  q.scroll(side * -0.02, 0.3, side > 0 ? Math.PI + 0.1 : -0.1, 0.72, side > 0 ? 2.5 : -2.5, -1, second, 0, 1);
  const count = 5 + Math.floor(q.rand() * 3);
  ring(q, side * -0.12, -0.38, 0.58, count, q.rand() * TAU, teardrop, petal, count === 5 ? 1.25 : 7.4 / count);
  q.coil(round, side * -0.12, -0.38, 0.16, 0, middle);
};

const swirl: Motif = (q, { petal, second, heart: middle, leaf }) => {
  const flip = q.rand() < 0.5 ? -1 : 1;
  q.scroll(0, 0, -0.55 * flip, 1.75, 4.4 * flip, -1, leaf);
  q.scroll(0.02, 0.02 * flip, -0.2 * flip, 1.35, 4 * flip, -1, second);
  for (const s of [-1, 1]) {
    const turn = s > 0 ? 0 : Math.PI;
    q.coil(teardrop, s * 0.2, s * -0.56 * flip, 0.3, (Math.PI / 2 + 0.35) * flip + turn, petal, 1.1);
    q.coil(teardrop, s * -0.24, s * -0.46 * flip, 0.24, (Math.PI / 2 - 0.65) * flip + turn, petal, 1.1);
    q.coil(eye, s * 0.72, s * 0.3 * flip, 0.24, 0.9 * flip, leaf);
    q.coil(round, s * -0.02, s * -0.9 * flip, 0.09, 0, middle);
  }
};

const daisy: Motif = (q, { petal, heart: middle }) => {
  const count = 5 + Math.floor(q.rand() * 3);
  const kind = q.rand();
  ring(q, 0, 0, 0.98, count, q.rand() * TAU, kind < 0.4 ? eye : kind < 0.75 ? teardrop : round, petal, count === 5 ? 1.2 : 1);
  q.coil(round, 0, 0, 0.27, 0, middle);
};

const butterfly: Motif = (q, { petal, second, heart: middle }) => {
  for (const s of [-1, 1]) {
    const flip = (angle: number) => (s > 0 ? angle : Math.PI - angle);
    q.coil(teardrop, s * 0.46, -0.3, 0.5, flip(Math.PI - 0.62), petal, 1.25);
    q.coil(teardrop, s * 0.36, 0.36, 0.38, flip(Math.PI + 0.75), second, 1.2);
    q.scroll(s * 0.03, -0.42, flip(-1.2), 0.62, s * -2.2, -1, middle, 0, 1);
  }
  q.coil(eye, 0, 0.06, 0.48, Math.PI / 2, middle, 0.5);
};

const loveHeart: Motif = (q, { petal, second }) => {
  q.coil(heart, 0, 0.05, 0.82, -Math.PI / 2, petal);
  q.coil(round, 0.02, -0.88, 0.1, 0, second);
};

const leafSpray: Motif = (q, { leaf, second }) => {
  q.line(Array.from({ length: 16 }, (_, i) => ({ x: Math.sin((i / 15) * 2.4) * 0.12 - 0.06, y: 0.95 - (i / 15) * 1.35 })), leaf);
  for (let i = 0; i < 3; i++) {
    const y = 0.5 - i * 0.42;
    for (const s of [-1, 1]) q.coil(teardrop, s * (0.36 - i * 0.04), y - 0.16, 0.32 - i * 0.045, s > 0 ? Math.PI - 0.55 : 0.55, leaf);
  }
  q.coil(teardrop, 0.02, -0.7, 0.28, Math.PI / 2, second);
};

const HEROES: Motif[] = [rosette, sprig, swirl, sprig, rosette];
const SUPPORT: Motif[] = [daisy, butterfly, leafSpray, daisy, loveHeart];

// scheme-mode: semantic — bg card, paper strips in the foreground colours
export const paperQuillingCoils: PatternGenerator = {
  name: 'paper-quilling-coils',
  displayName: 'Paper Quilling Coils',
  description:
    'Quilled paper flowers, leaves, butterflies and scrolls: thin strips rolled on edge into tight coils and pinched teardrops, with lit edges, dark walls and soft shadows. Filigree paper craft.',
  paramDefs,

  generate(ctx: Ctx, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const coilSize = getParam(options, paramDefs, 'coilSize');
    const turns = getParam(options, paramDefs, 'turns');
    const looseness = getParam(options, paramDefs, 'looseness');
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);

    const unit = Math.min(width, height) / granularity;
    const slant = -Math.PI * (0.62 + setting() * 0.22);
    const light = { x: Math.cos(slant), y: Math.sin(slant) };
    const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.35);
    const pool = visible.length > 0 ? visible : [fgColors[0]];
    const green = pool.length > 3 ? nearestHue(pool, 135) : pool[pool.length - 1];
    const blooms = pool.length > 3 ? withoutColor(pool, green) : pool;
    const shadow = withAlpha(darken(bg, 0.2), 0.16);
    // Thinner than this and the colour of a strip is lost.
    const thick = Math.max(1.15, unit * 0.0046);

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.014,
      tiers: [
        { radius: 0.275 * coilSize, jitter: 0.1 },
        { radius: 0.125 * coilSize, jitter: 0.16 },
        { radius: 0.034 * coilSize, jitter: 0.4, fill: 0.42 },
      ],
    });
    const order = Math.floor(setting() * HEROES.length);
    for (const { x, y, r, rotation, tier, rand: random } of items) {
      const [pick, hue, other] = [random(), random(), random()];
      const first = Math.floor(hue * blooms.length);
      const step = 1 + Math.floor(other * Math.max(1, blooms.length - 1));
      const at = (i: number) => blooms[(first + i * step) % blooms.length];
      const colors: Colors = {
        petal: at(0),
        second: at(1),
        heart: blooms.length > 2 ? blooms.find((c) => c !== at(0) && c !== at(1))! : lerpColor(at(0), bg, 0.3),
        leaf: green,
      };
      const quilling = new Quilling(random, thick / r, turns, looseness, thick);
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(r, r);
      const upright = (rotation / TAU - 0.5) * 0.8;
      let turn = 0;
      if (tier === 0) {
        HEROES[(Math.floor(pick * HEROES.length) + order) % HEROES.length](quilling, colors);
        turn = upright;
      } else if (tier === 1) {
        SUPPORT[Math.floor(pick * SUPPORT.length)](quilling, colors);
        turn = upright * 1.4;
      } else {
        quilling.coil(pick < 0.7 ? round : teardrop, 0, 0, 0.85, rotation, pick < 0.35 ? green : at(0));
      }
      ctx.rotate(turn);
      const local = { x: light.x * Math.cos(turn) + light.y * Math.sin(turn), y: light.y * Math.cos(turn) - light.x * Math.sin(turn) };
      quilling.draw(ctx, local, shadow);
      ctx.restore();
    }
  },
};
