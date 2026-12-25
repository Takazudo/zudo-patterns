import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  tossLayout,
  traceClosedPath,
  type Rand,
  type TossItem,
  type TossTier,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'poolSize', label: 'Pool Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowd', label: 'Crowd', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'dusk', label: 'Dusk (golden to violet)', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const TAU = Math.PI * 2;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const glow = (color: string) => contrastRatio(color, '#000000');

/** The same hue at another lightness. Greys stay grey. */
function relight(color: string, lightness: number, most = 62): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), lightness));
}

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  if (r === 0) ctx.rect(x, y, w, h);
  else ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

/** Outline of an ellipse, or a part of it. */
function hoop(ctx: Ctx, color: string, width: number, x: number, y: number, rx: number, ry = rx, from = 0, to = TAU) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, from, to);
  ctx.stroke();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.stroke();
}

/** Smooth open path through all points. */
function traceCurve(ctx: Ctx, points: readonly Dot[], join = false) {
  const last = points.length - 1;
  if (join) ctx.lineTo(points[0][0], points[0][1]);
  else ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < last; i++) {
    const [before, from, to, after] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(last, i + 2)]];
    ctx.bezierCurveTo(from[0] + (to[0] - before[0]) / 6, from[1] + (to[1] - before[1]) / 6, to[0] - (after[0] - from[0]) / 6, to[1] - (after[1] - from[1]) / 6, to[0], to[1]);
  }
}

function curve(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  traceCurve(ctx, points);
  ctx.stroke();
}

function traceShape(ctx: Ctx, points: readonly Dot[]) {
  traceClosedPath(ctx, points.map(([x, y]) => ({ x, y })));
}

/** Closed smooth shape through all points. */
function shape(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceShape(ctx, points);
  ctx.fill();
}

/** Draw something of its own size at a spot. */
function place(ctx: Ctx, x: number, y: number, size: number, draw: () => void, turn = 0, mirror = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size * mirror, size);
  draw();
  ctx.restore();
}

/** Paint only inside the shape that `trace` draws. */
function within(ctx: Ctx, trace: () => void, draw: () => void) {
  ctx.save();
  ctx.beginPath();
  trace();
  ctx.clip();
  draw();
  ctx.restore();
}

/**
 * A tossed layout for things that reach far out of their circle: it also returns
 * what stands up to `pad` units outside the picture. The large motif closest to
 * the middle of the picture moves to `focus`, so every picture has a main one.
 */
function wideToss(rand: Rand, view: { width: number; height: number; unit: number; pad: number; focus: Dot }, tiers: readonly TossTier[], gap = 0.01): TossItem[] {
  const { width, height, unit, focus } = view;
  const pad = view.pad + tiers[0].radius * 2;
  const [w, h] = [width + 2 * pad * unit, height + 2 * pad * unit];
  const items = tossLayout(rand, { width: w, height: h, granularity: Math.min(w, h) / unit, tiers, gap });
  const far = ({ x, y }: TossItem) => Math.hypot(x - w / 2, y - h / 2);
  const main = items.filter((item) => item.tier === 0).reduce<TossItem | undefined>((best, item) => (best && far(best) <= far(item) ? best : item), undefined);
  const [dx, dy] = main ? [width / 2 + focus[0] * unit - main.x, height / 2 + focus[1] * unit - main.y] : [-pad * unit, -pad * unit];
  return items.map((item) => ({ ...item, x: item.x + dx, y: item.y + dy }));
}

interface Tones {
  bg: string;
  /** Foregrounds that can be told apart from the background. */
  pool: string[];
  /** More than two usable foregrounds. */
  rich: boolean;
  night: boolean;
  ink: string;
  pale: string;
  /** Colours for clothes and things: with one foreground, its tints. */
  brights: string[];
  skins: string[];
  hairs: string[];
  /** The palette's colour closest to a hue. */
  hue: (degrees: number) => string;
}

function toneSet(bg: string, fgColors: readonly string[]): Tones {
  const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.3);
  const pool = visible.length > 0 ? visible : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
  const palest = [bg, ...pool].reduce((best, color) => (glow(color) > glow(best) ? color : best));
  const darkest = [bg, ...pool].reduce((best, color) => (glow(color) < glow(best) ? color : best));
  const rich = pool.length > 2;
  const ink = lerpColor(darkest, '#000000', 0.2);
  const pale = lerpColor(palest, '#ffffff', 0.35);
  const natural = rich && hasWarmth([bg, ...fgColors]);
  return {
    bg,
    pool,
    rich,
    night: glow(bg) < 4.6,
    ink,
    pale,
    brights: rich ? pool : [pool[0], lerpColor(bg, pool[0], 0.55), pale],
    skins: natural
      ? ([[27, 66, 80], [25, 58, 68], [22, 48, 50], [18, 42, 34]] as const).map(([h, s, l]) => rgbToHex(...hslToRgb(h, s, l)))
      : rich
        ? [0.08, 0.26, 0.46, 0.66].map((share) => lerpColor(palest, darkest, share))
        : [pale, lerpColor(pale, ink, 0.8)],
    hairs: natural ? [ink, lerpColor(ink, nearestHue(pool, 25), 0.38), lerpColor(nearestHue(pool, 32), ink, 0.12), lerpColor(pale, ink, 0.25)] : [ink, lerpColor(ink, pale, 0.22)],
    hue: (degrees) => (rich ? nearestHue(pool, degrees) : pool[0]),
  };
}

interface Paint extends Tones {
  earth: string;
  grass: string;
  straw: string;
  elephant: string;
  rust: string;
  gold: string;
  brown: string;
  hippo: string;
  coral: string;
  slate: string;
  leaf: string;
  /** Light dots and lines on dark fur. */
  dab: string;
  shade: string;
  /** Details smaller than this many pixels are left out. */
  fine: boolean;
}

/** Rows of dots or dashes inside a shape: the fur of a painted board. */
function fur(ctx: Ctx, trace: () => void, color: string, kind: 'dots' | 'dash' | 'waves', [x0, y0, x1, y1]: readonly [number, number, number, number], step = 0.075, size = 0.016) {
  within(ctx, trace, () => {
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = size * 1.1;
    ctx.lineCap = 'round';
    ctx.beginPath();
    let row = 0;
    for (let y = y0; y <= y1; y += step * 0.86, row++) {
      for (let x = x0 + (row % 2) * step * 0.5; x <= x1; x += step) {
        const py = y + Math.sin(x * 5 + row * 0.6) * step * 0.28;
        if (kind === 'dots') {
          ctx.moveTo(x + size, py);
          ctx.arc(x, py, size, 0, TAU);
        } else if (kind === 'dash') {
          ctx.moveTo(x - step * 0.2, py - step * 0.12);
          ctx.lineTo(x + step * 0.16, py + step * 0.14);
        } else {
          ctx.moveTo(x - step * 0.3, py);
          ctx.quadraticCurveTo(x, py - step * 0.4, x + step * 0.3, py);
        }
      }
    }
    if (kind === 'dots') ctx.fill();
    else ctx.stroke();
  });
}

function eye(ctx: Ctx, { pale, ink }: Paint, x: number, y: number, r: number, shut = false) {
  if (shut) {
    hoop(ctx, ink, r * 0.55, x, y - r * 0.4, r, r * 0.8, 0.1 * Math.PI, 0.9 * Math.PI);
    return;
  }
  disc(ctx, pale, x, y, r * 1.1, r);
  disc(ctx, ink, x + r * 0.25, y, r * 0.6);
}

type Body = 'drink' | 'kneel' | 'walk';
interface Quad {
  color: string;
  /** Height of the back, length and depth of the trunk of the body. */
  tall: number;
  long: number;
  deep: number;
  leg: number;
  neck: number;
  /** Length and height of the head. */
  head: readonly [number, number];
  hoof: string;
  shin?: string;
  marks?: (trace: () => void) => void;
  /** Horns, ears and the like. The head points right from (0, 0) to (1, 0). */
  crest?: (long: number) => void;
  mane?: string;
  tail?: string;
  hump?: number;
}

