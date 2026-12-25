import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cheeseSize', label: 'Cheese Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'holes', label: 'Holes (few small to many big)', min: 0.4, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mice', label: 'Busy Mice', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Depth on the counter and height above it, as they show in the picture. */
const [FLAT, TALL] = [0.56, 0.86];

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (c: Ctx) => void;
type Spot = readonly [number, number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const show = ([x, y, z]: Spot): Dot => [x, y * FLAT - z * TALL];

interface Colors {
  bg: string;
  light: string;
  dark: string;
  gold: string;
  orange: string;
  cream: string;
  white: string;
  rind: string;
  red: string;
  green: string;
  blue: string;
  violet: string;
  brown: string;
  grey: string;
  /** Boards, slates and flags */
  boards: string[];
  shirts: string[];
  shadow: string;
  /** Shade of a colour: richer than black where there is one hue only */
  deep: (color: string, share: number) => string;
}

function fill(ctx: Ctx, color: string, trace: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx);
  ctx.fill();
}
function stroke(ctx: Ctx, color: string, width: number, trace: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  trace(ctx);
  ctx.stroke();
}
const poly = (points: readonly Dot[]): Trace => (c) => {
  points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  c.closePath();
};
const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Trace => (c) => {
  c.moveTo(x + rx * Math.cos(turn), y + rx * Math.sin(turn));
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};
const path = (start: Dot, ...segments: readonly (readonly number[])[]): Trace => (c) => {
  c.moveTo(...start);
  for (const s of segments) {
    if (s.length === 6) c.bezierCurveTo(s[0], s[1], s[2], s[3], s[4], s[5]);
    else if (s.length === 4) c.quadraticCurveTo(s[0], s[1], s[2], s[3]);
    else c.lineTo(s[0], s[1]);
  }
};
const closed = (...args: Parameters<typeof path>): Trace => (c) => {
  path(...args)(c);
  c.closePath();
};
function at(ctx: Ctx, x: number, y: number, turn: number, size: number, draw: () => void, flip = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size * flip, size);
  draw();
  ctx.restore();
}

// ── Cheese as a solid with a flat top ───────────────────────────────────────

type Marks = 'holes' | 'veins' | 'ash' | 'herbs' | 'marble' | 'grain' | 'plain' | 'eyes';
type Skin = 'none' | 'bloom' | 'wax' | 'dots' | 'mould' | 'herbs' | 'cloth' | 'ash' | 'pepper';

interface Kind {
  paste: (c: Colors) => string;
  coat: (c: Colors) => string;
  marks: Marks;
  skin: Skin;
  /** Height for a radius of 1 */
  tall: number;
  /** Thickness of the rind that shows on a cut */
  rim: number;
  forms: readonly Form[];
}
type Form = 'wheel' | 'open' | 'wedge' | 'block' | 'half' | 'heart' | 'pyramid' | 'slices' | 'log' | 'ball' | 'pear';

const KINDS: readonly Kind[] = [
  // The one with the big holes, cut from a large block: holes on the top as well
  { paste: (c) => lerpColor(c.gold, c.light, 0.3), coat: (c) => lerpColor(c.gold, c.brown, 0.4), marks: 'holes', skin: 'none', tall: 0.72, rim: 0.05, forms: ['wedge', 'block', 'wedge', 'half', 'slices', 'wedge'] },
  { paste: (c) => lerpColor(c.white, c.gold, 0.12), coat: (c) => lerpColor(c.white, c.blue, 0.24), marks: 'veins', skin: 'mould', tall: 0.72, rim: 0.05, forms: ['open', 'wedge', 'half', 'open'] },
  { paste: (c) => lerpColor(c.gold, c.light, 0.52), coat: (c) => c.red, marks: 'eyes', skin: 'wax', tall: 0.6, rim: 0.045, forms: ['ball', 'open', 'ball'] },
  { paste: (c) => c.gold, coat: (c) => lerpColor(c.gold, c.orange, 0.65), marks: 'holes', skin: 'wax', tall: 0.5, rim: 0.05, forms: ['open', 'open', 'wheel'] },
  { paste: (c) => lerpColor(c.white, c.gold, 0.32), coat: (c) => lerpColor(c.brown, c.cream, 0.42), marks: 'ash', skin: 'cloth', tall: 0.48, rim: 0.06, forms: ['wedge', 'open', 'half'] },
  { paste: (c) => lerpColor(c.white, c.gold, 0.14), coat: (c) => lerpColor(c.green, c.white, 0.12), marks: 'herbs', skin: 'herbs', tall: 0.5, rim: 0.07, forms: ['log', 'open', 'wheel'] },
  { paste: (c) => lerpColor(c.white, c.gold, 0.42), coat: (c) => c.white, marks: 'plain', skin: 'bloom', tall: 0.3, rim: 0.055, forms: ['open', 'heart', 'wedge'] },
  { paste: (c) => c.orange, coat: (c) => c.deep(c.dark, 0.1), marks: 'grain', skin: 'wax', tall: 0.7, rim: 0.055, forms: ['block', 'open', 'wedge'] },
  { paste: (c) => lerpColor(c.green, c.white, 0.62), coat: (c) => lerpColor(c.green, c.dark, 0.25), marks: 'marble', skin: 'cloth', tall: 0.56, rim: 0.05, forms: ['wedge', 'open'] },
  { paste: (c) => c.white, coat: (c) => lerpColor(c.dark, c.white, 0.36), marks: 'plain', skin: 'ash', tall: 0.62, rim: 0.055, forms: ['pyramid', 'log', 'pyramid'] },
  { paste: (c) => lerpColor(c.gold, c.cream, 0.42), coat: (c) => lerpColor(c.brown, c.gold, 0.42), marks: 'grain', skin: 'dots', tall: 0.78, rim: 0.07, forms: ['wedge', 'open', 'half'] },
  { paste: (c) => lerpColor(c.white, c.gold, 0.2), coat: (c) => c.violet, marks: 'eyes', skin: 'wax', tall: 0.44, rim: 0.045, forms: ['open', 'wheel', 'pear'] },
];

/** Order in which sorts follow one another on the counter: every second one has the big holes. */
const DEAL = [0, 1, 3, 2, 0, 4, 0, 6, 3, 7, 0, 5, 3, 9, 0, 8, 3, 10, 0, 11];

interface Face {
  origin: Spot;
  /** Unit vectors along the face */
  u: Spot;
  v: Spot;
  outline: Dot[];
  /** 0 is lit, 1 is in the shade */
  shade: number;
  top: boolean;
}
interface Hole {
  x: number;
  y: number;
  z: number;
  r: number;
}

class Maker {
  constructor(
    readonly ctx: Ctx,
    readonly c: Colors,
    /** One screen pixel in drawing units */
    readonly px: number,
    readonly holes: number,
    readonly own: Rand,
  ) {}

  wide(width: number, pixels = 0.8) {
    return Math.max(width, this.px * pixels);
  }

  onFace(face: Face, draw: () => void) {
    const { ctx } = this;
    const [ox, oy] = show(face.origin);
    const [ux, uy] = show(face.u);
    const [vx, vy] = show(face.v);
    ctx.save();
    ctx.transform(ux, uy, vx, vy, ox, oy);
    ctx.beginPath();
    poly(face.outline)(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }

  /** Cut balls: each shows on every face it breaks through. */
  drawHoles(face: Face, holes: readonly Hole[], color: string) {
    const { ctx, c } = this;
    const [ux, uy, uz] = face.u;
    const [vx, vy, vz] = face.v;
    const normal: Spot = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    for (const hole of holes) {
      const d: Spot = [hole.x - face.origin[0], hole.y - face.origin[1], hole.z - face.origin[2]];
      const off = d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2];
      if (Math.abs(off) >= hole.r * 0.94) continue;
      const r = Math.sqrt(hole.r * hole.r - off * off);
      const a = d[0] * ux + d[1] * uy + d[2] * uz;
      const b = d[0] * vx + d[1] * vy + d[2] * vz;
      if (r < this.px * 0.7) continue;
      // The light comes from the upper left, so the far inner wall on the right catches it.
      const down = face.top ? 1 : -1;
      fill(ctx, c.deep(color, 0.42), oval(a, b, r));
      ctx.save();
      ctx.beginPath();
      oval(a, b, r)(ctx);
      ctx.clip();
      fill(ctx, c.deep(color, 0.24), oval(a + r * 0.3, b + down * r * 0.34, r * 0.98));
      fill(ctx, c.deep(color, 0.1), oval(a + r * 0.62, b + down * r * 0.66, r * 0.86));
      ctx.restore();
      if (r > this.px * 5) {
        stroke(ctx, lerpColor(color, c.white, 0.62), this.wide(r * 0.09, 0.7), (p) => p.arc(a, b, r * 1.03, down > 0 ? 0.05 : -1.5, down > 0 ? 1.5 : -0.05));
      }
    }
  }

