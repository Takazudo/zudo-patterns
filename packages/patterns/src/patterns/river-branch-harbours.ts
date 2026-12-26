import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, hasWarmth, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'riverSize', label: 'River Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'branching', label: 'Branching', min: 2, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'ships', label: 'Ships', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const span = (count: number) => Array.from({ length: count }, (_, i) => i);
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per river from the sea to its last tip, which is `share` of the picture's short
 * side. Rivers shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels. The backing scale is taken out here, so the oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.72, smallest));
}

interface Look {
  dark: string;
  light: string;
  water: string;
  ripple: string;
  bank: string;
  red: string;
  fields: readonly string[];
  roofs: readonly string[];
  leaf: string;
  skins: readonly string[];
}

class Quill {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
  ) {}
  at(x: number, y: number, size: number, draw: (quill: Quill) => void, mirror = false, turn = 0) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Quill(ctx, this.look, this.pixel * size));
    ctx.restore();
  }
  poly(color: string, points: readonly Dot[]) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [i, [x, y]] of points.entries()) if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    ctx.fill();
  }
  soft(color: string, points: readonly Dot[]) {
    const { ctx } = this;
    const n = points.length;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const i of span(n)) {
      const [a, b, c, d] = [-1, 0, 1, 2].map((k) => points[wrapIndex(i + k, n)]);
      ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
    }
    ctx.fill();
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number) {
    this.ctx.fillStyle = color;
    this.ctx.fillRect(x, y, w, h);
  }
  line(color: string, points: readonly Dot[], width: number, dash?: number) {
    const { ctx, pixel } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (dash) ctx.setLineDash([dash, dash * 1.2]);
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (let i = 1; i < points.length - 1; i++) ctx.quadraticCurveTo(...points[i], (points[i][0] + points[i + 1][0]) / 2, (points[i][1] + points[i + 1][1]) / 2);
    ctx.lineTo(...points[points.length - 1]);
    ctx.stroke();
    if (dash) ctx.setLineDash([]);
  }
}

// ── Things. They stand or swim on y = 0. ─────────

/** Head and shoulders of somebody on a ship */
function sailor(q: Quill, x: number, y: number, size: number, own: number, mirror = false, hat: 'cap' | 'straw' | 'none' = 'cap') {
  const { skins, dark, light, roofs } = q.look;
  q.at(x, y, size, (s) => {
    const skin = skins[Math.floor(own * skins.length) % skins.length];
    s.soft(hat === 'cap' ? dark : roofs[Math.floor(own * 7) % roofs.length], [[-0.36, 0], [-0.32, -0.42], [0, -0.52], [0.32, -0.42], [0.36, 0]]);
    s.disc(skin, 0.02, -0.74, 0.25, 0.27);
    s.disc(skin, 0.25, -0.72, 0.07);
    if (s.pixel > 14) {
      s.line(dark, [[0.06, -0.78], [0.12, -0.74], [0.18, -0.78]], 0.05);
      s.line(dark, [[0.06, -0.6], [0.14, -0.59]], 0.045);
    }
    if (hat === 'cap') {
      s.soft(light, [[-0.32, -0.88], [-0.24, -1.12], [0.16, -1.14], [0.34, -0.9]]);
      s.poly(dark, [[-0.27, -0.94], [0.28, -0.94], [0.44, -0.84], [-0.27, -0.84]]);
    } else if (hat === 'straw') {
      s.box(light, -0.25, -1.12, 0.5, 0.24);
      s.box(roofs[0], -0.25, -0.98, 0.5, 0.09);
      s.box(light, -0.44, -0.92, 0.88, 0.09);
    }
    else s.soft(dark, [[-0.28, -0.7], [-0.24, -1.0], [0.1, -1.08], [0.28, -0.9], [0, -0.88], [-0.16, -0.62]]);
  }, mirror);
}
const wake = (q: Quill, wide: number) => {
  q.line(q.look.ripple, [[-wide, 0.05], [-wide * 0.5, 0.1], [0, 0.05], [wide * 0.5, 0.1], [wide, 0.05]], 0.05);
};

