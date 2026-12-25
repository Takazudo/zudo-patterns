import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, nearestHue, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'viewSize', label: 'View Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pieces', label: 'Pieces (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'turn', label: 'Turn the Tubes', min: 0, max: 1, step: 0.02, defaultValue: 0.3 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** A point of an outline. A third value of 1 makes a sharp corner. */
type Pt = readonly [number, number, 1?];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const spoke = (angle: number, r: number): [number, number] => [Math.cos(angle) * r, Math.sin(angle) * r];

function trace(ctx: Ctx, points: readonly Pt[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[clamp(i, 0, n - 1)]);
  const lean = (i: number): [number, number] => (at(i)[2] ? [0, 0] : [(at(i + 1)[0] - at(i - 1)[0]) / 6, (at(i + 1)[1] - at(i - 1)[1]) / 6]);
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, la, lb] = [at(i), at(i + 1), lean(i), lean(i + 1)];
    ctx.bezierCurveTo(a[0] + la[0], a[1] + la[1], b[0] - lb[0], b[1] - lb[1], b[0], b[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws shapes in local units and knows how large a pixel is there, so no line gets thinner than that. */
class Pen {
  readonly ctx: Ctx;
  readonly fine: number;
  readonly edge: string;
  readonly rim: number;
  constructor(ctx: Ctx, fine: number, edge: string, rim: number) {
    this.ctx = ctx;
    this.fine = fine;
    this.edge = edge;
    this.rim = Math.max(rim, fine * 0.7);
  }
  fill(points: readonly Pt[], color: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.fill();
  }
  line(points: readonly Pt[], color: string, wide: number, closed = false) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    trace(this.ctx, points, closed);
    this.ctx.stroke();
  }
  /** A filled shape with an outline around it. */
  form(points: readonly Pt[], color: string, edge = this.edge) {
    this.line(points, edge, this.rim * 2, true);
    this.fill(points, color);
  }
  oval(x: number, y: number, rx: number, ry: number, turn: number, color: string, edge?: string) {
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, Math.max(rx, this.fine * 0.5), Math.max(ry, this.fine * 0.5), turn, 0, TAU);
    if (edge) {
      this.ctx.strokeStyle = edge;
      this.ctx.lineWidth = this.rim * 2;
      this.ctx.stroke();
    }
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }
  disc(x: number, y: number, r: number, color: string, edge?: string) {
    this.oval(x, y, r, r, 0, color, edge);
  }
  ring(x: number, y: number, r: number, color: string, wide: number, from = 0, to = TAU) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(wide, this.fine);
    this.ctx.beginPath();
    this.ctx.arc(x, y, r, from, to);
    this.ctx.stroke();
  }
  /** Draw in a moved, scaled and turned frame. */
  in(x: number, y: number, sx: number, sy: number, turn: number, draw: (pen: Pen) => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    if (turn) this.ctx.rotate(turn);
    this.ctx.scale(sx, sy);
    draw(new Pen(this.ctx, this.fine / Math.abs(sy), this.edge, this.rim / Math.abs(sy)));
    this.ctx.restore();
  }
  clip(points: readonly Pt[], draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, points);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
}

const box = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0, 1], [x1, y0, 1], [x1, y1, 1], [x0, y1, 1]];

const starOf = (n: number, inner: number, r: number, turn = -Math.PI / 2): Pt[] =>
  Array.from({ length: n * 2 }, (_, i): Pt => [...spoke(turn + (i / (n * 2)) * TAU, i % 2 ? r * inner : r), 1]);

interface Tones {
  night: boolean;
  pale: string;
  ink: string;
  /** Colours with a hue of their own, or tints when the palette has a single one. */
  strong: string[];
  /** The palette colour nearest to a hue. `tint` is used instead when there is only one colour. */
  hue: (degrees: number, tint: number, without?: readonly string[]) => string;
}

function readTones(bg: string, fgColors: readonly string[]): Tones {
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
  let [pale, ink] = [tones[0], tones[tones.length - 1]];
  if (contrastRatio(pale, ink) < 4) {
    if (night) pale = lerpColor(pale, '#ffffff', 0.8);
    else ink = lerpColor(ink, '#000000', 0.8);
  }
  const middle = [...new Set(fgColors)].filter((color) => contrastRatio(color, pale) >= 1.2 && contrastRatio(color, ink) >= 1.2);
  const single = middle.length < 2;
  const base = lerpColor(middle[0] ?? ink, ink, 0.3);
  return {
    night,
    pale,
    ink,
    strong: single ? [0, 0.42, 0.66, 0.2, 0.54].map((t) => lerpColor(base, pale, t)) : middle,
    hue: (degrees, tint, without = []) => {
      if (single) return lerpColor(base, pale, tint);
      return nearestHue(without.reduce<string[]>((list, color) => withoutColor(list, color), middle), degrees);
    },
  };
}

