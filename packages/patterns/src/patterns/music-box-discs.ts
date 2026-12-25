import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'discSize', label: 'Disc Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'melody', label: 'Melody (few to many notes)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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
  tube(points: readonly Pt[], color: string, wide: number, edge = this.edge) {
    this.line(points, edge, wide + this.rim * 2);
    this.line(points, color, wide);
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
  dark: string;
  skins: string[];
  hairs: string[];
  strong: string[];
  leaf: string;
  ornament: number;
  melody: number;
  disc: number;
}
/** The colours one box is painted in. */
interface Coat {
  a: string;
  b: string;
  c: string;
  r: readonly number[];
}

// ── The tune: a place in time from 0 to 1, a tone from 0 to 1 and a length ──

type Note = readonly [time: number, tone: number, long: number];
const TONES = 15;

/** Four phrases with a low beat, runs, broken chords, full chords and rests. */
function composeTune(rand: Rand, rich: number, steps: number): Note[] {
  const notes: Note[] = [];
  const add = (step: number, tone: number, long: number) => notes.push([wrapIndex(step, steps) / steps, clamp(tone, 0, TONES - 1) / (TONES - 1), long / steps]);
  const phrase = steps / 4;
  let tone = 5 + Math.floor(rand() * 5);
  for (let k = 0; k < 4; k++) {
    const from = k * phrase;
    const [bass, kind, way, start, extra] = rolls(rand, 5);
    for (let i = 0; i < phrase; i += rich > 0.6 ? 2 : 4) add(from + i, 1 + ((i / 2) % 2) * 2 + Math.floor(bass * 2), 1.1);
    const up = way < 0.5 ? -1 : 1;
    const long = Math.round(phrase * mix(0.3, 0.8, rich));
    tone = clamp(tone + Math.round((start - 0.5) * 6), 5, TONES - 3);
    if (kind < 0.42) {
      // A run up or down, then a held chord
      for (let i = 0; i < long; i++) add(from + i, clamp(tone + up * i * 0.9 - up * 3, 4, TONES - 1), 0.55);
      for (const d of [0, 2, 4]) add(from + long + 1, tone + d - 1, 1.6);
    } else if (kind < 0.72) {
      // Broken chords
      for (let i = 0; i < long; i++) add(from + i, tone - 2 + [0, 2, 4, 2][i % 4] + Math.floor(i / 4), 0.55);
    } else {
      // Full chords with room between them
      for (let i = 0; i < long; i += 3) for (const d of [0, 2, 4]) add(from + i, tone - 2 + d + up * (i / 3), 1.3);
    }
    if (rich > 0.45) for (let i = 0; i < phrase * (rich - 0.3); i += 2) add(from + phrase - 1 - i, TONES - 1 - Math.floor(extra * 3) - ((i / 2) % 3), 0.5);
  }
  return notes;
}

// ── Metal ──

/** A turned disc or ring that shines in bands from the centre. */
function drawSpun(p: Pen, inner: number, outer: number, metal: string, look: Look, turn = 0) {
  const { ctx } = p;
  p.disc(0, 0, outer, metal, look.ink);
  const steps = outer / p.fine > 70 ? 60 : outer / p.fine > 20 ? 28 : 12;
  for (let i = 0; i < steps; i++) {
    const [a, b] = [(i / steps) * TAU, ((i + 1.15) / steps) * TAU];
    const t = (0.5 + 0.5 * Math.cos((a + 2.3 + turn) * 2)) ** 2.4 + 0.1 * Math.sin(a * 9);
    ctx.fillStyle = t > 0.4 ? lerpColor(metal, look.pale, Math.min(0.8, (t - 0.4) * 1.3)) : lerpColor(metal, look.ink, (0.4 - t) * 0.6);
    ctx.beginPath();
    ctx.moveTo(...spoke(a, inner));
    ctx.arc(0, 0, outer, a, b);
    ctx.arc(0, 0, inner, b, a, true);
    ctx.fill();
  }
}

/** A punched disc of radius 1. */
function drawDisc(p: Pen, tune: readonly Note[], metal: string, look: Look, turn: number) {
  const { ctx } = p;
  drawSpun(p, 0, 1, metal, look);
  const dark = lerpColor(look.ink, metal, 0.1);
  p.ring(0, 0, 0.955, lerpColor(metal, look.ink, 0.45), 0.012);
  p.ring(0, 0, 0.3, lerpColor(metal, look.ink, 0.45), 0.014);
  // Small holes along the rim, where the wheel takes hold
  const rim = p.fine > 0.02 ? 24 : 48;
  ctx.fillStyle = dark;
  ctx.beginPath();
  for (let i = 0; i < rim; i++) {
    const [x, y] = spoke(turn + (i / rim) * TAU, 0.925);
    ctx.moveTo(x + 0.018, y);
    ctx.arc(x, y, Math.max(0.018, p.fine * 0.4), 0, TAU);
  }
  ctx.fill();
  ctx.strokeStyle = dark;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.033, p.fine * 1.1);
  ctx.beginPath();
  for (const [time, tone, long] of tune) {
    const far = mix(0.87, 0.37, tone);
    const a = turn + time * TAU;
    ctx.moveTo(...spoke(a, far));
    ctx.arc(0, 0, far, a, a + Math.max(0.012, long * TAU * 0.5));
  }
  ctx.stroke();
  // The middle: a cut star and the pin it turns on
  const star = [5, 6, 8][Math.floor(wrapIndex(turn * 3, 3))];
  for (let i = 0; i < star; i++) p.oval(...spoke(turn + (i / star) * TAU, 0.18), 0.075, 0.038, turn + (i / star) * TAU, dark);
  p.disc(0, 0, 0.075, look.brass, look.ink);
  p.disc(-0.015, -0.02, 0.032, lerpColor(look.brass, look.pale, 0.7));
}

/** A pinned drum that lies from `x0` to `x1`. */
function drawDrum(p: Pen, x0: number, x1: number, r: number, tune: readonly Note[], look: Look, turn: number) {
  const { brass, ink, pale } = look;
  p.form(box(x0, -r, x1, r), brass);
  for (const [a, b, color, t] of [[-1, -0.82, ink, 0.3], [-0.6, -0.3, pale, 0.62], [-0.3, -0.12, pale, 0.3], [0.3, 0.62, ink, 0.14], [0.62, 1, ink, 0.34]] as const) p.fill(box(x0, a * r, x1, b * r), lerpColor(brass, color, t));
  const pin = Math.max((x1 - x0) * 0.0085, p.fine * 0.55);
  const spots: [number, number, number][] = [];
  for (const [time, tone] of tune) {
    const a = wrapIndex((time + turn) * TAU, TAU);
    if (a > Math.PI) continue;
    spots.push([mix(x0 + (x1 - x0) * 0.05, x1 - (x1 - x0) * 0.05, tone), -Math.cos(a) * r * 0.95, Math.sin(a)]);
  }
  for (const [dx, color] of [[0.5, lerpColor(brass, ink, 0.85)], [-0.25, lerpColor(pale, ink, 0.08)]] as const) {
    p.ctx.fillStyle = color;
    p.ctx.beginPath();
    for (const [x, y, facing] of spots) {
      const size = pin * (dx > 0 ? 1.25 : 0.72);
      p.ctx.moveTo(x + dx * pin + size, y + dx * pin);
      p.ctx.ellipse(x + dx * pin, y + dx * pin, size, size * mix(0.5, 1, facing), 0, 0, TAU);
    }
    p.ctx.fill();
  }
  for (const [a, b] of [[x0 - r * 0.22, x0 + r * 0.06], [x1 - r * 0.06, x1 + r * 0.22]]) {
    p.form(box(a, -r * 1.14, b, r * 1.14), lerpColor(brass, ink, 0.2));
    p.fill(box(a, -r * 0.7, b, -r * 0.35), lerpColor(brass, pale, 0.65));
  }
}