/** Ships by size: steamer, sails, fishing boat, rowing boat, canoe */
const SHIPS: readonly ((q: Quill, own: readonly number[]) => void)[] = [
  (q, own) => {
    const { dark, light, red, roofs } = q.look;
    for (const [i, r] of [0.1, 0.14, 0.18].entries()) q.disc(withAlpha(light, 0.92), -0.12 - i * 0.24, -1.02 - i * 0.1, r);
    q.box(red, -0.08, -0.92, 0.2, 0.4);
    q.box(dark, -0.08, -0.92, 0.2, 0.1);
    q.poly(light, [[-0.5, -0.56], [0.42, -0.56], [0.5, -0.24], [-0.56, -0.24]]);
    for (const i of span(5)) q.box(dark, -0.42 + i * 0.17, -0.48, 0.08, 0.1);
    q.line(dark, [[0.66, -0.3], [0.66, -0.82]], 0.03);
    q.poly(roofs[1], [[0.66, -0.82], [0.42, -0.74], [0.66, -0.66]]);
    q.poly(dark, [[-0.86, -0.32], [0.94, -0.36], [0.72, 0.04], [-0.68, 0.04]]);
    q.poly(red, [[-0.76, -0.1], [0.81, -0.12], [0.72, 0.04], [-0.68, 0.04]]);
    for (const i of span(5)) q.disc(light, -0.5 + i * 0.23, -0.2, 0.034);
    sailor(q, 0.3, -0.55, 0.28, own[0]);
    wake(q, 0.8);
  },
  (q, own) => {
    const { dark, light, roofs, red } = q.look;
    q.line(dark, [[0, -0.1], [0, -1.24]], 0.035);
    q.soft(light, [[0.04, -1.16], [0.42, -0.9], [0.58, -0.34], [0.05, -0.3]]);
    q.soft(roofs[Math.floor(own[1] * roofs.length)], [[-0.04, -1.08], [-0.42, -0.74], [-0.56, -0.32], [-0.05, -0.3]]);
    q.poly(red, [[0, -1.24], [-0.22, -1.17], [0, -1.1]]);
    q.soft(roofs[2 % roofs.length], [[-0.72, -0.26], [0, -0.18], [0.8, -0.3], [0.52, 0.05], [-0.5, 0.05]]);
    q.line(light, [[-0.68, -0.2], [0, -0.12], [0.72, -0.22]], 0.04);
    sailor(q, -0.42, -0.2, 0.32, own[0], false, 'straw');
    wake(q, 0.66);
  },
  (q, own) => {
    const { dark, light, red, roofs } = q.look;
    q.line(dark, [[0.3, -0.2], [0.3, -0.94], [0.72, -0.62]], 0.035);
    q.box(light, -0.42, -0.66, 0.44, 0.46);
    q.box(red, -0.5, -0.74, 0.6, 0.1);
    q.box(dark, -0.3, -0.56, 0.2, 0.16);
    q.soft(roofs[Math.floor(own[1] * roofs.length)], [[-0.76, -0.3], [0, -0.2], [0.82, -0.36], [0.56, 0.05], [-0.56, 0.05]]);
    q.line(light, [[-0.7, -0.22], [0, -0.13], [0.74, -0.27]], 0.05);
    sailor(q, 0.2, -0.22, 0.42, own[0]);
    wake(q, 0.7);
  },
  (q, own) => {
    const { dark, light, roofs } = q.look;
    sailor(q, 0.06, -0.12, 0.6, own[0], own[1] < 0.5, 'straw');
    q.line(dark, [[-0.1, -0.34], [0.46, 0.12]], 0.05);
    q.soft(roofs[Math.floor(own[1] * roofs.length)], [[-0.7, -0.3], [0, -0.16], [0.7, -0.3], [0.44, 0.06], [-0.44, 0.06]]);
    q.line(light, [[-0.64, -0.24], [0, -0.1], [0.64, -0.24]], 0.06);
    wake(q, 0.6);
  },
  (q, own) => {
    const { dark, roofs, light } = q.look;
    sailor(q, -0.05, -0.08, 0.66, own[0], own[1] < 0.5, 'none');
    q.line(dark, [[0.36, -0.62], [0.0, -0.3], [-0.36, 0.14]], 0.06);
    q.soft(roofs[Math.floor(own[1] * roofs.length)], [[-0.92, -0.38], [-0.6, -0.16], [0, -0.12], [0.6, -0.16], [0.92, -0.38], [0.6, 0.05], [-0.6, 0.05]]);
    q.line(light, [[-0.6, -0.04], [0.6, -0.04]], 0.06);
  },
];

