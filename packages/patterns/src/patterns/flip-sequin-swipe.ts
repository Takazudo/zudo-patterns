import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, tossLayout, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sequinSize', label: 'Sequin Size', min: 0.7, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'swipe', label: 'Swiped Area', min: 0.4, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'sparkle', label: 'Sparkle', min: 0.1, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.9 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
/** Signed distance to a finger-drawn shape inside a circle of radius 1. Negative inside. */
type Shape = (x: number, y: number) => number;

const capsule = (x: number, y: number, ax: number, ay: number, bx: number, by: number, r: number) => {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - dx * t, y - ay - dy * t) - r;
};

const heart: Shape = (x, y) => {
  const px = Math.abs(x) / 1.5;
  const py = (0.82 - y) / 1.5;
  if (py + px > 1) return (Math.hypot(px - 0.25, py - 0.75) - Math.SQRT2 / 4) * 1.5;
  const k = 0.5 * Math.max(px + py, 0);
  return Math.min(Math.hypot(px, py - 1), Math.hypot(px - k, py - k)) * Math.sign(px - py) * 1.5;
};

const star: Shape = (x, y) => {
  const outer = 1.02;
  const inner = 0.5;
  const sector = TAU / 5;
  let angle = Math.atan2(x, -y);
  angle = Math.abs(angle - Math.round(angle / sector) * sector);
  const r = Math.hypot(x, y);
  const px = r * Math.cos(angle);
  const py = r * Math.sin(angle);
  const vx = inner * Math.cos(sector / 2) - outer;
  const vy = inner * Math.sin(sector / 2);
  const t = Math.max(0, Math.min(1, ((px - outer) * vx + py * vy) / (vx * vx + vy * vy)));
  const side = (px - outer) * vy - py * vx;
  return Math.hypot(px - outer - vx * t, py - vy * t) * Math.sign(side) - 0.05;
};

const wave: Shape = (x, y) => {
  const lane = (offset: number) => {
    const at = Math.max(-1, Math.min(1, x));
    const bend = Math.sin(at * 4.7) * 0.24;
    const slope = Math.cos(at * 4.7) * 1.13;
    return Math.hypot(x - at, (y - offset - bend) / Math.hypot(1, slope)) - 0.17;
  };
  return Math.min(lane(-0.34), lane(0.34));
};

const stripes: Shape = (x, y) =>
  Math.min(
    capsule(x, y, -0.72, -0.1, -0.1, -0.72, 0.15),
    capsule(x, y, -0.66, 0.48, 0.48, -0.66, 0.15),
    capsule(x, y, -0.1, 0.74, 0.74, -0.1, 0.15),
  );

const spiral: Shape = (x, y) => {
  const angle = Math.atan2(y, x) / TAU;
  const r = Math.hypot(x, y);
  let best = r - 0.14;
  for (let turn = 0; turn < 3; turn++) {
    const at = Math.max(0, Math.min(1.9, turn + angle + 0.5));
    const radius = at * 0.45;
    const direction = (at - 0.5) * TAU;
    best = Math.min(best, Math.hypot(x - radius * Math.cos(direction), y - radius * Math.sin(direction)) - 0.14);
  }
  return best;
};

const moon: Shape = (x, y) => Math.max(Math.hypot(x + 0.1, y) - 0.95, 0.72 - Math.hypot(x - 0.34, y + 0.12));

const dab: Shape = (x, y) => capsule(x, y, -0.55, 0, 0.55, 0, 0.42);

const HEROES = [heart, star, wave, stripes, heart, spiral, moon, star];
const SMALL = [dab, dab, heart];

interface Face {
  tones: string[];
  edge: string;
  glint: string;
}

/** Tones of one sequin side from shaded to flashing. */
function faceOf(color: string, edge?: string): Face {
  const dark = contrastRatio(color, '#000000') < 2.2;
  return {
    tones: [darken(color, 0.8), color, lighten(color, dark ? 0.12 : 0.16), lighten(color, dark ? 0.3 : 0.42)],
    edge: edge ?? (dark ? lighten(color, 0.3) : darken(color, 0.6)),
    glint: lighten(color, 0.78),
  };
}

function drawGlint(ctx: Ctx, x: number, y: number, r: number): void {
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const b = a + Math.PI / 4;
    const reach = i % 2 === 0 ? 0.72 : 1;
    if (i === 0) ctx.moveTo(x + Math.cos(a) * r * reach, y + Math.sin(a) * r * reach);
    else ctx.lineTo(x + Math.cos(a) * r * reach, y + Math.sin(a) * r * reach);
    ctx.lineTo(x + Math.cos(b) * r * 0.16, y + Math.sin(b) * r * 0.16);
  }
  ctx.closePath();
  ctx.fill();
}