/** The steel comb: tips in one line at `top`, teeth from long to short. */
function drawComb(p: Pen, x0: number, x1: number, top: number, deep: number, look: Look) {
  const { steel, ink, pale } = look;
  const wide = x1 - x0;
  p.form(box(x0, top, x1, top + deep), steel);
  p.fill(box(x0, top + deep * 0.78, x1, top + deep), lerpColor(steel, ink, 0.25));
  const teeth = Math.min(TONES + 3, Math.max(6, Math.floor(wide / (p.fine * 3))));
  p.ctx.fillStyle = lerpColor(ink, steel, 0.12);
  p.ctx.beginPath();
  for (let i = 1; i < teeth; i++) p.ctx.rect(x0 + (i / teeth) * wide - wide * 0.007, top - deep * 0.02, wide * 0.014, deep * mix(0.7, 0.26, i / teeth));
  p.ctx.fill();
  p.ctx.fillStyle = lerpColor(steel, pale, 0.75);
  p.ctx.beginPath();
  for (let i = 0; i < teeth; i++) p.ctx.rect(x0 + ((i + 0.24) / teeth) * wide, top, (wide / teeth) * 0.24, deep * mix(0.62, 0.2, i / teeth));
  p.ctx.fill();
  for (const t of [0.2, 0.5, 0.8]) {
    p.disc(x0 + wide * t, top + deep * 0.87, deep * 0.085, look.brass, ink);
    p.line([[x0 + wide * t - deep * 0.05, top + deep * 0.87], [x0 + wide * t + deep * 0.05, top + deep * 0.87]], ink, deep * 0.022);
  }
}

/** A winding key with its shaft at 0,0; it points away to the right. */
function drawKey(p: Pen, s: number, look: Look, turn: number) {
  p.in(0, 0, s, s, 0, (q) => {
    q.tube([[0, 0], [0.5, 0]], look.brass, 0.17);
    q.in(0.72, 0, 0.42, Math.max(0.35, Math.abs(Math.cos(turn))), 0, (k) => {
      for (const y of [-0.42, 0.42]) {
        k.ring(0, y, 0.3, look.ink, 0.26 + k.rim * 2);
        k.ring(0, y, 0.3, look.brass, 0.26);
        k.ring(0, y, 0.33, lerpColor(look.brass, look.pale, 0.75), 0.07, 3.4, 4.8);
      }
      k.disc(0, 0, 0.17, look.brass);
    });
  });
}

function drawCrank(p: Pen, s: number, look: Look, turn: number, knob: string) {
  p.in(0, 0, s, s, 0, (q) => {
    q.tube([[0, 0], [0.42, 0]], look.steel, 0.16);
    const [dx, dy] = [0.16 * Math.sin(turn), 0.75 * Math.cos(turn)];
    q.tube([[0.42, 0, 1], [0.42 + dx, dy, 1]], look.steel, 0.15);
    q.form([[0.4 + dx, dy - 0.13], [0.95 + dx, dy - 0.19], [1.05 + dx, dy], [0.95 + dx, dy + 0.19], [0.4 + dx, dy + 0.13]], knob);
    q.line([[0.55 + dx, dy - 0.07], [0.88 + dx, dy - 0.1]], lerpColor(knob, look.pale, 0.6), 0.06);
  });
}

// ── Painting on the cases ──

/** A flower with round petals. */
const flowerOf = (x: number, y: number, r: number, n = 5): Pt[] =>
  Array.from({ length: n * 3 }, (_, i): Pt => {
    const [dx, dy] = spoke(((Math.floor(i / 3) + [-0.24, 0.24, 0.5][i % 3]) / n) * TAU - Math.PI / 2, i % 3 === 2 ? r * 0.46 : r);
    return [x + dx, y + dy];
  });

/** A painted field with its middle at 0,0. It gets richer with the ornament control. */
function paintField(p: Pen, w: number, h: number, kind: number, a: string, b: string, look: Look) {
  const { ornament, leaf } = look;
  const s = Math.min(h * 0.5, w * 0.24);
  if (s < p.fine * 3) return;
  const [hw, hh] = [w / 2, h / 2];
  p.line(box(-hw * 0.93, -hh * 0.82, hw * 0.93, hh * 0.82), b, Math.min(w, h) * 0.035, true);
  if (ornament > 0.55) for (const x of [-1, 1]) for (const y of [-1, 1]) p.fill([[x * hw * 0.93, y * hh * 0.82, 1], [x * (hw * 0.93 - s * 0.55), y * hh * 0.82, 1], [x * (hw * 0.93 - s * 0.4), y * (hh * 0.82 - s * 0.34)], [x * hw * 0.93, y * (hh * 0.82 - s * 0.55), 1]], b);
  const sides = ornament > 0.4 ? [-1, 1] : [];
  switch (kind % 5) {
    case 0:
      for (const x of sides) {
        p.line([[0, 0], [x * w * 0.16, s * 0.34], [x * w * 0.32, -s * 0.1]], leaf, s * 0.09);
        p.fill([[x * w * 0.1, s * 0.2, 1], [x * w * 0.14, -s * 0.3], [x * w * 0.2, -s * 0.36, 1], [x * w * 0.19, s * 0.05]], leaf);
        p.fill(flowerOf(x * w * 0.32, -s * 0.1, s * 0.34), b);
        p.disc(x * w * 0.32, -s * 0.1, s * 0.1, a);
      }
      p.fill(flowerOf(0, 0, s * 0.62, 8), b);
      p.disc(0, 0, s * 0.2, a);
      break;
    case 1:
      for (const x of [0, ...sides]) p.fill([[x * w * 0.28, -s * 0.62 * (x ? 0.7 : 1), 1], [x * w * 0.28 + s * 0.5, 0, 1], [x * w * 0.28, s * 0.62 * (x ? 0.7 : 1), 1], [x * w * 0.28 - s * 0.5, 0, 1]], x ? leaf : b);
      p.fill(starOf(4, 0.4, s * 0.42), a);
      break;
    case 2:
      for (const x of [-1, 1]) {
        p.line([[0, s * 0.42], [x * w * 0.12, s * 0.36], [x * w * 0.22, -s * 0.14], [x * w * 0.17, -s * 0.38], [x * w * 0.12, -s * 0.12]], b, s * 0.12);
        if (ornament > 0.4) p.line([[x * w * 0.22, s * 0.1], [x * w * 0.32, s * 0.3], [x * w * 0.38, 0], [x * w * 0.33, -s * 0.16]], b, s * 0.1);
      }
      p.fill([[0, -s * 0.6, 1], [s * 0.26, -s * 0.12], [0, s * 0.3, 1], [-s * 0.26, -s * 0.12]], b);
      break;
    case 3:
      for (const x of [0, ...sides]) {
        const [cx, k] = [x * w * 0.27, x ? 0.38 : 0.55];
        p.fill([[cx, -s * k * 0.4, 1], [cx + s * k * 0.5, -s * k], [cx + s * k, -s * k * 0.45], [cx, s * k, 1], [cx - s * k, -s * k * 0.45], [cx - s * k * 0.5, -s * k]], x ? leaf : b);
      }
      break;
    default: {
      const n = ornament > 0.4 ? 3 : 1;
      for (let i = -n; i <= n; i++) {
        const x = (i / (n + 0.5)) * w * 0.4;
        p.line([[x, s * 0.6], [x, -s * 0.1]], leaf, s * 0.08);
        p.fill([[x - s * 0.24, -s * 0.52, 1], [x, -s * 0.24, 1], [x + s * 0.24, -s * 0.52, 1], [x + s * 0.2, s * 0.08], [x - s * 0.2, s * 0.08]], i % 2 ? a === b ? leaf : lerpColor(b, look.pale, 0.35) : b);
      }
    }
  }
}