/** The dog looks into every bag */
function customsDog(q: Quill) {
  const { dark, light, red } = q.look;
  q.soft(dark, [[-0.3, 0], [-0.32, -0.4], [-0.1, -0.66], [0.16, -0.62], [0.2, -0.3], [0.24, 0]]);
  q.line(dark, [[-0.28, -0.06], [-0.5, -0.12], [-0.54, -0.3]], 0.09);
  q.line(light, [[0.13, -0.5], [0.15, -0.04]], 0.1);
  q.soft(dark, [[-0.12, -0.6], [-0.1, -0.96], [0.14, -1.04], [0.34, -0.92], [0.6, -0.8], [0.58, -0.68], [0.24, -0.62]]);
  q.soft(lerpColor(dark, light, 0.25), [[-0.14, -0.94], [0.02, -0.94], [0.04, -0.62], [-0.1, -0.52], [-0.2, -0.66]]);
  q.disc(light, 0.2, -0.86, 0.045);
  q.soft(red, [[-0.12, -1.0], [-0.08, -1.2], [0.2, -1.22], [0.3, -1.04]]);
  q.line(light, [[-0.1, -1.0], [0.4, -0.98]], 0.06);
}

/** A harbour as large as its water */
function harbour(q: Quill, level: number, own: readonly number[]) {
  const { dark, light, red, roofs, bank } = q.look;
  const count = [3, 3, 2, 1, 1, 1][level];
  const wide = 0.5 + count * 0.48;
  q.soft(lerpColor(bank, dark, 0.24), [[-wide * 0.64, 0.08], [0, 0.0], [wide * 0.64, 0.08], [wide * 0.56, 0.32], [0, 0.42], [-wide * 0.56, 0.32]]);
  q.soft(bank, [[-wide * 0.64, 0], [0, -0.1], [wide * 0.64, 0], [wide * 0.56, 0.24], [0, 0.34], [-wide * 0.56, 0.24]]);
  for (const i of span(count)) {
    const [w, h] = [0.44, 0.5 + own[i] * 0.42 + (i === Math.floor(count / 2) ? 0.16 : 0)];
    const x = (i - (count - 1) / 2) * 0.46;
    const roof = roofs[(i + Math.floor(own[5] * 9)) % roofs.length];
    q.box(i % 3 === 1 ? lerpColor(roof, light, 0.7) : light, x - w / 2, -h, w, h + 0.06);
    q.box(withAlpha(dark, 0.16), x + w * 0.2, -h, w * 0.3, h + 0.06);
    q.poly(roof, [[x - w * 0.6, -h], [x, -h - 0.34], [x + w * 0.6, -h]]);
    q.poly(lerpColor(roof, dark, 0.25), [[x + w * 0.14, -h], [x, -h - 0.34], [x + w * 0.6, -h]]);
    if (q.pixel > 13) {
      for (const wx of [-0.1, 0.1]) q.box(dark, x + wx - 0.045, -h + 0.1, 0.09, 0.13);
      q.box(k3(i) ? red : dark, x - 0.06, -0.16, 0.13, 0.22);
    }
  }
  if (level < 3) {
    // Lighthouse on one side, crane on the other
    const x = wide * 0.52;
    q.poly(light, [[x - 0.11, 0.1], [x - 0.07, -0.92], [x + 0.07, -0.92], [x + 0.11, 0.1]]);
    for (const y of [-0.2, -0.62]) q.poly(red, [[x - 0.1 + (y + 0.2) * -0.03, y + 0.1], [x - 0.09, y - 0.1], [x + 0.09, y - 0.1], [x + 0.1, y + 0.1]]);
    q.box(roofs[0], x - 0.06, -1.06, 0.12, 0.14);
    q.poly(dark, [[x - 0.11, -1.06], [x, -1.2], [x + 0.11, -1.06]]);
    q.line(dark, [[-x, 0.08], [-x, -0.8]], 0.05);
    q.line(dark, [[-x + 0.18, -0.62], [-x, -0.8], [-x - 0.44, -0.7]], 0.05);
    q.line(dark, [[-x - 0.4, -0.7], [-x - 0.4, -0.38]], 0.02);
    q.box(roofs[1], -x - 0.5, -0.38, 0.2, 0.15);
  } else if (level === 3) q.line(dark, [[-wide * 0.5, 0.1], [-wide * 0.5, 0.42]], 0.05);
  if (level < 3) {
    q.at(-0.06 + (own[6] - 0.5) * 0.7, 0.25, 0.54, customsDog, own[7] < 0.5);
    const bag = own[6] < 0.5 ? 0.42 : -0.48;
    q.box(red, bag, 0.05, 0.22, 0.16);
    q.line(dark, [[bag + 0.06, 0.05], [bag + 0.11, -0.01], [bag + 0.16, 0.05]], 0.03);
  }
}
const k3 = (i: number) => i % 3 === 0;