/** A four-legged animal, feet on y = 0, facing right. The muzzle of a drinker touches y = 0. */
function quad(ctx: Ctx, paint: Paint, pose: Body, q: Quad) {
  const { color, tall, long, deep, leg, neck, head, hoof, shin = color, marks, crest, mane, tail = color, hump = 0.04 } = q;
  const { ink } = paint;
  const far = lerpColor(color, ink, 0.3);
  const farShin = lerpColor(shin, ink, 0.3);
  const tilt = pose === 'kneel' ? 0.24 : pose === 'drink' ? 0.05 : -0.03;
  const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
  // The body turns about the hind leg
  const pivot: Dot = [-long * 0.38, -tall * 0.5];
  const at = (x: number, y: number): Dot => [pivot[0] + (x - pivot[0]) * cos - (y - pivot[1]) * sin, pivot[1] + (x - pivot[0]) * sin + (y - pivot[1]) * cos];
  const mid = -tall + deep / 2;
  const limb = (hip: Dot, knee: Dot, foot: Dot, back: boolean) => {
    line(ctx, back ? far : color, leg * 1.35, [hip, between(hip, knee, 0.7)]);
    line(ctx, back ? far : color, leg * 1.05, [between(hip, knee, 0.4), knee]);
    line(ctx, back ? farShin : shin, leg * 0.85, [knee, [foot[0], foot[1] - leg * 0.35]]);
    line(ctx, hoof, leg * 0.9, [[foot[0], foot[1] - leg * 0.42], [foot[0] + leg * 0.12, foot[1] - leg * 0.4]]);
  };
  const [hind, fore] = [at(-long * 0.37, mid + deep * 0.12), at(long * 0.33, mid + deep * 0.15)];
  const step = pose === 'walk' ? tall * 0.2 : tall * 0.05;
  const legs = (back: boolean) => {
    const s = back ? 1 : -1;
    limb([hind[0] + (back ? leg * 0.7 : 0), hind[1]], [hind[0] - leg * 0.35 + s * step * 0.3, -tall * 0.26], [hind[0] - leg * 0.1 + s * step + (back ? leg * 0.5 : 0), 0], back);
    if (pose === 'kneel') {
      const x = fore[0] + (back ? leg * 1.1 : 0);
      limb([x, fore[1]], [x + leg * 0.7, -leg * 0.5], [x - tall * 0.3, 0], back);
    } else limb([fore[0] + (back ? leg * 0.7 : 0), fore[1]], [fore[0] + leg * 0.2 - s * step * 0.3, -tall * 0.26], [fore[0] - s * step + (back ? leg * 0.6 : 0), 0], back);
  };
  legs(true);
  curve(ctx, tail, leg * 0.42, [at(-long * 0.48, mid - deep * 0.3), at(-long * 0.62, mid - deep * 0.05), at(-long * 0.6, mid + deep * 0.6)]);
  line(ctx, ink, leg * 0.7, [at(-long * 0.6, mid + deep * 0.6), at(-long * 0.61, mid + deep * 0.85)]);
  const shoulder = at(long * 0.36, mid - deep * 0.16);
  const [hl, hh] = head;
  const drinking = pose !== 'walk';
  const muzzle: Dot = drinking ? [shoulder[0] + neck * 0.62 + hl * 0.55, -hh * 0.2] : [shoulder[0] + neck * 0.55 + hl, shoulder[1] - neck * 0.72 + hl * 0.24];
  const poll: Dot = drinking ? [muzzle[0] - hl * 0.62, muzzle[1] - hl * 0.78] : [muzzle[0] - hl * 0.95, muzzle[1] - hl * 0.26];
  const angle = Math.atan2(muzzle[1] - poll[1], muzzle[0] - poll[0]);
  const neckWide = Math.max(hh * 0.95, deep * 0.5);
  if (mane) line(ctx, mane, neckWide * 0.62, [[shoulder[0] - neckWide * 0.12, shoulder[1] - neckWide * 0.5], [poll[0] + (drinking ? hh * 0.24 : -hh * 0.36), poll[1] - hh * 0.42]]);
  const outline: Dot[] = [
    at(-long * 0.5, mid - deep * 0.12), at(-long * 0.4, mid - deep * 0.46), at(-long * 0.05, mid - deep * 0.46), at(long * 0.28, mid - deep * (0.5 + hump * 2)),
    at(long * 0.46, mid - deep * 0.3), at(long * 0.48, mid + deep * 0.16), at(long * 0.25, mid + deep * 0.46), at(-long * 0.12, mid + deep * 0.5), at(-long * 0.42, mid + deep * 0.34),
  ];
  const neckShape: Dot[] = [
    [shoulder[0] - neckWide * 0.35, shoulder[1] - neckWide * 0.42], [poll[0] + Math.sin(angle) * hh * 0.42, poll[1] - Math.cos(angle) * hh * 0.42],
    [poll[0] - Math.sin(angle) * hh * 0.4 + Math.cos(angle) * hl * 0.12, poll[1] + Math.cos(angle) * hh * 0.4 + Math.sin(angle) * hl * 0.12], [shoulder[0] + neckWide * 0.3, shoulder[1] + neckWide * 0.62], [shoulder[0] - neckWide * 0.3, shoulder[1] + neckWide * 0.5],
  ];
  const trace = () => {
    traceShape(ctx, outline);
    traceShape(ctx, neckShape);
  };
  shape(ctx, color, neckShape);
  shape(ctx, color, outline);
  legs(false);
  if (paint.fine) marks?.(trace);
  place(ctx, poll[0], poll[1], 1, () => {
    const flip = Math.cos(angle) < 0 ? -1 : 1;
    ctx.scale(1, flip);
    const skull: Dot[] = [[-hh * 0.35, -hh * 0.38], [hl * 0.25, -hh * 0.5], [hl * 0.7, -hh * 0.32], [hl * 0.99, -hh * 0.24], [hl * 1.03, hh * 0.16], [hl * 0.7, hh * 0.32], [hl * 0.2, hh * 0.5], [-hh * 0.3, hh * 0.35]];
    shape(ctx, color, skull);
    if (paint.fine) marks?.(() => traceShape(ctx, skull));
    shape(ctx, shin === color ? lerpColor(color, ink, 0.3) : shin, [[hl * 0.78, -hh * 0.32], [hl * 0.99, -hh * 0.25], [hl * 1.04, hh * 0.16], [hl * 0.8, hh * 0.3]]);
    crest?.(hl);
    eye(ctx, paint, hl * 0.34, -hh * 0.13, Math.max(0.018, hh * 0.11), drinking);
  }, angle);
}

/** Little bird that rides on others. */
function oxpecker(ctx: Ctx, { brown, coral, gold, ink }: Paint, x: number, y: number, size: number, mirror = 1) {
  place(ctx, x, y, size, () => {
    shape(ctx, brown, [[-0.9, 0.05], [-0.35, -0.5], [0.15, -0.95], [0.5, -0.8], [0.45, -0.35], [0, 0]]);
    poly(ctx, coral, [[0.44, -0.85], [0.85, -0.68], [0.44, -0.6]]);
    disc(ctx, gold, 0.3, -0.74, 0.12);
    disc(ctx, ink, 0.31, -0.74, 0.06);
  }, 0, mirror);
}

type Animal = (ctx: Ctx, paint: Paint, pose: Body) => void;

const elephant: Animal = (ctx, paint, pose) => {
  const { elephant: color, dab, ink, pale } = paint;
  const far = lerpColor(color, ink, 0.3);
  const leg = (x: number, tone: string) => {
    line(ctx, tone, 0.17, [[x, -0.5], [x + 0.01, -0.09]], 'butt');
    rect(ctx, tone, x - 0.095, -0.1, 0.2, 0.1, [0.02, 0.02, 0.05, 0.05]);
    for (const dx of [-0.05, 0.02, 0.08]) disc(ctx, lerpColor(tone, pale, 0.6), x + dx, -0.022, 0.024, 0.02);
  };
  const stride = pose === 'walk' ? 0.08 : 0;
  leg(-0.28 - stride, far);
  leg(0.2 + stride, far);
  curve(ctx, color, 0.035, [[-0.58, -0.74], [-0.68, -0.6], [-0.65, -0.38]]);
  line(ctx, ink, 0.05, [[-0.65, -0.38], [-0.66, -0.3]]);
  const body: Dot[] = [[-0.61, -0.62], [-0.52, -0.9], [-0.2, -1.01], [0.15, -0.96], [0.42, -0.86], [0.44, -0.5], [0.22, -0.37], [-0.15, -0.34], [-0.5, -0.42]];
  shape(ctx, color, body);
  leg(-0.42 + stride, color);
  leg(0.09 - stride, color);
  if (paint.fine) fur(ctx, () => traceShape(ctx, body), dab, 'dots', [-0.6, -1, 0.3, -0.36], 0.085, 0.013);
  // Trunk, narrower with every ring
  const spray = pose === 'kneel';
  const trunk: Dot[] = spray ? [[0.64, -0.78], [0.84, -0.64], [0.98, -0.82], [0.9, -1.1], [0.66, -1.22]] : pose === 'walk' ? [[0.64, -0.78], [0.76, -0.52], [0.74, -0.24], [0.84, -0.16], [0.9, -0.24]] : [[0.64, -0.78], [0.78, -0.5], [0.77, -0.22], [0.83, -0.02], [0.85, 0.03]];
  for (let i = 0; i < trunk.length - 1; i++) {
    line(ctx, color, 0.21 - i * 0.034, [trunk[i], trunk[i + 1]]);
    for (const t of [0.3, 0.75]) if (paint.fine) {
      const [x, y] = between(trunk[i], trunk[i + 1], t);
      const a = Math.atan2(trunk[i + 1][1] - trunk[i][1], trunk[i + 1][0] - trunk[i][0]) + Math.PI / 2;
      const w = 0.075 - i * 0.013;
      line(ctx, far, 0.016, [[x - Math.cos(a) * w, y - Math.sin(a) * w], [x + Math.cos(a) * w, y + Math.sin(a) * w]]);
    }
  }
  if (spray) for (let i = 0; i < 11; i++) {
    const a = Math.PI * (0.94 + (i % 6) * 0.075);
    const r = 0.2 + (i % 4) * 0.12;
    disc(ctx, pale, 0.62 + Math.cos(a) * r * 1.5, -1.24 + Math.sin(a) * r * 0.9 + r * r * 1.3, 0.024);
  }
  curve(ctx, pale, 0.05, [[0.62, -0.62], [0.76, -0.54], [0.9, -0.62]]);
  disc(ctx, color, 0.52, -0.82, 0.21, 0.22);
  const ear: Dot[] = [[0.3, -1.04], [0.5, -0.99], [0.53, -0.76], [0.42, -0.5], [0.25, -0.5], [0.12, -0.78], [0.16, -0.98]];
  shape(ctx, far, ear.map(([x, y]): Dot => [x + 0.018, y + 0.022]));
  shape(ctx, lerpColor(color, pale, 0.16), ear);
  if (paint.fine) {
    curve(ctx, dab, 0.018, [[0.24, -0.94], [0.2, -0.78], [0.3, -0.58]]);
    curve(ctx, dab, 0.018, [[0.34, -0.96], [0.3, -0.78], [0.38, -0.62]]);
  }
  eye(ctx, paint, 0.62, -0.86, 0.028);
};

