import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lineWork', label: 'Thin Lines', min: 0.25, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'offsetPrint', label: 'Colour Off the Outline', min: 0.25, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Shape = (ctx: Ctx) => void;
const TAU = Math.PI * 2;

/** Closed curve through cubic segments: start point, then six numbers for each segment. */
const curve = (start: readonly [number, number], ...segments: readonly (readonly number[])[]): Shape => (ctx) => {
  ctx.moveTo(...start);
  for (const [a, b, c, d, e, f] of segments) ctx.bezierCurveTo(a, b, c, d, e, f);
  ctx.closePath();
};

// ── Big shapes, inside a circle of radius 1 ─────────────────────────────────

const softBoomerang = curve(
  [-0.93, 0.46],
  [-1.12, 0.12, -0.56, -0.6, 0.02, -0.62],
  [0.6, -0.6, 1.12, 0.12, 0.93, 0.46],
  [0.82, 0.66, 0.6, 0.5, 0.42, 0.26],
  [0.24, 0.04, -0.24, 0.04, -0.42, 0.26],
  [-0.6, 0.5, -0.82, 0.66, -0.93, 0.46],
);
const longBoomerang = curve(
  [-0.96, 0.62],
  [-1.08, 0.42, -0.72, -0.5, -0.2, -0.7],
  [0.14, -0.82, 0.86, -0.36, 1.0, -0.12],
  [1.08, 0.06, 0.92, 0.16, 0.72, 0.1],
  [0.34, -0.02, 0.04, -0.2, -0.14, -0.08],
  [-0.4, 0.1, -0.6, 0.42, -0.72, 0.62],
  [-0.78, 0.76, -0.9, 0.76, -0.96, 0.62],
);
const sharpBoomerang = curve(
  [-0.98, 0.52],
  [-0.62, 0.0, -0.4, -0.62, 0.02, -0.72],
  [0.44, -0.62, 0.64, 0.0, 0.98, 0.52],
  [0.6, 0.3, 0.3, 0.02, 0.0, 0.02],
  [-0.3, 0.02, -0.6, 0.3, -0.98, 0.52],
);
const kidney = curve(
  [-0.86, 0.1],
  [-0.92, -0.42, -0.56, -0.72, -0.12, -0.58],
  [0.2, -0.48, 0.44, -0.66, 0.68, -0.48],
  [1.02, -0.2, 0.9, 0.44, 0.44, 0.58],
  [0.12, 0.68, 0.06, 0.32, -0.2, 0.42],
  [-0.5, 0.56, -0.8, 0.5, -0.86, 0.1],
);
const pebble = curve(
  [-0.9, -0.1],
  [-0.84, -0.6, -0.3, -0.62, 0.1, -0.5],
  [0.56, -0.36, 0.98, -0.2, 0.9, 0.18],
  [0.82, 0.56, 0.3, 0.5, -0.08, 0.52],
  [-0.5, 0.54, -0.94, 0.38, -0.9, -0.1],
);
const hourglass = curve(
  [-0.62, -0.84],
  [-0.2, -1.0, 0.36, -0.98, 0.64, -0.78],
  [0.84, -0.5, 0.2, -0.3, 0.2, 0.0],
  [0.2, 0.34, 0.74, 0.44, 0.66, 0.74],
  [0.4, 0.98, -0.3, 0.98, -0.66, 0.78],
  [-0.8, 0.46, -0.2, 0.32, -0.2, 0.0],
  [-0.2, -0.32, -0.82, -0.5, -0.62, -0.84],
);

interface Big {
  shape: Shape;
  /** Middle of the body, for a hole or an inlay */
  heart: readonly [number, number];
}
const BIG: readonly Big[] = [
  { shape: softBoomerang, heart: [0, -0.3] },
  { shape: kidney, heart: [0.42, 0.02] },
  { shape: longBoomerang, heart: [-0.18, -0.4] },
  { shape: sharpBoomerang, heart: [0, -0.32] },
  { shape: softBoomerang, heart: [0, -0.3] },
  { shape: pebble, heart: [0.34, 0.06] },
  { shape: longBoomerang, heart: [-0.18, -0.4] },
  { shape: hourglass, heart: [0, 0.6] },
  { shape: softBoomerang, heart: [0, -0.3] },
];