/** A box front with rounded light, feet and a painted field. `y` is its lower edge. */
function drawCase(p: Pen, w: number, h: number, coat: Coat, look: Look, kind: number, y = 0) {
  const { a, b, c } = coat;
  const foot = Math.min(0.02, h * 0.16);
  for (const s of [-1, 1]) p.form([[s * (w / 2 - 0.045), y, 1], [s * (w / 2 - 0.05), y - foot, 1], [s * (w / 2 + 0.004), y - foot, 1], [s * (w / 2 - 0.004), y, 1]], look.brass);
  p.form(box(-w / 2, y - h, w / 2, y - foot), a);
  p.fill(box(-w / 2, y - foot - h * 0.12, w / 2, y - foot), lerpColor(a, look.ink, 0.28));
  p.fill(box(-w / 2, y - h, w / 2, y - h * 0.9), lerpColor(a, look.pale, 0.35));
  p.in(0, y - (h + foot) / 2, 1, 1, 0, (q) => paintField(q, w * 0.94, (h - foot) * 0.74, kind, contrastingColor(a, [c, look.pale], 1.6), contrastingColor(a, [b, look.pale], 1.6), look));
}

// ── Small figures ──

/** A dancer of height 1 who stands on 0,0. */
function drawDancer(p: Pen, coat: Coat, look: Look, pose: number) {
  const r = coat.r;
  const skin = pick(look.skins, r[8]);
  const hair = contrastingColor(skin, [pick(look.hairs, r[9]), look.ink], 1.9);
  const dress = contrastingColor(skin, [coat.b, coat.c, coat.a, look.ink, look.pale], 1.9);
  const frill = lerpColor(dress, look.pale, 0.55);
  const line = lerpColor(skin, look.ink, 0.65);
  const limb = (points: readonly Pt[], wide: number, color = skin) => p.tube(points, color, wide, line);
  const shoe = lerpColor(dress, look.ink, 0.12);
  if (pose === 0) {
    limb([[0, -0.46], [0.02, -0.25], [0, -0.05]], 0.055);
    limb([[0.03, -0.45], [0.19, -0.33], [0.05, -0.21]], 0.05);
    p.fill([[0.0, -0.23, 1], [0.1, -0.24], [0.1, -0.17], [0.0, -0.18, 1]], shoe);
  } else {
    limb([[0, -0.46], [0, -0.25], [0.02, -0.05]], 0.055);
    limb([[0.02, -0.48], [0.2, -0.5], [0.42, -0.6]], 0.05);
    p.fill([[0.36, -0.55, 1], [0.44, -0.65], [0.5, -0.68, 1], [0.42, -0.56]], shoe);
  }
  p.fill([[-0.035, -0.12, 1], [0.045, -0.12, 1], [0.03, 0.0, 1], [-0.015, 0.0, 1]], shoe);
  // Arms behind the body, then the skirt in two layers
  if (pose === 0) {
    limb([[-0.05, -0.67], [-0.17, -0.79], [-0.04, -0.98]], 0.038);
    limb([[0.05, -0.67], [0.17, -0.79], [0.04, -0.98]], 0.038);
  } else {
    limb([[-0.05, -0.67], [-0.2, -0.72], [-0.34, -0.8]], 0.038);
    limb([[0.05, -0.67], [0.17, -0.62], [0.28, -0.7]], 0.038);
  }
  p.form([[-0.3, -0.42], [-0.18, -0.36], [0, -0.35], [0.18, -0.36], [0.3, -0.42], [0.16, -0.51], [-0.16, -0.51]], frill, line);
  p.fill([[-0.24, -0.45], [-0.1, -0.41], [0.1, -0.41], [0.24, -0.45], [0.1, -0.54], [-0.1, -0.54]], dress);
  p.form([[-0.07, -0.69, 1], [0, -0.66], [0.07, -0.69, 1], [0.055, -0.5, 1], [-0.055, -0.5, 1]], dress, line);
  limb([[0, -0.7], [0, -0.76]], 0.035);
  p.disc(0, -0.835, 0.075, skin, line);
  p.fill([[-0.08, -0.81], [-0.075, -0.89], [0, -0.925], [0.075, -0.89], [0.08, -0.81], [0.045, -0.87], [-0.03, -0.875]], hair);
  p.disc(0, -0.945, 0.038, hair);
  if (p.fine < 0.02) {
    for (const x of [-0.026, 0.026]) p.disc(x, -0.83, 0.008, look.ink);
    p.line([[-0.018, -0.8], [0, -0.793], [0.018, -0.8]], line, 0.009);
  }
}

/** A songbird of height 1 on 0,0 with an open beak. */
function drawBird(p: Pen, a: string, b: string, look: Look) {
  const line = lerpColor(a, look.ink, 0.6);
  for (const x of [-0.04, 0.1]) p.line([[x, -0.24], [x + 0.01, 0]], line, 0.035);
  p.form([[-0.9, -0.12, 1], [-0.5, -0.36], [-0.22, -0.62], [0.08, -0.8], [0.18, -0.98], [0.4, -0.98], [0.5, -0.8], [0.42, -0.42], [0.16, -0.18], [-0.24, -0.16], [-0.6, -0.14]], a, line);
  p.fill([[0.44, -0.66], [0.4, -0.4], [0.16, -0.2], [-0.1, -0.2], [0.14, -0.46], [0.3, -0.7]], b);
  p.form([[-0.68, -0.1, 1], [-0.4, -0.42], [-0.1, -0.58], [0.1, -0.44], [-0.1, -0.26]], lerpColor(a, look.ink, 0.25), line);
  p.line([[-0.42, -0.22], [-0.1, -0.42]], lerpColor(a, look.pale, 0.5), 0.04);
  p.fill([[0.47, -0.84, 1], [0.74, -0.96, 1], [0.52, -0.77, 1]], look.brass);
  p.fill([[0.49, -0.78, 1], [0.7, -0.72, 1], [0.48, -0.7, 1]], look.brass);
  p.disc(0.36, -0.84, 0.045, look.ink);
  p.disc(0.35, -0.855, 0.015, look.pale);
}

// ── Boxes. Each stands on 0,0, in shares of the picture's short side ──

type MakeBox = (p: Pen, coat: Coat, look: Look, tune: readonly Note[]) => void;

/** The tall case with a disc behind glass. */
const drawCabinet: MakeBox = (p, coat, look, tune) => {
  const { a, b, c, r } = coat;
  const R = 0.146 * look.disc ** 0.75;
  const w = R * 2 + 0.085;
  const [base, room] = [0.085, R * 2 + 0.07];
  const top = -base - room;
  const wood = a;
  const dark = lerpColor(wood, look.ink, 0.3);
  // Crest
  p.form([[-w / 2 + 0.01, top, 1], [-w * 0.42, top - 0.03], [-w * 0.24, top - 0.032], [-w * 0.13, top - 0.075], [0, top - 0.094], [w * 0.13, top - 0.075], [w * 0.24, top - 0.032], [w * 0.42, top - 0.03], [w / 2 - 0.01, top, 1]], wood);
  p.fill(flowerOf(0, top - 0.042, 0.027, 8), contrastingColor(wood, [c, look.pale], 1.6));
  p.disc(0, top - 0.042, 0.009, wood);
  if (look.ornament > 0.4) for (const s of [-1, 1]) p.line([[s * 0.04, top - 0.03], [s * w * 0.22, top - 0.016], [s * w * 0.34, top - 0.02], [s * w * 0.31, top - 0.008]], contrastingColor(wood, [b, look.pale], 1.6), 0.006);
  for (const s of [-1, 1]) {
    p.form([[s * (w / 2 - 0.028), top - 0.012, 1], [s * (w / 2 - 0.028), top - 0.03], [s * (w / 2 - 0.014), top - 0.05], [s * w * 0.5, top - 0.03], [s * w * 0.5, top - 0.012, 1]], look.brass);
  }
  p.in(w / 2, -base - room * 0.42, 1, 1, 0, (q) => drawCrank(q, 0.052, look, 0.5 + r[0] * 5, b));
  p.form(box(-w / 2, top, w / 2, -base), wood);
  p.form([[-w / 2 - 0.012, top + 0.004, 1], [w / 2 + 0.012, top + 0.004, 1], [w / 2 + 0.004, top - 0.014, 1], [-w / 2 - 0.004, top - 0.014, 1]], lerpColor(wood, look.pale, 0.25));
  const cy = -base - room / 2;
  p.form(box(-w / 2 + 0.024, top + 0.016, w / 2 - 0.024, -base - 0.012), look.dark);
  // Velvet corners behind the disc
  if (look.ornament > 0.3) for (const x of [-1, 1]) for (const y of [-1, 1]) p.fill(flowerOf(x * R * 0.88, cy + y * R * 0.88, 0.016), look.brass);
  p.in(0, cy, R, R, 0, (q) => {
    q.disc(0.05, 0.07, 1, withAlpha(look.ink, 0.5));
    drawDisc(q, tune, r[1] < 0.55 ? look.steel : look.brass, look, r[2] * TAU);
  });
  // The arm across the disc with the comb below it
  p.form(box(-0.014, cy, 0.014, cy + R + 0.014), lerpColor(look.brass, look.ink, 0.12));
  const teeth = Math.max(4, Math.min(13, Math.floor(R / (p.fine * 3))));
  for (let i = 0; i < teeth; i++) {
    const y = cy + R * mix(0.3, 0.93, i / (teeth - 1));
    p.line([[0.014, y], [mix(0.036, 0.062, i / teeth), y]], lerpColor(look.steel, look.pale, 0.55), (R / teeth) * 0.36);
  }
  p.fill(box(-0.01, cy + 0.02, -0.004, cy + R), lerpColor(look.brass, look.pale, 0.7));
  p.disc(0, cy, 0.017, look.brass, look.ink);
  // Glass
  p.clip(box(-w / 2 + 0.024, top + 0.016, w / 2 - 0.024, -base - 0.012), () => {
    for (const [x, wide] of [[-0.3, 0.16], [-0.06, 0.05]]) p.fill([[x * w, -base, 1], [(x + wide) * w, -base, 1], [(x + wide + 0.42) * w, top, 1], [(x + 0.42) * w, top, 1]], withAlpha(look.pale, 0.16));
  });
  for (const s of [-1, 1]) {
    const x = s * (w / 2 - 0.012);
    p.form(box(x - 0.01, top + 0.012, x + 0.01, -base - 0.008), lerpColor(wood, look.pale, 0.2));
    if (look.ornament > 0.4) for (let i = 0; i < 6; i++) p.line([[x - 0.01, top + 0.03 + i * (room / 6)], [x + 0.01, top + 0.012 + i * (room / 6)]], dark, 0.005);
  }
  drawCase(p, w + 0.03, base, { ...coat, a: dark }, look, Math.floor(r[3] * 5));
};