const giraffe: Animal = (ctx, paint, pose) => {
  const { gold, rust, ink, brown, dab } = paint;
  const far = lerpColor(gold, ink, 0.26);
  const drink = pose !== 'walk';
  const leg = (points: readonly Dot[], tone: string) => {
    line(ctx, tone, 0.085, points.slice(0, 2));
    line(ctx, tone, 0.062, points.slice(1));
    const [x, y] = points[points.length - 1];
    line(ctx, ink, 0.066, [[x, y - 0.03], [x + 0.02, y - 0.03]]);
  };
  if (drink) {
    // The front legs go wide, or the neck would never reach the water
    leg([[-0.24, -0.64], [-0.22, -0.34], [-0.2, 0]], far);
    leg([[0.24, -0.72], [0.42, -0.38], [0.62, 0]], far);
  } else {
    leg([[-0.24, -0.74], [-0.2, -0.36], [-0.12, 0]], far);
    leg([[0.26, -0.78], [0.3, -0.38], [0.24, 0]], far);
  }
  const lift = drink ? 0 : -0.06;
  curve(ctx, gold, 0.03, [[-0.42, -0.72 + lift], [-0.52, -0.56], [-0.5, -0.4]]);
  line(ctx, ink, 0.045, [[-0.5, -0.4], [-0.5, -0.32]]);
  const body: Dot[] = [[-0.44, -0.66 + lift], [-0.36, -0.79 + lift], [-0.05, -0.86 + lift], [0.24, -0.98 + lift], [0.4, -0.9 + lift], [0.4, -0.7 + lift], [0.18, -0.56 + lift], [-0.14, -0.54 + lift], [-0.4, -0.56 + lift]];
  const neck: Dot[] = drink
    ? [[0.2, -0.96], [0.4, -0.94], [0.62, -0.62], [0.78, -0.24], [0.7, -0.17], [0.58, -0.3], [0.4, -0.6], [0.28, -0.72]]
    : [[0.18, -0.98], [0.3, -1.12], [0.42, -1.56], [0.46, -1.86], [0.57, -1.86], [0.56, -1.5], [0.48, -1.02], [0.36, -0.86]];
  const mane: Dot[] = drink ? [[0.26, -0.98], [0.44, -0.93], [0.65, -0.6], [0.79, -0.28]] : [[0.17, -1.02], [0.28, -1.16], [0.39, -1.54], [0.43, -1.84]];
  curve(ctx, brown, 0.055, mane);
  shape(ctx, gold, neck);
  shape(ctx, gold, body);
  const trace = () => {
    traceShape(ctx, body);
    traceShape(ctx, neck);
  };
  within(ctx, trace, () => {
    // Patches with bright gaps, smaller towards the head
    for (let i = 0; i < 7; i++) for (let j = 0; j < 4; j++) {
      const [x, y] = [-0.42 + i * 0.135 + (j % 2) * 0.065, -0.94 + lift + j * 0.125];
      const w = 0.054 + ((i * 7 + j * 3) % 4) * 0.004;
      poly(ctx, rust, [[x - w, y - 0.02], [x - 0.02, y - w * 0.94], [x + w * 0.8, y - w * 0.7], [x + w, y + 0.025], [x + 0.01, y + w * 0.94], [x - w * 0.8, y + w * 0.7]]);
    }
    for (let k = 1; k < 9; k++) {
      const t = k / 9;
      const n: Dot = drink ? between([0.38, -0.86], [0.74, -0.22], t) : between([0.34, -1.02], [0.51, -1.84], t);
      for (const s of [-1, 1]) {
        const w = mix(0.05, 0.028, t);
        const [x, y] = [n[0] + s * (drink ? 0.045 : 0.05) * (1 - t * 0.4), n[1] + (drink ? -s * 0.035 : 0) + (s > 0 ? 0.045 : 0)];
        poly(ctx, rust, [[x - w, y - w * 0.4], [x, y - w], [x + w, y - w * 0.3], [x + w * 0.7, y + w * 0.8], [x - w * 0.7, y + w * 0.8]]);
      }
    }
  });
  if (drink) {
    leg([[-0.34, -0.64], [-0.36, -0.34], [-0.36, 0]], gold);
    leg([[0.2, -0.7], [0.1, -0.36], [-0.04, 0]], gold);
  } else {
    leg([[-0.34, -0.72], [-0.34, -0.36], [-0.42, 0]], gold);
    leg([[0.2, -0.76], [0.2, -0.38], [0.32, 0]], gold);
  }
  const [hx, hy, turn] = drink ? [0.72, -0.22, 1.02] : [0.5, -1.88, 0.24];
  place(ctx, hx, hy, 1, () => {
    for (const x of [-0.02, 0.045]) {
      line(ctx, gold, 0.026, [[x, -0.04], [x - 0.025, -0.13]]);
      disc(ctx, ink, x - 0.027, -0.14, 0.022);
    }
    shape(ctx, gold, [[-0.03, -0.02], [-0.16, -0.075], [-0.12, 0.0]]);
    shape(ctx, gold, [[-0.07, -0.05], [0.05, -0.075], [0.18, -0.03], [0.26, 0.01], [0.24, 0.07], [0.12, 0.07], [-0.02, 0.07]]);
    shape(ctx, dab, [[0.18, -0.03], [0.26, 0.01], [0.245, 0.07], [0.17, 0.07]]);
    disc(ctx, ink, 0.23, 0.012, 0.01);
    eye(ctx, paint, 0.055, -0.012, 0.02, drink);
  }, turn);
};

const zebra: Animal = (ctx, paint, pose) => {
  const { pale, ink } = paint;
  quad(ctx, paint, pose, {
    color: pale, tall: 0.62, long: 0.74, deep: 0.34, leg: 0.075, neck: 0.34, head: [0.27, 0.14], hoof: ink, mane: ink,
    marks: (trace) => within(ctx, trace, () => {
      for (let i = 0; i < 19; i++) {
        const x = -0.46 + i * 0.068;
        curve(ctx, ink, 0.03, [[x - 0.05, -0.85], [x + 0.015 * Math.sin(i), -0.5], [x - 0.03, -0.1], [x - 0.06, 0.1]]);
      }
    }),
    crest: () => {
      for (const y of [-0.08, -0.05]) shape(ctx, y < -0.06 ? ink : pale, [[-0.03, y], [-0.13, y - 0.06], [-0.06, y + 0.03]]);
    },
  });
};

const rhino: Animal = (ctx, paint, pose) => {
  const { slate, ink, pale, dab } = paint;
  quad(ctx, paint, pose === 'kneel' ? 'drink' : pose, {
    color: slate, tall: 0.74, long: 1.02, deep: 0.5, leg: 0.15, neck: 0.22, head: [0.4, 0.24], hoof: lerpColor(slate, ink, 0.5), hump: 0.08,
    marks: (trace) => {
      fur(ctx, trace, dab, 'waves', [-0.6, -0.95, 0.95, 0.1], 0.1, 0.012);
      within(ctx, trace, () => {
        for (const x of [-0.22, 0.24]) curve(ctx, lerpColor(slate, ink, 0.45), 0.022, [[x, -0.9], [x + 0.06, -0.55], [x - 0.01, -0.2]]);
      });
    },
    crest: (long) => {
      for (const [x, tall, w] of [[long * 0.66, 0.13, 0.04], [long * 0.9, 0.23, 0.06]]) poly(ctx, pale, [[x - w, -0.075], [x + w * 0.9, -0.06], [x + w * 1.6, -0.07 - tall]]);
      for (const x of [-0.05, 0.03]) shape(ctx, lerpColor(slate, ink, 0.2), [[x - 0.02, -0.1], [x - 0.07, -0.21], [x + 0.03, -0.12]]);
    },
  });
  oxpecker(ctx, paint, -0.12, -0.72, 0.13);
  oxpecker(ctx, paint, 0.12, -0.77, 0.13, -1);
};