interface Look {
  ink: string;
  pale: string;
  shade: string;
  brass: string;
  steel: string;
  wood: string;
  strong: string[];
}
/** Draws one thing in a circle of radius 1. `a` is its main colour, `b` a second one. */
type Piece = (p: Pen, a: string, b: string, look: Look) => void;

/** Light comes from the upper left of every piece. */
const drawPearl: Piece = (p, a, _b, { ink, pale }) => {
  p.disc(0, 0, 0.94, lerpColor(a, ink, 0.34));
  p.disc(-0.07, -0.08, 0.82, a);
  p.disc(-0.2, -0.22, 0.52, lerpColor(a, pale, 0.3));
  p.oval(-0.34, -0.38, 0.22, 0.15, -0.7, lerpColor(a, pale, 0.92));
  p.ring(0, 0, 0.78, lerpColor(a, pale, 0.4), 0.09, 0.3, 1.35);
};
const drawBead: Piece = (p, a, b, look) => {
  drawPearl(p, a, b, look);
  p.oval(0.1, 0.1, 0.27, 0.23, 0.6, lerpColor(a, look.ink, 0.72));
  p.ring(0.1, 0.1, 0.27, lerpColor(a, look.pale, 0.45), 0.07, 0, 2.4);
};
const drawFaceted: Piece = (p, a, _b, { ink, pale }) => {
  const n = 8;
  p.disc(0, 0, 0.92, lerpColor(a, ink, 0.45));
  for (let i = 0; i < n; i++) {
    const [t0, t1] = [(i / n) * TAU, ((i + 1) / n) * TAU];
    const lit = 0.5 - 0.5 * Math.cos((t0 + t1) / 2 - 0.7);
    p.fill([[...spoke(t0, 0.95), 1], [...spoke(t1, 0.95), 1], [...spoke(t1, 0.5), 1], [...spoke(t0, 0.5), 1]], lit > 0.5 ? lerpColor(a, pale, (lit - 0.5) * 1.1) : lerpColor(a, ink, (0.5 - lit) * 0.8));
  }
  p.fill(Array.from({ length: n }, (_, i): Pt => [...spoke((i / n) * TAU, 0.5), 1]), lerpColor(a, pale, 0.18));
  p.fill([[-0.42, -0.2, 1], [-0.2, -0.42, 1], [0.12, -0.4, 1], [-0.38, 0.12, 1]], lerpColor(a, pale, 0.75));
};
const drawBugle: Piece = (p, a, b, { ink, pale }) => {
  p.fill([[-0.95, -0.3, 1], [0.95, -0.3, 1], [1.0, 0], [0.95, 0.3, 1], [-0.95, 0.3, 1], [-1.0, 0]], lerpColor(a, ink, 0.34));
  p.fill(box(-0.93, -0.28, 0.93, 0.12), a);
  p.fill(box(-0.88, -0.2, 0.88, -0.06), lerpColor(a, pale, 0.7));
  for (const x of [-0.42, 0, 0.42]) p.fill(box(x - 0.05, -0.3, x + 0.05, 0.3), withAlpha(b, 0.85));
  p.oval(0.94, 0, 0.09, 0.28, 0, lerpColor(a, ink, 0.6));
};
const drawButton: Piece = (p, a, b, { ink, pale }) => {
  p.disc(0, 0, 0.98, lerpColor(a, ink, 0.4));
  p.disc(-0.04, -0.05, 0.9, a);
  p.ring(0, 0, 0.84, lerpColor(a, pale, 0.65), 0.08, Math.PI * 0.95, Math.PI * 1.75);
  p.disc(0, 0, 0.62, lerpColor(a, ink, 0.22));
  p.disc(0.03, 0.04, 0.57, lerpColor(a, pale, 0.12));
  for (const [x, y] of [[-0.2, -0.2], [0.2, -0.2], [0.2, 0.2], [-0.2, 0.2]]) p.disc(x, y, 0.12, lerpColor(a, ink, 0.78));
  p.line([[-0.2, -0.2], [0.2, 0.2]], b, 0.1);
  p.line([[0.2, -0.2], [-0.2, 0.2]], b, 0.1);
};
const drawSequin: Piece = (p, a, _b, { ink, pale }) => {
  p.fill(starOf(5, 0.5, 1), a);
  for (let i = 0; i < 5; i++) {
    const t = -Math.PI / 2 + (i / 5) * TAU;
    p.fill([[...spoke(t, 1), 1], [...spoke(t + TAU / 10, 0.5), 1], [0, 0, 1]], lerpColor(a, ink, 0.28));
    p.fill([[...spoke(t, 1), 1], [...spoke(t - TAU / 10, 0.5), 1], [0, 0, 1]], lerpColor(a, pale, i < 1 || i > 2 ? 0.45 : 0.14));
  }
  p.disc(0, 0, 0.13, lerpColor(a, ink, 0.75));
};
const drawPetal: Piece = (p, a, _b, { ink, pale }) => {
  p.fill([[-1, 0, 1], [-0.4, -0.3], [0.35, -0.5], [0.92, -0.26], [0.98, 0.04], [0.8, 0.32], [0.3, 0.48], [-0.4, 0.26]], lerpColor(a, ink, 0.1));
  p.fill([[-0.96, -0.01, 1], [-0.4, -0.26], [0.35, -0.44], [0.84, -0.24], [0.6, -0.04], [-0.2, 0.02]], lerpColor(a, pale, 0.34));
  p.line([[-0.86, 0], [0, -0.02], [0.72, 0.02]], lerpColor(a, ink, 0.42), 0.045);
  for (const s of [-1, 1]) for (const x of [-0.25, 0.15]) p.line([[x, 0], [x + 0.24, s * 0.12], [x + 0.46, s * 0.27]], lerpColor(a, ink, 0.34), 0.035);
};
const drawFeather: Piece = (p, a, b, { ink, pale }) => {
  p.fill([[-0.62, 0, 1], [-0.45, -0.24], [0.1, -0.36], [0.66, -0.27], [1.0, 0.0, 1], [0.7, 0.24], [0.42, 0.29], [0.34, 0.15, 1], [0.22, 0.32], [-0.1, 0.33], [-0.2, 0.17, 1], [-0.34, 0.25]], a);
  p.fill([[-0.62, 0, 1], [-0.45, -0.24], [0.1, -0.36], [0.66, -0.27], [1.0, 0.0, 1]], lerpColor(a, pale, 0.3));
  p.oval(0.6, 0, 0.23, 0.16, 0, b);
  p.oval(0.63, 0, 0.12, 0.085, 0, ink);
  for (let i = 0; i < 6; i++) for (const s of [-1, 1]) p.line([[-0.5 + i * 0.17, 0], [-0.36 + i * 0.17, s * (0.16 + 0.03 * Math.min(i, 3))]], lerpColor(a, ink, 0.32), 0.03);
  p.line([[-1, 0.06], [-0.5, 0], [0.86, 0]], lerpColor(pale, a, 0.12), 0.055);
};
const drawBlossom: Piece = (p, a, b, { ink, pale }) => {
  for (let i = 0; i < 5; i++) p.oval(...spoke((i / 5) * TAU - Math.PI / 2, 0.56), 0.42, 0.33, (i / 5) * TAU - Math.PI / 2, i % 2 ? a : lerpColor(a, pale, 0.18));
  for (let i = 0; i < 5; i++) p.line([spoke((i / 5) * TAU - Math.PI / 2, 0.24), spoke((i / 5) * TAU - Math.PI / 2, 0.62)], lerpColor(a, ink, 0.35), 0.05);
  p.disc(0, 0, 0.24, b);
  p.disc(-0.07, -0.08, 0.08, lerpColor(b, pale, 0.8));
};
const drawLeaf: Piece = (p, a, _b, { ink, pale }) => {
  p.fill([[-1, 0.1, 1], [-0.4, -0.34], [0.3, -0.36], [1, 0, 1], [0.3, 0.36], [-0.4, 0.3]], a);
  p.fill([[-1, 0.1, 1], [-0.4, -0.34], [0.3, -0.36], [1, 0, 1], [0, 0.02]], lerpColor(a, pale, 0.26));
  p.line([[-1, 0.1], [0, 0.02], [0.9, 0]], lerpColor(a, ink, 0.42), 0.05);
};
const drawShell: Piece = (p, a, _b, { ink, pale }) => {
  p.fill([[0, 0.9, 1], [-0.36, 0.72], [-0.95, -0.1], [-0.72, -0.62], [0, -0.92], [0.72, -0.62], [0.95, -0.1], [0.36, 0.72]], a);
  for (let i = 0; i < 5; i++) {
    const t = -Math.PI / 2 + (i - 2) * 0.42;
    p.fill([[0, 0.82, 1], [Math.cos(t - 0.13) * 0.86, Math.sin(t - 0.13) * 0.84], [Math.cos(t + 0.08) * 0.86, Math.sin(t + 0.08) * 0.84]], i < 3 ? lerpColor(a, pale, 0.45) : lerpColor(a, ink, 0.2));
  }
};
const drawRingBead: Piece = (p, a, _b, { ink, pale }) => {
  p.ring(0, 0, 0.7, lerpColor(a, ink, 0.4), 0.52);
  p.ring(-0.02, -0.02, 0.7, a, 0.38);
  p.ring(0, 0, 0.74, lerpColor(a, pale, 0.75), 0.13, Math.PI * 1.02, Math.PI * 1.6);
};