/** The low box with a disc that lies flat under an open lid. */
const drawTableDisc: MakeBox = (p, coat, look, tune) => {
  const { a, b, c, r } = coat;
  const R = 0.176 * look.disc;
  const w = R * 2 + 0.05;
  const [h, deep, lid] = [0.085, R * 0.78, 0.2 * mix(0.8, 1, look.disc)];
  const inner = contrastingColor(a, [c, b, look.pale], 1.5);
  // Lid with a picture inside
  p.form([[-w / 2 + 0.014, -h - deep, 1], [-w / 2 + 0.02, -h - deep - lid, 1], [w / 2 - 0.02, -h - deep - lid, 1], [w / 2 - 0.014, -h - deep, 1]], a);
  p.clip(box(-w / 2 + 0.036, -h - deep - lid + 0.018, w / 2 - 0.036, -h - deep - 0.004), () => {
    const [x0, x1, y0, y1] = [-w / 2 + 0.03, w / 2 - 0.03, -h - deep - lid + 0.01, -h - deep];
    p.fill(box(x0, y0, x1, y1), lerpColor(look.pale, inner, 0.32));
    p.disc(mix(x0, x1, 0.25 + 0.5 * r[4]), y0 + lid * 0.36, 0.028, lerpColor(look.brass, look.pale, 0.2));
    p.fill([[x0, y1, 1], [x0, y1 - lid * 0.4, 1], [mix(x0, x1, 0.22), y1 - lid * 0.62], [mix(x0, x1, 0.45), y1 - lid * 0.26], [mix(x0, x1, 0.72), y1 - lid * 0.5], [x1, y1 - lid * 0.2, 1], [x1, y1, 1]], lerpColor(inner, look.pale, 0.35));
    p.fill([[x0, y1, 1], [x0, y1 - lid * 0.16, 1], [mix(x0, x1, 0.4), y1 - lid * 0.3], [x1, y1 - lid * 0.1, 1], [x1, y1, 1]], look.leaf);
    for (const t of [0.2, 0.62, 0.78]) p.fill([[mix(x0, x1, t), y1 - lid * 0.6, 1], [mix(x0, x1, t) + 0.018, y1 - lid * 0.12, 1], [mix(x0, x1, t) - 0.018, y1 - lid * 0.12, 1]], lerpColor(look.leaf, look.ink, 0.4));
  });
  // The inside, seen from slightly above
  p.form([[-w / 2, -h, 1], [-w / 2 + 0.014, -h - deep, 1], [w / 2 - 0.014, -h - deep, 1], [w / 2, -h, 1]], look.dark);
  drawCombFlat(p, R, h, deep, look);
  p.in(0, -h - deep * 0.5, R, R * 0.36, 0, (q) => {
    q.disc(0, 0.12, 1, withAlpha(look.ink, 0.6));
    drawDisc(q, tune, r[1] < 0.6 ? look.brass : look.steel, look, r[2] * TAU);
  });
  p.form([[-0.012, -h - deep * 0.5, 1], [0.012, -h - deep * 0.5, 1], [0.017, -h - 0.004, 1], [-0.017, -h - 0.004, 1]], lerpColor(look.steel, look.pale, 0.2));
  p.disc(0, -h - deep * 0.5, 0.014, look.brass, look.ink);
  drawCase(p, w + 0.014, h, coat, look, Math.floor(r[3] * 5));
  p.in(w / 2 + 0.007, -h * 0.5, 1, 1, 0, (q) => drawKey(q, 0.05, look, r[0] * 1.2));
};
function drawCombFlat(p: Pen, R: number, h: number, deep: number, look: Look) {
  p.form(box(-R * 0.96, -h - deep * 0.2, -R * 0.3, -h - 0.004), look.steel);
  const teeth = Math.max(5, Math.min(12, Math.floor(R / (p.fine * 4))));
  for (let i = 0; i < teeth; i++) p.line([[mix(-R * 0.93, -R * 0.34, i / (teeth - 1)), -h - deep * 0.2], [mix(-R * 0.93, -R * 0.34, i / (teeth - 1)), -h - deep * mix(0.04, 0.13, i / teeth)]], look.ink, 0.0025);
}

/** The long box with a pinned drum and its comb. */
const drawDrumBox: MakeBox = (p, coat, look, tune) => {
  const { a, b, c, r } = coat;
  const [w, h, deep, lid] = [0.46, 0.095, 0.135, 0.17];
  const inner = contrastingColor(a, [b, c, look.pale], 1.5);
  p.form([[-w / 2 + 0.01, -h - deep, 1], [-w / 2 + 0.016, -h - deep - lid * 0.6, 1], [-w * 0.3, -h - deep - lid], [w * 0.3, -h - deep - lid], [w / 2 - 0.016, -h - deep - lid * 0.6, 1], [w / 2 - 0.01, -h - deep, 1]], a);
  p.form([[-w / 2 + 0.034, -h - deep - 0.004, 1], [-w / 2 + 0.036, -h - deep - lid * 0.52, 1], [-w * 0.28, -h - deep - lid + 0.022], [w * 0.28, -h - deep - lid + 0.022], [w / 2 - 0.036, -h - deep - lid * 0.52, 1], [w / 2 - 0.034, -h - deep - 0.004, 1]], lerpColor(inner, look.pale, 0.25));
  p.in(0, -h - deep - lid * 0.42, 1, 1, 0, (q) => paintField(q, w * 0.72, lid * 0.7, Math.floor(r[4] * 5), a, contrastingColor(lerpColor(inner, look.pale, 0.25), [a, look.ink], 1.7), look));
  p.form([[-w / 2, -h, 1], [-w / 2 + 0.01, -h - deep, 1], [w / 2 - 0.01, -h - deep, 1], [w / 2, -h, 1]], look.dark);
  p.fill(box(-w / 2 + 0.02, -h - 0.02, w / 2 - 0.02, -h), lerpColor(look.brass, look.ink, 0.35));
  // Spring barrel and fly wheel on both sides of the drum
  p.in(-w / 2 + 0.056, -h - deep * 0.52, 0.036, 0.05, 0, (q) => {
    drawSpun(q, 0, 1, look.brass, look);
    for (let i = 0; i < 3; i++) q.ring(0, 0, 0.25 + i * 0.22, lerpColor(look.brass, look.ink, 0.6), 0.07);
  });
  p.in(w / 2 - 0.048, -h - deep * 0.56, 0.03, 0.03, r[5] * 3, (q) => {
    q.fill(starOf(10, 0.72, 1), look.ink);
    q.fill(starOf(10, 0.72, 0.86), look.brass);
    q.disc(0, 0, 0.3, look.steel, look.ink);
  });
  p.in(0, -h - deep * 0.62, 1, 1, 0, (q) => drawDrum(q, -w * 0.285, w * 0.325, 0.043, tune, look, r[2]));
  drawComb(p, -w * 0.275, w * 0.315, -h - deep * 0.31, deep * 0.3, look);
  drawCase(p, w + 0.012, h, coat, look, Math.floor(r[3] * 5));
  p.in(w / 2 + 0.006, -h * 0.5, 1, 1, 0, (q) => drawKey(q, 0.055, look, r[0] * 1.2));
};