const buffalo: Animal = (ctx, paint, pose) => {
  const { ink, brown, pale, slate } = paint;
  const color = lerpColor(ink, brown, 0.35);
  quad(ctx, paint, pose === 'kneel' ? 'drink' : pose, {
    color, tall: 0.68, long: 0.86, deep: 0.42, leg: 0.11, neck: 0.24, head: [0.3, 0.2], hoof: lerpColor(ink, slate, 0.4), hump: 0.07,
    marks: (trace) => fur(ctx, trace, lerpColor(color, pale, 0.45), 'dash', [-0.6, -0.9, 0.9, 0.1], 0.075, 0.012),
    crest: () => {
      const horn = lerpColor(slate, pale, 0.6);
      shape(ctx, color, [[-0.02, 0.02], [-0.17, 0.05], [-0.15, 0.11], [0, 0.07]]);
      for (const [grow, far] of [[-1, 0.25], [1, 0]]) {
        const tone = lerpColor(horn, ink, far);
        curve(ctx, tone, 0.062, [[0.0, -0.09], [grow * 0.07, -0.11], [grow * 0.12, -0.17]]);
        curve(ctx, tone, 0.036, [[grow * 0.1, -0.14], [grow * 0.135, -0.21], [grow * 0.08, -0.29]]);
      }
      disc(ctx, horn, 0.0, -0.09, 0.06, 0.035);
    },
  });
  oxpecker(ctx, paint, -0.02, -0.7, 0.13);
};

const warthog: Animal = (ctx, paint, pose) => {
  const { brown, ink, pale, rust, dab } = paint;
  quad(ctx, paint, pose === 'drink' ? 'kneel' : pose, {
    color: brown, tall: 0.42, long: 0.56, deep: 0.27, leg: 0.065, neck: 0.12, head: [0.29, 0.17], hoof: ink, mane: rust,
    marks: (trace) => fur(ctx, trace, dab, 'dash', [-0.4, -0.6, 0.7, 0.1], 0.06, 0.009),
    crest: (long) => {
      for (const x of [-0.03, 0.03]) shape(ctx, lerpColor(brown, ink, 0.25), [[x - 0.02, -0.06], [x - 0.05, -0.16], [x + 0.035, -0.07]]);
      disc(ctx, lerpColor(brown, ink, 0.3), long * 0.5, 0.0, 0.028);
      curve(ctx, pale, 0.03, [[long * 0.74, 0.02], [long * 0.84, 0.12], [long * 0.95, -0.06], [long * 0.86, -0.13]]);
      disc(ctx, rust, long * 0.99, -0.01, 0.035, 0.055);
    },
  });
  // Tail straight up, as always
  line(ctx, ink, 0.022, [[-0.28, -0.32], [-0.33, -0.55]]);
  disc(ctx, rust, -0.335, -0.58, 0.03, 0.045);
};

const impala: Animal = (ctx, paint, pose) => {
  const { rust, pale, ink, dab } = paint;
  quad(ctx, paint, pose, {
    color: rust, tall: 0.58, long: 0.56, deep: 0.22, leg: 0.048, neck: 0.32, head: [0.19, 0.105], hoof: ink, tail: pale,
    marks: (trace) => {
      within(ctx, trace, () => {
        curve(ctx, pale, 0.09, [[-0.4, -0.3], [0, -0.33], [0.3, -0.28]]);
        curve(ctx, ink, 0.03, [[-0.4, -0.38], [0, -0.41], [0.28, -0.36]]);
      });
      fur(ctx, trace, dab, 'dots', [-0.3, -0.62, 0.3, -0.46], 0.062, 0.009);
    },
    crest: () => {
      for (const s of [0, 0.035]) {
        curve(ctx, ink, 0.022, [[0.01 + s, -0.05], [-0.09 + s, -0.14], [-0.03 + s, -0.24], [-0.1 + s, -0.34]]);
        for (const t of [0.12, 0.17, 0.22]) line(ctx, pale, 0.008, [[-0.075 + s + Math.sin(t * 9) * 0.02, -t], [-0.045 + s + Math.sin(t * 9) * 0.02, -t]]);
      }
      shape(ctx, rust, [[-0.02, -0.02], [-0.13, -0.05], [-0.06, 0.03]]);
    },
  });
};

const wildebeest: Animal = (ctx, paint, pose) => {
  const { slate, ink, brown, pale } = paint;
  const color = lerpColor(slate, brown, 0.4);
  quad(ctx, paint, pose, {
    color, tall: 0.66, long: 0.72, deep: 0.33, leg: 0.065, neck: 0.26, head: [0.3, 0.14], hoof: ink, mane: ink, hump: 0.09, shin: lerpColor(color, ink, 0.5),
    marks: (trace) => within(ctx, trace, () => {
      for (let i = 0; i < 6; i++) curve(ctx, ink, 0.022, [[0.02 + i * 0.075, -0.9], [0.05 + i * 0.075, -0.6], [0.02 + i * 0.075, -0.38]]);
      for (let i = 0; i < 6; i++) disc(ctx, pale, -0.32 + i * 0.06, -0.52 + (i % 2) * 0.06, 0.012);
    }),
    crest: () => {
      for (const grow of [-1, 1]) curve(ctx, ink, 0.03, [[0.01, -0.07], [grow * 0.075, -0.08], [grow * 0.1, -0.15], [grow * 0.045, -0.2]]);
      poly(ctx, pale, [[0.02, 0.07], [0.16, 0.06], [0.09, 0.22]]);
    },
  });
};

const leopard: Animal = (ctx, paint, pose) => {
  const { gold, ink, pale, rust, coral } = paint;
  curve(ctx, gold, 0.06, [[-0.38, -0.3], [-0.62, -0.32], [-0.74, -0.52], [-0.62, -0.66]]);
  for (const [x, y] of [[-0.56, -0.32], [-0.68, -0.42], [-0.7, -0.56]]) disc(ctx, ink, x, y, 0.02);
  quad(ctx, paint, pose === 'drink' ? 'kneel' : pose, {
    color: gold, tall: 0.42, long: 0.74, deep: 0.23, leg: 0.075, neck: 0.12, head: [0.2, 0.17], hoof: lerpColor(gold, pale, 0.3), tail: gold,
    marks: (trace) => within(ctx, trace, () => {
      for (let i = 0; i < 13; i++) for (let j = 0; j < 5; j++) {
        const [x, y] = [-0.44 + i * 0.09 + (j % 2) * 0.045, -0.5 + j * 0.085];
        disc(ctx, rust, x, y, 0.018);
        hoop(ctx, ink, 0.015, x, y, 0.027, 0.024, i, i + 2.2);
        hoop(ctx, ink, 0.015, x, y, 0.027, 0.024, i + 3, i + 5);
      }
    }),
    crest: (long) => {
      disc(ctx, gold, -0.02, -0.09, 0.045);
      disc(ctx, ink, -0.02, -0.09, 0.022);
      if (pose !== 'walk') line(ctx, coral, 0.03, [[long * 1.02, 0.04], [long * 1.2, 0.08]]);
    },
  });
};

const ostrich: Animal = (ctx, paint, pose) => {
  const { ink, pale, coral, dab } = paint;
  const drink = pose !== 'walk';
  for (const [x, dx, tone] of [[0.06, 0.1, 0.25], [-0.04, -0.02, 0]]) {
    line(ctx, lerpColor(coral, ink, tone), 0.05, [[x, -0.5], [x + 0.06, -0.27], [x + dx, -0.02]]);
    line(ctx, lerpColor(coral, ink, tone), 0.036, [[x + dx, -0.02], [x + dx + 0.1, -0.01]]);
  }
  for (const [x, y, r] of [[-0.42, -0.72, 0.1], [-0.46, -0.6, 0.1], [-0.38, -0.52, 0.09]]) disc(ctx, pale, x, y, r);
  const body: Dot[] = [[-0.36, -0.62], [-0.2, -0.82], [0.12, -0.82], [0.29, -0.66], [0.2, -0.48], [-0.08, -0.42], [-0.32, -0.48]];
  shape(ctx, ink, body);
  if (paint.fine) fur(ctx, () => traceShape(ctx, body), dab, 'waves', [-0.34, -0.8, 0.28, -0.44], 0.085, 0.013);
  shape(ctx, pale, [[-0.2, -0.56], [0, -0.52], [0.14, -0.55], [0.0, -0.44], [-0.18, -0.46]]);
  const neck: Dot[] = drink ? [[0.22, -0.7], [0.4, -0.78], [0.5, -0.5], [0.54, -0.14]] : [[0.22, -0.68], [0.36, -0.82], [0.33, -1.08], [0.4, -1.28]];
  curve(ctx, coral, 0.06, neck);
  const [x, y] = neck[3];
  place(ctx, x, y, 1, () => {
    disc(ctx, coral, 0.02, 0, 0.062, 0.05);
    poly(ctx, lerpColor(coral, ink, 0.35), [[0.05, -0.035], [0.19, 0], [0.05, 0.035]]);
    eye(ctx, paint, 0.03, -0.015, 0.019);
  }, drink ? 1.1 : 0.05);
};

