import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'truckSize', label: 'Truck Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'traffic', label: 'Traffic', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

type Marks = Array<readonly [string, number[]]>;
const parsed = new Map<string, Marks>();
function parse(text: string): Marks {
  const known = parsed.get(text);
  if (known) return known;
  const marks: Marks = [...text.matchAll(/([A-Z])([^A-Z]*)/g)].map(([, name, rest]) => [name, (rest.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number)]);
  if (parsed.size < 4000) parsed.set(text, marks);
  return marks;
}

/** Path text with absolute numbers: M, L, Q, C, Z as in SVG, E x y rx ry [turn] for an ellipse, R x y w h [r] for a box. */
function trace(ctx: Ctx, text: string) {
  for (const [name, n] of parse(text)) {
    if (name === 'M') ctx.moveTo(n[0], n[1]);
    else if (name === 'L') for (let i = 0; i < n.length; i += 2) ctx.lineTo(n[i], n[i + 1]);
    else if (name === 'Q') for (let i = 0; i < n.length; i += 4) ctx.quadraticCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3]);
    else if (name === 'C') for (let i = 0; i < n.length; i += 6) ctx.bezierCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], n[i + 5]);
    else if (name === 'Z') ctx.closePath();
    else if (name === 'R') {
      ctx.moveTo(n[0], n[1]);
      ctx.roundRect(n[0], n[1], n[2], n[3], n[4] ?? 0);
    } else {
      const turn = n[4] ?? 0;
      ctx.moveTo(n[0] + Math.cos(turn) * n[2], n[1] + Math.sin(turn) * n[2]);
      ctx.ellipse(n[0], n[1], n[2], n[3], turn, 0, TAU);
    }
  }
}

class Brush {
  constructor(readonly ctx: Ctx) {}
  fill(color: string, path: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.fill();
  }
  line(color: string, width: number, path: string) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = width;
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.stroke();
  }
  box(color: string, x: number, y: number, w: number, h: number) {
    this.ctx.fillStyle = color;
    this.ctx.fillRect(x, y, w, h);
  }
  at(x: number, y: number, scale: number, turn: number, flip: number, draw: () => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    this.ctx.rotate(turn);
    this.ctx.scale(scale * flip, scale);
    draw();
    this.ctx.restore();
  }
  inside(path: string, draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
}

/** Paint pots of one truck */
interface Paint {
  body: string;
  second: string;
  third: string;
  gold: string;
  pale: string;
  ink: string;
  red: string;
  blue: string;
  leaf: string;
  tire: string;
  glass: string;
  skin: string;
}

// ── Pictures for the panels, in a box from -20 to 20 ────────────────────────

type Picture = (brush: Brush, paint: Paint, ground: string) => void;
const on = (ground: string, ...wanted: string[]) => contrastingColor(ground, wanted, 1.6);

const peacock: Picture = (brush, { blue, gold, leaf, pale, ink, red }, ground) => {
  const fan = on(ground, leaf, blue, pale, ink);
  const eye = on(fan, gold, pale, ink);
  for (let i = 0; i <= 8; i++) {
    brush.at(0, 9, 1, ((i - 4) * Math.PI) / 9.4, 1, () => {
      brush.fill(i % 2 ? fan : lerpColor(fan, pale, 0.22), 'M-1 0C-6 -14 -5.6 -25 0 -27C5.6 -25 6 -14 1 0Z');
      brush.fill(eye, 'E0 -21 2.8 3.4');
      brush.fill(on(eye, red, blue, ink), 'E0 -20.4 1.5 1.9');
    });
  }
  const body = on(fan, blue === fan ? pale : blue, gold, pale, ink);
  brush.fill(body, 'M-6 17C-9 8 -4 4 -3 -1C-2.4 -5 -3 -8 0 -9.6C3 -8 2.4 -5 3 -1C4 4 9 8 6 17Z');
  brush.line(on(ground, gold, pale, ink), 0.8, 'M0 -10L0 -14M-0.6 -10L-3 -13.4M0.6 -10L3 -13.4');
  brush.fill(gold, 'M-1.2 -6L1.2 -6L0 -3.4Z');
  brush.fill(on(body, pale, ink), 'E-1.4 -7.4 0.7 0.7E1.4 -7.4 0.7 0.7M-4 14Q0 18 4 14Q0 10 -4 14Z');
};

const tiger: Picture = (brush, { gold, pale, ink, red }, ground) => {
  const coat = on(ground, gold, red, pale, ink);
  const stripe = on(coat, ink, pale);
  brush.fill(coat, 'E-11 -11 5 5E11 -11 5 5M0 -15C12 -15 17 -6 16 2C15 11 8 17 0 17C-8 17 -15 11 -16 2C-17 -6 -12 -15 0 -15Z');
  brush.fill(on(coat, red, ink), 'E-11 -11.4 2.4 2.4E11 -11.4 2.4 2.4');
  brush.fill(on(coat, pale, ink), 'E-4.4 8 5.6 5E4.4 8 5.6 5E0 12.4 4 3.6E-6.4 -2.4 3.4 2.6 0.2E6.4 -2.4 3.4 2.6 -0.2');
  brush.line(stripe, 1.7, 'M0 -14L0 -8M-4 -13.6L-2.6 -8.6M4 -13.6L2.6 -8.6M-15 -3L-10.6 -1.6M-15.4 2L-11 2.4M-14 7L-10.6 6M15 -3L10.6 -1.6M15.4 2L11 2.4M14 7L10.6 6');
  brush.fill(stripe, 'E-6.2 -2.2 1.5 1.7E6.2 -2.2 1.5 1.7M-2.8 3.6L2.8 3.6L0 6.6Z');
  brush.line(stripe, 0.9, 'M0 6.6L0 9M0 9Q-3 11.6 -5.4 9.4M0 9Q3 11.6 5.4 9.4M-7 8L-13 7M-7 9.6L-12.4 10.6M7 8L13 7M7 9.6L12.4 10.6');
  brush.fill(red, 'M-1.8 10.8L1.8 10.8Q1.4 14 0 14Q-1.4 14 -1.8 10.8Z');
};