const TREES: readonly ((q: Quill, tone: string) => void)[] = [
  (q, tone) => {
    q.box(q.look.dark, -0.05, -0.3, 0.1, 0.3);
    q.disc(tone, 0, -0.62, 0.36, 0.4);
    q.disc(lerpColor(tone, q.look.light, 0.2), -0.1, -0.7, 0.2, 0.24);
  },
  (q, tone) => {
    q.box(q.look.dark, -0.045, -0.2, 0.09, 0.2);
    q.poly(tone, [[0, -1.15], [0.32, -0.16], [-0.32, -0.16]]);
    q.poly(lerpColor(tone, q.look.light, 0.2), [[0, -1.15], [-0.04, -0.16], [-0.32, -0.16]]);
  },
];

/** One large piece of land. Its pattern says what grows there. */
function field(q: Quill, shape: readonly Dot[], kind: number, color: string, own: readonly number[]) {
  const { ctx, look } = q;
  const { dark, light, leaf } = look;
  q.poly(color, shape);
  ctx.save();
  ctx.beginPath();
  for (const [x, y] of shape) ctx.lineTo(x, y);
  ctx.clip();
  const [x, y] = [shape.reduce((sum, p) => sum + p[0], 0) / shape.length, shape.reduce((sum, p) => sum + p[1], 0) / shape.length];
  ctx.translate(x, y);
  const strong = lerpColor(color, dark, 0.14);
  const soft = lerpColor(color, light, 0.36);
  if (kind === 0 || kind === 3) {
    // Furrows
    ctx.rotate((own[0] - 0.5) * 1.6);
    for (const i of span(17)) q.line(kind ? soft : strong, [[-0.36, (i - 8) * 0.036], [0, (i - 8) * 0.036 + 0.014], [0.36, (i - 8) * 0.036]], kind ? 0.011 : 0.006);
  } else if (kind === 1) {
    // A wood
    const tone = lerpColor(leaf, dark, 0.12);
    for (const r of span(6)) for (const c of span(7)) q.at((c - 3) * 0.084 + (r % 2) * 0.042, (r - 2.2) * 0.075, 0.068 + own[(r + c) % own.length] * 0.016, (t) => TREES[(r * 3 + c * 5) % 4 ? 0 : 1](t, (r + c) % 3 ? tone : lerpColor(tone, light, 0.12)));
  } else if (kind === 2) {
    // Cabbages in rows
    ctx.rotate((own[0] - 0.5) * 0.8);
    for (const r of span(9)) for (const c of span(9)) {
      q.disc(strong, (c - 4) * 0.066, (r - 4) * 0.066, 0.02);
      q.disc(soft, (c - 4) * 0.066 - 0.004, (r - 4) * 0.066 - 0.005, 0.011);
    }
  } else if (kind === 4) {
    // Wheat
    for (const r of span(9)) for (const c of span(10)) {
      const [px, py] = [(c - 4.5) * 0.062 + (r % 2) * 0.031, (r - 4) * 0.062];
      q.line(strong, [[px, py + 0.02], [px, py - 0.014]], 0.005);
      q.line(strong, [[px - 0.014, py - 0.012], [px, py + 0.004], [px + 0.014, py - 0.012]], 0.005);
    }
  } else {
    // A meadow, and somebody who eats it
    for (const i of span(16)) q.disc(i % 3 ? soft : light, (own[i % own.length] - 0.5) * 0.6, (own[(i * 5 + 2) % own.length] - 0.5) * 0.5, 0.009);
    for (const [sx, sy, m] of [[-0.09, -0.06, false], [0.09, 0.05, true], [-0.02, 0.15, false]] as const) q.at(sx, sy, 0.075, (s) => {
      for (const lx of [-0.24, 0.2]) s.line(dark, [[lx, -0.2], [lx, 0]], 0.09);
      s.soft(light, [[-0.46, -0.3], [-0.4, -0.6], [-0.14, -0.68], [0.12, -0.7], [0.4, -0.56], [0.4, -0.24], [0, -0.14], [-0.34, -0.16]]);
      s.soft(dark, [[0.36, -0.62], [0.54, -0.64], [0.72, -0.4], [0.6, -0.32], [0.42, -0.42]]);
    }, m);
  }
  ctx.restore();
}

interface Reach {
  level: number;
  width: number;
  /** Points along the middle of the water */
  line: Dot[];
  widths: number[];
  own: number[];
  last: boolean;
  /** Ends where the frog lives */
  first: boolean;
}
interface Fork {
  level: number;
  at: Dot;
  size: number;
  own: number[];
}

const PITCH = 1.42;
const SEA = 0.2;
const LINE = 1.2;