interface Inks {
  bg: string;
  ink: string;
  fills: readonly string[];
}

const spike = (ctx: Ctx, angle: number, from: number, to: number, wide: number) => {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const waist = from + (to - from) * 0.24;
  ctx.moveTo(c * from, s * from);
  ctx.lineTo(c * waist - s * wide, s * waist + c * wide);
  ctx.lineTo(c * to, s * to);
  ctx.lineTo(c * waist + s * wide, s * waist - c * wide);
  ctx.closePath();
};

// scheme-mode: semantic — bg laminate, the strongest colour for outlines and spindles, the others for flat shapes
export const midcenturyBoomerangs: PatternGenerator = {
  name: 'midcentury-boomerangs',
  displayName: 'Midcentury Boomerangs',
  description:
    'A 1950s laminate tabletop: boomerangs, kidney shapes, atomic starbursts and thin crossing spindles with ball ends, colour printed slightly off the outline. Mid-century modern, diner, barkcloth fabric, retro kitchen.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const lineWork = getParam(options, paramDefs, 'lineWork');
    const offsetPrint = getParam(options, paramDefs, 'offsetPrint');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);

    const pool = fgColors.filter((color) => contrastRatio(color, bg) >= 1.2);
    const seen = pool.length > 0 ? pool : fgColors;
    const ink = seen.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const single = seen.length === 1;
    const flat = withoutColor(seen, ink);
    const inks: Inks = { bg, ink, fills: single ? [ink, lerpColor(bg, ink, 0.32), lerpColor(bg, ink, 0.56)] : flat };

    const unit = Math.min(width, height) / granularity;
    const slipAngle = whole() * TAU;
    const slip = { x: Math.cos(slipAngle) * 0.034 * offsetPrint * unit, y: Math.sin(slipAngle) * 0.034 * offsetPrint * unit };
    const thin = Math.max(0.0052 * unit, 1);
    const inPicture = pictureTest({ width, height }, { unit: 1 });

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.218 * shapeSize, jitter: 0.14 },
        { radius: 0.105 * shapeSize, jitter: 0.2 },
        { radius: 0.027, jitter: 0.3, fill: 0.36 },
      ],
    });
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    /** Fills a shape a little away from the place where its outline goes. */
    const printed = (color: string, trace: Shape, scale: number) => {
      ctx.save();
      const m = turnBack(slip);
      const part = Math.min(1, 0.25 + scale / (0.22 * unit));
      ctx.translate((m.x / scale) * part, (m.y / scale) * part);
      ctx.fillStyle = color;
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
      ctx.restore();
    };
    // The slip follows the sheet, not the turn of the shape, and is smaller for small shapes.
    let turnNow = 0;
    let flipNow = 1;
    const turnBack = ({ x, y }: { x: number; y: number }) => {
      const [c, s] = [Math.cos(-turnNow), Math.sin(-turnNow)];
      return { x: (x * c - y * s) * flipNow, y: x * s + y * c };
    };
    const outlined = (trace: Shape, scale: number, color = ink, wide = 1) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = (thin * wide) / scale;
      ctx.beginPath();
      trace(ctx);
      ctx.stroke();
    };
    const ball = (x: number, y: number, r: number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
    };

    // ── Very large pale forms at the back
    const wash = single ? [lerpColor(bg, ink, 0.1)] : flat.map((color) => lerpColor(bg, color, 0.2));
    const step = 0.72;
    const [cellsX, cellsY] = [Math.ceil(width / unit / 2 / step) + 1, Math.ceil(height / unit / 2 / step) + 1];
    for (let cy = -cellsY; cy <= cellsY; cy++) {
      for (let cx = -cellsX; cx <= cellsX; cx++) {
        const own = place(0, cx, cy);
        const [dx, dy, turn, size, kind, tone, there] = Array.from({ length: 7 }, own);
        if (there > 0.72) continue;
        ctx.save();
        ctx.translate(width / 2 + (cx + (dx - 0.5) * 0.7) * step * unit, height / 2 + (cy + (dy - 0.5) * 0.7) * step * unit);
        ctx.rotate(turn * TAU);
        const r = (0.3 + size * 0.14) * unit * shapeSize;
        ctx.scale(r, r);
        ctx.fillStyle = wash[Math.floor(tone * wash.length)];
        ctx.beginPath();
        [kidney, pebble, softBoomerang][Math.floor(kind * 3)](ctx);
        ctx.fill();
        ctx.restore();
      }
    }

    // ── Spindles: thin lines with ball ends that tie the shapes together
    const spindles = (over: boolean) => {
      const cell = 0.46;
      const [cols, rows] = [Math.ceil(width / unit / 2 / cell) + 2, Math.ceil(height / unit / 2 / cell) + 2];
      for (let cy = -rows; cy <= rows; cy++) {
        for (let cx = -cols; cx <= cols; cx++) {
          const own = place(1, cx, cy);
          const [chance, side, dx, dy, turn, long, fan, bend, end, tone] = Array.from({ length: 10 }, own);
          if (side < 0.5 !== over || chance > lineWork * 0.95) continue;
          const [x, y] = [width / 2 + (cx + dx - 0.5) * cell * unit, height / 2 + (cy + dy - 0.5) * cell * unit];
          const length = (0.34 + long * 0.36) * unit;
          if (!inPicture(x - width / 2, y - height / 2, length)) continue;
          const angle = turn * Math.PI;
          const count = fan < 0.5 ? 1 : fan < 0.8 ? 2 : 3;
          for (let i = 0; i < count; i++) {
            const at = angle + (i - (count - 1) / 2) * 0.24;
            const reach = length * (1 - i * 0.14);
            const [fx, fy] = [x + Math.cos(at) * reach, y + Math.sin(at) * reach];
            const sag = (bend - 0.5) * reach * 0.34;
            ctx.strokeStyle = ink;
            ctx.lineWidth = thin * 0.85;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.quadraticCurveTo((x + fx) / 2 - Math.sin(at) * sag, (y + fy) / 2 + Math.cos(at) * sag, fx, fy);
            ctx.stroke();
            const r = Math.max(0.0135 * unit, 1.6);
            const color = end < 0.4 ? ink : inks.fills[Math.floor((tone + i * 0.37) % 1 * inks.fills.length)];
            ball(fx + (color === ink ? 0 : slip.x * 0.35), fy + (color === ink ? 0 : slip.y * 0.35), r, color);
            if (color !== ink) {
              ctx.lineWidth = thin * 0.8;
              ctx.beginPath();
              ctx.arc(fx, fy, r, 0, TAU);
              ctx.stroke();
            }
          }
          ball(x, y, Math.max(0.0085 * unit, 1.2), ink);
        }
      }
    };

    // ── What fills a big shape
    const inlay = (kind: number, big: Big, base: string, second: string, scale: number, own: Rand) => {
      const [hx, hy] = big.heart;
      const mark = contrastingColor(base, [second, bg, ink], 1.5);
      ctx.save();
      const m = turnBack(slip);
      const part = Math.min(1, 0.25 + scale / (0.22 * unit));
      ctx.translate((m.x / scale) * part, (m.y / scale) * part);
      ctx.beginPath();
      big.shape(ctx);
      ctx.clip();
      const pitch = Math.max(0.085, 5 / scale);
      if (kind === 0) {
        // Smaller echo of the shape
        ctx.translate(hx * 0.42, hy * 0.42);
        ctx.scale(0.55, 0.55);
        ctx.fillStyle = mark;
        ctx.beginPath();
        big.shape(ctx);
        ctx.fill();
      } else if (kind === 1) {
        // Pinstripes over one half
        ctx.strokeStyle = mark;
        ctx.lineWidth = pitch * 0.3;
        ctx.rotate((own() - 0.5) * 1.2);
        ctx.beginPath();
        for (let x = 0; x < 1.3; x += pitch) {
          ctx.moveTo(x, -1.3);
          ctx.lineTo(x, 1.3);
        }
        ctx.stroke();
      } else if (kind === 2) {
        // Rows of dots
        ctx.fillStyle = mark;
        ctx.beginPath();
        const gap = Math.max(0.16, 8 / scale);
        for (let row = -8; row <= 8; row++) {
          for (let col = -8; col <= 8; col++) {
            const [x, y] = [(col + (row % 2 ? 0.5 : 0)) * gap, row * gap * 0.86];
            ctx.moveTo(x + gap * 0.2, y);
            ctx.arc(x, y, gap * 0.2, 0, TAU);
          }
        }
        ctx.fill();
      } else if (kind === 3) {
        // Split into two colours
        ctx.fillStyle = contrastingColor(base, [second, ink], 1.25);
        ctx.rotate((own() - 0.5) * 0.9);
        ctx.fillRect(hx * 0.4, -1.4, 1.6, 2.8);
      }
      ctx.restore();
      if (kind === 4) {
        // Short cross-hatch: three bars and one across, like a comb
        ctx.strokeStyle = contrastingColor(base, [bg, ink], 1.5);
        ctx.lineWidth = Math.max(0.045, thin / scale);
        ctx.beginPath();
        for (let i = -1; i <= 1; i++) {
          ctx.moveTo(hx * 0.95 + i * 0.13, hy * 0.95 - 0.17 + Math.abs(i) * 0.05);
          ctx.lineTo(hx * 0.95 + i * 0.13, hy * 0.95 + 0.17 - Math.abs(i) * 0.05);
        }
        ctx.stroke();
      }
    };

    const starburst = (kind: number, color: string, second: string, scale: number, own: Rand) => {
      const lines = thin / scale;
      if (kind === 0) {
        // Four long points and four short ones
        printed(color, (c) => {
          for (let i = 0; i < 4; i++) spike(c, (i / 4) * TAU - TAU / 4, 0, i % 2 ? 0.68 : 1, 0.13);
        }, scale);
        printed(second, (c) => {
          for (let i = 0; i < 4; i++) spike(c, ((i + 0.5) / 4) * TAU, 0, 0.46, 0.075);
        }, scale);
        outlined((c) => {
          for (let i = 0; i < 4; i++) spike(c, (i / 4) * TAU - TAU / 4, 0, i % 2 ? 0.68 : 1, 0.13);
        }, scale, ink, 0.8);
      } else if (kind === 1) {
        // Sputnik: rods with balls
        const rods = 10 + Math.floor(own() * 3) * 2;
        ctx.strokeStyle = ink;
        ctx.lineWidth = lines;
        ctx.beginPath();
        for (let i = 0; i < rods; i++) {
          const reach = i % 2 ? 0.62 : 0.9;
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos((i / rods) * TAU) * reach, Math.sin((i / rods) * TAU) * reach);
        }
        ctx.stroke();
        for (let i = 0; i < rods; i++) {
          const reach = i % 2 ? 0.62 : 0.9;
          ball(Math.cos((i / rods) * TAU) * reach, Math.sin((i / rods) * TAU) * reach, i % 2 ? 0.065 : 0.1, i % 2 ? ink : color);
        }
        printed(second, (c) => c.arc(0, 0, 0.24, 0, TAU), scale);
        outlined((c) => c.arc(0, 0, 0.24, 0, TAU), scale);
      } else {
        // Many thin spikes
        printed(color, (c) => {
          for (let i = 0; i < 12; i++) spike(c, (i / 12) * TAU, 0.08, i % 3 === 0 ? 1 : i % 3 === 1 ? 0.62 : 0.76, 0.062);
        }, scale);
        ball(0, 0, 0.13, ink);
      }
    };

    const small = (kind: number, color: string, second: string, scale: number) => {
      if (kind === 0) {
        // Atom: crossed orbits
        printed(color, (c) => c.arc(0, 0, 0.26, 0, TAU), scale);
        outlined((c) => {
          for (let i = 0; i < 3; i++) {
            const turn = (i / 3) * Math.PI;
            c.moveTo(Math.cos(turn) * 0.95, Math.sin(turn) * 0.95);
            c.ellipse(0, 0, 0.95, 0.34, turn, 0, TAU);
          }
        }, scale);
        for (let i = 0; i < 3; i++) ball(Math.cos((i / 3) * Math.PI + 0.35) * 0.72, Math.sin((i / 3) * Math.PI + 0.35) * 0.72, 0.085, ink);
      } else {
        // Harlequin diamonds on a string
        const row: Shape = (c) => {
          for (const [x, h] of [[-0.58, 0.52], [0, 0.86], [0.58, 0.52]]) {
            c.moveTo(x, -h);
            c.quadraticCurveTo(x + 0.06, -0.1, x + 0.27, 0);
            c.quadraticCurveTo(x + 0.06, 0.1, x, h);
            c.quadraticCurveTo(x - 0.06, 0.1, x - 0.27, 0);
            c.quadraticCurveTo(x - 0.06, -0.1, x, -h);
          }
        };
        printed(color, row, scale);
        printed(second, (c) => c.ellipse(0, 0, 0.1, 0.26, 0, 0, TAU), scale);
        outlined((c) => {
          row(c);
          c.moveTo(-1, 0);
          c.lineTo(1, 0);
        }, scale, ink, 0.8);
      }
    };

    spindles(false);
    for (const { x, y, r, rotation, tier, rand: own } of items) {
      const [kindRoll, colorRoll, secondRoll, fillRoll, flip, squeeze] = Array.from({ length: 6 }, own);
      if (!inPicture(x - width / 2, y - height / 2, r * 1.2 + thin)) continue;
      const color = inks.fills[Math.floor(colorRoll * inks.fills.length)];
      const others = withoutColor(inks.fills, color);
      const second = others[Math.floor(secondRoll * others.length)];
      ctx.save();
      ctx.translate(x, y);
      if (tier === 2) {
        ctx.rotate(rotation);
        ctx.strokeStyle = fillRoll < 0.5 ? ink : color;
        ctx.lineWidth = Math.max(r * 0.17, 0.9);
        const arms = kindRoll < 0.35 ? 3 : kindRoll < 0.6 ? 2 : 0;
        if (arms > 0) {
          ctx.beginPath();
          for (let i = 0; i < arms; i++) {
            const at = (i / arms) * Math.PI;
            ctx.moveTo(-Math.cos(at) * r, -Math.sin(at) * r);
            ctx.lineTo(Math.cos(at) * r, Math.sin(at) * r);
          }
          ctx.stroke();
        } else if (kindRoll < 0.82) {
          ctx.scale(r * 1.1, r * 1.1);
          ctx.fillStyle = color;
          ctx.beginPath();
          softBoomerang(ctx);
          ctx.fill();
        } else ball(0, 0, r * 0.5, color);
        ctx.restore();
        continue;
      }
      turnNow = tier === 1 && kindRoll < 0.6 ? rotation * 0.1 : rotation;
      flipNow = flip < 0.5 ? 1 : -1;
      ctx.rotate(turnNow);
      ctx.scale(r * flipNow, r);
      if (tier === 1 && kindRoll < 0.46) starburst(Math.floor((kindRoll / 0.46) * 3), color, second, r, own);
      else if (tier === 1 && kindRoll < 0.6) small(kindRoll < 0.53 ? 0 : 1, color, second, r);
      else {
        const big = BIG[Math.floor((tier === 1 ? (kindRoll - 0.6) / 0.4 : kindRoll) * BIG.length)];
        ctx.scale(1, 0.88 + squeeze * 0.24);
        printed(color, big.shape, r);
        inlay(Math.floor(fillRoll * (tier === 1 ? 5 : 6.5)), big, color, second, r, own);
        outlined(big.shape, r, ink, tier === 0 ? 1.25 : 1);
      }
      ctx.restore();
    }
    spindles(true);
  },
};