const lake: Picture = (brush, { blue, gold, leaf, pale, ink, red }) => {
  const sky = lerpColor(gold, pale, 0.45);
  const water = lerpColor(blue, pale, 0.22);
  brush.box(sky, -60, -40, 120, 46);
  brush.fill(red, 'E9 -8 5 5');
  brush.fill(lerpColor(blue, ink, 0.15), 'M-44 4L-30 -12L-20 0L-10 -17L4 2L14 -9L26 3L38 -10L50 4Z');
  brush.fill(pale, 'M-10 -17L-13.6 -11L-10.6 -12.4L-8.6 -10.4L-6 -12ZM14 -9L11.6 -6.2L14 -7L16.6 -6ZM-30 -12L-32.6 -9L-30 -9.8L-27.4 -8.8Z');
  brush.box(water, -60, 3, 120, 40);
  brush.line(lerpColor(water, pale, 0.6), 0.8, 'M-17 8L-9 8M-4 12L6 12M8 7.6L16 7.6M-15 16L-7 16M4 17L15 17M-34 10L-24 10M24 13L36 13');
  brush.fill(leaf, 'M-60 20L-60 5Q-30 1 -22 6Q-15 10 -20 20ZE-15 1 2.2 6.4E-19 0 2.4 8E30 2 2.4 7E35 1 2.4 8');
  brush.fill(red, 'M-32 4L-27 -1L-22 4Z');
  brush.box(pale, -30.6, 4, 7.4, 5);
  brush.fill(pale, 'M3 -3L3 9L-4 9ZM4.2 -5L4.2 9L11 9Z');
  brush.fill(ink, 'M-6 10L13 10L10 13.6L-3 13.6Z');
};

const eyes: Picture = (brush, { blue, pale, ink, gold, red }, ground) => {
  const lid = on(ground, ink, pale);
  brush.fill(lid, 'M-19 2Q0 -17 19 2Q0 16 -19 2Z');
  brush.fill(on(lid, pale, ink), 'M-15.4 2Q0 -11 15.4 2Q0 12 -15.4 2Z');
  brush.fill(blue, 'E0 0.6 6.6 6.6');
  brush.fill(on(blue, ink, pale), 'E0 0.6 3.4 3.4');
  brush.fill(pale, 'E2.2 -1.8 1.5 1.5');
  brush.line(lid, 1.3, 'M-13 -6L-16 -10M-7 -9.4L-8.8 -14M0 -10.6L0 -15.6M7 -9.4L8.8 -14M13 -6L16 -10');
  brush.fill(on(ground, red, gold, ink), 'M0 13C-1.8 15.4 -1.8 18.6 0 18.6C1.8 18.6 1.8 15.4 0 13Z');
  brush.line(on(ground, gold, red, ink), 1.6, 'M-17 11Q-11 17 -5 15M17 11Q11 17 5 15');
};

const rose: Picture = (brush, { red, pale, leaf, ink, gold }, ground) => {
  const petal = on(ground, red, pale, gold, ink);
  const [deep, soft] = [lerpColor(petal, ink, 0.3), lerpColor(petal, pale, 0.4)];
  brush.fill(on(ground, leaf, ink, pale), 'M-6 8C-16 4 -20 9 -20 16C-14 18 -8 16 -4 11ZM6 8C16 4 20 9 20 16C14 18 8 16 4 11ZM-8 -6C-16 -8 -18 -14 -17 -19C-10 -18 -6 -13 -5 -8ZM8 -6C16 -8 18 -14 17 -19C10 -18 6 -13 5 -8Z');
  brush.fill(petal, 'E0 -7.6 8 6.6E-7.6 0 6.8 8E7.6 0 6.8 8E0 7.4 9 6.6');
  brush.fill(deep, 'E0 0 8.4 8');
  brush.fill(petal, 'M-7.6 -1C-6 -8 5 -9 7 -2C8 5 -1 9 -5 5C-2 6 4 4 3 -1C1 -5 -5 -4 -7.6 -1Z');
  brush.fill(soft, 'M-3.6 0C-3 -3.6 2.4 -3.8 2.8 0C2.6 3 -2 3.6 -3.6 0Z');
  brush.line(soft, 1, 'M-12.6 -3Q-13.6 4 -8.6 7M12.6 -3Q13.6 4 8.6 7M-5 12Q0 14.4 5 12M-5 -12.4Q0 -14.4 5 -12.4');
};

const STAR = Array.from({ length: 16 }, (_, i) => `${i ? 'L' : 'M'}${(Math.sin((i * TAU) / 16) * (i % 2 ? 0.62 : 1)).toFixed(3)} ${(-Math.cos((i * TAU) / 16) * (i % 2 ? 0.62 : 1)).toFixed(3)}`).join('') + 'Z';
const star: Picture = (brush, { red, gold, blue, pale, ink }, ground) => {
  const colors = [on(ground, red, gold, ink), 0, 0].reduce<string[]>((list, _, i) => (i === 0 ? [on(ground, red, gold, pale, ink)] : [...list, on(list[i - 1], [gold, blue][i - 1], pale, ink)]), []);
  colors.forEach((color, i) => brush.at(0, 0, [18, 13, 8][i], (i * TAU) / 16, 1, () => brush.fill(color, STAR)));
  brush.fill(on(colors[2], pale, ink), 'E0 0 3 3');
  for (let i = 0; i < 4; i++) brush.at(0, 0, 1, (i * TAU) / 4 + TAU / 8, 1, () => brush.fill(on(ground, gold, blue, ink), 'E0 -19.6 2.2 2.2'));
};