/** The jewel case: a dancer turns in front of a mirror. */
const drawDancerBox: MakeBox = (p, coat, look, tune) => {
  const { a, b, c, r } = coat;
  const [w, h, lid] = [0.27, 0.13, 0.26];
  const silk = contrastingColor(a, [c, b, look.pale], 1.4);
  p.form([[-w / 2 + 0.006, -h - 0.03, 1], [-w / 2 + 0.012, -h - lid * 0.8, 1], [-w * 0.26, -h - lid - 0.03], [0, -h - lid - 0.05], [w * 0.26, -h - lid - 0.03], [w / 2 - 0.012, -h - lid * 0.8, 1], [w / 2 - 0.006, -h - 0.03, 1]], a);
  const mirror: Pt[] = Array.from({ length: 12 }, (_, i): Pt => [Math.cos((i / 12) * TAU) * w * 0.38, -h - 0.03 - lid * 0.46 + Math.sin((i / 12) * TAU) * lid * 0.43]);
  p.form(mirror, look.brass);
  const glass = mirror.map(([x, y]): Pt => [x * 0.87, (y + h + 0.03 + lid * 0.46) * 0.9 - h - 0.03 - lid * 0.46]);
  p.fill(glass, lerpColor(look.steel, look.pale, 0.6));
  p.clip(glass, () => {
    p.in(-0.026, -h - 0.052, -0.165, 0.165, 0, (q) => drawDancer(q, coat, { ...look, ink: lerpColor(look.ink, look.pale, 0.4) }, Math.floor(r[6] * 2)));
    p.fill(glass, withAlpha(lerpColor(look.steel, look.pale, 0.6), 0.5));
    p.fill([[-w * 0.3, -h, 1], [-w * 0.16, -h, 1], [w * 0.2, -h - lid, 1], [w * 0.06, -h - lid, 1]], withAlpha(look.pale, 0.42));
  });
  p.form([[-w / 2, -h, 1], [-w / 2 + 0.008, -h - 0.045, 1], [w / 2 - 0.008, -h - 0.045, 1], [w / 2, -h, 1]], silk);
  for (let i = 1; i < 8; i++) p.line([[mix(-w / 2, w / 2, i / 8), -h - 0.002], [mix(-w / 2 + 0.008, w / 2 - 0.008, i / 8), -h - 0.043]], lerpColor(silk, look.ink, 0.25), 0.003);
  p.oval(0.018, -h - 0.018, 0.042, 0.014, 0, look.brass, look.ink);
  p.in(0.018, -h - 0.022, 0.215, 0.215, 0, (q) => drawDancer(q, coat, look, Math.floor(r[6] * 2)));
  drawCase(p, w + 0.01, h, { ...coat, a: lerpColor(a, look.ink, 0.06) }, look, 10);
  // A window in the front shows the drum
  p.form(box(-w * 0.27, -h * 0.79, w * 0.27, -h * 0.3), look.dark);
  p.in(0, -h * 0.6, 1, 1, 0, (q) => drawDrum(q, -w * 0.22, w * 0.22, 0.017, tune, look, r[2]));
  drawComb(p, -w * 0.21, w * 0.21, -h * 0.46, 0.019, look);
  p.in(w / 2 + 0.005, -h * 0.5, 1, 1, 0, (q) => drawKey(q, 0.046, look, r[0] * 1.2));
};

/** A bird under a glass bell. */
const drawBell: MakeBox = (p, coat, look, tune) => {
  const { a, b, c, r } = coat;
  const [w, h, tall] = [0.2, 0.082, 0.245];
  const glass: Pt[] = [[-w * 0.42, -h, 1], [-w * 0.42, -h - tall * 0.55], [-w * 0.32, -h - tall * 0.88], [0, -h - tall], [w * 0.32, -h - tall * 0.88], [w * 0.42, -h - tall * 0.55], [w * 0.42, -h, 1]];
  p.form(glass, lerpColor(look.pale, c, 0.16));
  p.clip(glass, () => {
    p.line([[-0.05, -h], [-0.04, -h - tall * 0.3], [0.03, -h - tall * 0.42], [0.075, -h - tall * 0.4]], lerpColor(look.wood, look.ink, 0.3), 0.012);
    p.line([[-0.04, -h - tall * 0.3], [-0.066, -h - tall * 0.5], [-0.05, -h - tall * 0.66]], lerpColor(look.wood, look.ink, 0.3), 0.008);
    for (const [x, y, t] of [[-0.066, 0.52, 2.4], [-0.045, 0.68, 0.6], [-0.075, 0.42, 3.4], [0.07, 0.44, 0.4], [0.055, 0.32, 1.2], [-0.02, 0.3, 2.8]]) p.in(x, -h - tall * y, 0.027, 0.027, t, (q) => q.form([[0, 0, 1], [0.5, -0.36], [1.1, 0, 1], [0.5, 0.36]], look.leaf, lerpColor(look.leaf, look.ink, 0.5)));
    for (const [x, y] of [[-0.068, 0.6], [0.045, 0.24]]) p.fill(flowerOf(x, -h - tall * y, 0.016), c);
    p.in(0.012, -h - tall * 0.42, 0.112, 0.112, 0, (q) => drawBird(q, contrastingColor(lerpColor(look.pale, c, 0.16), [b, a, look.ink], 1.5), lerpColor(c, look.pale, 0.35), look));
    p.fill([[-w * 0.36, -h - tall * 0.2, 1], [-w * 0.35, -h - tall * 0.6], [-w * 0.24, -h - tall * 0.82], [-w * 0.26, -h - tall * 0.56], [-w * 0.28, -h - tall * 0.2, 1]], withAlpha(look.pale, 0.72));
  });
  p.disc(0, -h - tall - 0.01, 0.014, look.brass, look.ink);
  // Round foot with the drum behind a slit
  p.form([[-w / 2, -h, 1], [w / 2, -h, 1], [w / 2 + 0.012, -h * 0.82, 1], [w / 2, -h * 0.64, 1], [w / 2, -h * 0.2, 1], [w / 2 + 0.016, 0, 1], [-w / 2 - 0.016, 0, 1], [-w / 2, -h * 0.2, 1], [-w / 2, -h * 0.64, 1], [-w / 2 - 0.012, -h * 0.82, 1]], a);
  p.fill(box(-w / 2 - 0.01, -h * 0.12, w / 2 + 0.01, 0), lerpColor(a, look.ink, 0.3));
  p.fill(box(-w / 2, -h * 0.98, -w * 0.3, -h * 0.05), withAlpha(look.pale, 0.2));
  p.form(box(-w * 0.32, -h * 0.66, w * 0.32, -h * 0.2), look.dark);
  p.in(0, -h * 0.45, 1, 1, 0, (q) => drawDrum(q, -w * 0.26, w * 0.26, 0.013, tune, look, r[2]));
  p.in(w / 2, -h * 0.42, 1, 1, 0, (q) => drawKey(q, 0.044, look, r[0] * 1.2));
};