// scheme-mode: semantic — one fgColor for each side of the sequins, bg is the reverse side when there is only one
export const flipSequinSwipe: PatternGenerator = {
  name: 'flip-sequin-swipe',
  displayName: 'Flip Sequin Swipe',
  description:
    'Reversible two-colour sequin fabric with a heart, a star, waves, stripes and a moon swiped into it by finger; discs stand on edge at the border and catch the light. Glitter, party.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const sequinSize = getParam(options, paramDefs, 'sequinSize');
    const swipe = getParam(options, paramDefs, 'swipe');
    const sparkle = getParam(options, paramDefs, 'sparkle');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const unit = Math.min(width, height) / granularity;
    const sheet = forkRand(rand);
    const places = forkPlaces(rand);

    const colors = withoutColor(fgColors, bg);
    const front = colors[Math.floor(sheet() * colors.length)];
    const others = colors.filter((color) => contrastRatio(color, front) >= 1.7);
    const back = others.length > 0 ? others[Math.floor(sheet() * others.length)] : bg;
    const light = sheet() * TAU;
    const faces = [faceOf(front), faceOf(back, back === bg ? front : undefined)];
    ctx.fillStyle = darken(front, 0.38);
    ctx.fillRect(0, 0, width, height);

    const swipes = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.015,
      tiers: [
        { radius: 0.3, jitter: 0.08 },
        { radius: 0.17, jitter: 0.12 },
        { radius: 0.085, jitter: 0.12, fill: 0.7 },
      ],
    }).map((item) => {
      const pick = item.rand();
      const turn = item.rand() - 0.5;
      const kept = item.rand();
      const pool = item.tier === 2 ? SMALL : HEROES;
      const shape = pool[Math.floor(pick * pool.length)];
      const angle = shape === stripes || shape === dab ? turn * TAU : turn * 0.7;
      return {
        ...item,
        shape,
        cos: Math.cos(angle),
        sin: Math.sin(angle),
        size: item.r * (0.86 + 0.24 * swipe),
        drawn: item.tier === 0 || kept < 0.25 + swipe,
      };
    }).filter((item) => item.drawn);

    const r = 0.024 * unit * sequinSize;
    const pitchX = r * 1.72;
    const pitchY = r * 1.02;
    const cols = Math.ceil(width / 2 / pitchX) + 2;
    const rows = Math.ceil(height / 2 / pitchY) + 2;

    // Which swipes reach which coarse cell, so each disc looks at a few shapes only.
    const cell = Math.max(24, 0.2 * unit);
    const reached = new Map<number, typeof swipes>();
    const keyOf = (cx: number, cy: number) => (cx + 4096) * 16384 + cy + 4096;
    for (const item of swipes) {
      const reach = item.size * 1.12 + r * 3;
      for (let cx = Math.floor((item.x - reach) / cell); cx <= Math.floor((item.x + reach) / cell); cx++) {
        for (let cy = Math.floor((item.y - reach) / cell); cy <= Math.floor((item.y + reach) / cell); cy++) {
          const list = reached.get(keyOf(cx, cy));
          if (list) list.push(item);
          else reached.set(keyOf(cx, cy), [item]);
        }
      }
    }
    /** 0 lies flat with the front up, 1 is flipped over, 0.5 stands on its edge. */
    const flipAt = (x: number, y: number) => {
      let nearest = Infinity;
      for (const item of reached.get(keyOf(Math.floor(x / cell), Math.floor(y / cell))) ?? []) {
        const dx = (x - item.x) / item.size;
        const dy = (y - item.y) / item.size;
        const distance = item.shape(dx * item.cos + dy * item.sin, dy * item.cos - dx * item.sin) * item.size;
        nearest = Math.min(nearest, distance);
      }
      const t = Math.max(0, Math.min(1, 0.5 - nearest / (r * 2.6)));
      return t * t * (3 - 2 * t);
    };

    const fine = r > 3.5;
    const glints: [number, number, number][] = [];
    ctx.lineWidth = r * 0.09;
    for (let row = -rows; row <= rows; row++) {
      const y = height / 2 + row * pitchY;
      for (let col = -cols; col <= cols; col++) {
        const x = width / 2 + (col + (row % 2 === 0 ? 0 : 0.5)) * pitchX;
        const random = places(col, row);
        const [tilt, flash, wobble] = [random(), random(), random()];
        const turned = flipAt(x, y);
        const lean = Math.cos(turned * Math.PI + (wobble - 0.5) * 0.22);
        const face = faces[turned < 0.5 ? 0 : 1];
        const cy = y + r * 0.62 * lean;
        const ry = r * Math.max(0.14, Math.abs(lean));

        // Broad bands of light roll over the fabric.
        const px = (x - width / 2) / unit;
        const py = (y - height / 2) / unit;
        const glow =
          Math.sin(px * 5.1 + py * 6.3 + light) * 0.5 + Math.sin(px * -7.7 + py * 3.9 + light * 2) * 0.5 + (tilt - 0.5) * 1.5;
        const standing = Math.abs(lean) < 0.55;
        const bright = flash < sparkle * 0.14 || (standing && flash < 0.25 + sparkle * 0.4);
        const tone = bright ? 3 : glow > 0.62 ? 2 : glow < -0.62 ? 0 : 1;

        ctx.beginPath();
        ctx.ellipse(x, cy, r, ry, (tilt - 0.5) * 0.24, 0, TAU);
        ctx.fillStyle = face.tones[tone];
        ctx.fill();
        ctx.strokeStyle = face.edge;
        ctx.stroke();
        if (!fine) continue;
        if (!standing) {
          const side = lean > 0 ? -1 : 1;
          ctx.beginPath();
          ctx.arc(x, y + side * r * 0.08, r * 0.1, 0, TAU);
          ctx.fillStyle = face.edge;
          ctx.fill();
          if (tone >= 1 && tilt < 0.35 + sparkle * 0.55) {
            ctx.beginPath();
            ctx.ellipse(x, cy, r * 0.72, ry * 0.72, 0, Math.PI * 1.12, Math.PI * 1.42);
            ctx.strokeStyle = face.glint;
            ctx.lineWidth = r * 0.13;
            ctx.stroke();
            ctx.lineWidth = r * 0.09;
          }
        }
        if (bright && wobble < sparkle * 0.2) glints.push([x + r * 0.2, cy - ry * 0.2, r * (1.3 + tilt * 1.1)]);
      }
    }
    for (const [x, y, size] of glints) {
      ctx.fillStyle = lighten(front, 0.9);
      drawGlint(ctx, x, y, size);
    }
  },
};