  /** What the inside of a cheese looks like on one face */
  paste(face: Face, kind: Kind, color: string, holes: readonly Hole[], tall: number) {
    const { ctx, c, own, px } = this;
    const xs = face.outline.map((dot) => dot[0]);
    const ys = face.outline.map((dot) => dot[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const spots = rolls(own, 60);
    const spot = (i: number): Dot => [mix(x0, x1, spots[(i * 2) % 60]), mix(y0, y1, spots[(i * 2 + 1) % 60])];
    const clear = px < 0.03;
    if (kind.marks === 'holes' || kind.marks === 'eyes') this.drawHoles(face, holes, color);
    if (kind.marks === 'veins') {
      const mould = lerpColor(c.blue, c.dark, 0.2);
      ctx.lineCap = 'round';
      const steps = Math.round((x1 - x0) / 0.2);
      for (let i = 0; i < steps + 3; i++) {
        const [x, y] = [mix(x0, x1, (i + spots[i]) / (steps + 3)), mix(y0, y1, 0.12 + 0.76 * spots[i + 20])];
        const [a, b] = [(spots[i + 10] - 0.5) * 0.7, (spots[i + 30] - 0.5) * 0.6];
        stroke(ctx, withAlpha(mould, 0.5), this.wide(0.03, 0.9), path([x, y], [x + a * 0.4, y + b, x + a, y + b * 0.4], [x + a * 1.5, y - b * 0.3, x + a * 1.9, y + b * 0.5]));
        for (let k = 0; k < 3; k++) {
          const t = k / 2;
          fill(ctx, k === 1 ? mould : lerpColor(mould, color, 0.3), oval(x + a * t * 1.4, y + b * 0.55 * Math.sin(t * 3 + 0.4), 0.045 + 0.06 * spots[(i + k * 7) % 60], 0.03 + 0.035 * spots[(i + k * 5) % 60], a * 5));
        }
      }
    } else if (kind.marks === 'ash' && !face.top) {
      stroke(ctx, lerpColor(c.dark, c.blue, 0.24), this.wide(0.05, 1.4), (p) => {
        p.moveTo(x0, tall * 0.5);
        for (let i = 1; i <= 8; i++) p.lineTo(mix(x0, x1, i / 8), tall * (0.5 + (spots[i] - 0.5) * 0.09));
      });
      for (let i = 0; i < 5; i++) fill(ctx, c.deep(color, 0.16), oval(...spot(i + 9), 0.035, 0.018));
    } else if (kind.marks === 'marble') {
      ctx.lineCap = 'round';
      for (let i = 0; i < 9; i++) {
        const [x, y] = spot(i);
        const [a, b] = [0.2 + spots[i + 20] * 0.3, (spots[i + 30] - 0.5) * 0.4];
        stroke(ctx, lerpColor(c.green, color, i % 3 ? 0.15 : 0.5), this.wide(0.045, 1), path([x - a, y], [x - a * 0.3, y + b, x + a * 0.3, y - b, x + a, y + b * 0.4]));
      }
    } else if (kind.marks === 'herbs' && clear) {
      for (let i = 0; i < 30; i++) fill(ctx, i % 4 ? c.green : c.red, oval(...spot(i), 0.03, 0.014, spots[i] * 6));
    } else if (kind.marks === 'grain' && clear) {
      // Crumbly break: small facets
      for (let i = 0; i < 16; i++) {
        const [x, y] = spot(i);
        const s = 0.04 + spots[i + 25] * 0.07;
        fill(ctx, i % 2 ? c.deep(color, 0.11) : lerpColor(color, c.white, 0.34), poly([[x - s, y], [x, y - s * 0.6], [x + s, y + s * 0.2]]));
      }
    } else if (kind.marks === 'plain' && clear && !face.top) {
      fill(ctx, lerpColor(color, c.white, 0.4), (p) => p.rect(x0, tall * 0.2, x1 - x0, tall * 0.16));
      for (let i = 0; i < 4; i++) fill(ctx, c.deep(color, 0.14), oval(...spot(i), 0.03, 0.017));
    }
  }

  /** What the outside looks like, drawn on the top */
  skinTop(kind: Kind, coat: string, r: number, seal: number) {
    const { ctx, c, own, px } = this;
    const spots = rolls(own, 60);
    const place = (i: number, far = 0.92): Dot => {
      const [a, d] = [spots[i % 60] * TAU, Math.sqrt(spots[(i + 23) % 60]) * r * far];
      return [Math.cos(a) * d, Math.sin(a) * d];
    };
    if (kind.skin === 'wax') {
      // Soft gleam along the back edge, and a paper seal
      stroke(ctx, lerpColor(coat, c.light, 0.34), this.wide(0.05), (p) => p.arc(0, 0, r * 0.87, Math.PI * 1.02, Math.PI * 1.52));
      stroke(ctx, lerpColor(coat, c.light, 0.34), this.wide(0.05), (p) => p.arc(0, 0, r * 0.87, Math.PI * 1.6, Math.PI * 1.68));
      if (seal > 0.35) {
        const paper = contrastingColor(coat, [c.white, c.gold, c.dark], 1.5);
        const mark = contrastingColor(paper, [coat, c.dark, c.red], 1.7);
        const star = (count: number, out: number, into: number): Trace => (p) => {
          for (let i = 0; i < count * 2; i++) {
            const a = (i / count) * Math.PI - Math.PI / 2;
            const d = i % 2 ? into : out;
            if (i) p.lineTo(Math.cos(a) * d, Math.sin(a) * d);
            else p.moveTo(Math.cos(a) * d, Math.sin(a) * d);
          }
          p.closePath();
        };
        fill(ctx, paper, star(18, r * 0.56, r * 0.5));
        stroke(ctx, mark, this.wide(0.03), oval(0, 0, r * 0.41));
        fill(ctx, mark, seal > 0.68 ? star(6, r * 0.3, r * 0.13) : path([-0.26 * r, 0.14 * r], [-0.2 * r, -0.12 * r, 0.24 * r, -0.2 * r], [0.24 * r, 0.14 * r]));
      }
    } else if (kind.skin === 'bloom') {
      for (let i = 0; i < 9; i++) fill(ctx, withAlpha(lerpColor(c.brown, c.gold, 0.4), 0.16), oval(...place(i), 0.1 + spots[i + 9] * 0.12, 0.05, spots[i] * 3));
      stroke(ctx, lerpColor(coat, c.brown, 0.16), this.wide(0.02), (p) => {
        for (const y of [-0.5, -0.18, 0.14, 0.46]) {
          p.moveTo(-r, y * r);
          p.lineTo(r, y * r);
        }
      });
    } else if (kind.skin === 'cloth') {
      stroke(ctx, c.deep(coat, 0.13), this.wide(0.022), (p) => {
        for (let i = -3; i <= 3; i++) {
          p.moveTo(-r, i * 0.27 * r);
          p.lineTo(r, i * 0.27 * r + 0.06);
          p.moveTo(i * 0.27 * r, -r);
          p.lineTo(i * 0.27 * r + 0.04, r);
        }
      });
    } else if (kind.skin !== 'none' && px < 0.04) {
      const tones = {
        mould: [lerpColor(c.blue, coat, 0.35), lerpColor(c.white, coat, 0.2), lerpColor(c.brown, coat, 0.6)],
        dots: [c.deep(coat, 0.2), c.deep(coat, 0.2), lerpColor(coat, c.light, 0.2)],
        herbs: [lerpColor(c.green, c.dark, 0.35), lerpColor(c.green, c.white, 0.42), c.red],
        ash: [lerpColor(coat, c.white, 0.5), lerpColor(coat, c.dark, 0.4), lerpColor(coat, c.white, 0.26)],
        pepper: [c.dark, c.dark, c.red],
      }[kind.skin];
      const count = kind.skin === 'herbs' ? 56 : 26;
      const [rx, ry] = kind.skin === 'herbs' ? [0.06, 0.024] : [0.045, 0.034];
      for (let i = 0; i < count; i++) fill(ctx, tones[i % 5 === 4 ? 2 : i % 2], oval(...place(i * 3 + 1), rx, ry, spots[i] * 6));
    }
  }

  /** The outside on the round wall, for angles between the visible ends */
  skinWall(kind: Kind, coat: string, r: number, start: number, end: number, tall: number) {
    const { ctx, c, px } = this;
    const [from, to] = [start + 0.05, end - 0.05];
    const band = (z: number): Trace => (p) => {
      for (let i = 0; i <= 24; i++) p.lineTo(...show([Math.cos(mix(from, to, i / 24)) * r, Math.sin(mix(from, to, i / 24)) * r, z]));
    };
    ctx.lineCap = 'butt';
    if (kind.skin === 'wax') stroke(ctx, lerpColor(coat, c.light, 0.3), this.wide(0.035), band(tall * 0.86));
    if (kind.skin === 'cloth') for (const z of [0.3, 0.68]) stroke(ctx, c.deep(coat, 0.2), this.wide(0.028), band(tall * z));
    if (kind.skin === 'mould') stroke(ctx, lerpColor(c.blue, coat, 0.4), this.wide(0.06), band(tall * 0.3));
    if (kind.skin === 'dots' && px < 0.03) {
      // Stippled letters that say nothing
      for (let i = 1; i < 34; i++) {
        const a = mix(from, to, i / 34);
        for (const z of [0.28, 0.44, 0.6, 0.76]) {
          if ((i * 7 + Math.round(z * 25) * 5) % 5 < 2) continue;
          fill(ctx, c.deep(coat, 0.36), oval(...show([Math.cos(a) * r, Math.sin(a) * r, tall * z]), 0.02, 0.022));
        }
      }
    }
    if (kind.skin === 'herbs' && px < 0.04) {
      for (let i = 0; i < 44; i++) {
        const a = mix(from, to, (i * 0.618) % 1);
        fill(ctx, i % 6 === 5 ? c.red : lerpColor(c.green, i % 2 ? c.dark : c.white, 0.36), oval(...show([Math.cos(a) * r, Math.sin(a) * r, tall * ((i * 0.37) % 1)]), 0.045, 0.02, i * 1.3));
      }
    }
  }

  shadow(outline: readonly Dot[], tall: number) {
    const reach = Math.min(0.3, 0.1 + tall * 0.2);
    for (const [far, alpha] of [[reach, 0.2], [reach * 0.5, 0.2]] as const) {
      fill(this.ctx, withAlpha(this.c.shadow, alpha), poly(outline.map(([x, y]) => show([x + far, y + far * 0.6, 0]))));
    }
  }

  /** Slice of a round cheese between two angles, with the cuts towards us where they are. */
  sector(kind: Kind, from: number, to: number, options: { r?: number; tall?: number; skinned?: boolean; seal?: number; dx?: number; dy?: number } = {}) {
    const { ctx, c } = this;
    const { r = 1, tall = kind.tall, skinned = kind.skin !== 'none', seal = 0 } = options;
    const [paste, coat] = [kind.paste(c), kind.coat(c)];
    const whole = to - from >= TAU - 0.01;
    const steps = Math.max(6, Math.ceil((to - from) / 0.12));
    const rim: Dot[] = Array.from({ length: steps + 1 }, (_, i) => [Math.cos(mix(from, to, i / steps)) * r, Math.sin(mix(from, to, i / steps)) * r]);
    const outline: Dot[] = whole ? rim : [[0, 0], ...rim];
    this.shadow(outline, tall);

    // Balls of air anywhere in the cheese; the top and the cuts slice through them.
    const count = kind.marks === 'eyes' ? 26 : 44;
    const spots = rolls(this.own, count * 4);
    const holes: Hole[] = [];
    const scale = kind.marks === 'eyes' ? 0.055 : 0.2;
    for (let i = 0; i < count; i++) {
      const [a, b, z, big] = spots.slice(i * 4, i * 4 + 4);
      const hr = scale * (0.35 + 0.65 * big * big + (i < 5 ? 0.35 : 0)) * (0.4 + 0.6 * this.holes) * r;
      // A third of them sit right on a cut, where they show best
      const edge = i % 3;
      const angle = edge === 0 ? from + a * 0.1 : edge === 1 ? to - a * 0.1 : mix(from, to, a);
      const d = Math.sqrt(0.03 + b * 0.8) * r;
      const spot = { x: Math.cos(angle) * d, y: Math.sin(angle) * d, z: edge === 2 && !skinned ? tall + (z - 0.6) * 0.1 : tall * (0.14 + 0.8 * z), r: hr };
      if (i / count > 0.2 + this.holes * 0.6) continue;
      if (holes.some((h) => Math.hypot(h.x - spot.x, h.y - spot.y, h.z - spot.z) < (h.r + spot.r) * 1.06)) continue;
      holes.push(spot);
    }

    // Round wall: the part that faces us, light from the left
    const wall = (start: number, end: number) => {
      const n = Math.max(1, Math.ceil((end - start) / 0.13));
      for (let i = 0; i < n; i++) {
        const [a, b] = [mix(start, end, i / n), mix(start, end, (i + 1) / n)];
        const lit = 0.5 + 0.5 * Math.cos((a + b) / 2 - Math.PI * 0.72);
        const tone = c.deep(coat, 0.36 - 0.26 * lit);
        const quad = poly([show([Math.cos(a) * r, Math.sin(a) * r, 0]), show([Math.cos(b) * r, Math.sin(b) * r, 0]), show([Math.cos(b) * r, Math.sin(b) * r, tall]), show([Math.cos(a) * r, Math.sin(a) * r, tall])]);
        fill(ctx, tone, quad);
        ctx.lineJoin = 'round';
        stroke(ctx, tone, this.wide(0.012, 0.6), quad);
      }
      this.skinWall(kind, coat, r, start, end, tall);
    };
    const visible: Dot[] = [];
    for (const turn of [-TAU, 0, TAU]) {
      const [a, b] = [Math.max(from, turn), Math.min(to, turn + Math.PI)];
      if (b - a > 0.02) visible.push([a, b]);
    }
    // Half a wheel has one long cut
    const half = Math.abs(to - from - Math.PI) < 0.01;
    const cuts: { angle: number; side: number; depth: number }[] = whole
      ? []
      : half
        ? [{ angle: from, side: -1, depth: 0 }]
        : [{ angle: from, side: -1, depth: 0 }, { angle: to, side: 1, depth: 0 }].filter(({ angle, side }) => Math.cos(angle) * side > 0.02).map((cut) => ({ ...cut, depth: Math.sin(cut.angle) }));
    const cutFace = ({ angle, side }: { angle: number; side: number }) => {
      // Run along the face so that the reader's left is the start
      const dir: Dot = [Math.cos(angle), Math.sin(angle)];
      const outward = dir[0] > 0;
      const long = half ? r * 2 : r;
      const face: Face = {
        origin: outward ? [0, 0, 0] : [dir[0] * r, dir[1] * r, 0],
        u: outward ? [dir[0], dir[1], 0] : [-dir[0], -dir[1], 0],
        v: [0, 0, 1],
        outline: [[0, 0], [long, 0], [long, tall], [0, tall]],
        shade: 0.5 + 0.5 * dir[1] * side,
        top: false,
      };
      const tone = c.deep(paste, 0.04 + 0.13 * face.shade);
      this.onFace(face, () => {
        fill(ctx, tone, poly(face.outline));
        this.paste(face, kind, tone, holes, tall);
        const edge = kind.rim;
        const rind = kind.skin === 'none' ? lerpColor(coat, paste, 0.2) : coat;
        fill(ctx, rind, (p) => {
          p.rect(outward ? r - edge * 1.3 : 0, 0, edge * 1.3, tall);
          if (half) p.rect(long - edge * 1.3, 0, edge * 1.3, tall);
          if (skinned) {
            p.rect(0, 0, long, edge);
            p.rect(0, tall - edge, long, edge);
          }
        });
      });
    };
    const order = [
      ...visible.map(([a, b]) => ({ depth: Math.sin((a + b) / 2) * (b - a > 2.4 ? 2 : 1), draw: () => wall(a, b) })),
      ...cuts.map((cut) => ({ depth: cut.depth * 0.5, draw: () => cutFace(cut) })),
    ].sort((a, b) => a.depth - b.depth);
    order.forEach(({ draw }) => draw());

    const top: Face = { origin: [0, 0, tall], u: [1, 0, 0], v: [0, 1, 0], outline, shade: 0, top: true };
    const color = skinned ? coat : paste;
    this.onFace(top, () => {
      fill(ctx, color, poly(outline));
      if (skinned) this.skinTop(kind, color, r, seal);
      else {
        this.paste(top, kind, color, holes, tall);
        stroke(ctx, lerpColor(coat, paste, 0.2), kind.rim * 1.6, (p) => p.arc(0, 0, r, from, to));
      }
    });
    // Bright line where the top turns into a cut
    ctx.lineCap = 'round';
    if (this.px < 0.05) {
      stroke(ctx, lerpColor(color, c.white, 0.5), this.wide(0.018, 0.7), (p) => {
        for (const { angle } of cuts) {
          p.moveTo(...show(half ? [-Math.cos(angle) * r, -Math.sin(angle) * r, tall] : [0, 0, tall]));
          p.lineTo(...show([Math.cos(angle) * r, Math.sin(angle) * r, tall]));
        }
      });
    }
    return holes;
  }

  /** Straight-sided piece on a four-cornered base, turned by `turn`; `lean` pulls the top in. */
  block(kind: Kind, halfX: number, halfY: number, tall: number, turn: number, lean = 1) {
    const { ctx, c } = this;
    const [paste, coat] = [kind.paste(c), kind.coat(c)];
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const corner = (x: number, y: number, s = 1): Dot => [(x * halfX * cos - y * halfY * sin) * s, (x * halfX * sin + y * halfY * cos) * s];
    const base = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    this.shadow(base, tall);
    const spots = rolls(this.own, 160);
    const holes: Hole[] = [];
    for (let i = 0; i < 40; i++) {
      const [a, b, z, big] = spots.slice(i * 4, i * 4 + 4);
      const side = i % 4;
      const [x, y] = side === 0 ? [a * 2 - 1, 1] : side === 1 ? [1, a * 2 - 1] : side === 2 ? [-1, a * 2 - 1] : [a * 2 - 1, b * 2 - 1];
      const [hx, hy] = corner(x * 0.96, y * 0.96);
      const spot = { x: hx, y: hy, z: side === 3 ? tall : tall * (0.1 + 0.9 * z), r: 0.17 * (0.35 + 0.65 * big * big + (i < 6 ? 0.35 : 0)) * (0.4 + 0.6 * this.holes) };
      if (i / 40 > 0.2 + this.holes * 0.6) continue;
      if (holes.some((h) => Math.hypot(h.x - spot.x, h.y - spot.y, h.z - spot.z) < (h.r + spot.r) * 1.06)) continue;
      holes.push(spot);
    }
    const waxed = kind.skin !== 'none';
    const sides = base
      .map((from, i) => ({ from, to: base[(i + 1) % 4] }))
      .filter(({ from, to }) => to[0] < from[0] - 0.02)
      .sort((p, q) => p.from[1] + p.to[1] - q.from[1] - q.to[1]);
    for (const { from, to } of sides) {
      const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const u: Spot = [(from[0] - to[0]) / long, (from[1] - to[1]) / long, 0];
      const inset = (long * (1 - lean)) / 2;
      const outline: Dot[] = [[0, 0], [long, 0], [long - inset, tall], [inset, tall]];
      const middle: Dot = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
      const v: Spot = lean < 1 ? [(-middle[0] * (1 - lean)) / tall, (-middle[1] * (1 - lean)) / tall, 1] : [0, 0, 1];
      const shade = 0.5 + 0.5 * u[1];
      const face: Face = { origin: [to[0], to[1], 0], u, v, outline, shade: 1 - shade, top: false };
      const tone = c.deep(lean === 1 ? paste : coat, 0.05 + 0.22 * (1 - shade));
      this.onFace(face, () => {
        fill(ctx, tone, poly(outline));
        if (lean === 1) {
          this.paste(face, kind, tone, holes, tall);
          if (waxed) stroke(ctx, coat, kind.rim * 2, poly(outline));
        } else if (this.px < 0.04) {
          const dots = rolls(this.own, 40);
          for (let k = 0; k < 20; k++) fill(ctx, lerpColor(tone, k % 2 ? c.white : c.dark, 0.3), oval(dots[k] * long, dots[k + 20] * tall, 0.03, 0.024));
        }
      });
    }
    const roof = [corner(-1, -1, lean), corner(1, -1, lean), corner(1, 1, lean), corner(-1, 1, lean)];
    const top: Face = { origin: [0, 0, tall], u: [1, 0, 0], v: [0, 1, 0], outline: roof, shade: 0, top: true };
    const color = waxed ? lerpColor(coat, c.light, 0.08) : paste;
    this.onFace(top, () => {
      fill(ctx, color, poly(roof));
      if (waxed) this.skinTop(kind, color, Math.min(halfX, halfY) * lean, 0);
      else this.paste(top, kind, color, holes, tall);
    });
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (this.px < 0.05) stroke(ctx, lerpColor(color, c.white, 0.5), this.wide(0.018, 0.7), (p) => {
      const rim = roof.map(([x, y]) => show([x, y, tall]));
      const left = rim.reduce((best, dot) => (dot[0] < best[0] ? dot : best));
      const right = rim.reduce((best, dot) => (dot[0] > best[0] ? dot : best));
      const front = rim.reduce((best, dot) => (dot[1] > best[1] ? dot : best));
      p.moveTo(...left);
      p.lineTo(...front);
      p.lineTo(...right);
    });
  }

  /** Lying roll with its cut end towards us and slices that have come off */
  log(kind: Kind) {
    const { ctx, c } = this;
    const [paste, coat] = [kind.paste(c), kind.coat(c)];
    const r = 0.42;
    const [dx, dy] = [0.86, -0.34];
    const spots = rolls(this.own, 90);
    const middle = -r * TALL;
    fill(ctx, withAlpha(c.shadow, 0.3), closed([-0.6, 0.36], [0.9, -0.3], [1.16, -0.06], [0.0, 0.62], [-0.4, 0.62]));
    const end = (x: number, y: number, face: string): void => {
      fill(ctx, coat, oval(x, y, r * 0.8, r));
      fill(ctx, face, oval(x, y, r * 0.8 - 0.05, r - 0.055));
    };
    const [sx, sy] = [-0.24, middle + 0.24];
    // Body between the far end and the cut
    const body: Trace = (p) => {
      p.moveTo(sx - 0.06, sy - r);
      p.lineTo(sx + dx - 0.06, sy + dy - r);
      p.bezierCurveTo(sx + dx + 0.46, sy + dy - r, sx + dx + 0.42, sy + dy + r * 0.9, sx + dx + 0.06, sy + dy + r);
      p.lineTo(sx + 0.06, sy + r);
      p.closePath();
    };
    fill(ctx, c.deep(coat, 0.26), body);
    ctx.save();
    ctx.beginPath();
    body(ctx);
    ctx.clip();
    fill(ctx, coat, closed([sx - 0.4, sy - r * 1.2], [sx + dx + 0.4, sy + dy - r * 1.4], [sx + dx + 0.5, sy + dy + r * 0.1], [sx, sy + r * 0.34]));
    if (this.px < 0.04) {
      for (let i = 0; i < 64; i++) {
        const [t, h] = [spots[i], spots[(i + 31) % 90] * 2 - 1];
        const tone = kind.skin === 'herbs' ? (i % 7 === 6 ? c.red : lerpColor(c.green, i % 2 ? c.dark : c.white, 0.4)) : lerpColor(coat, i % 2 ? c.white : c.dark, 0.4);
        fill(ctx, tone, oval(sx + dx * t * 1.3 + 0.2, sy + dy * t * 1.3 + h * r, 0.05, 0.022, i));
      }
    }
    ctx.restore();
    end(sx, sy, paste);
    const face = (x: number, y: number) => {
      ctx.save();
      ctx.beginPath();
      oval(x, y, r * 0.72, r * 0.86)(ctx);
      ctx.clip();
      if (this.px < 0.04) for (let i = 0; i < 12; i++) fill(ctx, kind.marks === 'herbs' ? (i % 3 ? c.green : c.red) : c.deep(paste, 0.12), oval(x + (spots[i + 40] - 0.5) * 0.6, y + (spots[i + 60] - 0.5) * 0.7, 0.03, 0.016, i));
      fill(ctx, withAlpha(c.white, 0.5), oval(x - 0.1, y - 0.16, 0.15, 0.1, -0.6));
      ctx.restore();
    };
    face(sx, sy);
    // Fallen slices
    for (const [x, y, k] of [[-0.56, 0.06, 0], [-0.86, 0.3, 1]] as const) {
      fill(ctx, withAlpha(c.shadow, 0.28), oval(x + 0.08, y + 0.1, r * 0.98, r * 0.56));
      fill(ctx, c.deep(coat, 0.18), oval(x, y + 0.07, r * 0.96, r * 0.54));
      fill(ctx, coat, oval(x, y, r * 0.96, r * 0.54));
      fill(ctx, paste, oval(x, y, r * 0.96 - 0.055, r * 0.54 - 0.045));
      if (this.px < 0.04) for (let i = 0; i < 8; i++) fill(ctx, kind.marks === 'herbs' ? (i % 3 ? c.green : c.red) : c.deep(paste, 0.12), oval(x + (spots[i + k * 9] - 0.5) * 0.5, y + (spots[i + 20 + k * 9] - 0.5) * 0.3, 0.03, 0.016, i));
    }
  }

  /** Waxed ball with a wedge taken out, or a pear on a string */
  ball(kind: Kind, pear: boolean) {
    const { ctx, c } = this;
    const [paste, coat] = [kind.paste(c), kind.coat(c)];
    const r = 0.8;
    const y = -0.5;
    fill(ctx, withAlpha(c.shadow, 0.32), oval(0.2, 0.2, 0.86, 0.34));
    const body: Trace = pear
      ? closed([-0.16, y - 0.86], [-0.2, y - 0.5, -0.8, y - 0.36, -0.8, y + 0.14], [-0.8, y + 0.92, 0.8, y + 0.92, 0.8, y + 0.14], [0.8, y - 0.36, 0.2, y - 0.5, 0.16, y - 0.86])
      : oval(0, y, r, r * 0.95);
    if (pear) {
      ctx.lineCap = 'round';
      stroke(ctx, lerpColor(c.brown, c.cream, 0.35), this.wide(0.055), (p) => {
        p.moveTo(-0.1, y - 0.6);
        p.bezierCurveTo(-0.5, y - 1.3, 0.5, y - 1.3, 0.12, y - 0.6);
      });
    }
    fill(ctx, c.deep(coat, 0.32), body);
    ctx.save();
    ctx.beginPath();
    body(ctx);
    ctx.clip();
    fill(ctx, coat, oval(-0.16, y - 0.14, r * 0.98, r * 0.96));
    fill(ctx, lerpColor(coat, c.light, 0.16), oval(-0.32, y - 0.32, r * 0.56, r * 0.5));
    if (pear) stroke(ctx, c.deep(coat, 0.35), this.wide(0.045), path([-0.4, y - 0.5], [0, y - 0.36, 0.4, y - 0.5]));
    ctx.restore();
    ctx.lineCap = 'round';
    stroke(ctx, lerpColor(coat, c.white, 0.7), this.wide(0.055), (p) => p.arc(-0.02, y, r * 0.78, Math.PI * 1.08, Math.PI * 1.3));
    if (pear) return;
    // The wedge that is gone: two cut faces that meet in the middle
    const rim = kind.rim;
    const [tx, ty] = [0.12, y - 0.24];
    const left: Trace = closed([tx, ty], [-0.24, y - 0.02, -0.26, y + 0.5, -0.12, y + 0.75], [0.1, y + 0.62], [tx + 0.05, y + 0.3]);
    const right: Trace = closed([tx, ty], [0.5, y - 0.3, 0.74, y - 0.1, 0.8, y + 0.02], [0.78, y + 0.36, 0.5, y + 0.56], [0.36, y + 0.5, tx + 0.04, y + 0.34]);
    const gone: Trace = closed([tx, ty], [-0.24, y - 0.02, -0.26, y + 0.5, -0.12, y + 0.77], [0.3, y + 0.82, 0.72, y + 0.62, 0.8, y + 0.02], [0.74, y - 0.1, 0.5, y - 0.3, tx, ty]);
    fill(ctx, coat, gone);
    fill(ctx, c.deep(paste, 0.16), left);
    fill(ctx, paste, right);
    const spots = rolls(this.own, 40);
    for (const [shape, tone, ox, oy, w, h] of [[left, c.deep(paste, 0.16), -0.16, y - 0.02, 0.3, 0.7], [right, paste, 0.16, y - 0.18, 0.6, 0.6]] as const) {
      ctx.save();
      ctx.beginPath();
      shape(ctx);
      ctx.clip();
      for (let i = 0; i < 7; i++) {
        const [hx, hy, hr] = [ox + spots[i] * w, oy + spots[i + 10] * h, (0.03 + spots[i + 20] * 0.045) * (0.5 + this.holes * 0.5)];
        if (hr < this.px * 0.8) continue;
        fill(ctx, c.deep(tone, 0.34), oval(hx, hy, hr, hr * 1.1));
        fill(ctx, c.deep(tone, 0.13), oval(hx + hr * 0.24, hy + hr * 0.26, hr * 0.7, hr * 0.78));
      }
      stroke(ctx, coat, rim * 1.7, shape);
      ctx.restore();
    }
    stroke(ctx, lerpColor(paste, c.white, 0.5), this.wide(0.02, 0.7), path([tx, ty + 0.04], [tx + 0.02, y + 0.1, tx + 0.03, y + 0.32]));
  }

  heart(kind: Kind) {
    const { ctx, c } = this;
    const coat = kind.coat(c);
    const shape: Trace = closed([0, 0.8], [-0.5, 0.4, -1.0, 0.1, -0.94, -0.34], [-0.86, -0.8, -0.2, -0.82, 0, -0.36], [0.2, -0.82, 0.86, -0.8, 0.94, -0.34], [1.0, 0.1, 0.5, 0.4, 0, 0.8]);
    const layer = (color: string, dy: number, dx = 0) => {
      ctx.save();
      ctx.translate(dx, dy);
      ctx.scale(1, 0.74);
      fill(ctx, color, shape);
      ctx.restore();
    };
    layer(withAlpha(c.shadow, 0.3), 0.2, 0.12);
    for (let i = 6; i >= 1; i--) layer(c.deep(coat, 0.22), i * 0.034);
    layer(coat, -0.02);
    ctx.save();
    ctx.scale(1, 0.74);
    ctx.beginPath();
    shape(ctx);
    ctx.clip();
    const spots = rolls(this.own, 40);
    for (let i = 0; i < 12; i++) fill(ctx, withAlpha(lerpColor(c.brown, c.gold, 0.4), 0.17), oval((spots[i] - 0.5) * 1.6, (spots[i + 15] - 0.5) * 1.3, 0.13, 0.06, spots[i + 5] * 3));
    ctx.restore();
    ctx.lineCap = 'round';
    stroke(ctx, lerpColor(coat, c.brown, 0.22), this.wide(0.025), path([-0.72, -0.3], [-0.62, -0.5, -0.4, -0.46]));
    stroke(ctx, lerpColor(coat, c.brown, 0.22), this.wide(0.025), path([0.3, -0.44], [0.6, -0.54, 0.74, -0.26]));
  }

  /** Thin square slices, fanned out, with holes that show the slice below */
  slices(kind: Kind) {
    const { ctx, c } = this;
    const paste = kind.paste(c);
    const spots = rolls(this.own, 80);
    for (let i = 0; i < 4; i++) {
      const [x, y, turn] = [-0.42 + i * 0.27, 0.2 - i * 0.15, -0.5 + i * 0.2];
      const face: Dot[] = [[-0.56, -0.56], [0.56, -0.56], [0.56, 0.56], [-0.56, 0.56]].map(([px, py]) => [px * Math.cos(turn) - py * Math.sin(turn), px * Math.sin(turn) + py * Math.cos(turn)] as const);
      const tone = lerpColor(paste, i % 2 ? c.white : c.gold, 0.16);
      const flat = (dx: number, dy: number, z: number) => poly(face.map(([fx, fy]) => show([x + fx + dx, y + fy + dy, z])));
      fill(ctx, withAlpha(c.shadow, 0.28), flat(0.08, 0.08, i * 0.07));
      fill(ctx, c.deep(tone, 0.24), flat(0, 0, i * 0.07 + 0.01));
      fill(ctx, tone, flat(0, 0, i * 0.07 + 0.06));
      ctx.save();
      ctx.beginPath();
      flat(0, 0, i * 0.07 + 0.06)(ctx);
      ctx.clip();
      for (let k = 0; k < 7; k++) {
        const [a, b, s] = [spots[i * 20 + k] - 0.5, spots[i * 20 + k + 7] - 0.5, (0.05 + spots[i * 20 + k + 13] * 0.12) * (0.55 + 0.45 * this.holes)];
        const [hx, hy] = show([x + a * 1.1, y + b * 1.1, i * 0.07 + 0.06]);
        fill(ctx, c.deep(tone, 0.4), oval(hx, hy, s, s * FLAT));
        fill(ctx, i === 0 ? c.deep(tone, 0.24) : c.deep(paste, 0.13), oval(hx + s * 0.1, hy + s * 0.16, s * 0.84, s * FLAT * 0.78));
      }
      ctx.restore();
    }
  }
}

// ── Mice ────────────────────────────────────────────────────────────────────

interface MouseLook {
  fur: string;
  pale: string;
  dark: string;
  shirt: string;
  stripe: string;
  ear: string;
  deep: Colors['deep'];
}
interface Pose {
  /** Head place, body tilt, hand targets; the mouse looks to the right, its feet stand on y = 0 and it is about 1 tall. */
  lean?: number;
  near?: Dot;
  far?: Dot;
  step?: number;
  look?: number;
}

function mouseHead(ctx: Ctx, look: MouseLook, x: number, y: number, turn: number, size: number, px: number) {
  at(ctx, x, y, turn, size, () => {
    fill(ctx, look.deep(look.fur, 0.16), oval(0.0, -0.78, 0.44, 0.47));
    fill(ctx, look.ear, oval(0.02, -0.75, 0.28, 0.32));
    fill(ctx, look.fur, closed([-0.66, 0.02], [-0.66, -0.66, 0.1, -0.76, 0.42, -0.34], [0.66, -0.06, 0.92, 0.06, 1.0, 0.18], [1.02, 0.34, 0.86, 0.36, 0.6, 0.4], [0.2, 0.64, -0.66, 0.66, -0.66, 0.02]));
    fill(ctx, look.pale, closed([0.12, 0.44], [0.4, 0.2, 0.8, 0.24, 0.96, 0.27], [0.84, 0.38, 0.4, 0.52, 0.12, 0.44]));
    fill(ctx, look.fur, oval(-0.42, -0.62, 0.46, 0.5, -0.2));
    fill(ctx, look.ear, oval(-0.42, -0.6, 0.29, 0.33, -0.2));
    // Burglar's mask
    if (px / size < 0.4) {
      fill(ctx, look.dark, closed([-0.3, -0.36], [0.1, -0.44, 0.34, -0.34, 0.52, -0.12], [0.4, 0.1, 0.1, 0.12, -0.3, 0.02]));
      fill(ctx, look.pale, oval(0.2, -0.14, 0.14, 0.15));
      fill(ctx, look.dark, oval(0.24, -0.13, 0.08, 0.1));
    }
    fill(ctx, look.dark, oval(1.0, 0.16, 0.11, 0.1));
    if (px / size < 0.12) {
      ctx.lineCap = 'round';
      stroke(ctx, look.dark, Math.max(0.025, (px / size) * 0.6), (p) => {
        for (const [a, b] of [[0.3, -0.06], [0.36, 0.12], [0.3, 0.28]]) {
          p.moveTo(0.74, 0.22);
          p.lineTo(0.74 - a, 0.22 + b);
        }
      });
    }
  });
}

function mouse(ctx: Ctx, look: MouseLook, px: number, { lean = 0, near = [0.4, -0.44], far = [0.44, -0.5], step = 0.12, look: gaze = 0 }: Pose) {
  const hip: Dot = [-lean * 0.16, -0.26];
  const neck: Dot = [lean * 0.36, -0.62];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Tail
  stroke(ctx, look.ear, Math.max(0.05, px * 0.9), path([hip[0] - 0.12, hip[1] + 0.08], [hip[0] - 0.42, 0.06, hip[0] - 0.5, -0.2, hip[0] - 0.66, -0.34], [hip[0] - 0.76, -0.44, hip[0] - 0.88, -0.34, hip[0] - 0.84, -0.26]));
  const arm = (to: Dot, tone: string) => {
    const [sx, sy] = [mix(hip[0], neck[0], 0.82) + 0.02, mix(hip[1], neck[1], 0.82)];
    const [mx, my] = [(sx + to[0]) / 2, (sy + to[1]) / 2 + 0.07];
    stroke(ctx, tone, 0.1, path([sx, sy], [mx, my, to[0], to[1]]));
    fill(ctx, look.pale, oval(to[0], to[1], 0.06));
  };
  const leg = (dx: number, tone: string) => {
    stroke(ctx, tone, 0.13, path([hip[0] + dx * 0.3, hip[1] + 0.06], [hip[0] + dx * 0.9, -0.08]));
    fill(ctx, look.pale, oval(hip[0] + dx * 0.9 + 0.06, -0.035, 0.12, 0.05));
  };
  arm(far, look.deep(look.fur, 0.2));
  leg(step, look.deep(look.fur, 0.2));
  leg(-step, look.fur);
  const body: Trace = closed([hip[0] - 0.24, hip[1] + 0.04], [hip[0] - 0.26, hip[1] - 0.24, neck[0] - 0.18, neck[1] + 0.1, neck[0] - 0.1, neck[1] - 0.06], [neck[0] + 0.12, neck[1] - 0.04], [neck[0] + 0.2, neck[1] + 0.14, hip[0] + 0.28, hip[1] - 0.16, hip[0] + 0.22, hip[1] + 0.06], [hip[0] + 0.12, hip[1] + 0.2, hip[0] - 0.18, hip[1] + 0.2, hip[0] - 0.24, hip[1] + 0.04]);
  fill(ctx, look.shirt, body);
  if (px < 0.05) {
    ctx.save();
    ctx.beginPath();
    body(ctx);
    ctx.clip();
    stroke(ctx, look.stripe, 0.055, (p) => {
      for (let i = 0; i < 5; i++) {
        const t = i / 4;
        const [x, y] = [mix(hip[0], neck[0], t), mix(hip[1] + 0.1, neck[1], t)];
        p.moveTo(x - 0.4, y - 0.03 + lean * 0.12);
        p.quadraticCurveTo(x, y + 0.05, x + 0.4, y - 0.03 - lean * 0.12);
      }
    });
    ctx.restore();
  }
  mouseHead(ctx, look, neck[0] + 0.05, neck[1] - 0.13, gaze + lean * 0.16, 0.25, px);
  arm(near, look.fur);
}

// scheme-mode: semantic — bg counter tiles, cheeses in tints of the gold, red, blue and green hues, boards in all fgColors
export const cheeseCounterHoles: PatternGenerator = {
  name: 'cheese-counter-holes',
  displayName: 'Cheese Counter with Holes',
  description:
    'Wheels, wedges and slices of cheese on boards: big round holes, blue veins, wax coats, ash lines and herbs, with grapes, crackers and knives, while masked mice in striped shirts carry out their plan. Deli food illustration.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cheeseSize = getParam(options, paramDefs, 'cheeseSize');
    const holes = getParam(options, paramDefs, 'holes');
    const mice = getParam(options, paramDefs, 'mice');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);

    // ── Colours by role
    const all = [bg, ...fgColors];
    const depth = (color: string) => contrastRatio(color, '#000000');
    const dark = all.reduce((best, color) => (depth(color) < depth(best) ? color : best));
    const light = all.reduce((best, color) => (depth(color) > depth(best) ? color : best));
    const hues = withoutColor(withoutColor(all, dark), light);
    const tones = hues.filter((color) => hexToRgb(color).some((v, _, rgb) => Math.max(...rgb) - v >= 40)).map((color) => rgbToHsl(...hexToRgb(color)).h);
    // Without different hues the roles are told apart by tone alone.
    const single = tones.length === 0 || tones.every((h) => Math.abs(((h - tones[0] + 540) % 360) - 180) < 28);
    const night = depth(bg) < 4.5;
    const role = (hue: number, tone: number) => (single ? lerpColor(light, dark, night ? tone * 0.8 : tone) : nearestHue(hues, hue));
    const white = lerpColor(light, '#ffffff', 0.45);
    const deep = (color: string, share: number) => (single ? lerpColor(color, lerpColor(dark, '#000000', 0.25), Math.min(1, share * 1.15)) : lerpColor(color, '#000000', share));
    const [gold, red] = [role(44, 0.2), role(4, 0.62)];
    const brown = single ? lerpColor(light, dark, 0.66) : deep(lerpColor(role(12, 0), gold, 0.45), 0.42);
    const boardTones = single ? [0.9, 0.74, 0.82, 0.68].map((t) => lerpColor(light, dark, t)) : [role(210, 0), role(140, 0), role(4, 0), role(300, 0)].map((color) => lerpColor(color, dark, night ? 0.56 : 0.3));
    const colors: Colors = {
      bg,
      light,
      dark,
      gold,
      orange: single ? lerpColor(light, dark, 0.36) : lerpColor(gold, red, 0.42),
      cream: lerpColor(gold, light, 0.7),
      white,
      rind: brown,
      red,
      green: role(140, 0.5),
      blue: role(212, 0.6),
      violet: role(300, 0.7),
      brown,
      grey: lerpColor(light, dark, 0.45),
      boards: [...boardTones, brown],
      shirts: single ? [lerpColor(light, dark, 0.8), lerpColor(light, dark, 0.45)] : [role(4, 0), role(212, 0), role(140, 0), role(300, 0)],
      shadow: lerpColor(dark, '#000000', 0.5),
      deep,
    };

    // ── Counter: worn tiles in the same perspective as the food, tone on tone
    const stretch = 1.42;
    const plane = height * stretch;
    const unit = Math.min(width, height) / granularity;
    const [reachX, reachY] = [width / 2 / unit, height / 2 / unit];
    const tile = 0.3;
    const tileTone = [lerpColor(bg, night ? light : gold, night ? 0.045 : 0.13), lerpColor(bg, night ? light : dark, night ? 0.09 : 0.05)];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    for (let row = Math.floor(-reachY / (tile * FLAT)) - 1; row * tile * FLAT < reachY; row++) {
      for (let col = Math.floor(-reachX / tile) - 1; col * tile < reachX; col++) {
        const [odd] = rolls(place(1, col, row), 1);
        if ((row + col) & 1 && odd > 0.12) continue;
        ctx.fillStyle = tileTone[odd > 0.8 ? 1 : 0];
        ctx.fillRect(col * tile, row * tile * FLAT, tile, tile * FLAT);
      }
    }
    ctx.restore();

    // ── The pieces, back to front
    const items = tossLayout(rand, {
      width,
      height: plane,
      granularity: Math.min(width, plane) / unit,
      gap: 0.004,
      tiers: [
        { radius: 0.33, jitter: 0.05 },
        { radius: 0.15, jitter: 0.1 },
        { radius: 0.062, jitter: 0.12, fill: 0.9 },
        { radius: 0.02, jitter: 0.25, fill: 0.3 },
      ],
    });
    const order = items.map((item) => ({ ...item, y: height / 2 + (item.y - plane / 2) / stretch })).sort((a, b) => a.y - b.y || a.x - b.x);

    const lookOf = (own: Rand): MouseLook => {
      const [furRoll, shirtRoll] = rolls(own, 2);
      const fur = lerpColor(light, dark, 0.32 + furRoll * 0.26);
      const shirt = contrastingColor(fur, [pick(colors.shirts, shirtRoll), white, dark], 1.25);
      return { fur, pale: lerpColor(fur, white, 0.62), dark: lerpColor(dark, '#000000', 0.2), shirt, stripe: contrastingColor(shirt, [white, dark], 1.7), deep, ear: single ? lerpColor(fur, white, 0.45) : lerpColor(lerpColor(role(350, 0), white, 0.4), fur, 0.2) };
    };
    const flag = (x: number, y: number, tall: number, own: Rand, unitPx: number) => {
      const [tone, side, sign] = rolls(own, 3);
      const cloth = pick(colors.shirts, tone);
      const d = side < 0.5 ? -1 : 1;
      ctx.lineCap = 'round';
      stroke(ctx, lerpColor(brown, light, 0.5), Math.max(0.03, unitPx), path([x, y], [x, y - tall]));
      fill(ctx, cloth, closed([x, y - tall], [x + d * 0.42, y - tall + 0.04], [x + d * 0.32, y - tall + 0.15], [x + d * 0.42, y - tall + 0.28], [x, y - tall + 0.26]));
      const ink = contrastingColor(cloth, [white, dark], 1.7);
      if (sign < 0.5) fill(ctx, ink, oval(x + d * 0.15, y - tall + 0.14, 0.055));
      else fill(ctx, ink, closed([x + d * 0.07, y - tall + 0.2], [x + d * 0.24, y - tall + 0.2], [x + d * 0.22, y - tall + 0.08]));
    };

    const hero = (own: Rand, r: number, deal: number) => {
      const [kindRoll, formRoll, boardRoll, boardForm, turn, peek, flagRoll, seal] = rolls(own, 8);
      const kind = KINDS[DEAL[Math.floor((deal + kindRoll * 0.06) * DEAL.length) % DEAL.length]];
      const form = pick(kind.forms, formRoll);
      const m = new Maker(ctx, colors, 1 / r, holes, forkRand(own));
      const paste = kind.skin === 'none' ? kind.paste(colors) : kind.coat(colors);
      // Board, slate or plate
      const color = contrastingColor(paste, [pick(colors.boards, boardRoll), ...colors.boards, dark, white], 1.7);
      const thick = 0.075;
      const slant = (turn - 0.5) * 0.5;
      const plate = (z: number): Trace => (p) => {
        const n = 40;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU;
          let [x, y] = [Math.cos(a) * 1.2, Math.sin(a) * 1.12];
          if (boardForm < 0.55) {
            // Rounded square
            const k = 1.12 / Math.pow(Math.pow(Math.abs(Math.cos(a)), 7) + Math.pow(Math.abs(Math.sin(a)), 7), 1 / 7);
            [x, y] = [Math.cos(a) * k * 1.04, Math.sin(a) * k * 0.94];
          }
          const [sx, sy] = show([x * Math.cos(slant) - y * Math.sin(slant), x * Math.sin(slant) + y * Math.cos(slant), z]);
          if (i) p.lineTo(sx, sy);
          else p.moveTo(sx, sy);
        }
        p.closePath();
      };
      ctx.save();
      ctx.translate(0.05, 0.1);
      fill(ctx, withAlpha(colors.shadow, night ? 0.5 : 0.22), plate(0));
      ctx.restore();
      if (boardForm > 0.3 && boardForm < 0.55) {
        const [hx, hy] = show([1.24 * Math.cos(slant), 1.24 * Math.sin(slant), 0]);
        ctx.lineCap = 'round';
        stroke(ctx, deep(color, 0.3), 0.2, path([hx * 0.8, hy * 0.8 + thick], [hx * 1.08, hy * 1.08 + thick]));
        stroke(ctx, color, 0.2, path([hx * 0.8, hy * 0.8], [hx * 1.08, hy * 1.08]));
        fill(ctx, deep(color, 0.45), oval(hx * 1.09, hy * 1.09, 0.045, 0.03));
      }
      fill(ctx, deep(color, 0.34), plate(0));
      fill(ctx, color, plate(thick));
      ctx.save();
      ctx.beginPath();
      plate(thick)(ctx);
      ctx.clip();
      ctx.lineCap = 'round';
      stroke(ctx, lerpColor(color, light, 0.12), m.wide(0.025), (p) => {
        for (let i = -4; i <= 4; i++) {
          const y = i * 0.14 + 0.03 * Math.sin(i * 5);
          p.moveTo(-1.3, y - 1.3 * slant * FLAT);
          p.quadraticCurveTo(0, y + (i % 2 ? 0.05 : -0.04), 1.3, y + 1.3 * slant * FLAT);
        }
      });
      ctx.restore();
      ctx.save();
      ctx.translate(0, -thick * TALL);

      const size = 0.92;
      const face = Math.PI / 2 + (turn - 0.5) * 0.7;
      let peg: Dot | null = [0, -kind.tall * TALL * size - 0.02];
      ctx.save();
      ctx.scale(size, size);
      if (form === 'wheel') m.sector(kind, 0, TAU, { r: 0.98, seal });
      else if (form === 'open') {
        const gap = 0.42 + turn * 0.16;
        m.sector(kind, face + gap, face + TAU - gap, { r: 0.98, seal });
        // The piece that was cut out, pulled towards us
        ctx.save();
        ctx.translate(...show([Math.cos(face) * 0.44, Math.sin(face) * 0.44, 0]));
        m.sector(kind, face - gap * 0.86, face + gap * 0.86, { r: 0.98, seal: 0 });
        ctx.restore();
        peg = [-Math.cos(face) * 0.4, -0.3 * FLAT - kind.tall * TALL];
      } else if (form === 'wedge') {
        // The tip points towards us and to one side
        const tip = Math.PI / 2 + (turn < 0.5 ? -1 : 1) * (0.35 + Math.abs(turn - 0.5) * 1.3);
        const half = 0.46;
        ctx.save();
        const long = 1.62;
        ctx.translate(Math.cos(tip) * long * 0.56, Math.sin(tip) * long * 0.56 * FLAT + kind.tall * 0.24);
        m.sector(kind, tip + Math.PI - half, tip + Math.PI + half, { r: long, tall: kind.tall, skinned: kind.skin !== 'none', seal: 0 });
        ctx.restore();
        peg = [-Math.cos(tip) * 0.3, -kind.tall * TALL - 0.06];
      } else if (form === 'half') {
        ctx.save();
        ctx.translate(0, 0.42 * FLAT);
        m.sector(kind, Math.PI + (turn - 0.5) * 0.5, TAU + (turn - 0.5) * 0.5, { r: 1.06, tall: kind.tall * 1.05, seal: 0 });
        ctx.restore();
        peg = [-0.2, -kind.tall * TALL];
      } else if (form === 'block') {
        m.block(kind, 0.84, 0.56, kind.tall * 0.95, (turn - 0.5) * 1.1 + 0.42);
      } else if (form === 'pyramid') {
        m.block(kind, 0.72, 0.72, 0.86, 0.62 + turn * 0.4, 0.42);
        peg = null;
      } else if (form === 'heart') {
        m.heart(kind);
        peg = [0.2, -0.24];
      } else if (form === 'log') {
        m.log(kind);
        peg = [0.42, -0.86];
      } else if (form === 'slices') {
        m.slices(kind);
        peg = null;
      } else {
        m.ball(kind, form === 'pear');
        peg = null;
      }
      if (peg && flagRoll < 0.5) flag(peg[0], peg[1], 0.62, forkRand(own), 1 / r);
      ctx.restore();

      // A mouse looks over the edge of the cheese or from behind the board
      const look = lookOf(forkRand(own));
      if (peek < mice * 0.75) {
        const side = peek * 100 % 1 < 0.5 ? -1 : 1;
        at(ctx, side * 0.92, 0.36, 0, 0.62, () => mouse(ctx, look, 1 / r / 0.62, { lean: 0.5, near: [0.5, -0.66], far: [0.46, -0.5], step: 0.16 }), -side);
      }
      ctx.restore();
    };