/** A splinter of coloured glass; what lies below shows through. */
function drawShard(p: Pen, r: readonly number[], a: string, look: Look) {
  const n = r[0] < 0.5 ? 3 : 4;
  const at = Array.from({ length: n }, (_, i) => spoke(((i + (r[i + 1] - 0.5) * 0.5) / n) * TAU, 0.86 + 0.14 * r[(i + 3) % 6]));
  const outline = at.map(([x, y]): Pt => [x, y, 1]);
  const inner = at.map(([x, y]): Pt => [x * 0.72, y * 0.72, 1]);
  p.fill(outline, withAlpha(a, 0.72));
  for (let i = 0; i < n; i++) {
    const k = (i + 1) % n;
    const facing = Math.atan2(at[i][1] + at[k][1], at[i][0] + at[k][0]);
    const lit = Math.cos(facing + Math.PI * 0.75);
    p.fill([outline[i], outline[k], inner[k], inner[i]], lit > 0 ? withAlpha(look.pale, 0.2 + 0.5 * lit) : withAlpha(look.ink, 0.12 - 0.3 * lit));
  }
  p.line([[inner[0][0] * 0.7, inner[0][1] * 0.7], [inner[1][0] * 0.55, inner[1][1] * 0.55]], withAlpha(look.pale, 0.6), 0.06);
}