/** The round tin with a crank and a painted parade. */
const drawTin: MakeBox = (p, coat, look) => {
  const { a, b, c, r } = coat;
  const [w, h] = [0.165, 0.165];
  p.in(w / 2 - 0.004, -h * 0.55, 1, 1, 0, (q) => drawCrank(q, 0.05, look, r[0] * TAU, contrastingColor(a, [c, b], 1.4)));
  p.form([[-w / 2, -h, 1], [w / 2, -h, 1], [w / 2, -0.012, 1], [w * 0.3, 0.004], [-w * 0.3, 0.004], [-w / 2, -0.012, 1]], a);
  p.clip(box(-w / 2, -h, w / 2, 0.01), () => {
    const paint = contrastingColor(a, [b, look.pale], 1.6);
    if (r[4] < 0.5) for (let i = -3; i < 4; i++) p.fill([[i * 0.055 - 0.012, -h * 0.86, 1], [i * 0.055 + 0.012, -h * 0.86, 1], [i * 0.055 + 0.03, -h * 0.5, 1], [i * 0.055 + 0.012, -h * 0.1, 1], [i * 0.055 - 0.012, -h * 0.1, 1], [i * 0.055 + 0.006, -h * 0.5, 1]], paint);
    else for (let i = -1; i < 2; i++) p.fill(flowerOf(i * 0.056, -h * 0.47, 0.027, 8), paint);
    if (look.ornament > 0.4 && r[4] >= 0.5) for (let i = -1; i < 2; i++) p.disc(i * 0.056, -h * 0.47, 0.009, c);
    for (const y of [-0.9, -0.1]) for (let i = -5; i <= 5; i++) p.disc(i * 0.016, h * y, 0.0052, look.pale);
    p.fill(box(-w / 2, -h, -w * 0.36, 0.01), withAlpha(look.ink, 0.12));
    p.fill(box(-w * 0.32, -h, -w * 0.16, 0.01), withAlpha(look.pale, 0.35));
    p.fill(box(w * 0.32, -h, w / 2, 0.01), withAlpha(look.ink, 0.28));
  });
  p.oval(0, -h, w / 2, 0.02, 0, lerpColor(look.brass, look.pale, 0.3), look.ink);
  p.oval(0, -h, w * 0.4, 0.014, 0, look.brass);
  for (let i = 0; i < 5; i++) p.oval(Math.cos((i / 5) * TAU) * w * 0.24, -h + Math.sin((i / 5) * TAU) * 0.007, 0.007, 0.0028, 0, look.ink);
};

/** Only the works: brass plate, spring, drum and comb. */
const drawWorks: MakeBox = (p, coat, look, tune) => {
  const r = coat.r;
  const w = 0.25;
  p.form([[-w / 2, 0, 1], [-w / 2, -0.024, 1], [w / 2, -0.024, 1], [w / 2, 0, 1]], lerpColor(look.brass, look.ink, 0.25));
  p.fill(box(-w / 2, -0.024, w / 2, -0.017), lerpColor(look.brass, look.pale, 0.5));
  p.in(-w * 0.31, -0.084, 0.054, 0.054, r[5] * 3, (q) => {
    drawSpun(q, 0, 1, look.brass, look);
    q.line(Array.from({ length: 22 }, (_, i): Pt => [...spoke(i * 0.7, 0.16 + i * 0.033)]), lerpColor(look.brass, look.ink, 0.7), 0.06);
    q.disc(0, 0, 0.16, look.steel, look.ink);
  });
  p.in(w * 0.12, -0.092, 1, 1, 0, (q) => drawDrum(q, -0.076, 0.076, 0.036, tune, look, r[2]));
  drawComb(p, w * 0.12 - 0.075, w * 0.12 + 0.075, -0.066, 0.044, look);
  p.in(w * 0.12 + 0.092, -0.09, 0.02, 0.02, r[6] * 2, (q) => {
    q.fill(starOf(9, 0.7, 1), look.ink);
    q.fill(starOf(9, 0.7, 0.84), look.brass);
  });
  p.in(-w * 0.31, -0.138, 1, 1, -Math.PI / 2, (q) => drawKey(q, 0.055, look, r[0] * 1.2));
};

/** A little house: two dancers turn in the doors, a disc turns in the gable. */
const drawHouse: MakeBox = (p, coat, look, tune) => {
  const { a, b, c, r } = coat;
  const [w, h] = [0.25, 0.165];
  const roof = contrastingColor(a, [b, c, look.ink], 1.4);
  p.form([[-w * 0.44, 0, 1], [-w * 0.44, -h, 1], [0, -h - 0.135, 1], [w * 0.44, -h, 1], [w * 0.44, 0, 1]], a);
  if (look.ornament > 0.35) for (let i = 0; i < 5; i++) p.line([[-w * 0.44, -h * (0.2 + i * 0.2)], [w * 0.44, -h * (0.2 + i * 0.2)]], lerpColor(a, look.ink, 0.2), 0.0025);
  p.in(0, -h - 0.028, 0.049, 0.049, 0, (q) => drawDisc(q, tune, look.brass, look, r[2] * TAU));
  for (const s of [-1, 1]) {
    const door: Pt[] = [[s * w * 0.2 - 0.04, -0.018, 1], [s * w * 0.2 - 0.04, -h * 0.62], [s * w * 0.2, -h * 0.82], [s * w * 0.2 + 0.04, -h * 0.62], [s * w * 0.2 + 0.04, -0.018, 1]];
    p.form(door, look.dark);
    p.in(s * w * 0.2, -0.024, 0.112, 0.112, 0, (q) => drawDancer(q, { ...coat, b: s < 0 ? c : b, r: s < 0 ? r : [...r].reverse() }, look, 0));
    if (look.ornament > 0.55) p.line(door.slice(0, 5), contrastingColor(a, [look.pale, c], 1.5), 0.006);
  }
  p.form(box(-w * 0.5, -0.02, w * 0.5, 0), lerpColor(look.wood, look.ink, 0.15));
  for (const s of [-1, 1]) {
    const slope: Pt[] = [[0, -h - 0.17, 1], [s * w * 0.6, -h + 0.018, 1], [s * w * 0.55, -h + 0.038, 1], [0, -h - 0.126, 1]];
    p.form(slope, s < 0 ? lerpColor(roof, look.pale, 0.2) : lerpColor(roof, look.ink, 0.12));
    if (look.ornament > 0.35) for (let i = 1; i < 7; i++) p.disc(s * w * 0.085 * i, mix(-h - 0.128, -h + 0.038, i / 6.6), 0.009, contrastingColor(roof, [look.pale, c], 1.5));
  }
  p.in(w * 0.44, -h * 0.42, 1, 1, 0, (q) => drawKey(q, 0.042, look, r[0] * 1.2));
};