/** Scoops the water with one hand. */
const monkey: Animal = (ctx, paint) => {
  const { brown, ink, pale, dab } = paint;
  const skin = lerpColor(brown, pale, 0.62);
  curve(ctx, brown, 0.045, [[-0.16, -0.08], [-0.36, -0.06], [-0.44, -0.24], [-0.34, -0.34]]);
  shape(ctx, brown, [[-0.18, 0], [-0.22, -0.2], [-0.08, -0.42], [0.08, -0.38], [0.12, -0.14], [0.08, 0]]);
  if (paint.fine) fur(ctx, () => traceShape(ctx, [[-0.18, 0], [-0.22, -0.2], [-0.08, -0.42], [0.08, -0.38], [0.12, -0.14], [0.08, 0]]), dab, 'dash', [-0.2, -0.4, 0.1, 0], 0.055, 0.009);
  curve(ctx, brown, 0.075, [[-0.06, -0.05], [0.12, -0.18], [0.18, -0.02]]);
  line(ctx, ink, 0.04, [[0.18, -0.02], [0.26, -0.02]]);
  curve(ctx, lerpColor(brown, ink, 0.2), 0.055, [[0.04, -0.34], [0.22, -0.26], [0.36, -0.1], [0.42, -0.02]]);
  disc(ctx, brown, 0.08, -0.52, 0.125, 0.12);
  for (const x of [-0.045]) disc(ctx, skin, x, -0.52, 0.04, 0.05);
  shape(ctx, skin, [[0.06, -0.6], [0.16, -0.58], [0.19, -0.5], [0.23, -0.45], [0.14, -0.41], [0.06, -0.45]]);
  eye(ctx, paint, 0.125, -0.53, 0.018);
  curve(ctx, ink, 0.012, [[0.14, -0.44], [0.18, -0.44], [0.215, -0.455]]);
};

const tortoise: Animal = (ctx, paint) => {
  const { leaf, gold, ink, dab } = paint;
  const skin = lerpColor(gold, leaf, 0.45);
  for (const x of [-0.17, 0.14]) line(ctx, skin, 0.08, [[x, -0.08], [x + 0.02, -0.03]]);
  shape(ctx, skin, [[0.16, -0.12], [0.3, -0.2], [0.4, -0.13], [0.39, -0.03], [0.28, -0.03], [0.16, -0.05]]);
  ctx.fillStyle = leaf;
  ctx.beginPath();
  ctx.moveTo(-0.29, -0.06);
  ctx.bezierCurveTo(-0.26, -0.4, 0.2, -0.4, 0.25, -0.06);
  ctx.closePath();
  ctx.fill();
  for (const [x, y, r] of [[-0.15, -0.15, 0.055], [-0.02, -0.21, 0.065], [0.12, -0.15, 0.055]]) {
    disc(ctx, lerpColor(leaf, ink, 0.35), x, y, r);
    disc(ctx, dab, x, y, r * 0.42);
  }
  line(ctx, lerpColor(leaf, ink, 0.4), 0.035, [[-0.28, -0.065], [0.24, -0.065]]);
  eye(ctx, paint, 0.33, -0.13, 0.016, true);
};

const flamingos: Animal = (ctx, paint) => {
  const { coral, ink, pale, dab } = paint;
  for (const [ox, oy, size, down] of [[-0.3, -0.1, 0.86, 1], [0.22, 0, 1, 1], [0.0, -0.2, 0.8, 0]]) place(ctx, ox, oy, size, () => {
    line(ctx, lerpColor(coral, ink, 0.3), 0.022, [[0, -0.32], [0.01, 0]]);
    line(ctx, lerpColor(coral, ink, 0.3), 0.022, down ? [[0.05, -0.32], [0.07, 0]] : [[0.05, -0.32], [0.13, -0.2], [0.02, -0.18]]);
    curve(ctx, coral, 0.045, down ? [[0.13, -0.42], [0.27, -0.46], [0.3, -0.28], [0.22, -0.1]] : [[0.13, -0.42], [0.25, -0.5], [0.13, -0.64], [0.2, -0.78]]);
    shape(ctx, coral, [[-0.22, -0.34], [-0.1, -0.46], [0.1, -0.48], [0.18, -0.38], [0.04, -0.29], [-0.12, -0.3]]);
    if (paint.fine) curve(ctx, dab, 0.018, [[-0.14, -0.37], [-0.02, -0.34], [0.08, -0.39]]);
    line(ctx, ink, 0.03, [[-0.22, -0.34], [-0.13, -0.33]]);
    const [x, y, turn] = down ? [0.21, -0.09, 2.1] : [0.21, -0.79, 0.3];
    place(ctx, x, y, 1, () => {
      disc(ctx, coral, 0, 0, 0.045, 0.038);
      line(ctx, pale, 0.03, [[0.035, 0], [0.075, 0.012]]);
      line(ctx, ink, 0.03, [[0.075, 0.012], [0.09, 0.05]]);
      disc(ctx, ink, 0.005, -0.008, 0.009);
    }, turn, down ? 1 : 1);
  });
};

/** Only the top of it shows above the water at y = 0. */
const hippo: Animal = (ctx, paint) => {
  const { hippo: color, ink, pale, dab } = paint;
  const back: Dot[] = [[-0.6, 0.04], [-0.48, -0.17], [-0.15, -0.24], [0.1, -0.13], [0.12, 0.04]];
  shape(ctx, lerpColor(color, ink, 0.18), back);
  if (paint.fine) fur(ctx, () => traceShape(ctx, back), dab, 'dots', [-0.6, -0.24, 0.1, 0], 0.075, 0.011);
  shape(ctx, color, [[0.06, 0.05], [0.08, -0.2], [0.24, -0.26], [0.4, -0.18], [0.58, -0.19], [0.7, -0.08], [0.68, 0.05]]);
  for (const x of [0.12, 0.24]) {
    disc(ctx, color, x, -0.27, 0.035, 0.045);
    disc(ctx, paint.coral, x, -0.265, 0.016, 0.022);
  }
  disc(ctx, color, 0.31, -0.23, 0.045, 0.05);
  eye(ctx, paint, 0.315, -0.235, 0.026);
  for (const x of [0.55, 0.63]) disc(ctx, ink, x, -0.155 + (x - 0.55) * 0.3, 0.014, 0.019);
  curve(ctx, lerpColor(color, ink, 0.4), 0.016, [[0.3, -0.03], [0.48, -0.06], [0.67, -0.03]]);
  hoop(ctx, pale, 0.018, 0.04, 0.03, 0.78, 0.09, 0.08, Math.PI - 0.08);
  oxpecker(ctx, paint, -0.24, -0.2, 0.12);
};

const crocodile: Animal = (ctx, paint) => {
  const { leaf, ink, pale, gold } = paint;
  const color = lerpColor(leaf, ink, 0.22);
  for (let i = 0; i < 11; i++) {
    const x = -0.72 + i * 0.085;
    poly(ctx, color, [[x - 0.05, 0.02], [x, -0.05 - 0.06 * Math.sin((i / 10) * Math.PI)], [x + 0.05, 0.02]]);
  }
  shape(ctx, color, [[-0.5, 0.03], [-0.3, -0.07], [0.06, -0.06], [0.2, -0.11], [0.34, -0.05], [0.66, -0.055], [0.72, 0], [0.6, 0.035], [0.2, 0.045]]);
  for (let i = 0; i < 5; i++) poly(ctx, pale, [[0.4 + i * 0.06, 0.005], [0.43 + i * 0.06, 0.005], [0.415 + i * 0.06, 0.035]]);
  disc(ctx, color, 0.2, -0.1, 0.04);
  disc(ctx, gold, 0.21, -0.105, 0.02);
  disc(ctx, ink, 0.213, -0.105, 0.009, 0.016);
  hoop(ctx, pale, 0.015, 0, 0.03, 0.8, 0.08, 0.08, Math.PI - 0.08);
};

const meerkats: Animal = (ctx, paint) => {
  const { gold, brown, ink, pale, dab } = paint;
  const color = lerpColor(gold, brown, 0.35);
  for (const [x, size, nod] of [[-0.26, 0.92, 0], [-0.02, 1, 0.1], [0.24, 0.84, -0.1]]) place(ctx, x, 0, size, () => {
    curve(ctx, color, 0.03, [[-0.05, -0.04], [-0.14, -0.01], [-0.2, -0.04]]);
    shape(ctx, color, [[-0.075, 0], [-0.085, -0.16], [-0.05, -0.33], [0.05, -0.33], [0.075, -0.16], [0.07, 0]]);
    shape(ctx, pale, [[0.0, -0.02], [-0.02, -0.16], [0.02, -0.28], [0.055, -0.18], [0.05, -0.03]]);
    curve(ctx, color, 0.032, [[0.0, -0.26], [0.08, -0.21], [0.09, -0.15]]);
    if (paint.fine) for (const y of [-0.09, -0.15, -0.21]) line(ctx, dab, 0.01, [[-0.07, y], [-0.035, y + 0.01]]);
    place(ctx, 0.01, -0.39, 1, () => {
      disc(ctx, color, 0, 0, 0.066, 0.06);
      poly(ctx, color, [[0.03, -0.035], [0.12, 0.012], [0.03, 0.045]]);
      disc(ctx, ink, 0.118, 0.01, 0.014);
      disc(ctx, ink, 0.03, -0.008, 0.024, 0.02);
      disc(ctx, pale, 0.034, -0.01, 0.007);
      disc(ctx, ink, -0.055, -0.01, 0.018);
    }, nod);
  });
};