const parrots: Picture = (brush, { leaf, red, gold, pale, ink, blue }, ground) => {
  const branch = on(ground, ink, pale);
  brush.line(branch, 1.6, 'M-20 12Q0 7 20 12');
  for (const side of [-1, 1]) {
    brush.at(side * 8.6, 0, 1, 0, side, () => {
      const body = side < 0 ? on(ground, leaf, blue, pale, ink) : on(ground, red, blue, pale, ink);
      brush.fill(body, 'M-6 -9C-6 -15 3 -16 5 -9C7 -2 5 8 1 11L3 21L-2 20L-3 11C-7 6 -6 -3 -6 -9Z');
      brush.fill(on(body, gold, pale, ink), 'M3 -6C7 -1 6 7 1 10C-1 4 -1 -3 3 -6Z');
      brush.fill(on(ground, gold, red, ink), 'M-5.6 -11C-9.4 -10.6 -9.6 -7 -8 -5.4C-7.4 -7 -6.6 -7.4 -5 -7.6Z');
      brush.fill(on(body, pale, ink), 'E-2.4 -10.4 1.7 1.7');
      brush.fill(on(on(body, pale, ink), ink, pale), 'E-2.6 -10.4 0.8 0.8');
    });
  }
  brush.fill(on(ground, red, gold, ink), 'M0 -2C-5 -7 -4 -11 0 -8.6C4 -11 5 -7 0 -2Z');
};

const swan: Picture = (brush, { blue, pale, gold, leaf, red, ink }) => {
  const water = lerpColor(blue, pale, 0.12);
  brush.box(lerpColor(pale, gold, 0.4), -60, -40, 120, 46);
  brush.box(water, -60, 5, 120, 40);
  const white = on(water, pale, ink);
  brush.fill(leaf, 'M-22 6L-19 -12L-17 6ZM-17 6L-12 -8L-12 6ZM22 6L19 -13L17 6ZM17 6L13 -7L12 6Z');
  brush.fill(on(leaf, red, gold), 'E-19 -13 1.6 3.4E19 -14 1.6 3.4');
  brush.fill(white, 'M-9 -4C-9 -11 -1 -12 -1.6 -5C-2 -1 -6 1 -5 5C4 -2 13 0 15 3C15 10 8 13 0 13C-8 13 -11 8 -9 2C-8 -1 -5 -3 -5 -6C-5 -7.6 -7 -7.4 -7 -5Z');
  brush.fill(red, 'M-8.8 -6.4L-12.8 -3.6L-8.6 -3Z');
  brush.fill(ink, 'E-6.4 -7.4 0.7 0.7');
  brush.line(lerpColor(white, blue, 0.45), 1, 'M3 6Q8 4 12 5M2 9Q7 8 11 8.6');
  brush.line(lerpColor(water, pale, 0.6), 0.9, 'M-18 14L-9 15M8 16L18 15M-6 18L4 18.6');
};

const PICTURES: Picture[] = [peacock, tiger, lake, rose, eyes, star, parrots, swan];

// ── Ornament ────────────────────────────────────────────────────────────────

/** A band of small painted shapes; the count is whole, so both ends match. */
function band(brush: Brush, x: number, y: number, w: number, h: number, kind: number, ground: string, one: string, two: string) {
  brush.box(ground, x, y, w, h);
  const wide = [h * 0.92, h * 1.1, h * 1.25, h * 0.86][kind];
  const count = Math.max(1, Math.round(w / wide));
  const step = w / count;
  const { ctx } = brush;
  for (const part of [0, 1]) {
    ctx.fillStyle = part ? two : one;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const cx = x + (i + 0.5) * step;
      const cy = y + h / 2;
      if (kind === 0) {
        if (part) {
          ctx.moveTo(cx + step * 0.38, cy - h * 0.34);
          ctx.arc(cx + step * 0.5, cy - h * 0.26, h * 0.13, 0, TAU);
        } else {
          ctx.moveTo(cx - step / 2, y + h);
          ctx.lineTo(cx, y + h * 0.1);
          ctx.lineTo(cx + step / 2, y + h);
          ctx.closePath();
        }
      } else if (kind === 1) {
        const r = part ? 0.2 : 0.46;
        ctx.moveTo(cx, cy - h * r);
        ctx.lineTo(cx + step * r, cy);
        ctx.lineTo(cx, cy + h * r);
        ctx.lineTo(cx - step * r, cy);
        ctx.closePath();
      } else if (kind === 2) {
        if (part) {
          ctx.moveTo(cx + h * 0.16, cy);
          ctx.arc(cx, cy, h * 0.16, 0, TAU);
        } else {
          for (let k = 0; k < 5; k++) {
            const [px, py] = [cx + Math.sin((k * TAU) / 5) * h * 0.25, cy - Math.cos((k * TAU) / 5) * h * 0.25];
            ctx.moveTo(px + h * 0.19, py);
            ctx.arc(px, py, h * 0.19, 0, TAU);
          }
        }
      } else if (part) {
        ctx.moveTo(cx + h * 0.15, y + h * 0.34);
        ctx.arc(cx, y + h * 0.34, h * 0.15, 0, TAU);
      } else {
        ctx.moveTo(cx - step / 2, y);
        ctx.arc(cx, y, step / 2, Math.PI, 0, true);
        ctx.closePath();
      }
    }
    ctx.fill();
  }
}

interface Panelled {
  brush: Brush;
  paint: Paint;
  /** 0 to 1 */
  ornament: number;
}

function panel({ brush, paint, ornament }: Panelled, x: number, y: number, w: number, h: number, picture: Picture, ground: string, frame: string) {
  const rim = Math.min(w, h) * 0.075;
  brush.box(on(frame, paint.ink, paint.pale), x - rim * 0.35, y - rim * 0.35, w + rim * 0.7, h + rim * 0.7);
  brush.box(frame, x, y, w, h);
  const [ix, iy, iw, ih] = [x + rim, y + rim, w - rim * 2, h - rim * 2];
  brush.ctx.save();
  brush.ctx.beginPath();
  brush.ctx.rect(ix, iy, iw, ih);
  brush.ctx.clip();
  brush.box(ground, ix, iy, iw, ih);
  brush.at(x + w / 2, y + h / 2, Math.min(iw, ih) / 41, 0, 1, () => picture(brush, paint, ground));
  if (ornament > 0.55) {
    // Carved corners
    const r = Math.min(w, h) * 0.16;
    const corner = on(ground, frame, paint.gold, paint.ink);
    for (const [cx, cy] of [[ix, iy], [ix + iw, iy], [ix, iy + ih], [ix + iw, iy + ih]]) {
      brush.fill(corner, `E${cx} ${cy} ${r} ${r}`);
      brush.fill(on(corner, paint.pale, paint.ink), `E${cx} ${cy} ${r * 0.45} ${r * 0.45}`);
    }
  }
  brush.ctx.restore();
}