/** A grand piano with the works under its raised lid. */
const drawPiano: MakeBox = (p, coat, look, tune) => {
  const { a, b, c, r } = coat;
  const w = 0.3;
  const leg = lerpColor(a, look.ink, 0.2);
  for (const x of [-0.4, 0.02, 0.42]) {
    p.form([[x * w - 0.012, -0.1, 1], [x * w + 0.012, -0.1, 1], [x * w + 0.006, -0.012, 1], [x * w - 0.006, -0.012, 1]], leg);
    p.disc(x * w, -0.008, 0.008, look.brass, look.ink);
  }
  p.line([[w * 0.3, -0.15], [w * 0.22, -0.23]], look.brass, 0.006);
  const lid: Pt[] = [[-w * 0.36, -0.158, 1], [-w * 0.22, -0.25], [w * 0.1, -0.33], [w * 0.4, -0.345, 1], [w * 0.36, -0.31], [w * 0.1, -0.275], [-w * 0.14, -0.2], [-w * 0.24, -0.156, 1]];
  p.form(lid, lerpColor(a, look.pale, 0.14));
  p.fill([[-w * 0.24, -0.156, 1], [-w * 0.14, -0.2], [w * 0.1, -0.275], [w * 0.36, -0.31], [w * 0.4, -0.158, 1]], withAlpha(look.dark, 0.9));
  p.in(0.018, -0.178, 1, 1, 0, (q) => drawDrum(q, -0.052, 0.078, 0.02, tune, look, r[2]));
  drawComb(p, -0.034, 0.096, -0.17, 0.018, look);
  p.form([[-w / 2, -0.158, 1], [w * 0.46, -0.158, 1], [w / 2, -0.14], [w / 2, -0.112], [w * 0.46, -0.094, 1], [-w * 0.46, -0.094, 1], [-w / 2, -0.104, 1]], a);
  p.fill(box(-w * 0.49, -0.156, w * 0.46, -0.148), lerpColor(a, look.pale, 0.45));
  // Keys at the left end
  p.form(box(-w / 2 - 0.026, -0.128, -w * 0.28, -0.11), look.pale);
  for (let i = 1; i < 8; i++) p.line([[mix(-w / 2 - 0.026, -w * 0.28, i / 8), -0.128], [mix(-w / 2 - 0.026, -w * 0.28, i / 8), -0.11]], look.ink, 0.002);
  p.in(w * 0.12, -0.122, 1, 1, 0, (q) => paintField(q, w * 0.62, 0.05, Math.floor(r[3] * 5), c, contrastingColor(a, [b, look.pale], 1.6), look));
};

/** An egg on a stand, open, with a dancer inside. */
const drawEgg: MakeBox = (p, coat, look) => {
  const { a, b, c, r } = coat;
  const cy = -0.15;
  const shell: Pt[] = [[0, cy - 0.125], [0.062, cy - 0.075], [0.086, cy + 0.01], [0.06, cy + 0.078], [0, cy + 0.1], [-0.06, cy + 0.078], [-0.086, cy + 0.01], [-0.062, cy - 0.075]];
  for (const s of [-1, 0, 1]) p.line([[s * 0.02, -0.06], [s * 0.05, -0.03], [s * 0.066, 0]], look.ink, 0.011 + p.rim * 2);
  for (const s of [-1, 0, 1]) p.line([[s * 0.02, -0.06], [s * 0.05, -0.03], [s * 0.066, 0]], look.brass, 0.011);
  p.form(shell, a);
  p.clip(shell, () => {
    const paint = contrastingColor(a, [b, look.pale], 1.6);
    for (let i = -4; i <= 4; i++) {
      p.line([[i * 0.034 - 0.09, cy + 0.12], [i * 0.034 + 0.09, cy - 0.14]], paint, 0.0035);
      p.line([[i * 0.034 + 0.09, cy + 0.12], [i * 0.034 - 0.09, cy - 0.14]], paint, 0.0035);
    }
    if (look.ornament > 0.4) for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) p.disc(i * 0.034 + (j & 1) * 0.017, cy + j * 0.0245 - 0.01, 0.0055, look.pale);
    p.fill([[0.02, cy + 0.12, 1], [0.07, cy + 0.03], [0.06, cy - 0.1], [0.12, cy - 0.1, 1], [0.12, cy + 0.12, 1]], withAlpha(look.ink, 0.25));
  });
  const door: Pt[] = Array.from({ length: 12 }, (_, i): Pt => [Math.cos((i / 12) * TAU) * 0.052, cy + 0.005 + Math.sin((i / 12) * TAU) * 0.074]);
  p.form(door, look.brass);
  const inside = door.map(([x, y]): Pt => [x * 0.86, (y - cy) * 0.9 + cy]);
  p.fill(inside, lerpColor(look.dark, c, 0.25));
  p.clip(inside, () => p.in(0, cy + 0.062, 0.128, 0.128, 0, (q) => drawDancer(q, coat, look, Math.floor(r[6] * 2))));
  p.disc(0, cy - 0.137, 0.013, look.brass, look.ink);
};

/** Spare discs that lean on each other. */
const drawSpare: MakeBox = (p, coat, look, tune) => {
  const r = coat.r;
  const R = 0.082 * mix(0.6, 1, look.disc);
  [look.steel, coat.b, look.brass].forEach((metal, i) => {
    p.in((i - 1) * R * 0.72, -R - (i === 1 ? 0.012 : 0), R, R, 0, (q) => drawDisc(q, tune, metal, look, r[i + 1] * TAU));
  });
};

/** What to draw, how much of the shelf it takes and how high it stands. */
type Stock = readonly [MakeBox, number, number];
const GREAT: Stock[] = [[drawCabinet, 0.44, 0.56], [drawTableDisc, 0.5, 0.45], [drawDrumBox, 0.58, 0.43], [drawTableDisc, 0.5, 0.45], [drawCabinet, 0.44, 0.56]];
const MIDDLE: Stock[] = [[drawDancerBox, 0.36, 0.46], [drawPiano, 0.38, 0.36], [drawHouse, 0.34, 0.35], [drawBell, 0.29, 0.36], [drawDancerBox, 0.36, 0.46], [drawBell, 0.29, 0.36]];
const LITTLE: Stock[] = [[drawWorks, 0.3, 0.23], [drawTin, 0.26, 0.21], [drawEgg, 0.22, 0.32], [drawSpare, 0.3, 0.19]];

/** One note of height 1 with its head at 0,0. */
function drawNote(p: Pen, kind: number, color: string) {
  const head = (x: number, y: number) => p.oval(x, y, 0.21, 0.155, -0.35, color);
  head(0, 0);
  p.line([[0.18, -0.04], [0.18, -0.92]], color, 0.075);
  if (kind === 0) p.fill([[0.15, -0.95, 1], [0.26, -0.74], [0.5, -0.56], [0.42, -0.22, 1], [0.4, -0.46], [0.15, -0.62, 1]], color);
  if (kind === 1) {
    head(0.62, -0.1);
    p.line([[0.8, -0.14], [0.8, -1.02]], color, 0.075);
    p.fill([[0.145, -0.96, 1], [0.838, -1.08, 1], [0.838, -0.86, 1], [0.145, -0.74, 1]], color);
  }
}

const ROW = 0.7;
const BLOCK = 1.27;