/** Sits up straight, paws together, and lets everybody else go first. */
function lion(ctx: Ctx, paint: Paint, cub = false) {
  const { gold, rust, ink, pale, brown, dab } = paint;
  curve(ctx, gold, 0.055, [[-0.26, -0.06], [-0.46, -0.02], [-0.5, -0.2], [-0.4, -0.3]]);
  disc(ctx, rust, -0.39, -0.32, 0.055, 0.07, 0.5);
  const body: Dot[] = [[-0.3, 0], [-0.34, -0.2], [-0.2, -0.46], [0.02, -0.68], [0.2, -0.62], [0.24, -0.36], [0.2, 0]];
  shape(ctx, gold, body);
  if (paint.fine) fur(ctx, () => traceShape(ctx, body), dab, 'dash', [-0.32, -0.6, 0.2, 0], 0.075, 0.011);
  shape(ctx, lerpColor(gold, brown, 0.25), [[-0.3, 0], [-0.32, -0.18], [-0.16, -0.27], [-0.02, -0.14], [-0.04, 0]]);
  for (const x of [0.08, 0.17]) {
    line(ctx, x < 0.1 ? lerpColor(gold, brown, 0.3) : gold, 0.085, [[x, -0.34], [x + 0.02, -0.05]]);
    line(ctx, x < 0.1 ? lerpColor(gold, brown, 0.3) : gold, 0.075, [[x + 0.02, -0.036], [x + 0.08, -0.036]]);
  }
  place(ctx, 0.14, -0.72, cub ? 1.1 : 1, () => {
    if (!cub) for (const [r, tone, n] of [[0.29, lerpColor(rust, ink, 0.25), 17], [0.23, rust, 14]] as const) {
      ctx.fillStyle = tone;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU;
        ctx.moveTo(Math.cos(a) * r * 0.86 + 0.06, Math.sin(a) * r * 0.86);
        ctx.arc(Math.cos(a) * r * 0.86, Math.sin(a) * r * 0.86, 0.066, 0, TAU);
      }
      ctx.ellipse(0, 0, r * 0.9, r * 0.9, 0, 0, TAU);
      ctx.fill();
    }
    for (const x of [-0.12, 0.13]) {
      disc(ctx, gold, x, -0.13, 0.055);
      disc(ctx, brown, x, -0.13, 0.027);
    }
    shape(ctx, gold, [[-0.15, -0.08], [0.01, -0.16], [0.16, -0.08], [0.16, 0.06], [0.09, 0.16], [-0.06, 0.16], [-0.14, 0.06]]);
    disc(ctx, lerpColor(gold, pale, 0.6), 0.02, 0.09, 0.075, 0.055);
    for (const x of [-0.055, 0.085]) hoop(ctx, ink, 0.018, x, -0.035, 0.032, 0.025, 0.05 * Math.PI, 0.95 * Math.PI);
    poly(ctx, ink, [[-0.015, 0.035], [0.055, 0.035], [0.02, 0.075]]);
    curve(ctx, ink, 0.013, [[-0.035, 0.1], [0.0, 0.115], [0.02, 0.085], [0.04, 0.115], [0.075, 0.1]]);
  }, 0.04);
}

const BIG: readonly Animal[] = [elephant, giraffe, rhino, buffalo];
const MIDDLE: readonly Animal[] = [zebra, impala, wildebeest, ostrich, leopard];
const SMALL: readonly Animal[] = [warthog, monkey, tortoise];
const SWIM: readonly Animal[] = [hippo, flamingos, crocodile];

/** Flat-topped thorn tree, 1 high. */
function acacia(ctx: Ctx, { brown, leaf, ink, dab, fine }: Paint, seed: number) {
  const bark = lerpColor(brown, ink, 0.3);
  curve(ctx, bark, 0.07, [[0, 0], [0.03, -0.24], [-0.02, -0.44]]);
  for (const [x, y] of [[-0.42, -0.72], [-0.14, -0.86], [0.2, -0.84], [0.44, -0.7]]) curve(ctx, bark, 0.036, [[-0.01, -0.36], [x * 0.45, -0.56], [x, y]]);
  const tops: readonly (readonly [number, number, number, number])[] = [[-0.34, -0.72, 0.34, 0.085], [0.36, -0.7, 0.32, 0.08], [0.02 + (seed - 0.5) * 0.2, -0.88, 0.44, 0.11]];
  for (const [i, [x, y, rx, ry]] of tops.entries()) {
    const tone = i === 2 ? leaf : lerpColor(leaf, ink, 0.22);
    const crown: Dot[] = [[x - rx, y + ry * 0.55], [x - rx * 0.86, y - ry * 0.25], [x - rx * 0.4, y - ry * 0.95], [x + rx * 0.15, y - ry], [x + rx * 0.7, y - ry * 0.6], [x + rx, y + ry * 0.5], [x + rx * 0.3, y + ry * 0.65], [x - rx * 0.4, y + ry * 0.7]];
    shape(ctx, tone, crown);
    if (fine) fur(ctx, () => traceShape(ctx, crown), lerpColor(tone, dab, 0.6), 'dots', [x - rx, y - ry, x + rx, y + ry], 0.062, 0.011);
  }
}

function baobab(ctx: Ctx, { brown, leaf, ink, pale, rust, fine }: Paint) {
  const bark = lerpColor(lerpColor(brown, pale, 0.22), rust, 0.15);
  for (const [x, y, w] of [[-0.42, -0.86, 0.07], [-0.18, -0.98, 0.075], [0.12, -1, 0.075], [0.4, -0.84, 0.07]]) {
    curve(ctx, bark, w, [[x * 0.35, -0.56], [x * 0.7, -0.74], [x, y]]);
    for (const s of [-1, 1]) curve(ctx, bark, 0.026, [[x * 0.9, y + 0.05], [x + s * 0.06, y - 0.03], [x + s * 0.13, y - 0.05]]);
    for (const [dx, dy, r] of [[-0.12, -0.06, 0.06], [0, -0.09, 0.075], [0.12, -0.07, 0.06]]) disc(ctx, leaf, x + dx, y + dy, r, r * 0.62);
  }
  shape(ctx, bark, [[-0.27, 0], [-0.22, -0.2], [-0.25, -0.44], [-0.16, -0.64], [0.14, -0.64], [0.24, -0.44], [0.2, -0.2], [0.27, 0]]);
  if (fine) for (const x of [-0.14, -0.04, 0.07, 0.16]) curve(ctx, lerpColor(bark, ink, 0.4), 0.018, [[x, -0.58], [x * 1.3, -0.34], [x * 1.1, -0.06]]);
}