/** Chains that end in small bells, along the lower edge of a bumper or a skirt */
function tassels({ brush, paint, ornament }: Panelled, x: number, y: number, w: number, long: number) {
  const count = Math.max(2, Math.round((w / 3.4) * mix(0.55, 1, ornament)));
  let chains = '';
  let bells = '';
  for (let i = 0; i < count; i++) {
    const cx = x + ((i + 0.5) / count) * w;
    const reach = long * (i % 2 ? 0.72 : 1);
    chains += `M${cx} ${y}L${cx} ${y + reach}`;
    bells += `M${cx - 0.95} ${y + reach + 1}L${cx} ${y + reach - 1.4}L${cx + 0.95} ${y + reach + 1}Z`;
  }
  brush.line(paint.tire, 0.35, chains);
  brush.fill(paint.gold, bells);
}

function wheel(brush: Brush, { tire, pale, red, gold, ink }: Paint, x: number, r: number) {
  brush.at(x, -r, r, 0, 1, () => {
    brush.fill(tire, 'E0 0 1 1');
    brush.fill(lerpColor(tire, pale, 0.25), 'E0 0 0.74 0.74');
    brush.fill(red, 'E0 0 0.66 0.66');
    for (let i = 0; i < 8; i++) brush.at(0, 0, 1, (i * TAU) / 8, 1, () => brush.fill(on(red, gold, pale, ink), 'E0 -0.42 0.11 0.18'));
    brush.fill(on(red, pale, ink), 'E0 0 0.22 0.22');
    brush.fill(ink, 'E0 0 0.09 0.09');
  });
}

/** Wooden scallops with a knob on each, along the top of a box */
function crest(brush: Brush, x: number, y: number, w: number, size: number, one: string, two: string, knob: string) {
  const count = Math.max(2, Math.round(w / size));
  const step = w / count;
  for (let i = 0; i < count; i++) {
    const cx = x + (i + 0.5) * step;
    brush.fill(i % 2 ? one : two, `M${cx - step / 2} ${y}C${cx - step / 2} ${y - step * 0.7} ${cx + step / 2} ${y - step * 0.7} ${cx + step / 2} ${y}Z`);
    brush.fill(knob, `E${cx} ${y - step * 0.62} ${step * 0.16} ${step * 0.16}E${cx} ${y - step * 0.2} ${step * 0.13} ${step * 0.13}`);
  }
}

function driver(brush: Brush, { skin, red, blue, pale, ink }: Paint, x: number, y: number, cap: string) {
  brush.fill(on(skin, blue, red, pale, ink), `M${x - 5} ${y + 9}C${x - 5} ${y + 3} ${x + 5} ${y + 3} ${x + 5} ${y + 9}Z`);
  brush.fill(skin, `E${x} ${y} 3 3.4`);
  brush.fill(cap, `M${x - 3.3} ${y - 0.8}C${x - 3.6} ${y - 5} ${x + 3.6} ${y - 5} ${x + 3.3} ${y - 0.8}Z`);
  brush.line(ink, 0.7, `M${x + 0.4} ${y + 1.4}L${x + 2.8} ${y + 1.3}`);
  brush.fill(ink, `E${x + 1.7} ${y - 0.1} 0.4 0.5`);
}

// ── Trucks. They stand on y = 0 and are about 90 tall. ──────────────────────

interface Order {
  pictures: number[];
  grounds: string[];
  bands: number[];
  tall: number;
}