// scheme-mode: semantic — wall and shelves from the background, cases from all foreground colours, brass and steel mixed from the palette
export const musicBoxDiscs: PatternGenerator = {
  name: 'music-box-discs',
  displayName: 'Music Box Discs',
  description:
    'Shelves of old music boxes with punched discs, pinned drums and steel combs, in painted cases with ballerinas, songbirds, pianos, little houses and winding keys, while notes rise into the air. Melody, mechanical, vintage toy, nursery.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const seen = pictureTest(options, { unit });

    // ── Colours ──
    const { night, pale, ink, strong, hue } = readTones(bg, fgColors);
    const white = lerpColor(pale, '#ffffff', 0.35);
    const gold = hue(43, 0.55);
    const wood = lerpColor(lerpColor(gold, hue(12, 0.4), 0.4), ink, night ? 0.35 : 0.22);
    const warm = hasWarmth([bg, ...fgColors]);
    const look: Look = {
      ink,
      pale: white,
      shade: withAlpha(ink, night ? 0.45 : 0.2),
      brass: gold,
      steel: lerpColor(lerpColor(pale, ink, 0.26), hue(215, 0.3), 0.1),
      wood,
      dark: lerpColor(ink, strong[0], 0.16),
      skins: warm ? ['#f3cdaa', '#c98f63', '#8a5a3c', '#e2aa7f'] : [0.1, 0.3, 0.46, 0.2].map((t) => lerpColor(pale, ink, t)),
      hairs: warm ? [lerpColor('#3b2416', ink, 0.4), ink, '#7a4524'] : [ink, lerpColor(ink, pale, 0.2), lerpColor(ink, pale, 0.12)],
      strong,
      leaf: hue(140, 0.3),
      ornament: getParam(options, paramDefs, 'ornament'),
      melody: getParam(options, paramDefs, 'melody'),
      disc: getParam(options, paramDefs, 'discSize'),
    };
    const wall = night ? lerpColor(bg, strong[1 % strong.length], 0.1) : lerpColor(bg, strong[1 % strong.length], 0.12);

    ctx.save();
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pen = new Pen(ctx, 1 / unit, ink, 0.0015);
    const [shiftX, shiftY, greatRoll, middleRoll, littleRoll] = rolls(place(0), 5);
    const steps = unit < 260 ? 24 : 48;

    const rows = { from: Math.floor((-halfY - 0.4) / ROW), to: Math.ceil((halfY + 0.7) / ROW) };
    for (let row = rows.from; row <= rows.to; row++) {
      const shelf = (row + 0.5) * ROW + (shiftY - 0.5) * 0.12;
      if (shelf - ROW > halfY + 0.02 || shelf < -halfY - 0.12) continue;

      // ── Wallpaper: the richer the ornament, the fuller its flowers ──
      const sprig = 0.105;
      if (sprig > pen.fine * 13) {
        const bloom = lerpColor(wall, strong[3 % strong.length], 0.3);
        const leaves = lerpColor(wall, strong[2 % strong.length], 0.24);
        const size = 0.028 * look.ornament ** 1.4;
        for (let j = 0; j * sprig < ROW; j++) for (let i = Math.floor(-halfX / sprig) - 1; i * sprig < halfX + sprig; i++) {
          const [x, y] = [(i + (j & 1) * 0.5) * sprig, shelf - 0.03 - j * sprig * 0.9];
          if (look.ornament > 0.45) for (const s of [-1, 1]) pen.oval(x + s * size * 0.9, y + size * 1.15, size * 0.62, size * 0.26, s * -0.6, leaves);
          if (look.ornament > 0.3) for (let a = 0; a < 5; a++) pen.disc(x + Math.cos((a / 5) * TAU - 1.57) * size * 0.56, y + Math.sin((a / 5) * TAU - 1.57) * size * 0.56, size * 0.42, bloom);
          pen.disc(x, y, Math.max(size * 0.3, 0.003), look.ornament > 0.3 ? wall : bloom);
        }
      }

      // ── Wall: great discs of paper colour, punched with the tune ──
      for (let i = Math.floor(-halfX / 0.42) - 2; i <= Math.ceil(halfX / 0.42) + 1; i++) {
        const r = rolls(place(1, i, row), 4);
        const [x, y, far] = [(i + 0.5 + shiftX + (row & 1) * 0.5) * 0.42, shelf - 0.36 + (r[0] - 0.5) * 0.12, mix(0.17, 0.2, r[1]) * mix(0.85, 1.05, look.disc)];
        if (!seen(x, y, far)) continue;
        const tone = lerpColor(wall, i & 1 ? strong[2 % strong.length] : night ? pale : ink, night ? 0.1 : 0.1);
        pen.disc(x, y, far, tone);
        ctx.strokeStyle = wall;
        ctx.lineWidth = Math.max(far * 0.05, pen.fine);
        ctx.beginPath();
        for (const [time, high, long] of composeTune(place(2, i, row), look.melody, steps)) {
          const [a, d] = [r[2] * TAU + time * TAU, far * mix(0.9, 0.3, high)];
          ctx.moveTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
          ctx.arc(x, y, d, a, a + Math.max(0.01, long * TAU * 0.5));
        }
        ctx.stroke();
        pen.disc(x, y, far * 0.09, wall);
      }

      // ── Shelf with a lace edge ──
      const board = wrapIndex(row, 2) ? strong[1 % strong.length] : strong[2 % strong.length];
      const lace = lerpColor(white, board, 0.16);
      ctx.fillStyle = look.shade;
      ctx.fillRect(-halfX, shelf + 0.02, halfX * 2, 0.06);
      const scallop = 0.052;
      for (let i = Math.floor(-halfX / scallop) - 1; i <= Math.ceil(halfX / scallop); i++) {
        const x = (i + 0.5) * scallop;
        pen.disc(x, shelf + 0.03, scallop * 0.54, lace, lerpColor(lace, ink, 0.45));
      }
      for (let i = Math.floor(-halfX / scallop) - 1; i <= Math.ceil(halfX / scallop); i++) {
        const x = (i + 0.5) * scallop;
        pen.disc(x, shelf + 0.038, scallop * 0.14, board);
        pen.disc(x + scallop * 0.26, shelf + 0.032, scallop * 0.07, board);
        pen.disc(x - scallop * 0.26, shelf + 0.032, scallop * 0.07, board);
      }
      ctx.fillStyle = wood;
      ctx.fillRect(-halfX - 0.01, shelf, halfX * 2 + 0.02, 0.026);
      ctx.fillStyle = lerpColor(wood, white, 0.35);
      ctx.fillRect(-halfX - 0.01, shelf, halfX * 2 + 0.02, 0.007);

      // ── Boxes ──
      const offset = (shiftX - 0.5) * 0.5 + (row & 1) * BLOCK * 0.46;
      for (let col = Math.floor((-halfX - offset) / BLOCK) - 1; col <= Math.ceil((halfX - offset) / BLOCK); col++) {
        const own = rolls(place(3, col, row), 4);
        const n = col + row * 2;
        const trio = [
          GREAT[wrapIndex(n + Math.floor(greatRoll * 5), GREAT.length)],
          MIDDLE[wrapIndex(n + Math.floor(middleRoll * 6), MIDDLE.length)],
          LITTLE[wrapIndex(n + Math.floor(littleRoll * 4), LITTLE.length)],
        ];
        const order = own[0] < 0.34 ? [0, 1, 2] : own[0] < 0.67 ? [2, 0, 1] : [1, 0, 2];
        const total = trio.reduce((sum, [, wide]) => sum + wide, 0);
        let x = offset + col * BLOCK + (own[1] - 0.5) * 0.03;
        for (const k of order) {
          const [make, wide, tall] = trio[k];
          const scale = [1.05, 1.13, 1.2][k];
          const room = (wide / total) * BLOCK;
          x += room / 2;
          const here = x;
          x += room / 2;
          if (here + 0.36 < -halfX || here - 0.36 > halfX) continue;
          const stream = place(4, col, row, k);
          const r = rolls(stream, 10);
          const a = strong[wrapIndex(n * 3 + k + Math.floor(own[2] * 7), strong.length)];
          const others = withoutColor(strong, a);
          const b = others[Math.floor(r[7] * others.length)];
          const left = withoutColor(others, b);
          const coat: Coat = { a, b, c: left[Math.floor(own[3] * left.length)], r };
          const tune = composeTune(stream, look.melody, steps);
          pen.fill([[here - room * 0.42, shelf + 0.002, 1], [here - room * 0.4, shelf - 0.012], [here + room * 0.46, shelf - 0.012], [here + room * 0.5, shelf + 0.002, 1]], withAlpha(ink, 0.3));
          pen.in(here, shelf, scale, scale, 0, (p) => make(p, coat, look, tune));

          // ── Notes rise in a curl ──
          const high = tall * scale + 0.05;
          const count = Math.floor((ROW - 0.085 - high) / 0.066);
          const side = r[4] < 0.5 ? -1 : 1;
          const second = look.melody > 0.5 && room > 0.27;
          for (let j = 0; j < count * (second ? 2 : 1); j++) {
            const i = j % count;
            const strand = j < count ? 0 : room * 0.36 * side;
            if (i / count > look.melody * 1.1) continue;
            const t = i / 4;
            const size = mix(0.066, 0.046, t) * mix(0.9, 1.16, look.melody);
            const color = contrastingColor(wall, [strong[wrapIndex(i + n + k + (strand ? 2 : 0), strong.length)], night ? white : ink], 1.6);
            pen.in(here + strand + side * 0.055 * Math.sin(i * 1.7 + r[5] * 3 + (strand ? 2 : 0)), shelf - high - i * 0.066 - (strand ? 0.03 : 0), size, size, side * 0.22 * Math.cos(i * 1.7), (p) => drawNote(p, (i + Math.floor(r[6] * 3)) % 3, color));
          }
        }
      }
    }
    ctx.restore();
  },
};