const LARGE: Piece[] = [drawPetal, drawFeather, drawPetal, drawLeaf, drawFeather, drawShell];
const MIDDLE: Piece[] = [drawButton, drawFaceted, drawBlossom, drawSequin, drawBugle, drawBead, drawShell, drawFaceted];
const SMALL: Piece[] = [drawBead, drawPearl, drawBugle, drawRingBead, drawFaceted, drawPearl];

// ── One view ──

interface Thing {
  x: number;
  y: number;
  s: number;
  turn: number;
  draw: (p: Pen) => void;
}

/** Everything that lies loose in the chamber, back to front, on a disc of radius 1. */
function fillChamber(place: (...at: number[]) => Rand, look: Look, pieces: number, coarse: number): Thing[] {
  const things: Thing[] = [];
  const palette = look.strong;
  // Rings with evenly spread places: the first layer is glass, then long pieces, then beads.
  const layers = [
    { size: 0.33, step: 0.3, share: 1, kind: 0 },
    { size: 0.28, step: 0.34, share: mix(0.4, 0.95, pieces), kind: 1 },
    { size: 0.15, step: 0.26, share: mix(0.2, 0.9, pieces), kind: 2 },
    { size: 0.078, step: 0.16, share: coarse > 1.25 ? 0 : mix(0.1, 0.85, pieces), kind: 3 },
  ];
  layers.forEach(({ size, step: near, share, kind }, layer) => {
    const step = near * coarse;
    for (let ring = 0; ring * step < 1.08; ring++) {
      const around = Math.max(1, Math.round((ring * step * TAU) / step));
      for (let i = 0; i < around; i++) {
        const r = rolls(place(layer, ring, i), 12);
        if (r[0] > share) continue;
        const [x, y] = spoke(((i + (r[1] - 0.5) * 0.7) / around) * TAU, (ring + (r[2] - 0.5) * 0.7) * step);
        const a = pick(palette, r[3]);
        const b = pick(withoutColor(palette, a), r[4]);
        const s = size * mix(0.8, 1.25, r[5]) * coarse;
        const draw =
          kind === 0
            ? (p: Pen) => drawShard(p, r.slice(6), a, look)
            : (p: Pen) => {
                const color = r[7] < 0.16 ? lerpColor(a, look.pale, 0.7) : a;
                if (p.fine < 0.14) return pick([LARGE, MIDDLE, SMALL][kind - 1], r[6])(p, color, b, look);
                p.oval(0, 0, 0.98, kind === 1 ? 0.46 : 0.95, 0, lerpColor(color, look.ink, 0.25));
                p.oval(-0.06, -0.08, 0.7, kind === 1 ? 0.28 : 0.66, 0, lerpColor(color, look.pale, 0.12));
              };
        things.push({ x, y, s, turn: r[8] * TAU, draw });
      }
    }
  });
  return things;
}