function sideTruck(tools: Panelled, { pictures, grounds, bands, tall }: Order) {
  const { brush, paint, ornament } = tools;
  const { body, second, third, gold, pale, ink, red, tire, glass } = paint;
  const top = -mix(64, 70, tall);
  const [mark, dot] = [on(second, gold, pale, ink), on(second, pale, red, ink)];

  brush.box(tire, -58, -17, 108, 6);
  // Skirt between the axles
  band(brush, -18, -15, 42, 7.6, bands[0], third, on(third, gold, pale, ink), on(third, pale, ink));
  brush.box(on(third, ink, pale), -18, -8, 42, 0.8);
  tassels(tools, -18, -7.4, 42, 3.4);
  for (const x of [-49, -30.6, 38]) wheel(brush, paint, x, 8.6);

  // Load box with framed panels
  const high = -17 - top;
  brush.box(body, -61, top, 79, high);
  band(brush, -61, -23.6, 79, 6, bands[1], second, mark, dot);
  band(brush, -61, top, 79, 5.4, bands[2], third, on(third, gold, pale, ink), on(third, pale, red, ink));
  const upper = ornament > 0.45 ? 5.4 : 0;
  if (upper) {
    const count = 11;
    for (let i = 0; i < count; i++) {
      const x = -61 + ((i + 0.5) / count) * 79;
      const y = top + 8.5;
      brush.fill(on(body, gold, pale, ink), `E${x} ${y} 2.4 2.4`);
      brush.fill(on(on(body, gold, pale, ink), red, ink, pale), `E${x} ${y} 1.3 1.3`);
      if (i) brush.fill(on(body, pale, ink), `E${x - 79 / count / 2} ${y} 0.8 0.8`);
    }
  }
  const [py, ph] = [top + 6.6 + upper, -25 - (top + 6.6 + upper)];
  const count = pictures[4] % 2 ? 2 : 3;
  const pw = (79 - 1.6) / count - 1.6;
  for (let i = 0; i < count; i++) panel(tools, -61 + 1.6 + i * (pw + 1.6), py, pw, ph, PICTURES[pictures[i] % PICTURES.length], grounds[i], on(body, gold, pale, second, ink));
  if (ornament > 0.3) crest(brush, -61, top, 79, 6.6, second, gold, on(second, pale, ink));

  // Cab
  brush.fill(second, `M17 -17L17 -57L46 -57L50 -39Q57 -37 57 -29L57 -17Z`);
  brush.fill(glass, 'M22 -53L36 -53L36 -39L22 -39ZM39 -53L45 -53L48 -39L39 -39Z');
  brush.inside('M22 -53L36 -53L36 -39L22 -39Z', () => driver(brush, paint, 29.4, -44.6, on(glass, red, body, ink)));
  brush.line(on(second, gold, pale, ink), 1.1, 'M22 -53L36 -53L36 -39L22 -39ZM39 -53L45 -53L48 -39L39 -39Z');
  let fringe = '';
  for (let i = 0; i < 6; i++) fringe += `E${23.4 + i * 2.3} -51.4 1.1 1.7`;
  brush.fill(on(glass, red, gold, ink), fringe);
  panel(tools, 20.4, -36.4, 17.6, 13.4, PICTURES[pictures[3] % PICTURES.length], grounds[3], on(second, gold, pale, ink));
  brush.fill(on(second, body, third, ink), 'M40.6 -35.6L49 -35.6Q53.4 -34 53.6 -29L53.6 -26.6L40.6 -26.6Z');
  brush.fill(on(on(second, body, third, ink), gold, pale), 'M42 -29L45 -34L48 -29ZE50.4 -30 1.1 1.1');
  // Mudguard, lamp, bumper
  brush.line(on(second, third, body, ink), 3.2, 'M27 -11C28 -22 48 -22 49 -11');
  brush.line(on(on(second, third, body, ink), pale, gold, ink), 0.9, 'M27.4 -11.6C28.8 -21 47.2 -21 48.6 -11.6');
  brush.fill(gold, 'E56 -27.4 2.6 3.6');
  brush.fill(pale, 'E57 -27.4 1.6 2.6');
  brush.fill(body, 'M50 -17L62 -17L62 -10.6L50 -10.6Z');
  for (let i = 0; i < 4; i++) brush.fill(i % 2 ? on(body, pale, ink) : on(body, gold, pale, ink), `M${50 + i * 3} -10.6L${53 + i * 3} -10.6L${53 + i * 3} -17Z`);
  tassels(tools, 50, -10.6, 12, 4.4);

  // Wooden prow over the cab
  const prow = `M16 -57L49 -57C53 -64 58 -72 63 -${84 + tall * 5}C54 -${80 + tall * 4} 48 -${82 + tall * 4} 42 -${88 + tall * 5}C36 -${81 + tall * 4} 26 -${78 + tall * 4} 16 -${78 + tall * 4}Z`;
  brush.fill(body, prow);
  brush.inside(prow, () => {
    band(brush, 14, -62.4, 48, 5.4, bands[3], third, on(third, gold, pale, ink), on(third, pale, ink));
    brush.at(34, -71.6, 0.42, 0, 1, () => PICTURES[pictures[5] % PICTURES.length === 2 ? 5 : pictures[5] % PICTURES.length](brush, paint, body));
  });
  brush.line(on(body, gold, pale, ink), 1.5, prow);
  for (const [x, y] of [[63, 85.6 + tall * 5], [42, 89.6 + tall * 5], [16, 79.6 + tall * 4]]) brush.fill(red === body ? gold : red, `E${x} ${-y} 1.9 1.9`);
  if (ornament > 0.6) for (let i = 0; i < 5; i++) brush.fill(i % 2 ? gold : pale, `E${46.4 + i * 2.7} ${-60 - i * 4.4} 1 1`);
}