// scheme-mode: semantic — bg tints the land, the bluest foreground is the water, the others are fields, roofs and ships
export const riverBranchHarbours: PatternGenerator = {
  name: 'river-branch-harbours',
  displayName: 'River Branch Harbours',
  description:
    'Rivers that divide like trees, with a harbour at every fork: big ships at the trunk, smaller ones above, canoes at the twigs and a frog on a leaf at the last tip, with bridges, customs dogs and a captain who took the wrong branch twice.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const riverSize = getParam(options, paramDefs, 'riverSize');
    const branching = getParam(options, paramDefs, 'branching');
    const ships = getParam(options, paramDefs, 'ships');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.96, 230);

    const all = [bg, ...fgColors].filter((color, i, list) => list.indexOf(color) === i).sort((a, b) => lightness(b) - lightness(a));
    let [light, dark] = [all[0], all[all.length - 1]];
    if (contrastRatio(light, dark) < 6) [light, dark] = [lerpColor(light, '#ffffff', 0.75), lerpColor(dark, '#000000', 0.75)];
    const night = lightness(bg) < contrastRatio(bg, '#ffffff');
    const hues = all.filter((color) => contrastRatio(color, light) > 1.3 && contrastRatio(color, dark) > 1.35);
    const single = hues.length < 2;
    for (const t of [0.5, 0.3, 0.68, 0.18]) if (hues.length < 4) hues.push(lerpColor(light, dark, t));
    const score = (color: string, k: readonly [number, number, number]) => hexToRgb(color).reduce((sum, part, i) => sum + part * k[i], 0);
    const best = (list: readonly string[], k: readonly [number, number, number]) => [...list].sort((a, b) => score(b, k) - score(a, k))[0];
    const blue = single ? dark : best(hues, [-1, -0.2, 1]);
    const others = hues.filter((color) => color !== blue);
    const red = best(others, [1, -0.7, -0.7]);
    const leaf = best(others, [-0.8, 1, -0.4]);
    const water = single ? lerpColor(dark, light, night ? 0.06 : 0.16) : contrastRatio(blue, light) < 2.4 ? lerpColor(blue, dark, 0.35) : blue;
    const [slideX, slideY, hueRoll, lostRoll] = rolls(forkRand(rand), 4);
    const land = (color: string, k: number) => (night ? lerpColor(color, dark, 0.42 + k * 0.1) : lerpColor(color, light, 0.38 + k * 0.14));
    const turn = Math.floor(hueRoll * others.length);
    const fields = span(6).map((i) => land(others[(i + turn) % others.length], i % 3));
    const look: Look = {
      dark, light, water, red, leaf, fields,
      ripple: lerpColor(water, light, 0.42),
      bank: lerpColor(light, others[turn], 0.14),
      roofs: [...others, lerpColor(red, dark, 0.25)],
      skins: hasWarmth([bg, ...fgColors]) ? ['#f0c9a8', '#8d5a3b', '#d9a577', '#5f3a28', '#b87b52', '#75472f'] : [0.12, 0.6, 0.3, 0.72, 0.44, 0.66].map((t) => lerpColor(light, dark, t)),
    };

    const placeAt = forkPlaces(rand);
    ctx.fillStyle = fields[0];
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const page = new Quill(ctx, look, unit);
    const [offX, offY] = [(slideX - 0.5) * PITCH, 0.56 + (slideY - 0.5) * 0.4];

    // Land in large pieces, corner to corner
    const CELL = 0.36;
    const corner = (i: number, j: number): Dot => {
      const [a, b] = rolls(placeAt(i, j, 1), 2);
      return [(i + (a - 0.5) * 0.62 + (wrapIndex(j, 2) ? 0.3 : 0)) * CELL + offX, (j + (b - 0.5) * 0.5) * CELL * 0.86 + offY];
    };
    for (let j = Math.floor((-halfY - offY) / (CELL * 0.86)) - 1; j * CELL * 0.86 + offY < halfY + CELL; j++) for (let i = Math.floor((-halfX - offX) / CELL) - 2; i * CELL + offX < halfX + CELL; i++) {
      const own = rolls(placeAt(i, j, 2), 12);
      const kind = wrapIndex(i * 2 + j * 5 + Math.floor(own[1] * 2), 6);
      const shape = [corner(i, j), corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)];
      field(page, shape, kind, fields[wrapIndex(i + j * 2, fields.length)], own);
      page.line(lerpColor(fields[0], dark, 0.12), [shape[0], between(shape[0], shape[1], 0.5), shape[1]], 0.007);
      page.line(lerpColor(fields[0], dark, 0.12), [shape[0], between(shape[0], shape[3], 0.5), shape[3]], 0.007);
    }

    /**
     * A river inside a wedge that opens away from the sea. Every fork cuts its wedge in
     * two, so no branch crosses another, and the squares of the widths add up.
     */
    const rivers: { reaches: Reach[]; forks: Fork[]; tips: { at: Dot; own: number[]; first: boolean; size: number }[]; root: Dot; up: number; own: number[] }[] = [];
    const HIGH = [0, 0.31, 0.53, 0.71, 0.85, 0.94];
    const TOP = [0, 0.4, 0.68, 0.88, 0.93, 0.95];
    const grow = (rootX: number, rootY: number, up: number, seedX: number, seedY: number) => {
      const reaches: Reach[] = [];
      const forks: Fork[] = [];
      const tips: { at: Dot; own: number[]; first: boolean; size: number }[] = [];
      const treeOwn = rolls(placeAt(seedX, seedY, up, 3), 8);
      const place = (x: number, y: number): Dot => [rootX + x, rootY - y * up];
      const step = (level: number, a: number, b: number, from: Dot, wide: number, before: number, path: number) => {
        // Always the same numbers, however deep the river goes
        const own = rolls(placeAt(seedX * 2 + (up > 0 ? 1 : 0), seedY, path, 4), 14);
        const last = level >= branching;
        const h = mix(TOP[level + 1] ?? 0.95, HIGH[level + 1] ?? 0.95, (branching - 2) / 2 > 1 ? 1 : (branching - 2) / 2) + (own[0] - 0.5) * 0.035;
        const x = ((a + b) / 2 + (own[1] - 0.5) * (b - a) * 0.16) * h * PITCH * 0.47;
        const to: Dot = [x, h];
        const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
        const bow = (own[2] - 0.5) * 0.12 * Math.hypot(dx, dy);
        const line = span(13).map((i): Dot => {
          const t = i / 12;
          // Leaves the fork steeply and swings out
          const s = Math.sin(t * Math.PI * 2) * bow;
          return place(from[0] + dx * (t * 0.55 + t * t * 0.45) + s, from[1] + dy * (t * 1.25 - t * t * 0.25) + s * 0.3);
        });
        const widths = span(13).map((i) => (level === 0 ? wide * (1 + 1.1 * (1 - i / 12) ** 5) : mix(Math.min(before, wide * 1.25), wide * (last ? 0.72 : 1), (i / 12) ** 0.6)));
        reaches.push({ level, width: wide, line, widths, own, last, first: last && path === 1 << level });
        const size = [0.1, 0.076, 0.056, 0.044, 0.036, 0.03][level] * riverSize ** 0.6;
        if (last) {
          tips.push({ at: place(...to), own, first: path === (1 << level), size });
          return;
        }
        forks.push({ level, at: place(...to), size, own });
        const share = 0.5 + (own[3] < 0.5 ? -1 : 1) * (0.06 + own[4] * 0.12);
        const cut = mix(a, b, share);
        step(level + 1, a, cut, to, wide * Math.sqrt(share), wide, path * 2);
        step(level + 1, cut, b, to, wide * Math.sqrt(1 - share), wide, path * 2 + 1);
      };
      step(0, -1, 1, [0, 0], 0.128 * riverSize, 0.2, 1);
      rivers.push({ reaches, forks, tips, root: [rootX, rootY], up, own: treeOwn });
    };
    const seas: number[] = [];
    for (let row = Math.floor((-halfY - offY) / LINE) - 1; row * LINE + offY < halfY + LINE; row++) {
      const top = row * LINE + offY;
      seas.push(row);
      for (let col = Math.floor((-halfX - offX) / PITCH) - 1; col * PITCH + offX < halfX + PITCH; col++) {
        const x = (col + wrapIndex(row, 2) * 0.25) * PITCH + offX;
        grow(x, top + 0.05, 1, col, row);
        grow(x + PITCH * 0.25, top + SEA - 0.05, -1, col, row);
      }
    }
    const visible = ([x, y]: Dot, r: number) => Math.abs(x) < halfX + r && Math.abs(y) < halfY + r;

    const band = ({ line, widths }: Reach, extra: number) => {
      const side = (s: number) => line.map(([x, y], i): Dot => {
        const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]];
        const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const w = (widths[i] / 2 + extra) * s;
        return [x - ((b[1] - a[1]) / long) * w, y + ((b[0] - a[0]) / long) * w];
      });
      return [...side(1), ...side(-1).reverse()];
    };
    const reaches = rivers.flatMap((river) => river.reaches).filter((reach) => reach.line.some((point) => visible(point, 0.2)));
    const shore = (row: number, grown: number): Dot[] => {
      const top = row * LINE + offY;
      const wide = Math.ceil(halfX / 0.1) + 2;
      const edge = (y: number, k: number) => span(wide * 2 + 1).map((i): Dot => [(i - wide) * 0.1, y + Math.sin((i - wide) * 0.7 + row + k) * 0.007]);
      return [...edge(top - grown, 0), ...edge(top + SEA + grown, 2).reverse()];
    };
    // A dark foot, a light edge, and the water in one piece
    for (const [extra, color, shift] of [[0.019, lerpColor(look.bank, dark, 0.4), 0.007], [0.016, look.bank, 0], [0, water, 0]] as const) {
      ctx.save();
      ctx.translate(0, shift);
      for (const row of seas) page.poly(color, shore(row, extra));
      for (const reach of reaches) {
        const grown = extra * (0.45 + 0.55 * Math.min(1, reach.width / 0.07));
        page.poly(color, band(reach, grown));
        const end = reach.line[12];
        page.disc(color, end[0], end[1], reach.widths[12] / 2 + grown);
      }
      ctx.restore();
    }
    for (const reach of reaches) if (reach.level < 4) for (const s of [-0.24, 0.24]) {
      const from = s < 0 ? 2 : 6;
      page.line(look.ripple, reach.line.slice(from, from + 4).map(([x, y], i): Dot => [x + reach.width * s, y + (i % 2) * 0.004]), 0.005);
    }
    for (const row of seas) for (let i = Math.floor(-halfX / 0.17) - 1; i * 0.17 < halfX + 0.2; i++) {
      const own = rolls(placeAt(row, i, 5), 3);
      const [x, y] = [(i + own[0]) * 0.17, row * LINE + offY + 0.03 + own[1] * (SEA - 0.05)];
      page.line(look.ripple, [[x - 0.03, y], [x - 0.015, y + 0.009], [x, y], [x + 0.015, y + 0.009], [x + 0.03, y]], 0.005);
    }

    // Trees on the banks, as high as the water is wide
    for (const reach of reaches) for (const [k, i] of [3, 5, 8, 10].entries()) {
      const side = (k + Math.floor(reach.own[5] * 2)) % 2 ? 1 : -1;
      const [x, y] = reach.line[i];
      const size = 0.028 + reach.width * 0.52;
      if (reach.own[6 + k] < (reach.level > 2 ? 0.3 : 0.62)) page.at(x + side * (reach.widths[i] / 2 + size * 0.62 + 0.012), y + size * 0.3, size, (t) => TREES[k % 2](t, lerpColor(leaf, dark, reach.own[7] < 0.5 ? 0.1 : 0.3)));
    }
    // Bridges, with somebody on them
    for (const reach of reaches) if (reach.level > 0 && reach.level < 4 && reach.own[10] < 0.26) {
      const [x, y] = reach.line[7];
      const w = reach.width * 1.5 + 0.03;
      page.at(x, y, w, (b) => {
        ctx.fillStyle = lerpColor(look.bank, dark, 0.12);
        ctx.beginPath();
        ctx.moveTo(-0.72, 0.26);
        ctx.quadraticCurveTo(0, -0.42, 0.72, 0.26);
        ctx.lineTo(0.5, 0.3);
        ctx.quadraticCurveTo(0, -0.06, -0.5, 0.3);
        ctx.fill();
        b.line(red, [[-0.68, 0.1], [0, -0.34], [0.68, 0.1]], 0.06);
        for (const px of [-0.4, 0, 0.4]) b.line(red, [[px, -0.02 + Math.abs(px) * 0.36], [px, -0.2 + Math.abs(px) * 0.42]], 0.05);
        if (reach.own[11] < 0.7) sailor(b, (reach.own[12] - 0.5) * 0.4, -0.06, 0.38, reach.own[12], reach.own[13] < 0.5, 'straw');
      });
    }

    for (const river of rivers) {
      // The captain went up the wrong branch, came back, and took the other wrong one
      if (river.up > 0 === lostRoll < 0.5 && visible(river.forks[0].at, 0.6)) {
        const [left, right] = [river.reaches[1], river.reaches.find((reach, i) => i > 1 && reach.level === 1) ?? river.reaches[1]];
        const track = (reach: Reach, to: number) => {
          const w = reach.width * 0.27;
          return [...span(to).map((i): Dot => [reach.line[i][0] - w, reach.line[i][1]]), [reach.line[to][0], reach.line[to][1]] as Dot, ...span(to).reverse().map((i): Dot => [reach.line[i][0] + w, reach.line[i][1]])];
        };
        page.line(light, [...track(left, 7), ...track(right, 7)], 0.008, 0.014);
      }
      for (const { level, at, size, own } of river.forks) {
        if (!visible(at, 0.4)) continue;
        // Between the two branches, on the side away from the sea
        const y = river.up > 0 ? at[1] - [0.075, 0.06, 0.042, 0.03, 0.022][level] - size * 0.2 : at[1] + [0.075, 0.06, 0.042, 0.03, 0.022][level] + size * 0.85;
        page.at(at[0], y, size, (q) => harbour(q, level, own.slice(3)), own[9] < 0.5);
      }
      for (const { at, own, first, size } of river.tips) {
        if (!visible(at, 0.2)) continue;
        if (first) {
          // This is as far as anybody can go
          const r = size * 1.2 + 0.016;
          page.disc(look.bank, at[0], at[1], r * 1.22, r * 0.9);
          page.disc(water, at[0], at[1], r, r * 0.7);
          page.at(at[0], at[1], r, (f) => {
            f.soft(leaf, [[-0.7, 0.06], [-0.3, -0.2], [0.3, -0.2], [0.7, 0.06], [0.3, 0.32], [-0.3, 0.32]]);
            const green = lerpColor(leaf, light, 0.36);
            f.soft(dark, [[-0.56, 0.12], [-0.5, -0.34], [-0.2, -0.62], [0.3, -0.6], [0.54, -0.3], [0.56, 0.12]]);
            f.soft(green, [[-0.48, 0.08], [-0.42, -0.3], [-0.16, -0.54], [0.24, -0.53], [0.46, -0.26], [0.48, 0.08]]);
            f.soft(light, [[-0.24, 0.06], [-0.2, -0.2], [0.2, -0.2], [0.24, 0.06]]);
            for (const s of [-0.22, 0.24]) {
              f.disc(green, s, -0.62, 0.17);
              f.disc(light, s, -0.65, 0.11);
              f.disc(dark, s + 0.03, -0.64, 0.055);
            }
            f.line(dark, [[-0.26, -0.36], [0.02, -0.27], [0.3, -0.36]], 0.045);
          });
        } else for (const k of [-1, 0, 1]) page.line(lerpColor(leaf, dark, 0.2), [[at[0] + k * 0.007, at[1]], [at[0] + k * 0.014, at[1] - size * 0.5 - own[5] * 0.01]], 0.005);
      }
    }
    // Ships on the way, each on water that is wide enough
    for (const reach of reaches) {
      const { level, own } = reach;
      if (own[8] >= ships * (reach.last ? 0.62 : 1) || level === 0 || reach.first) continue;
      const [x, y] = reach.line[own[10] < 0.26 && level < 4 ? 11 : 8];
      const size = reach.width * [0, 0.86, 0.92, 1.0, 1.15, 1.3][level] + 0.014;
      page.at(x, y + size * 0.3, size, (q) => SHIPS[Math.min(level, 4)](q, own), own[9] < 0.5);
    }
    for (const river of rivers) {
      const { root, up, own } = river;
      const trunk = river.reaches[0];
      const lost = up > 0 === lostRoll < 0.5;
      if (!lost && visible(trunk.line[6], 0.4) && own[0] < ships) page.at(trunk.line[6][0], trunk.line[6][1] + 0.03, trunk.width * 0.78, (q) => SHIPS[1](q, own), own[1] < 0.5);
      if (up > 0 && visible(root, 0.5) && own[2] < ships + 0.1) page.at(root[0] - 0.32, root[1] + SEA * 0.62, 0.17, (q) => SHIPS[0](q, own), own[3] < 0.5);
      // He looks at the map again
      if (lost && visible(river.forks[0].at, 0.6)) {
        const [cx, cy] = river.forks[0].at;
        page.at(cx, cy + (up > 0 ? 0.12 : -0.05), 0.105, (q) => {
          SHIPS[2](q, [0.1, 0.4]);
          // Map upside down
          sailor(q, 0.12, -0.36, 0.62, own[4]);
          q.poly(light, [[0.36, -0.86], [0.56, -0.8], [0.78, -0.88], [0.8, -0.52], [0.58, -0.44], [0.38, -0.5]]);
          q.line(red, [[0.44, -0.6], [0.56, -0.72], [0.7, -0.6]], 0.035);
        });
      }
    }
    ctx.restore();
  },
};