/** The view: one narrow slice of the chamber, repeated between two mirrors `fold` times around. */
function drawView(p: Pen, things: readonly Thing[], fold: number, turned: number, look: Look, glass: string) {
  const { ctx } = p;
  const slice = Math.PI / fold;
  p.disc(0, 0, 1, glass);
  const inside = things
    .map((thing) => {
      const far = Math.hypot(thing.x, thing.y);
      const angle = wrapAngle(Math.atan2(thing.y, thing.x) + turned - slice / 2);
      return { ...thing, far, angle: angle + slice / 2 };
    })
    .filter(({ far, angle, s }) => {
      const beside = Math.max(0, Math.abs(angle - slice / 2) - slice / 2);
      return far < s * 1.05 || (beside < Math.PI / 2 && far * Math.sin(beside) < s * 1.05);
    });
  // A hair wider than the slice, so no gap shows between two mirror images
  const lap = Math.min(0.05, p.fine * 0.6);
  for (let i = 0; i < fold * 2; i++) {
    ctx.save();
    ctx.rotate(Math.floor((i + 1) / 2) * 2 * slice);
    if (i % 2) ctx.scale(1, -1);
    ctx.beginPath();
    ctx.moveTo(-lap, -lap);
    ctx.lineTo(Math.cos(slice) * 0.02, -lap);
    ctx.lineTo(1.02, -lap);
    ctx.arc(0, 0, 1.02, 0, slice);
    ctx.lineTo(Math.cos(slice) * 1.02 - Math.sin(slice) * lap, Math.sin(slice) * 1.02 + Math.cos(slice) * lap);
    ctx.lineTo(-Math.sin(slice) * lap - lap, Math.cos(slice) * lap);
    ctx.closePath();
    ctx.clip();
    for (const { far, angle, s, turn, draw } of inside) p.in(Math.cos(angle) * far, Math.sin(angle) * far, s, s, turn + turned, draw);
    ctx.restore();
  }
}

/** The same star when a view is only a few pixels wide: rings of petals and beads. */
function drawFarView(p: Pen, r: readonly number[], fold: number, look: Look, glass: string) {
  p.disc(0, 0, 1, glass);
  const color = (i: number) => look.strong[(i + Math.floor(r[0] * 7)) % look.strong.length];
  const rings = [[0.95, 0.2, 0.2, 0], [0.62, 0.34, 0.15, 0.5], [0.66, 0.1, 0.1, 0], [0.34, 0.26, 0.12, 0], [0.4, 0.07, 0.07, 0.5]] as const;
  rings.forEach(([far, long, wide, shift], ring) => {
    p.ctx.fillStyle = ring === 2 ? look.pale : color(ring);
    p.ctx.beginPath();
    for (let i = 0; i < fold; i++) {
      const t = ((i + shift) / fold) * TAU;
      p.ctx.moveTo(...spoke(t, far + long));
      p.ctx.ellipse(...spoke(t, far), long, wide * mix(0.8, 1.25, r[ring + 1]), t, 0, TAU);
    }
    p.ctx.fill();
  });
  p.disc(0, 0, 0.17, color(3));
}
const wrapAngle = (a: number) => a - Math.round(a / TAU) * TAU;

// ── Tubes and tools ──

/** A turned metal ring that shines in bands. */
function drawBezel(p: Pen, inner: number, outer: number, metal: string, look: Look) {
  const { ctx } = p;
  p.disc(0, 0, outer, metal, look.ink);
  const steps = outer / p.fine > 80 ? 64 : outer / p.fine > 24 ? 28 : 12;
  for (let i = 0; i < steps; i++) {
    const [a, b] = [(i / steps) * TAU, ((i + 1.15) / steps) * TAU];
    const t = (0.5 + 0.5 * Math.cos((a + 2.3) * 2)) ** 2 + 0.12 * Math.sin(a * 7);
    ctx.fillStyle = t > 0.4 ? lerpColor(metal, look.pale, Math.min(0.85, (t - 0.4) * 1.2)) : lerpColor(metal, look.ink, (0.4 - t) * 1.1);
    ctx.beginPath();
    ctx.arc(0, 0, outer, a, b);
    ctx.arc(0, 0, inner, b, a, true);
    ctx.fill();
  }
  p.ring(0, 0, mix(inner, outer, 0.55), lerpColor(metal, look.ink, 0.55), 0.012);
  p.ring(0, 0, inner, lerpColor(metal, look.ink, 0.75), 0.022);
}

/** Bands of light along a cylinder that lies from left to right. */
function roundOff(p: Pen, x0: number, x1: number, half: number, look: Look) {
  for (const [y0, y1, color, alpha] of [[-1, -0.78, look.ink, 0.16], [-0.66, -0.38, look.pale, 0.5], [-0.38, -0.24, look.pale, 0.22], [0.28, 0.6, look.ink, 0.14], [0.6, 1, look.ink, 0.34]] as const) {
    p.fill(box(x0, y0 * half, x1, y1 * half), withAlpha(color, alpha));
  }
}