    // ── Small company on the counter, inside a circle of radius 1
    const cube = (kind: Kind, x: number, y: number, s: number, own: Rand, unitPx: number) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(s, s);
      new Maker(ctx, colors, unitPx / s, holes, own).block(kind, 0.72, 0.6, 0.9, 0.5);
      ctx.restore();
    };
    const ground = (x: number, y: number, rx: number) => fill(ctx, withAlpha(colors.shadow, night ? 0.45 : 0.2), oval(x, y, rx, rx * 0.26));

    const team: ((own: Rand, p: number) => void)[] = [
      // The plan: a sheet with a dotted way to the cheese
      (own, p) => {
        ground(0, 0.82, 0.8);
        at(ctx, -0.45, 0.82, 0, 1.24, () => mouse(ctx, lookOf(own), p / 1.24, { lean: 0.12, near: [0.4, -0.42], far: [0.42, -0.7], look: 0.12 }));
        at(ctx, 0.42, -0.06, 0.1, 1, () => {
          const paper = night ? lerpColor(white, dark, 0.05) : white;
          fill(ctx, withAlpha(colors.shadow, 0.25), poly([[-0.36, -0.42], [0.58, -0.5], [0.64, 0.42], [-0.32, 0.5]]));
          fill(ctx, paper, poly([[-0.42, -0.5], [0.54, -0.56], [0.58, 0.36], [-0.38, 0.42]]));
          fill(ctx, deep(paper, 0.08), poly([[0.06, -0.53], [0.54, -0.56], [0.58, 0.36], [0.1, 0.39]]));
          ctx.lineCap = 'round';
          ctx.setLineDash([0.08, 0.1]);
          stroke(ctx, red, 0.05, path([-0.28, 0.26], [-0.1, -0.1, 0.06, 0.24, 0.2, 0.02]));
          ctx.setLineDash([]);
          fill(ctx, contrastingColor(paper, [gold, colors.orange, dark], 1.35), closed([0.14, -0.1], [0.44, -0.12], [0.44, -0.34]));
          stroke(ctx, colors.blue, 0.045, path([-0.3, -0.34], [-0.06, -0.36]));
          stroke(ctx, colors.blue, 0.045, path([-0.3, -0.22], [-0.12, -0.23]));
        });
      },
      // Off with it, on a cracker with olives for wheels
      (own, p) => {
        ground(0.24, 0.7, 0.86);
        const [which] = rolls(own, 1);
        const wheel = (x: number) => {
          fill(ctx, lerpColor(colors.green, dark, 0.2), oval(x, 0.6, 0.2));
          fill(ctx, red, oval(x, 0.6, 0.085));
        };
        stroke(ctx, lerpColor(brown, light, 0.5), 0.05, path([-0.42, 0.28], [-0.1, 0.36], [0.0, 0.42]));
        fill(ctx, deep(colors.orange, 0.12), (c) => c.roundRect(-0.12, 0.38, 1.1, 0.14, 0.05));
        fill(ctx, lerpColor(colors.orange, light, 0.42), (c) => c.roundRect(-0.12, 0.35, 1.1, 0.1, 0.05));
        cube(pick([KINDS[0], KINDS[1], KINDS[7]], which), 0.44, 0.24, 0.56, own, p);
        wheel(0.12);
        wheel(0.74);
        at(ctx, -0.6, 0.74, 0, 0.98, () => mouse(ctx, lookOf(own), p / 0.98, { lean: 0.55, near: [-0.02, -0.44], far: [0.02, -0.5], step: 0.2 }), -1);
      },
      // Two of them with a slice over their heads
      (own, p) => {
        ground(0, 0.8, 0.9);
        const a = lookOf(own);
        const b = lookOf(own);
        at(ctx, -0.5, 0.8, 0, 0.98, () => mouse(ctx, a, p, { lean: 0.1, near: [0.14, -1.1], far: [-0.08, -1.08], step: 0.18 }));
        at(ctx, 0.36, 0.8, 0, 0.98, () => mouse(ctx, b, p, { lean: 0.1, near: [0.14, -1.1], far: [-0.08, -1.08], step: -0.14 }));
        const paste = KINDS[0].paste(colors);
        const slice: Dot[] = [[-0.92, -0.32], [-0.62, -0.66], [0.92, -0.62], [0.7, -0.26]];
        fill(ctx, deep(paste, 0.28), poly(slice.map(([x, y]) => [x, y + 0.09] as const)));
        fill(ctx, paste, poly(slice));
        for (const [x, y, s] of [[-0.5, -0.45, 0.13], [-0.05, -0.53, 0.09], [0.24, -0.4, 0.15], [0.62, -0.5, 0.08]]) {
          fill(ctx, deep(paste, 0.44), oval(x, y, s, s * 0.5));
          fill(ctx, deep(paste, 0.16), oval(x + s * 0.2, y + s * 0.13, s * 0.76, s * 0.34));
        }
      },
      // Standing guard with a flag on a cube
      (own, p) => {
        ground(0.1, 0.76, 0.8);
        cube(KINDS[3], 0.0, 0.56, 0.84, own, p);
        flag(0.5, -0.2, 0.9, own, p);
        at(ctx, 0, -0.12, 0, 0.88, () => mouse(ctx, lookOf(own), p / 0.88, { lean: 0.05, near: [0.56, -0.4], far: [0.3, -0.3] }));
      },
      // Pushing a whole little wheel
      (own, p) => {
        ground(0.14, 0.76, 0.86);
        const wax = pick([red, colors.violet, colors.gold], own());
        fill(ctx, deep(wax, 0.34), oval(0.42, 0.18, 0.56));
        fill(ctx, wax, oval(0.34, 0.18, 0.56));
        fill(ctx, contrastingColor(wax, [white, dark], 1.4), oval(0.34, 0.18, 0.3));
        fill(ctx, contrastingColor(white, [wax, dark], 1.4), closed([0.18, 0.28], [0.5, 0.28], [0.5, 0.06]));
        ctx.lineCap = 'round';
        stroke(ctx, lerpColor(wax, white, 0.6), 0.05, (c) => c.arc(0.34, 0.18, 0.45, 3.3, 4.3));
        at(ctx, -0.52, 0.76, 0, 1.06, () => mouse(ctx, lookOf(own), p / 1.06, { lean: 0.5, near: [0.36, -0.56], far: [0.34, -0.36], step: 0.2 }));
      },
    ];

    const smallWedge = (own: Rand, p: number) => {
      const [which, turn] = rolls(own, 2);
      const kind = KINDS[pick([0, 0, 10, 8], which)];
      const tip = Math.PI / 2 + (turn < 0.5 ? -1 : 1) * (0.5 + Math.abs(turn - 0.5));
      ctx.save();
      ctx.translate(Math.cos(tip) * 0.8, Math.sin(tip) * 0.8 * FLAT + 0.34);
      new Maker(ctx, colors, p, holes, own).sector(kind, tip + Math.PI - 0.46, tip + Math.PI + 0.46, { r: 1.5, tall: 0.72 });
      ctx.restore();
    };
    const side: ((own: Rand, p: number) => void)[] = [
      smallWedge,
      smallWedge,
      // Grapes
      (own) => {
        const [tone, a, b] = rolls(own, 3);
        const color = tone < 0.6 ? colors.violet : lerpColor(colors.green, white, 0.25);
        ctx.lineCap = 'round';
        stroke(ctx, brown, 0.08, path([-0.5, -0.62], [-0.2, -0.4, 0.1, -0.2]));
        fill(ctx, lerpColor(colors.green, dark, 0.1), closed([-0.42, -0.5], [-0.7, -0.86, -0.3, -1.0], [0.0, -1.0, 0.14, -0.7], [0.0, -0.42, -0.42, -0.5]));
        for (let i = 0; i < 17; i++) {
          const row = [0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 4][i];
          const start = [0, 4, 9, 13, 16][row];
          const n = [4, 5, 4, 3, 1][row];
          const [x, y] = [(i - start - (n - 1) / 2) * 0.34 + row * 0.1 - 0.05 + (a - 0.5) * 0.1, -0.44 + row * 0.27 + ((i * 7) % 3) * 0.03 + b * 0.05];
          fill(ctx, withAlpha(colors.shadow, 0.35), oval(x + 0.05, y + 0.07, 0.205));
          fill(ctx, deep(color, 0.3), oval(x, y, 0.2));
          fill(ctx, color, oval(x - 0.025, y - 0.03, 0.165));
          fill(ctx, lerpColor(color, white, 0.65), oval(x - 0.08, y - 0.09, 0.045, 0.03, -0.6));
        }
      },
      // Crackers
      (own) => {
        const [round] = rolls(own, 1);
        const base = lerpColor(colors.orange, light, 0.45);
        for (let i = 0; i < 4; i++) {
          const [x, y] = [-0.42 + i * 0.28, 0.36 - i * 0.2];
          const shape: Trace = round < 0.5 ? oval(x, y, 0.52, 0.34) : (c) => c.roundRect(x - 0.5, y - 0.3, 1, 0.6, 0.08);
          ctx.save();
          ctx.translate(0.05, 0.09);
          fill(ctx, i ? deep(base, 0.36) : withAlpha(colors.shadow, 0.3), shape);
          ctx.restore();
          fill(ctx, i % 2 ? base : deep(base, 0.07), shape);
          for (const [dx, dy] of [[-0.24, -0.12], [0, -0.16], [0.24, -0.1], [-0.12, 0.06], [0.14, 0.08]]) fill(ctx, deep(base, 0.42), oval(x + dx, y + dy, 0.035, 0.028));
        }
      },
      // Cheese knife with a forked tip
      (own, p) => {
        const [tone, turn] = rolls(own, 2);
        ctx.rotate((turn - 0.5) * 2.2);
        const steel = lerpColor(light, dark, night ? 0.12 : 0.3);
        const grip = pick(colors.shirts, tone);
        const blade: Trace = closed([-0.12, -0.13], [-0.5, -0.2, -0.84, -0.1], [-1.06, -0.28], [-0.92, 0.0], [-1.1, 0.08], [-0.6, 0.18, -0.12, 0.1]);
        ctx.save();
        ctx.translate(0.05, 0.09);
        fill(ctx, withAlpha(colors.shadow, 0.3), (c) => {
          blade(c);
          c.roundRect(-0.14, -0.13, 1.1, 0.25, 0.12);
        });
        ctx.restore();
        fill(ctx, steel, blade);
        for (const x of [-0.7, -0.48, -0.28]) fill(ctx, bg, oval(x, 0, 0.06, 0.05));
        stroke(ctx, lerpColor(steel, white, 0.7), Math.max(0.025, p * 0.7), path([-0.8, -0.1], [-0.4, -0.16, -0.14, -0.1]));
        fill(ctx, deep(grip, 0.2), (c) => c.roundRect(-0.14, -0.13, 1.1, 0.25, 0.12));
        fill(ctx, grip, (c) => c.roundRect(-0.14, -0.13, 1.1, 0.18, 0.09));
        for (const x of [0.12, 0.42, 0.72]) fill(ctx, white, oval(x, -0.01, 0.035));
      },
      // Olives and a cut fig
      (own) => {
        const [tone] = rolls(own, 1);
        const olive = lerpColor(colors.green, tone < 0.5 ? dark : gold, 0.2);
        for (const [x, y] of [[-0.5, -0.3], [-0.12, -0.5], [-0.42, 0.14]]) {
          fill(ctx, withAlpha(colors.shadow, 0.3), oval(x + 0.05, y + 0.09, 0.24, 0.2));
          fill(ctx, deep(olive, 0.22), oval(x, y, 0.23, 0.2, 0.3));
          fill(ctx, olive, oval(x - 0.02, y - 0.03, 0.19, 0.16, 0.3));
          fill(ctx, red, oval(x + 0.13, y + 0.03, 0.06, 0.07));
          fill(ctx, white, oval(x - 0.08, y - 0.09, 0.04, 0.025, -0.5));
        }
        const skin = colors.violet;
        fill(ctx, withAlpha(colors.shadow, 0.3), oval(0.42, 0.34, 0.5, 0.46));
        fill(ctx, deep(skin, 0.2), closed([0.24, -0.4], [0.3, -0.14, -0.12, 0.0, -0.1, 0.32], [-0.06, 0.82, 0.82, 0.82, 0.82, 0.3], [0.82, 0.0, 0.42, -0.1, 0.4, -0.42]));
        fill(ctx, lerpColor(colors.cream, white, 0.4), oval(0.36, 0.3, 0.38, 0.4));
        fill(ctx, lerpColor(red, white, 0.18), oval(0.36, 0.32, 0.29, 0.3));
        for (let i = 0; i < 14; i++) fill(ctx, i % 2 ? colors.cream : deep(red, 0.25), oval(0.36 + Math.cos(i * 0.9) * (0.08 + (i % 3) * 0.075), 0.32 + Math.sin(i * 0.9) * (0.08 + (i % 3) * 0.075), 0.028, 0.018, i * 0.9));
      },
    ];

    const bites: ((own: Rand, p: number) => void)[] = [
      (own, p) => cube(pick([KINDS[0], KINDS[3], KINDS[7]], own()), 0, 0.5, 0.95, own, p),
      (own, p) => cube(pick([KINDS[0], KINDS[1], KINDS[8]], own()), 0, 0.5, 0.95, own, p),
      (own) => {
        const [tone, turn] = rolls(own, 2);
        const color = tone < 0.5 ? lerpColor(colors.green, dark, 0.1) : lerpColor(colors.green, gold, 0.3);
        ctx.rotate(turn - 0.5);
        fill(ctx, withAlpha(colors.shadow, 0.26), oval(0.12, 0.2, 0.74, 0.6));
        fill(ctx, deep(color, 0.24), oval(0, 0, 0.74, 0.62));
        fill(ctx, color, oval(-0.06, -0.08, 0.62, 0.5));
        fill(ctx, red, oval(0.42, 0.06, 0.17, 0.2));
        fill(ctx, white, oval(-0.28, -0.28, 0.15, 0.08, -0.5));
      },
      (own) => {
        const [square, turn] = rolls(own, 2);
        const base = lerpColor(colors.orange, light, 0.45);
        const shape: Trace = square < 0.5 ? (c) => c.roundRect(-0.78, -0.56, 1.56, 1.12, 0.14) : oval(0, 0, 0.84, 0.62);
        ctx.rotate((turn - 0.5) * 0.8);
        ctx.save();
        ctx.translate(0.06, 0.15);
        fill(ctx, withAlpha(colors.shadow, 0.28), shape);
        ctx.restore();
        fill(ctx, base, shape);
        for (const [x, y] of [[-0.4, -0.2], [0, -0.26], [0.4, -0.18], [-0.22, 0.12], [0.22, 0.16]]) fill(ctx, deep(base, 0.42), oval(x, y, 0.06, 0.05));
      },
      (own) => {
        const [tone] = rolls(own, 1);
        const color = tone < 0.6 ? colors.violet : lerpColor(colors.green, white, 0.25);
        for (const [x, y] of [[-0.42, -0.2], [0.34, -0.34], [0.06, 0.36]]) {
          fill(ctx, withAlpha(colors.shadow, 0.3), oval(x + 0.08, y + 0.14, 0.42));
          fill(ctx, deep(color, 0.3), oval(x, y, 0.41));
          fill(ctx, color, oval(x - 0.05, y - 0.06, 0.34));
          fill(ctx, lerpColor(color, white, 0.65), oval(x - 0.15, y - 0.18, 0.09, 0.06, -0.6));
        }
      },
    ];

    ctx.lineJoin = 'round';
    order.forEach(({ x, y, r, tier, rand: own }) => {
      // Neighbours are dealt different sorts: the place decides, not chance.
      const deal = (((whole[0] + ((x - width / 2) / unit) * 0.62 + ((y - height / 2) / unit) * 1.13) % 1) + 1) % 1;
      ctx.save();
      ctx.translate(x, y);
      if (tier === 0) {
        const size = r * 0.79 * cheeseSize;
        ctx.translate(0, r * 0.12);
        ctx.scale(size, size);
        hero(own, size, deal);
      } else if (tier === 1) {
        const [kind, flip, which] = rolls(own, 3);
        const size = r * 0.92;
        const mouseTurn = kind < 0.12 + mice * 0.72;
        ctx.scale(mouseTurn && flip < 0.5 ? -size : size, size);
        if (mouseTurn) pick(team, which)(own, 1 / size);
        else pick(side, which)(own, 1 / size);
      } else if (tier === 2) {
        if (r < 5) return ctx.restore();
        ctx.scale(r, r);
        pick(bites, own())(own, 1 / r);
      } else if (r > 3) {
        // Crumbs and herbs
        const [kind, turn] = rolls(own, 2);
        ctx.rotate(turn * TAU);
        ctx.scale(r, r);
        if (kind < 0.55) {
          const color = kind < 0.4 ? gold : colors.orange;
          const s = 0.42 + kind * 0.3;
          fill(ctx, deep(color, 0.3), poly([[-s, -0.2], [0.3 * s, -s], [s, 0.1], [0.2 * s, s], [-0.8 * s, 0.6 * s]]));
          fill(ctx, color, poly([[-s, -0.2], [0.3 * s, -s], [0.9 * s, 0], [0, 0.6 * s], [-0.8 * s, 0.3 * s]]));
        } else {
          fill(ctx, colors.green, closed([-0.9, 0], [-0.2, -0.62, 0.9, 0], [0.0, 0.6, -0.9, 0]));
          ctx.lineCap = 'round';
          stroke(ctx, lerpColor(colors.green, white, 0.5), 0.1, path([-0.7, 0], [0.6, 0]));
        }
      }
      ctx.restore();
    });
  },
};