function frontTruck(tools: Panelled, { pictures, grounds, bands, tall }: Order) {
  const { brush, paint, ornament } = tools;
  const { body, second, third, gold, pale, ink, red, tire, glass } = paint;
  brush.fill(tire, 'M-27 -16L-15 -16L-15 -1Q-15 0 -16 0L-26 0Q-27 0 -27 -1ZM27 -16L15 -16L15 -1Q15 0 16 0L26 0Q27 0 27 -1Z');
  brush.line(lerpColor(tire, pale, 0.3), 0.7, 'M-24 -14L-24 -1M-21 -14L-21 -1M-18 -14L-18 -1M24 -14L24 -1M21 -14L21 -1M18 -14L18 -1');
  brush.box(tire, -16, -14, 32, 7);
  // Nose with lamps like flowers
  brush.fill(body, 'M-26 -17L-26 -34Q-26 -40 -20 -40L20 -40Q26 -40 26 -34L26 -17Z');
  const bar = on(body, gold, pale, ink);
  brush.fill(on(bar, ink, pale), 'M-9.6 -18L-9.6 -32Q-9.6 -37 0 -37.6Q9.6 -37 9.6 -32L9.6 -18Z');
  brush.line(bar, 1.2, 'M-7.4 -19L-7.4 -34M-4.4 -19L-4.4 -35.6M-1.5 -19L-1.5 -36.4M1.5 -19L1.5 -36.4M4.4 -19L4.4 -35.6M7.4 -19L7.4 -34');
  brush.line(bar, 1.5, 'M-9.6 -18L-9.6 -32Q-9.6 -37 0 -37.6Q9.6 -37 9.6 -32L9.6 -18Z');
  for (const side of [-1, 1]) {
    brush.at(side * 17.6, -28.4, 1, 0, 1, () => {
      for (let i = 0; i < 10; i++) brush.at(0, 0, 1, (i * TAU) / 10, 1, () => brush.fill(i % 2 ? on(body, red, gold, pale, ink) : on(body, gold, pale, ink), 'E0 -5.2 1.5 2.4'));
      brush.fill(on(body, ink, pale), 'E0 0 4.6 4.6');
      brush.fill(lerpColor(gold, pale, 0.65), 'E0 0 3.7 3.7');
      brush.fill(pale, 'E-1.2 -1.2 1.2 1.2');
    });
    brush.fill(on(body, pale, gold, ink), `E${side * 14} -20 1.1 1.1E${side * 17.6} -20 1.1 1.1E${side * 21.2} -20 1.1 1.1E${side * 13} -36.6 1 1E${side * 22} -36.6 1 1`);
  }
  // Bumper
  const bumper = on(body, third, second, ink);
  band(brush, -30, -17.6, 60, 7.4, bands[0], bumper, on(bumper, gold, pale, ink), on(bumper, pale, red, ink));
  brush.line(on(bumper, ink, pale), 0.9, 'M-30 -17.6L30 -17.6L30 -10.2L-30 -10.2Z');
  tassels(tools, -29, -10, 58, 5.4);
  // Windscreen
  brush.fill(second, 'M-25.6 -39.6L-24.6 -61L24.6 -61L25.6 -39.6Z');
  brush.fill(glass, 'M-22.6 -42L-21.8 -57L-1.4 -57L-1.4 -42ZM22.6 -42L21.8 -57L1.4 -57L1.4 -42Z');
  brush.inside('M22.6 -42L21.8 -57L1.4 -57L1.4 -42Z', () => driver(brush, paint, 12, -47.6, on(glass, red, body, ink)));
  brush.line(on(second, gold, pale, ink), 1.2, 'M-22.6 -42L-21.8 -57L-1.4 -57L-1.4 -42ZM22.6 -42L21.8 -57L1.4 -57L1.4 -42Z');
  let fringe = '';
  for (let i = 0; i < 15; i++) fringe += `E${(i - 7) * 2.9} ${-55.2 + (i % 2) * 0.6} 1.35 2.1`;
  brush.fill(on(glass, red, gold, ink), fringe);
  let garland = '';
  for (let i = 0; i <= 14; i++) garland += `E${(i - 7) * 2.9} ${-42.6 - Math.abs(((i % 7) - 3.5) / 3.5) ** 2 * 6} 1 1`;
  if (ornament > 0.5) brush.fill(on(glass, gold, red, ink), garland);

  // Crown of carved and painted wood
  const high = mix(90, 97, tall);
  const crown = `M-27 -60L-33 -74C-34 -82 -28 -87 -20 -84C-16 -${high - 3} -8 -${high} 0 -${high}C8 -${high} 16 -${high - 3} 20 -84C28 -87 34 -82 33 -74L27 -60Z`;
  brush.fill(body, crown);
  brush.inside(crown, () => {
    band(brush, -34, -65.4, 68, 5.6, bands[1], third, on(third, gold, pale, ink), on(third, pale, ink));
    for (const side of [-1, 1]) {
      for (let i = 0; i < 4; i++) brush.at(side * 15, -66, 1, side * (0.42 + i * 0.36), 1, () => brush.fill(i % 2 ? second : on(body, gold, pale, ink), 'M-2 0C-3.4 -9 -2.4 -16 0 -18C2.4 -16 3.4 -9 2 0Z'));
      brush.fill(on(body, pale, ink), `E${side * 15} -67.4 3 3`);
      brush.fill(red, `E${side * 15} -67.4 1.6 1.6`);
    }
  });
  brush.line(on(body, gold, pale, ink), 1.6, crown);
  brush.at(0, -78.4, 1, 0, 1, () => {
    const ring = on(body, gold, pale, ink);
    const inside = contrastRatio(grounds[0], ring) > 1.3 ? grounds[0] : on(ring, ink, pale);
    brush.fill(on(ring, ink, pale), 'E0 0 13.6 13.6');
    brush.fill(ring, 'E0 0 13 13');
    brush.fill(inside, 'E0 0 11 11');
    brush.inside('E0 0 11 11', () => brush.at(0, 0, 0.52, 0, 1, () => PICTURES[pictures[0] % PICTURES.length](brush, paint, inside)));
    if (ornament > 0.6) for (let i = 0; i < 12; i++) brush.at(0, 0, 1, (i * TAU) / 12, 1, () => brush.fill(on(ring, red, ink), 'E0 -12 0.6 0.6'));
  });
  for (const [x, y] of [[0, high + 1.8], [-20, 86], [20, 86], [-33, 76], [33, 76]]) brush.fill(red === body ? gold : red, `E${x} ${-y} 2.1 2.1`);
  // Lamps under the crown, mirrors with ribbons
  for (let i = -2; i <= 2; i++) {
    brush.fill(gold, `E${i * 8.6} -60.6 2.3 2.3`);
    brush.fill(lerpColor(gold, pale, 0.75), `E${i * 8.6} -60.6 1.4 1.4`);
  }
  for (const side of [-1, 1]) {
    brush.line(tire, 0.9, `M${side * 24.6} -50L${side * 30} -52`);
    brush.line(red, 0.8, `M${side * 31} -46Q${side * 33} -42 ${side * 31} -38`);
    brush.line(gold, 0.8, `M${side * 32} -46Q${side * 35} -42 ${side * 33.4} -37`);
    brush.fill(tire, `R${side * 31.4 - 2.4} -56 4.8 10 1.6`);
    brush.fill(lerpColor(glass, pale, 0.5), `R${side * 31.4 - 1.5} -55 3 8 1`);
  }
}

function backTruck(tools: Panelled, { pictures, grounds, bands, tall }: Order) {
  const { brush, paint } = tools;
  const { body, second, third, gold, pale, ink, red, tire } = paint;
  const top = -mix(74, 82, tall);
  brush.fill(tire, 'R-28 -15 6.4 15 1.4R-21 -15 6.4 15 1.4R14.6 -15 6.4 15 1.4R21.6 -15 6.4 15 1.4');
  brush.box(tire, -24, -17, 48, 6);
  // Mudflaps with hearts
  for (const side of [-1, 1]) {
    brush.box(second, side * 21.4 - 6.6, -14, 13.2, 10);
    brush.fill(on(second, gold, pale, ink), `M${side * 21.4} -5.6C${side * 21.4 - 5.4} -9.4 ${side * 21.4 - 3.6} -13.6 ${side * 21.4} -10.8C${side * 21.4 + 3.6} -13.6 ${side * 21.4 + 5.4} -9.4 ${side * 21.4} -5.6Z`);
  }
  tassels(tools, -14, -13, 28, 5);
  brush.box(body, -31, top, 62, -16 - top);
  const frame = on(body, gold, pale, second, ink);
  band(brush, -31, top, 62, 6, bands[0], second, on(second, gold, pale, ink), on(second, pale, red, ink));
  crest(brush, -31, top, 62, 7.8, third, gold, on(third, pale, ink));
  for (const side of [-1, 1]) {
    // Carved side posts
    for (let i = 0; i < 5; i++) {
      const y = mix(top + 11, -36, i / 4);
      brush.fill(i % 2 ? on(body, pale, ink) : on(body, gold, pale, ink), `M${side * 26.8} ${y - 4.4}L${side * 26.8 + 2.7} ${y}L${side * 26.8} ${y + 4.4}L${side * 26.8 - 2.7} ${y}Z`);
      brush.fill(i % 2 ? red : on(gold, red, ink), `E${side * 26.8} ${y} 1 1`);
    }
  }
  panel(tools, -22.6, top + 8, 45.2, -34 - (top + 8), PICTURES[pictures[0] % PICTURES.length], grounds[0], frame);
  for (let i = 0; i < 3; i++) panel(tools, -30 + i * 20.2, -31.6, 19.6, 13, PICTURES[pictures[i + 1] % PICTURES.length], grounds[i + 1], frame);
  band(brush, -32, -17.6, 64, 4.6, bands[1], third, on(third, gold, pale, ink), on(third, pale, ink));
  for (const side of [-1, 1]) {
    brush.fill(on(third, ink, pale), `E${side * 26.6} -15.4 3 3`);
    brush.fill(red, `E${side * 26.6} -15.4 2.1 2.1`);
  }
}