function drawTube(p: Pen, r: readonly number[], a: string, b: string, look: Look) {
  const h = 0.33;
  const metal = r[0] < 0.7 ? look.brass : look.steel;
  const kind = Math.floor(r[1] * 5);
  const outline: Pt[] = [[-1.02, -0.15, 1], [-0.9, -0.17, 1], [-0.72, -h, 1], [1.02, -h, 1], [1.02, h, 1], [-0.72, h, 1], [-0.9, 0.17, 1], [-1.02, 0.15, 1]];
  p.fill(outline.map(([x, y]): Pt => [x + 0.05, y + 0.12, 1]), look.shade);
  // The body
  const ground = kind === 0 ? look.wood : kind === 1 ? metal : a;
  p.form(box(-0.7, -h, 0.72, h), ground);
  p.clip(box(-0.7, -h, 0.72, h), () => {
    if (kind === 0) {
      const dark = lerpColor(look.wood, look.ink, 0.36);
      for (let i = 0; i < 7; i++) {
        const y = -h + ((i + 0.5) / 7) * h * 2;
        const bend = (r[2 + (i % 5)] - 0.5) * 0.12;
        p.line([[-0.75, y], [-0.3, y + bend], [0.2, y - bend * 0.6], [0.75, y + bend * 0.4]], dark, 0.022);
      }
      p.oval(mix(-0.4, 0.4, r[3]), 0.05, 0.13, 0.05, 0.05, dark);
      p.oval(mix(-0.4, 0.4, r[3]), 0.05, 0.08, 0.024, 0.05, look.wood);
    } else if (kind === 1) {
      const dark = lerpColor(metal, look.ink, 0.5);
      for (const x of [-0.42, 0.44]) for (const d of [-0.03, 0.03]) p.fill(box(x + d - 0.01, -h, x + d + 0.01, h), dark);
      for (let i = 0; i < 5; i++) p.line([[-0.3 + i * 0.15, 0.2], [-0.22 + i * 0.15, -0.2], [-0.15 + i * 0.15, 0.2]], dark, 0.02);
    } else if (kind === 2) {
      for (let i = -5; i < 8; i++) p.fill([[i * 0.2, -h, 1], [i * 0.2 + 0.1, -h, 1], [i * 0.2 + 0.36, h, 1], [i * 0.2 + 0.26, h, 1]], b);
    } else if (kind === 3) {
      for (let j = 0; j < 3; j++) for (let i = 0; i < 7; i++) p.fill([[-0.7 + i * 0.22, -h + ((j + 1) * h * 2) / 3, 1], [-0.59 + i * 0.22, -h + (j * h * 2) / 3, 1], [-0.48 + i * 0.22, -h + ((j + 1) * h * 2) / 3, 1]], (i + j) % 2 ? b : lerpColor(a, look.pale, 0.6));
    } else {
      for (let j = 0; j < 3; j++) for (let i = 0; i < 6; i++) p.fill(starOf(5, 0.48, 0.08).map(([x, y, s]): Pt => [x - 0.6 + i * 0.25 + (j % 2) * 0.12, y - 0.22 + j * 0.22, s]), b);
    }
    roundOff(p, -0.72, 0.74, h, look);
  });
  // The chamber at the far end: glass with beads in it
  const chamber = box(0.72, -h, 0.92, h);
  p.form(chamber, lerpColor(look.pale, a, 0.15));
  p.clip(chamber, () => {
    for (let i = 0; i < 9; i++) p.in(0.75 + 0.14 * r[(i * 3) % 12], h - 0.07 - 0.07 * Math.floor(i / 2) - 0.03 * r[(i + 5) % 12], 0.06, 0.06, 0, (q) => drawPearl(q, look.strong[i % look.strong.length], a, look));
    p.fill(box(0.72, -h * 0.75, 0.92, -h * 0.5), withAlpha(look.pale, 0.75));
  });
  // Rims and the eyepiece
  const rim = (x0: number, x1: number, half: number) => {
    p.form([[x0, -half, 1], [x1, -half, 1], [x1 + 0.008, 0], [x1, half, 1], [x0, half, 1]], metal);
    roundOff(p, x0, x1, half, look);
  };
  rim(0.68, 0.74, h + 0.025);
  rim(0.9, 1.0, h + 0.035);
  p.form([[-0.92, -0.17, 1], [-0.7, -h, 1], [-0.7, h, 1], [-0.92, 0.17, 1]], metal);
  p.fill([[-0.92, -0.11, 1], [-0.7, -h * 0.62, 1], [-0.7, -h * 0.3, 1], [-0.92, -0.05, 1]], withAlpha(look.pale, 0.55));
  p.fill([[-0.92, 0.08, 1], [-0.7, h * 0.5, 1], [-0.7, h, 1], [-0.92, 0.17, 1]], withAlpha(look.ink, 0.32));
  rim(-0.72, -0.66, h + 0.02);
  rim(-1.02, -0.9, 0.18);
  p.oval(-1.02, 0, 0.035, 0.13, 0, lerpColor(look.ink, look.pale, 0.12));
}