// scheme-mode: semantic — earth, dusk light and fur are mixed from the palette
export const savannaWaterholeDusk: PatternGenerator = {
  name: 'savanna-waterhole-dusk',
  displayName: 'Savanna Waterhole at Dusk',
  description:
    'Animals take turns at waterholes at dusk, painted flat with dotted and lined fur: elephants, giraffes with spread legs, zebras, rhinos, warthogs, flamingos, hippos, oxpeckers and a lion that waits politely, all mirrored in the pools.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const poolSize = getParam(options, paramDefs, 'poolSize');
    const crowd = getParam(options, paramDefs, 'crowd');
    const dusk = getParam(options, paramDefs, 'dusk');
    const granularity = getParam(options, paramDefs, 'granularity');
    const plan = forkRand(rand);
    const layoutRand = forkRand(rand);
    const groundAt = forkPlaces(rand);
    const waveAt = forkPlaces(rand);

    const short = Math.min(width, height);
    const unit = short / Math.min(granularity, short / 64);
    const [cx, cy] = [width / 2, height / 2];

    const tones = toneSet(bg, fgColors);
    const { pool, night, ink, pale, hue } = tones;
    // Greys and shades of one hue cannot tell grass, water and hides apart, so they use strong and weak tones instead
    const hues = pool.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 14).map(({ h }) => h);
    const rich = tones.rich && hues.some((a) => hues.some((b) => 180 - Math.abs(Math.abs(a - b) - 180) > 40));
    const one = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const tint = (share: number) => lerpColor(bg, one, share);
    const violet = rich ? lerpColor(relight(hue(280), night ? 24 : 40, 45), ink, 0.08) : one;
    const day = rich ? lerpColor(relight(hue(30), night ? 44 : 70, 62), relight(hue(12), night ? 40 : 60, 58), 0.3) : tint(0.2);
    const earth = rich ? lerpColor(day, violet, 0.1 + dusk * 0.62) : night ? tint(0.34 - dusk * 0.2) : tint(0.12 + dusk * 0.26);
    const dark = glow(earth) < 4.4;
    const tone = (degrees: number, onLight: number, onDark: number, most = 55) => relight(hue(degrees), dark ? onDark : onLight, most);
    const flat = (onLight: number, onDark: number) => (night ? tint(onDark) : tint(onLight));
    const paint: Paint = {
      ...tones,
      earth,
      grass: rich ? lerpColor(tone(55, 48, 50), earth, 0.25) : flat(0.5, 0.45),
      straw: rich ? lerpColor(tone(44, 76, 66, 70), earth, 0.15) : night ? tint(0.55) : lerpColor(bg, pale, 0.4),
      elephant: rich ? lerpColor(tone(235, 44, 56, 34), pale, 0.08) : flat(0.72, 0.7),
      rust: rich ? tone(12, 40, 44, 66) : flat(0.92, 0.36),
      gold: rich ? tone(42, 60, 62, 80) : flat(0.5, 0.82),
      brown: rich ? tone(20, 30, 42, 46) : flat(0.84, 0.5),
      hippo: rich ? lerpColor(tone(310, 42, 52, 34), hue(240), 0.15) : flat(0.66, 0.6),
      coral: rich ? tone(355, 62, 66, 80) : flat(0.62, 0.78),
      slate: rich ? lerpColor(tone(215, 34, 50, 26), pale, 0.05) : flat(0.8, 0.56),
      leaf: rich ? tone(130, 30, 40, 45) : flat(0.78, 0.5),
      dab: rich ? lerpColor(pale, hue(44), 0.18) : night ? lerpColor(bg, one, 0.12) : pale,
      shade: withAlpha(rich ? lerpColor(ink, violet, 0.4) : night ? bg : one, rich ? 0.36 : 0.42),
      fine: unit * 0.2 > 44,
    };
    const { dab, straw, grass, shade } = paint;
    const onPicture = (x: number, y: number, r: number) => x > -r && x < width + r && y > -r && y < height + r;
    const wave = (x: number, row: number) => {
      const at = Math.floor(x);
      const t = x - at;
      return mix(waveAt(at, row)(), waveAt(at + 1, row)(), t * t * (3 - 2 * t));
    };

    // ── The land: painted bands with a row of dabs along each edge
    const bands = rich
      ? [earth, lerpColor(earth, day, 0.4), lerpColor(earth, violet, 0.26), lerpColor(earth, hue(12), 0.24)]
      : [earth, lerpColor(earth, one, 0.07), lerpColor(earth, bg, 0.2), lerpColor(earth, one, 0.14)];
    const pitch = 0.24;
    const dabs = unit > 110;
    for (let row = Math.floor(-cy / unit / pitch) - 2; row <= cy / unit / pitch + 1; row++) {
      const y0 = cy + row * pitch * unit;
      const edge = (x: number) => y0 - (wave(x / 0.7 + row * 0.37, row) + 0.3 * wave(x / 0.24, row + 500)) * unit * 0.2;
      const stride = 0.05;
      const [from, to] = [Math.floor(-cx / unit / stride) - 1, Math.ceil(cx / unit / stride) + 1];
      const color = bands[Math.floor(waveAt(row, 9001)() * bands.length)];
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let i = from; i <= to; i++) ctx.lineTo(cx + i * stride * unit, edge(i * stride));
      ctx.lineTo(width + 9, y0 + unit * 0.5);
      ctx.lineTo(-9, y0 + unit * 0.5);
      ctx.fill();
      if (!dabs) continue;
      ctx.fillStyle = lerpColor(color, straw, 0.6);
      ctx.beginPath();
      const beat = 0.03;
      for (let i = Math.floor(-cx / unit / beat); i <= cx / unit / beat; i++) {
        const [x, y] = [cx + i * beat * unit, edge(i * beat) + unit * 0.014];
        const r = unit * (i % 2 ? 0.0034 : 0.0056);
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
      ctx.fill();
    }

    const reach = 0.44 * mix(1, poolSize, 0.55);
    const items = wideToss(layoutRand, { width, height, unit, pad: 0.6, focus: [(plan() - 0.5) * 0.5, 0.02 + (plan() - 0.5) * 0.12] }, [
      { radius: reach, jitter: 0.06 },
      { radius: 0.12, jitter: 0.18, fill: 0.95 },
      { radius: 0.04, jitter: 0.3, fill: 0.8 },
    ], 0.012);
    const pools = items.filter((item) => item.tier === 0);
    const nearest = [...pools].sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));

    // ── Trails from pool to pool
    const things: { y: number; draw: () => void }[] = [];
    const beast = unit * 0.2;
    const lions: Dot[] = [];
    const mostly = rich ? lerpColor(earth, day, night ? 0.6 : 0.85) : night ? tint(0.5) : lerpColor(earth, bg, 0.7);
    const deck = rolls(plan, 6);
    const walkers = [impala, zebra, elephant, wildebeest, ostrich, warthog, giraffe];
    for (const [k, a] of nearest.entries()) {
      const others = pools.filter((b) => b.x > a.x).map((b) => ({ b, far: Math.hypot(b.x - a.x, (b.y - a.y) * 1.3) })).filter(({ far }) => far < unit * reach * 3.6).sort((p, q) => p.far - q.far);
      for (const { b } of others.slice(0, 2)) {
        const bend = Math.sin(a.rotation * 2 + b.rotation * 3) * unit * 0.1;
        const path: Dot[] = [[a.x, a.y], [mix(a.x, b.x, 0.3), mix(a.y, b.y, 0.3) + bend], [mix(a.x, b.x, 0.7), mix(a.y, b.y, 0.7) - bend * 0.6], [b.x, b.y]];
        curve(ctx, lerpColor(earth, ink, rich ? 0.12 : 0.1), unit * 0.062, path);
        curve(ctx, mostly, unit * 0.048, path);
        if (dabs) {
          ctx.setLineDash([unit * 0.008, unit * 0.03]);
          curve(ctx, lerpColor(earth, ink, 0.45), unit * 0.0085, path.map(([x, y]): Dot => [x, y - unit * 0.009]));
          ctx.lineDashOffset = unit * 0.019;
          curve(ctx, lerpColor(earth, ink, 0.45), unit * 0.0085, path.map(([x, y]): Dot => [x, y + unit * 0.009]));
          ctx.setLineDash([]);
          ctx.lineDashOffset = 0;
        }
        const [mx, my] = between(path[1], path[2], 0.5);
        const walker = walkers[(k * 3 + Math.floor(deck[0] * 7)) % walkers.length];
        if (Math.sin(a.rotation * 7) * 0.5 + 0.5 < crowd * 0.9) {
          const m = Math.sin(b.rotation) > 0 ? 1 : -1;
          things.push({ y: my + unit * 0.012, draw: () => {
            disc(ctx, shade, mx, my + unit * 0.012, beast * 0.5, beast * 0.06);
            place(ctx, mx, my + unit * 0.016, beast * 0.8, () => walker(ctx, paint, 'walk'), 0, m);
          } });
        }
      }
    }

    // ── The pools
    const glowing = rich ? lerpColor(relight(hue(24), night ? 60 : 64, 85), relight(hue(345), 56, 70), dusk) : night ? tint(0.42) : lerpColor(bg, one, 0.55);
    const deepWater = rich ? lerpColor(relight(hue(215), night ? 34 : 42, 55), violet, 0.2 + dusk * 0.6) : night ? tint(0.08) : lerpColor(one, ink, 0.1);
    const orb = rich ? lerpColor(hue(46), pale, 0.25 + dusk * 0.6) : pale;
    const mud = rich ? lerpColor(paint.brown, earth, 0.35) : flat(0.62, 0.08);
    for (const item of pools) {
      const { x, y } = item;
      const own = forkRand(item.rand);
      const seats = forkRand(own);
      const [bigRoll, swimRoll, lionRoll, orbRoll] = rolls(own, 4);
      const rank = nearest.indexOf(item);
      const [rx, ry] = [unit * 0.29 * poolSize, unit * 0.145 * poolSize];
      if (!onPicture(x, y, unit * 0.75)) continue;
      const wobble = rolls(own, 5);
      const rim = (grow: number): Dot[] => Array.from({ length: 16 }, (_, i): Dot => {
        const a = (i / 16) * TAU;
        const bump = 1 + 0.05 * Math.sin(a * 3 + wobble[0] * 6) + 0.035 * Math.sin(a * 5 + wobble[1] * 6);
        return [x + Math.cos(a) * rx * bump * grow, y + Math.sin(a) * ry * bump * (grow + (grow - 1) * 0.6)];
      });
      shape(ctx, lerpColor(earth, mud, 0.45), rim(1.2));
      shape(ctx, mud, rim(1.1));
      if (dabs) for (const [grow, r, n] of [[1.15, 0.0058, 64], [1.255, 0.0046, 56]]) {
        ctx.fillStyle = grow < 1.2 ? straw : lerpColor(earth, straw, 0.75);
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const a = (i / n) * TAU;
          const bump = 1 + 0.05 * Math.sin(a * 3 + wobble[0] * 6) + 0.035 * Math.sin(a * 5 + wobble[1] * 6);
          const [px, py] = [x + Math.cos(a) * rx * bump * grow, y + Math.sin(a) * ry * bump * (grow + (grow - 1) * 0.6)];
          ctx.moveTo(px + unit * r, py);
          ctx.arc(px, py, unit * r, 0, TAU);
        }
        ctx.fill();
      }
      // Who drinks here
      interface Seat { dx: number; dy: number; face: 1 | -1; animal: Animal; size: number; pose: Body; swims?: boolean }
      const bigAt = (rank * 2 + Math.floor(deck[1] * BIG.length)) % BIG.length;
      const midAt = (rank * 2 + Math.floor(deck[2] * MIDDLE.length)) % MIDDLE.length;
      const smallAt = (rank * 2 + Math.floor(deck[3] * SMALL.length)) % SMALL.length;
      const list: Seat[] = [
        { dx: -0.86, dy: -0.66, face: 1, animal: BIG[bigAt], size: 1.08, pose: BIG[bigAt] === elephant && bigRoll < 0.4 ? 'kneel' : 'drink' },
        { dx: 0.84, dy: -0.7, face: -1, animal: BIG[(bigAt + 1) % BIG.length], size: 1.04, pose: 'drink' },
        { dx: -1.26, dy: 0.3, face: 1, animal: MIDDLE[midAt], size: 1.05, pose: seats() < 0.5 ? 'drink' : 'kneel' },
        { dx: 1.24, dy: 0.24, face: -1, animal: MIDDLE[(midAt + 1) % MIDDLE.length], size: 1.05, pose: seats() < 0.6 ? 'drink' : 'kneel' },
        { dx: -0.66, dy: 1.0, face: 1, animal: SMALL[smallAt], size: 1.1, pose: 'drink' },
        { dx: 0.62, dy: 1.02, face: -1, animal: SMALL[(smallAt + 1) % SMALL.length], size: 1.1, pose: 'drink' },
        { dx: 0.05, dy: 0.14, face: swimRoll < 0.5 ? 1 : -1, animal: SWIM[(rank + Math.floor(deck[4] * 3)) % 3], size: 0.9, pose: 'drink', swims: true },
      ];
      const present = list.filter((_, i) => seats() < crowd * 1.12 || i === rank % 2);
      const water = ctx.createLinearGradient(0, y - ry, 0, y + ry);
      water.addColorStop(0, deepWater);
      water.addColorStop(0.55, lerpColor(deepWater, glowing, rich ? 0.55 : 0.3));
      water.addColorStop(1, glowing);
      within(ctx, () => traceShape(ctx, rim(1)), () => {
        ctx.fillStyle = water;
        ctx.fillRect(x - rx * 1.2, y - ry * 1.2, rx * 2.4, ry * 2.4);
        // The low sun, or the moon, lies in the water too
        const [ox, oy, or] = [x + (orbRoll - 0.5) * rx * 0.9, y + ry * 0.42, ry * 0.4];
        disc(ctx, withAlpha(orb, 0.28), ox, oy, or * 1.4, or * 1.05);
        disc(ctx, orb, ox, oy, or, or * 0.8);
        for (const [dy, w] of [[0.28, 0.9], [0.52, 0.7]]) line(ctx, lerpColor(deepWater, glowing, 0.8), Math.max(0.8, or * 0.07), [[ox - or * w, oy + or * dy], [ox + or * w, oy + or * dy]]);
        // Mirrored drinkers
        ctx.save();
        ctx.globalAlpha = rich ? 0.42 : 0.5;
        for (const { dx, dy, face, animal, size, pose, swims } of present) {
          if (swims) continue;
          ctx.save();
          ctx.translate(x + dx * rx, y + dy * ry);
          ctx.scale(face * beast * size, -beast * size * 0.82);
          animal(ctx, { ...paint, fine: false }, pose);
          ctx.restore();
        }
        ctx.restore();
        for (const [i, share] of [0.2, 0.45, 0.72, 0.9].entries()) {
          const w = rx * (0.24 + ((wobble[2] + i * 0.37) % 1) * 0.2);
          const lx = x + (((wobble[3] + i * 0.41) % 1) - 0.5) * rx * 1.2;
          line(ctx, withAlpha(pale, 0.55), Math.max(0.8, unit * 0.0045), [[lx - w * 0.5, y + (share * 2 - 1) * ry], [lx + w * 0.5, y + (share * 2 - 1) * ry]]);
        }
        for (const { dx, dy, face, size, animal, swims } of present) {
          if (swims) continue;
          const nose = animal === elephant || animal === giraffe ? 0.84 : animal === rhino || animal === buffalo ? 0.72 : 0.5;
          const [px, py] = [x + dx * rx + face * nose * size * beast, y + dy * ry];
          for (const r of [0.05, 0.1]) hoop(ctx, withAlpha(pale, 0.7), Math.max(0.8, unit * 0.004), px, py, beast * r * 2.2, beast * r);
        }
      });
      for (const { dx, dy, face, animal, size, pose, swims } of present) {
        const [px, py] = [x + dx * rx, y + dy * ry];
        things.push({ y: py + (swims ? 0 : beast * 0.05), draw: () => {
          if (!swims) disc(ctx, shade, px - face * beast * 0.1, py, beast * size * 0.55, beast * size * 0.055);
          place(ctx, px, py, beast * size, () => animal(ctx, paint, pose), 0, face);
        } });
      }
      // The lion queues, with its cubs
      const side = lionRoll < 0.5 ? 1 : -1;
      if (rank === 0 || lionRoll > 0.8) {
        const [lx, ly] = [x + side * (rx * 1.3 + unit * 0.16), y + ry * 1.12];
        lions.push([lx + side * beast * 0.4, ly]);
        things.push({ y: ly, draw: () => {
          disc(ctx, shade, lx, ly, beast * 0.42, beast * 0.06);
          place(ctx, lx, ly, beast * 1.02, () => lion(ctx, paint), 0, -side);
          if (crowd > 0.5) place(ctx, lx + side * beast * 0.72, ly + beast * 0.05, beast * 0.5, () => lion(ctx, paint, true), 0, -side);
          if (crowd > 0.75) place(ctx, lx + side * beast * 1.14, ly - beast * 0.02, beast * 0.46, () => lion(ctx, paint, true), 0, -side);
        } });
      }
    }

    // ── Trees, mounds and grass
    for (const item of items) {
      const { x, y, r, tier } = item;
      if (tier === 0 || !onPicture(x, y, r * 3)) continue;
      const own = forkRand(item.rand);
      const [kind, seed, flip] = rolls(own, 3);
      const m = flip < 0.5 ? 1 : -1;
      const foot = y + r * 0.6;
      if (tier === 1) {
        if (lions.some(([lx, ly]) => Math.abs(x - lx) < r * 1.2 + beast * 0.7 && foot > ly - beast * 0.2 && foot < ly + r * 1.5)) continue;
        if (kind < 0.62) {
          things.push({ y: foot, draw: () => {
            disc(ctx, shade, x, foot, r * 1.3, r * 0.2);
            place(ctx, x, foot, r * 2.1, () => (kind < 0.42 ? acacia(ctx, paint, seed) : baobab(ctx, paint)), 0, m);
            if (seed < 0.4 && r > 20) oxpecker(ctx, paint, x + r * 0.2, foot - r * 2.05, r * 0.3, m);
          } });
        } else if (kind < 0.8) {
          // Termite mound with lookouts
          things.push({ y: foot, draw: () => {
            disc(ctx, shade, x, foot, r * 0.8, r * 0.14);
            const mound: Dot[] = [[x - r * 0.62, foot], [x - r * 0.42, foot - r * 0.5], [x - r * 0.22, foot - r * 0.62], [x - r * 0.05, foot - r * 0.92], [x + r * 0.14, foot - r * 0.66], [x + r * 0.4, foot - r * 0.48], [x + r * 0.6, foot]];
            const clay = rich ? lerpColor(paint.rust, earth, 0.3) : flat(0.7, 0.45);
            shape(ctx, clay, mound);
            shape(ctx, lerpColor(clay, ink, 0.25), [[x + r * 0.05, foot], [x + r * 0.05, foot - r * 0.8], [x + r * 0.16, foot - r * 0.62], [x + r * 0.42, foot - r * 0.46], [x + r * 0.62, foot]]);
            for (const [dx, dy] of [[-0.25, -0.3], [-0.05, -0.55], [0.2, -0.28]]) disc(ctx, lerpColor(clay, ink, 0.6), x + dx * r, foot + dy * r, r * 0.045);
            if (seed < crowd) place(ctx, x - m * r * 0.95, foot + r * 0.08, beast * 0.95, () => meerkats(ctx, paint, 'walk'), 0, m);
          } });
        } else if (seed < crowd) {
          const animal = pick([meerkats, warthog, tortoise, impala, zebra, ostrich], flip);
          things.push({ y: foot, draw: () => {
            disc(ctx, shade, x, foot, beast * 0.4, beast * 0.05);
            place(ctx, x, foot, beast * 0.95, () => animal(ctx, paint, 'walk'), 0, m);
          } });
        }
      } else if (r > 7) {
        things.push({ y: foot, draw: () => {
          // Fans of dry grass, each blade with a dot
          const blades = 7;
          for (let i = 0; i < blades; i++) {
            const a = -Math.PI / 2 + (i / (blades - 1) - 0.5) * 1.7;
            const long = r * (1.1 + 0.5 * Math.sin(i * 2.2 + seed * 7));
            const tip: Dot = [x + Math.cos(a) * long, foot + Math.sin(a) * long];
            curve(ctx, i % 2 ? grass : lerpColor(grass, straw, 0.55), Math.max(1, r * 0.075), [[x + (i - 3) * r * 0.05, foot], [x + Math.cos(a) * long * 0.45, foot + Math.sin(a) * long * 0.6], tip]);
            if (r > 13) disc(ctx, i % 2 ? straw : dab, tip[0], tip[1], r * 0.07);
          }
        } });
      }
    }
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();

    // Fireflies as it gets dark
    if (dusk > 0.35 && unit > 130) for (let i = Math.floor(-cx / unit / 0.2) - 1; i <= cx / unit / 0.2 + 1; i++) for (let j = Math.floor(-cy / unit / 0.2) - 1; j <= cy / unit / 0.2 + 1; j++) {
      const [there, dx, dy] = rolls(groundAt(i, j), 3);
      if (there > (dusk - 0.3) * 1.1) continue;
      const [x, y] = [cx + (i + dx) * 0.2 * unit, cy + (j + dy) * 0.2 * unit];
      disc(ctx, withAlpha(orb, 0.25), x, y, unit * 0.011);
      disc(ctx, orb, x, y, unit * 0.0042);
    }
  },
};