/** A three-wheeled cab, small enough for a gap between lorries */
function rickshaw({ brush, paint }: Panelled) {
  const { body, second, third, gold, pale, ink, red, glass } = paint;
  wheel(brush, paint, -10, 5);
  wheel(brush, paint, 14, 5);
  brush.fill(body, 'M-18 -7L-18 -34Q-17 -40 -10 -40L8 -40Q13 -39 15 -30L18 -20Q21 -17 20 -7Z');
  brush.fill(glass, 'M-13 -35L2 -35L2 -22L-13 -22ZM5 -35L8.4 -35Q11 -34 12.4 -29L14 -22L5 -22Z');
  brush.inside('M-13 -35L2 -35L2 -22L-13 -22Z', () => driver(brush, paint, -4, -27, on(glass, red, ink)));
  brush.line(on(body, gold, pale, ink), 1, 'M-13 -35L2 -35L2 -22L-13 -22ZM5 -35L8.4 -35Q11 -34 12.4 -29L14 -22L5 -22Z');
  band(brush, -18, -19.6, 36, 5, 1, second, on(second, gold, pale, ink), on(second, pale, ink));
  band(brush, -18, -12.4, 38, 4, 0, third, on(third, gold, pale, ink), on(third, pale, ink));
  crest(brush, -15, -39.6, 24, 4.8, second, gold, on(second, pale, ink));
  brush.fill(gold, 'E19 -15 1.8 2.4');
  wheel(brush, paint, -10, 5);
  wheel(brush, paint, 14, 5);
}

function wayside(brush: Brush, { leaf, ink, pale, gold }: Paint, kind: number) {
  const trunk = lerpColor(leaf, ink, 0.6);
  if (kind < 0.5) {
    brush.line(trunk, 2.4, 'M0 0L0 -22');
    for (const [y, w] of [[-14, 9], [-26, 10.4], [-38, 9.4], [-50, 6.4]]) brush.fill(y % 4 ? lerpColor(leaf, pale, 0.12) : leaf, `E0 ${y} ${w * 0.62} ${w}`);
  } else {
    // Milk churns
    for (const x of [-7, 4]) {
      brush.fill(lerpColor(pale, ink, 0.3), `M${x - 5} 0L${x - 5} -13Q${x - 5} -16 ${x - 2.6} -17L${x - 2.6} -20L${x + 2.6} -20L${x + 2.6} -17Q${x + 5} -16 ${x + 5} -13L${x + 5} 0Z`);
      brush.box(gold, x - 5, -10, 10, 1.6);
      brush.fill(lerpColor(pale, ink, 0.12), `R${x - 3.4} -22.4 6.8 2.8 1`);
    }
  }
}