/** A strip or a corner of mirror glass with a slanted edge. */
function drawMirror(p: Pen, r: readonly number[], look: Look, tint: string) {
  const outline: Pt[] = r[0] < 0.55 ? [[-1, -0.3, 1], [1, -0.3, 1], [1, 0.3, 1], [-1, 0.3, 1]] : [[-0.9, 0.62, 1], [0.05, -0.92, 1], [0.92, 0.58, 1]];
  const inner = outline.map(([x, y]): Pt => [x * (r[0] < 0.55 ? 0.94 : 0.8), y * (r[0] < 0.55 ? 0.78 : 0.8), 1]);
  const glass = lerpColor(look.steel, tint, 0.3);
  p.fill(outline.map(([x, y]): Pt => [x + 0.05, y + 0.1, 1]), look.shade);
  p.form(outline, lerpColor(glass, look.pale, 0.6));
  p.fill(inner, lerpColor(glass, look.ink, 0.12));
  p.clip(inner, () => {
    for (const [x, wide, alpha] of [[-0.62, 0.3, 0.7], [-0.2, 0.09, 0.5], [0.42, 0.42, 0.42]] as const) p.fill([[x, 1, 1], [x + 0.6, -1, 1], [x + 0.6 + wide, -1, 1], [x + wide, 1, 1]], withAlpha(look.pale, alpha));
  });
}

// scheme-mode: semantic — bg cloth, glass and beads from all foreground colours, brass and steel mixed from the palette
export const kaleidoscopeBeadChambers: PatternGenerator = {
  name: 'kaleidoscope-bead-chambers',
  displayName: 'Kaleidoscope Bead Chambers',
  description:
    'Looks through kaleidoscopes: beads, coloured glass, feathers, buttons and petals mirrored into stars with six, eight and ten points, between brass and wooden tubes, mirror strips and loose beads. Symmetry, toy, optical, mandala.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const viewSize = getParam(options, paramDefs, 'viewSize');
    const pieces = getParam(options, paramDefs, 'pieces');
    const turn = getParam(options, paramDefs, 'turn');
    const granularity = getParam(options, paramDefs, 'granularity') / viewSize;
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const seen = pictureTest(options, { unit });

    // ── Colours ──
    const { night, pale, ink, strong, hue } = readTones(bg, fgColors);
    const white = lerpColor(pale, '#ffffff', 0.4);
    const gold = hue(43, 0.55);
    const look: Look = {
      ink,
      pale: white,
      shade: withAlpha(ink, night ? 0.55 : 0.26),
      brass: gold,
      steel: lerpColor(lerpColor(pale, ink, 0.32), hue(215, 0.3), 0.08),
      wood: lerpColor(lerpColor(gold, hue(12, 0.35), 0.35), ink, 0.28),
      strong,
    };
    const cloth = night ? lerpColor(bg, pale, 0.04) : lerpColor(bg, gold, 0.07);

    ctx.save();
    ctx.fillStyle = cloth;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, 1 / unit, ink, 0.0014);

    // ── Cloth: triangles that mirror each other ──
    const [shiftX, shiftY, foldRoll] = rolls(place(0), 3);
    const [tw, th] = [0.24, 0.24 * Math.sin(Math.PI / 3)];
    const tint = (k: number) => lerpColor(cloth, [night ? pale : ink, strong[0], strong[1 % strong.length]][k], night ? 0.05 : 0.055);
    for (let j = Math.floor(-halfY / th - shiftY) - 1; j <= Math.ceil(halfY / th); j++) {
      for (let i = Math.floor(-halfX / tw - shiftX) - 2; i <= Math.ceil(halfX / tw) + 1; i++) {
        const [x, y] = [(i + shiftX + (j & 1) * 0.5) * tw, (j + shiftY) * th];
        pen.fill([[x, y + th, 1], [x + tw / 2, y, 1], [x + tw, y + th, 1]], tint(wrapIndex(i + (j & 1) + j, 3)));
        pen.fill([[x + tw / 2, y + th * 0.62, 1], [x + tw * 0.38, y + th * 0.86, 1], [x + tw * 0.62, y + th * 0.86, 1]], cloth);
      }
    }

    // ── Layout: views and tubes first, small things in what is left ──
    const toss = (tiers: { radius: number; jitter: number; fill?: number }[], gap: number, accept?: (x: number, y: number, r: number) => boolean) =>
      tossLayout(rand, { width, height, granularity, gap, tiers, accept: accept && ((x, y, r) => accept((x - width / 2) / unit, (y - height / 2) / unit, r / unit)) }).map((item) => ({
        ...item,
        x: (item.x - width / 2) / unit,
        y: (item.y - height / 2) / unit,
        r: item.r / unit,
        own: rolls(item.rand, 14),
      }));
    const large = toss([{ radius: 0.285, jitter: 0.06 }, { radius: 0.19, jitter: 0.08 }, { radius: 0.118, jitter: 0.1, fill: 0.9 }], 0.012);
    const free = (x: number, y: number, r: number) =>
      large.every((item) => {
        const [dx, dy] = [x - item.x, y - item.y];
        if (item.tier !== 1) return Math.hypot(dx, dy) > item.r + r;
        const along = clamp(dx * Math.cos(item.rotation) + dy * Math.sin(item.rotation), -item.r, item.r);
        return Math.hypot(dx - along * Math.cos(item.rotation), dy - along * Math.sin(item.rotation)) > item.r * 0.42 + r;
      });
    const small = toss([{ radius: 0.062, jitter: 0.15, fill: 0.85 }, { radius: 0.03, jitter: 0.25, fill: 0.9 }, { radius: 0.014, jitter: 0.25, fill: clamp(unit / 500, 0, 0.6) }], 0.007, free);

    for (const { x, y, r, tier, rotation, own } of small) {
      if (!seen(x, y, r * 1.3)) continue;
      const a = pick(strong, own[0]);
      const b = pick(withoutColor(strong, a), own[1]);
      if (tier === 0 && own[2] < 0.34) {
        pen.in(x, y, r * 1.1, r * 1.1, rotation, (p) => drawMirror(p, own.slice(3), look, a));
        continue;
      }
      if (r / pen.fine < 5) {
        pen.disc(x + r * 0.15, y + r * 0.2, r * 0.85, look.shade);
        pen.disc(x, y, r * 0.85, a);
        continue;
      }
      const draw = pick(tier === 0 ? [...LARGE, ...MIDDLE] : tier === 1 ? MIDDLE : SMALL, own[3]);
      pen.in(x + r * 0.12, y + r * 0.2, r * 0.8, r * 0.8, 0, (p) => p.oval(0, 0, 1, draw === drawBugle || LARGE.includes(draw) ? 0.45 : 0.95, rotation, look.shade));
      pen.in(x, y, r, r, draw === drawPearl || draw === drawFaceted ? 0 : rotation, (p) => draw(p, a, b, look));
    }

    for (const { x, y, r, tier, rotation, own } of large) {
      if (!seen(x, y, r * 1.25)) continue;
      if (tier === 1) {
        const a = pick(strong, own[0]);
        pen.in(x, y, r, r, rotation, (p) => drawTube(p, own.slice(1), a, pick(withoutColor(strong, a), own[1]), look));
        continue;
      }
      const spot = Math.floor(x / 0.31) + 2 * Math.floor(y / 0.31) + Math.floor(foldRoll * 3);
      const fold = tier === 0 ? [6, 8, 10][wrapIndex(spot, 3)] : own[2] < 0.6 ? 6 : 8;
      const metal = own[3] < 0.62 ? look.brass : own[3] < 0.82 ? look.steel : look.wood;
      pen.disc(x + r * 0.05, y + r * 0.09, r, look.shade);
      pen.in(x, y, r, r, 0, (p) => {
        drawBezel(p, 0.88, 1, metal, look);
        const px = (r * 0.88) / pen.fine;
        const glass = lerpColor(white, pick(strong, own[5]), 0.18);
        p.in(0, 0, 0.88, 0.88, own[6] * TAU, (q) => {
          if (px < 24) return drawFarView(q, own.slice(4), 6, look, glass);
          const things = fillChamber(forkPlaces(createRandom(Math.floor(own[4] * 4294967296))), look, pieces, clamp(90 / px, 1, 1.9));
          drawView(q, things, px < 60 ? 6 : fold, (turn + own[7]) * TAU, look, glass);
        });
        // The inside of the tube darkens the rim, and the lens throws back a window
        const dark = ctx.createRadialGradient(0, 0, 0.55, 0, 0, 0.88);
        dark.addColorStop(0, withAlpha(ink, 0));
        dark.addColorStop(1, withAlpha(ink, 0.42));
        ctx.fillStyle = dark;
        ctx.beginPath();
        ctx.arc(0, 0, 0.885, 0, TAU);
        ctx.fill();
        p.line([spoke(3.45, 0.76), spoke(3.8, 0.77), spoke(4.15, 0.76)], withAlpha(white, 0.7), 0.055);
        p.line([spoke(4.35, 0.76), spoke(4.45, 0.76)], withAlpha(white, 0.7), 0.055);
      });
    }
    ctx.restore();
  },
};