// scheme-mode: semantic — every truck takes the next strong colour, yellow is the gold paint, lightest and darkest are the lines
export const paintedTruckPanels: PatternGenerator = {
  name: 'painted-truck-panels',
  displayName: 'Painted Truck Panels',
  description:
    'Festively painted lorries roll along dusty roads, covered from crown to bumper in framed panels with peacocks, tigers, lakes, eyes, roses and stars, carved wooden prows, bells on chains, mirrors and lamps.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const truckSize = getParam(options, paramDefs, 'truckSize');
    const ornament = getParam(options, paramDefs, 'ornament');
    const traffic = getParam(options, paramDefs, 'traffic');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const [toneStart, kindStart, skinRoll] = rolls(rand, 3);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = [...new Set(withoutColor(withoutColor(byLight, ink), pale))].filter((color) => contrastRatio(color, pale) >= 1.2);
    const poor = found.length < 2;
    const tint = (t: number) => lerpColor(ink, pale, t);
    const colors = poor ? [tint(0.2), tint(0.62), tint(0.36)] : found;
    const gold = poor ? tint(0.84) : nearestHue(found, 45);
    const base: Omit<Paint, 'body' | 'second' | 'third'> = {
      gold,
      pale,
      ink,
      red: poor ? tint(0.22) : nearestHue(withoutColor(found, gold), 5),
      blue: poor ? tint(0.4) : nearestHue(withoutColor(found, gold), 215),
      leaf: poor ? tint(0.3) : nearestHue(withoutColor(found, gold), 140),
      tire: lerpColor(ink, pale, 0.08),
      glass: poor ? tint(0.74) : lerpColor(nearestHue(found, 205), pale, 0.62),
      skin: !poor && hasWarmth(found) ? pick(['#c98a5e', '#8d5a3b', '#e0ab82'], skinRoll) : tint(skinRoll < 0.5 ? 0.9 : 0.5),
    };
    const strong = withoutColor(colors, gold);
    const grounds = [pale, lerpColor(gold, pale, 0.4), lerpColor(base.blue, pale, 0.66), lerpColor(base.blue, ink, 0.45), lerpColor(base.red, pale, 0.68)];
    const dust = lerpColor(poor ? tint(0.7) : nearestHue(found, 35), pale, 0.55);
    const skies = poor ? [tint(0.86), tint(0.78)] : [lerpColor(nearestHue(found, 200), pale, 0.74), lerpColor(gold, pale, 0.66), lerpColor(nearestHue(found, 15), pale, 0.7)];
    const road = lerpColor(ink, pale, poor ? 0.5 : 0.42);

    // ── Roads, one above another ──
    const { width, height } = enterVisibleFrame(ctx, options);
    const brush = new Brush(ctx);
    const wanted = (Math.min(width, height) / granularity / 215) * truckSize;
    const rows = Math.max(1, Math.round(height / (wanted * 104)));
    const unit = height / rows / 104;
    const size = Math.max(0.8, Math.min(1.1, wanted / unit));
    const half = width / unit / 2;
    for (let line = 0; line < rows; line++) {
      const row = line - Math.floor(rows / 2);
      const own = place(row, 5000);
      const [shift, hillA, hillB, sunX, way] = rolls(own, 5);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, (height * line) / rows, width, height / rows + 1);
      ctx.clip();
      ctx.translate(width / 2, (height * (line + 1)) / rows);
      ctx.scale(unit, unit);
      const sky = skies[(line + Math.floor(toneStart * 3)) % skies.length];
      brush.box(sky, -half, -105, half * 2, 106);
      const sunAt = mix(-60, 60, sunX);
      brush.fill(lerpColor(sky, pale, 0.6), `E${sunAt} -72 17 17`);
      brush.fill(lerpColor(gold, pale, 0.3), `E${sunAt} -72 12.6 12.6`);
      for (const [deep, base2, phase, strength] of [[46, 40, hillA, 0.24], [30, 26, hillB, 0.4]]) {
        const tone = lerpColor(sky, poor ? ink : base.leaf, strength);
        ctx.fillStyle = tone;
        ctx.beginPath();
        ctx.moveTo(-half, 0);
        for (let x = -half; x <= half + 6; x += 6) ctx.lineTo(x, -base2 - (Math.sin(x / 41 + phase * 9) * 0.5 + Math.sin(x / 23 + phase * 31) * 0.3 + 0.8) * (deep * 0.32));
        ctx.lineTo(half + 6, 0);
        ctx.fill();
      }
      brush.box(dust, -half, -27, half * 2, 28);
      brush.box(road, -half, -20, half * 2, 16);
      ctx.fillStyle = lerpColor(road, pale, 0.65);
      for (let i = Math.floor(-half / 22) - 1; i * 22 < half; i++) ctx.fillRect(i * 22 + shift * 22, -7, 11, 1.2);

      // Trucks to the right of the middle, then to the left, so a wider frame only adds more
      const start = (shift - 0.5) * 60;
      const facing = way < 0.5 ? 1 : -1;
      const slots: Array<{ x: number; i: number }> = [];
      const wide = (i: number) => {
        const kind = (((i + Math.floor(kindStart * 4) + row * 2) % 4) + 4) % 4;
        return [124, 68, 124, 66][kind] * size + mix(38, 5, traffic);
      };
      for (let i = 0, x = start; x - 70 < half; i++) {
        slots.push({ x: x + wide(i) / 2, i });
        x += wide(i);
      }
      for (let i = -1, x = start; x + 70 > -half; i--) {
        slots.push({ x: x - wide(i) / 2, i });
        x -= wide(i);
      }
      for (const { x, i } of slots) {
        const its = place(row, i);
        const [bob, tall, extra, side] = rolls(its, 4);
        const pictures = rolls(its, 6).map((roll) => Math.floor(roll * PICTURES.length));
        // Neighbouring panels never repeat a picture.
        for (let k = 1; k < 6; k++) while (pictures.slice(0, k).includes(pictures[k])) pictures[k] = (pictures[k] + 1) % PICTURES.length;
        const papers = rolls(its, 4);
        const bands = rolls(its, 4).map((roll) => Math.floor(roll * 4));
        const puffs = forkRand(its);
        const tone = Math.floor(toneStart * 40) + i + row * 2 + 400;
        const paint: Paint = { ...base, body: strong[tone % strong.length], second: colors[(tone + 1) % colors.length], third: strong[(tone + 2) % strong.length] };
        if (paint.second === paint.body) paint.second = pale;
        const order: Order = { pictures, bands, tall, grounds: papers.map((roll, k) => grounds[(Math.floor(roll * grounds.length) + k) % grounds.length]) };
        const kind = (((i + Math.floor(kindStart * 4) + row * 2) % 4) + 4) % 4;
        const gap = x + wide(i) / 2;
        if (traffic < 0.55) brush.at(gap, -18, 0.9, 0, 1, () => wayside(brush, paint, extra));
        else if (extra < 0.3 && traffic > 0.85) brush.at(gap, -21, 0.72, 0, facing, () => rickshaw({ brush, paint: { ...paint, body: paint.third, third: paint.body }, ornament }));
        ctx.fillStyle = withAlpha(ink, 0.26);
        ctx.beginPath();
        ctx.ellipse(x, -9, (kind % 2 ? 34 : 62) * size, 3.4, 0, 0, TAU);
        ctx.fill();
        const tools: Panelled = { brush, paint, ornament };
        brush.at(x, -9 - bob * 1.4, size, (bob - 0.5) * 0.02, kind % 2 ? 1 : side < 0.8 ? facing : -facing, () => {
          if (kind % 2 === 0) sideTruck(tools, order);
          else if (kind === 1) frontTruck(tools, order);
          else backTruck(tools, order);
        });
        // Dust rolls up behind the wheels.
        const reach = (kind % 2 ? 36 : 64) * size;
        for (let k = 0; k < 9; k++) {
          const [px, py, pr] = rolls(puffs, 3);
          ctx.fillStyle = withAlpha(k % 2 ? dust : lerpColor(dust, pale, 0.5), 0.82);
          ctx.beginPath();
          ctx.arc(x - facing * reach * mix(0.72, 1.16, px), -6 - py * 6, mix(2.2, 5.2, pr), 0, TAU);
          ctx.fill();
        }
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
