import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, nearestHue, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'duneSize', label: 'Dune Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'caravan', label: 'Caravan Length', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'ripples', label: 'Wind Ripples', min: 0.25, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

function box(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function shape(ctx: Ctx, color: string, trace: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace();
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, trace: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
}

const bezier = (a: Dot, b: Dot, c: Dot, d: Dot, t: number): Point => {
  const s = 1 - t;
  const at = (i: 0 | 1) => s * s * s * a[i] + 3 * s * s * t * b[i] + 3 * s * t * t * c[i] + t * t * t * d[i];
  return { x: at(0), y: at(1) };
};

// ── Travellers. Feet on y = 0, heading right; a camel is about 1 high. ──────

interface Dress {
  hide: string;
  shade: string;
  rug: string;
  trim: string;
  robe: string;
  wrap: string;
  skin: string;
  ink: string;
}

function drawLeg(ctx: Ctx, color: string, x: number, top: number, swing: number, back: boolean) {
  const lift = Math.max(0, swing) * 0.05;
  const knee: Dot = [x + swing * 0.1 + (back ? -0.02 : 0.03), top * 0.5];
  const foot: Dot = [x + swing * 0.19, -0.02 - lift];
  line(ctx, color, 0.075, () => {
    ctx.moveTo(x, top);
    ctx.lineTo((x + knee[0]) / 2, (top + knee[1]) / 2);
  });
  line(ctx, color, 0.048, () => {
    ctx.moveTo(x, top);
    ctx.lineTo(...knee);
    ctx.lineTo(...foot);
    ctx.lineTo(foot[0] + 0.045, foot[1]);
  });
}

type Load = 'rider' | 'bags' | 'litter';

function drawCamel(ctx: Ctx, dress: Dress, load: Load, step: number) {
  const { hide, shade, rug, trim, robe, wrap, skin, ink } = dress;
  // A camel paces: both legs of one side swing together.
  const swing = Math.sin(step);
  drawLeg(ctx, shade, -0.2, -0.52, -swing, true);
  drawLeg(ctx, shade, 0.28, -0.5, -swing, false);
  line(ctx, shade, 0.022, () => {
    ctx.moveTo(-0.34, -0.66);
    ctx.quadraticCurveTo(-0.42, -0.54, -0.39, -0.4);
  });
  drawLeg(ctx, hide, -0.27, -0.54, swing, true);
  drawLeg(ctx, hide, 0.2, -0.5, swing, false);
  shape(ctx, hide, () => {
    ctx.moveTo(-0.35, -0.6);
    ctx.bezierCurveTo(-0.34, -0.78, -0.17, -0.74, -0.12, -0.86);
    ctx.quadraticCurveTo(-0.03, -1.04, 0.06, -0.86);
    ctx.bezierCurveTo(0.11, -0.76, 0.2, -0.76, 0.27, -0.71);
    ctx.bezierCurveTo(0.34, -0.66, 0.4, -0.62, 0.44, -0.68);
    ctx.bezierCurveTo(0.49, -0.78, 0.46, -0.9, 0.49, -1.0);
    ctx.quadraticCurveTo(0.49, -1.07, 0.53, -1.07);
    ctx.quadraticCurveTo(0.56, -1.05, 0.62, -1.03);
    ctx.quadraticCurveTo(0.72, -0.99, 0.745, -0.94);
    ctx.quadraticCurveTo(0.735, -0.885, 0.67, -0.9);
    ctx.quadraticCurveTo(0.6, -0.92, 0.575, -0.88);
    ctx.bezierCurveTo(0.59, -0.68, 0.52, -0.5, 0.37, -0.47);
    ctx.bezierCurveTo(0.24, -0.38, -0.08, -0.4, -0.22, -0.46);
    ctx.quadraticCurveTo(-0.34, -0.48, -0.35, -0.6);
  });
  disc(ctx, ink, 0.6, -0.985, 0.014);
  line(ctx, trim, 0.017, () => {
    ctx.moveTo(0.655, -1.015);
    ctx.lineTo(0.645, -0.905);
    ctx.lineTo(0.53, -0.97);
    ctx.moveTo(0.65, -0.95);
    ctx.quadraticCurveTo(0.38, -0.74, 0.12, -0.92);
  });
  // Rug with a fringe
  shape(ctx, rug, () => {
    ctx.moveTo(-0.16, -0.83);
    ctx.quadraticCurveTo(-0.03, -1.07, 0.1, -0.83);
    ctx.lineTo(0.15, -0.5);
    ctx.quadraticCurveTo(-0.03, -0.45, -0.2, -0.5);
  });
  line(ctx, trim, 0.026, () => {
    ctx.moveTo(-0.19, -0.56);
    ctx.quadraticCurveTo(-0.03, -0.51, 0.14, -0.56);
    ctx.moveTo(-0.175, -0.68);
    ctx.quadraticCurveTo(-0.03, -0.63, 0.125, -0.68);
  });
  line(ctx, rug, 0.015, () => {
    for (let i = 0; i < 6; i++) {
      ctx.moveTo(-0.18 + i * 0.062, -0.5);
      ctx.lineTo(-0.18 + i * 0.062, -0.42);
    }
  });
  if (load === 'rider') {
    line(ctx, shade, 0.06, () => {
      ctx.moveTo(0.02, -0.93);
      ctx.lineTo(0.1, -0.66);
    });
    shape(ctx, robe, () => {
      ctx.moveTo(-0.14, -0.9);
      ctx.quadraticCurveTo(-0.13, -1.12, -0.06, -1.24);
      ctx.lineTo(0.05, -1.24);
      ctx.quadraticCurveTo(0.1, -1.08, 0.11, -0.96);
      ctx.quadraticCurveTo(0.16, -0.84, 0.13, -0.7);
      ctx.lineTo(0.04, -0.72);
      ctx.quadraticCurveTo(0.03, -0.86, -0.14, -0.9);
    });
    line(ctx, robe, 0.058, () => {
      ctx.moveTo(0.02, -1.18);
      ctx.quadraticCurveTo(0.1, -1.04, 0.19, -1.02);
    });
    line(ctx, trim, 0.022, () => {
      ctx.moveTo(-0.115, -1.03);
      ctx.lineTo(0.095, -1.03);
    });
    disc(ctx, skin, 0.018, -1.3, 0.058, 0.064);
    shape(ctx, wrap, () => {
      ctx.moveTo(0.075, -1.33);
      ctx.bezierCurveTo(0.06, -1.42, -0.07, -1.43, -0.075, -1.31);
      ctx.quadraticCurveTo(-0.13, -1.2, -0.12, -1.1);
      ctx.quadraticCurveTo(-0.04, -1.16, -0.02, -1.24);
      ctx.quadraticCurveTo(-0.01, -1.32, 0.075, -1.33);
    });
  } else if (load === 'bags') {
    box(ctx, robe, -0.19, -1.02, 0.3, 0.14, 0.06);
    box(ctx, wrap, -0.13, -1.13, 0.2, 0.13, 0.055);
    line(ctx, ink, 0.015, () => {
      for (const x of [-0.1, 0.03]) {
        ctx.moveTo(x, -1.13);
        ctx.lineTo(x - 0.01, -0.88);
      }
    });
    box(ctx, trim, -0.15, -0.79, 0.2, 0.24, 0.045);
    box(ctx, shade, -0.15, -0.72, 0.2, 0.03);
  } else {
    // Covered litter
    box(ctx, wrap, -0.17, -1.02, 0.3, 0.16, 0.03);
    line(ctx, ink, 0.02, () => {
      ctx.moveTo(-0.16, -0.98);
      ctx.lineTo(-0.16, -1.3);
      ctx.moveTo(0.12, -0.98);
      ctx.lineTo(0.12, -1.3);
    });
    box(ctx, shade, -0.15, -1.28, 0.26, 0.28);
    for (const side of [-1, 1]) {
      shape(ctx, wrap, () => {
        ctx.moveTo(-0.02 + side * 0.15, -1.28);
        ctx.lineTo(-0.02 + side * 0.01, -1.28);
        ctx.quadraticCurveTo(-0.02 + side * 0.05, -1.12, -0.02 + side * 0.15, -1.0);
      });
    }
    disc(ctx, skin, -0.02, -1.13, 0.034, 0.04);
    shape(ctx, robe, () => {
      ctx.moveTo(-0.22, -1.27);
      ctx.quadraticCurveTo(-0.08, -1.34, -0.02, -1.48);
      ctx.quadraticCurveTo(0.04, -1.34, 0.18, -1.27);
      ctx.quadraticCurveTo(-0.02, -1.22, -0.22, -1.27);
    });
    line(ctx, trim, 0.02, () => {
      ctx.moveTo(-0.21, -1.262);
      ctx.quadraticCurveTo(-0.02, -1.21, 0.17, -1.262);
    });
    disc(ctx, trim, -0.02, -1.5, 0.025);
  }
}

function drawWalker(ctx: Ctx, { robe, wrap, skin, trim, ink, shade }: Dress, step: number) {
  const swing = Math.sin(step) * 0.07;
  line(ctx, ink, 0.04, () => {
    ctx.moveTo(0, -0.2);
    ctx.lineTo(-swing - 0.01, -0.015);
    ctx.lineTo(-swing + 0.025, -0.015);
    ctx.moveTo(0, -0.2);
    ctx.lineTo(swing + 0.02, -0.015);
    ctx.lineTo(swing + 0.055, -0.015);
  });
  shape(ctx, robe, () => {
    ctx.moveTo(-0.05, -0.58);
    ctx.quadraticCurveTo(-0.1, -0.3, -0.12, -0.1);
    ctx.quadraticCurveTo(0, -0.07, 0.11, -0.1);
    ctx.quadraticCurveTo(0.09, -0.32, 0.055, -0.58);
  });
  shape(ctx, shade, () => {
    ctx.moveTo(-0.05, -0.58);
    ctx.quadraticCurveTo(-0.16, -0.36, -0.15, -0.16);
    ctx.quadraticCurveTo(-0.06, -0.24, -0.01, -0.58);
  });
  line(ctx, trim, 0.02, () => {
    ctx.moveTo(-0.07, -0.36);
    ctx.lineTo(0.07, -0.36);
  });
  line(ctx, ink, 0.018, () => {
    ctx.moveTo(0.2, -0.78);
    ctx.lineTo(0.23, -0.01);
  });
  line(ctx, robe, 0.046, () => {
    ctx.moveTo(0.02, -0.53);
    ctx.quadraticCurveTo(0.09, -0.42, 0.2, -0.47);
  });
  disc(ctx, skin, 0.012, -0.645, 0.052, 0.058);
  shape(ctx, wrap, () => {
    ctx.moveTo(0.065, -0.665);
    ctx.bezierCurveTo(0.05, -0.75, -0.06, -0.75, -0.062, -0.65);
    ctx.quadraticCurveTo(-0.09, -0.56, -0.08, -0.5);
    ctx.quadraticCurveTo(-0.02, -0.54, -0.015, -0.6);
    ctx.quadraticCurveTo(0, -0.66, 0.065, -0.665);
  });
}

/** Palm of height 1 on the origin. */
function drawPalm(ctx: Ctx, lean: number, leaf: string, leafDark: string, trunk: string, fruit: string, own: readonly number[]) {
  const top: Dot = [lean, -0.76];
  const [left, right]: Dot[][] = [[], []];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const x = lean * t ** 1.8;
    const half = mix(0.034, 0.018, t) + (i % 2 ? 0.005 : 0);
    left.push([x - half, -0.76 * t]);
    right.unshift([x + half, -0.76 * t]);
  }
  poly(ctx, trunk, [...left, ...right]);
  const fronds: Dot[] = [[-0.42, 0.13], [0.42, 0.12], [-0.4, -0.06], [0.42, -0.08], [-0.24, 0.24], [0.26, 0.24], [-0.2, -0.22], [0.2, -0.24], [0.02, -0.28]];
  fronds.forEach(([dx, dy], i) => {
    const roll = own[i % own.length];
    const [ex, ey] = [top[0] + dx * mix(0.86, 1.1, roll), top[1] + dy];
    const peak: Dot = [top[0] + dx * 0.55, top[1] + Math.min(dy, 0) * 0.75 - 0.13];
    const color = i < 4 ? leafDark : leaf;
    // One frond: a bent rib with a comb of leaflets below it
    shape(ctx, color, () => {
      ctx.moveTo(...top);
      ctx.quadraticCurveTo(...peak, ex, ey);
      const teeth = 7;
      for (let k = teeth - 1; k >= 1; k--) {
        const t = k / teeth;
        const s = 1 - t;
        const rx = s * s * top[0] + 2 * s * t * peak[0] + t * t * ex;
        const ry = s * s * top[1] + 2 * s * t * peak[1] + t * t * ey;
        ctx.lineTo(rx + Math.sign(dx || 1) * 0.02, ry + 0.085 * Math.sin(Math.PI * t) + 0.018);
        ctx.lineTo(rx - Math.sign(dx || 1) * 0.008, ry + 0.02);
      }
    });
  });
  for (const [dx, dy] of [[-0.03, 0.04], [0.03, 0.045], [0, 0.065]]) disc(ctx, fruit, top[0] + dx, top[1] + dy, 0.026);
}

/** Tent about 1 wide on the origin. `kind` 0 is a low black-tent shape, 1 has a pointed roof. */
function drawTent(ctx: Ctx, kind: number, cloth: string, stripe: string, dark: string, glow: string) {
  if (kind === 0) {
    line(ctx, dark, 0.012, () => {
      ctx.moveTo(-0.44, -0.26);
      ctx.lineTo(-0.66, 0.02);
      ctx.moveTo(0.44, -0.26);
      ctx.lineTo(0.66, 0.02);
    });
    const roof = () => {
      ctx.moveTo(-0.52, 0);
      ctx.lineTo(-0.46, -0.24);
      ctx.quadraticCurveTo(-0.32, -0.3, -0.24, -0.4);
      ctx.quadraticCurveTo(-0.12, -0.3, 0, -0.42);
      ctx.quadraticCurveTo(0.12, -0.3, 0.24, -0.4);
      ctx.quadraticCurveTo(0.32, -0.3, 0.46, -0.24);
      ctx.lineTo(0.52, 0);
    };
    shape(ctx, cloth, roof);
    ctx.save();
    ctx.beginPath();
    roof();
    ctx.clip();
    for (const x of [-0.42, -0.14, 0.14, 0.42]) poly(ctx, stripe, [[x * 0.9 - 0.035, -0.5], [x * 0.9 + 0.035, -0.5], [x * 1.1 + 0.05, 0], [x * 1.1 - 0.05, 0]]);
    ctx.restore();
    poly(ctx, dark, [[-0.12, 0], [-0.08, -0.24], [0.08, -0.24], [0.12, 0]]);
    poly(ctx, glow, [[-0.05, 0], [-0.035, -0.18], [0.04, -0.18], [0.05, 0]]);
  } else {
    line(ctx, dark, 0.02, () => {
      ctx.moveTo(0, -0.7);
      ctx.lineTo(0, -0.86);
    });
    poly(ctx, stripe, [[0, -0.86], [0.17, -0.81], [0, -0.75]]);
    const roof = () => {
      ctx.moveTo(-0.38, 0);
      ctx.lineTo(-0.4, -0.3);
      ctx.quadraticCurveTo(-0.1, -0.44, 0, -0.74);
      ctx.quadraticCurveTo(0.1, -0.44, 0.4, -0.3);
      ctx.lineTo(0.38, 0);
    };
    shape(ctx, cloth, roof);
    ctx.save();
    ctx.beginPath();
    roof();
    ctx.clip();
    for (const [a, b] of [[-0.4, -0.24], [-0.08, 0.08], [0.24, 0.4]]) {
      shape(ctx, stripe, () => {
        ctx.moveTo(0, -0.74);
        ctx.quadraticCurveTo(a * 0.25, -0.44, a, -0.3);
        ctx.lineTo(a, 0);
        ctx.lineTo(b, 0);
        ctx.lineTo(b, -0.3);
        ctx.quadraticCurveTo(b * 0.25, -0.44, 0, -0.74);
      });
    }
    ctx.restore();
    line(ctx, dark, 0.02, () => {
      ctx.moveTo(-0.4, -0.29);
      for (let i = 0; i < 6; i++) ctx.quadraticCurveTo(-0.4 + (i + 0.5) * 0.1333, -0.2, -0.4 + (i + 1) * 0.1333, -0.29);
    });
    poly(ctx, dark, [[-0.09, 0], [0, -0.27], [0.09, 0]]);
    poly(ctx, glow, [[-0.035, 0], [0, -0.17], [0.035, 0]]);
  }
}

interface Peak {
  /** Low point on the left, the summit, and the low point on the right. */
  a: Dot;
  top: Dot;
  b: Dot;
  /** Foot of the crest line in front. */
  foot: Dot;
  c1: Dot;
  c2: Dot;
  own: number[];
}

// scheme-mode: semantic — a dark bg gives a moonlit desert, a light one a sunlit desert; sand is the warmest foreground
export const desertCaravanDunes: PatternGenerator = {
  name: 'desert-caravan-dunes',
  displayName: 'Desert Caravan Dunes',
  description:
    'Great sand dunes with knife-sharp crests, bright and shaded faces and fine wind ripples, crossed by a camel caravan with riders and long shadows, with striped tents and palms in the hollows. Sahara, travel, adventure.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const duneSize = getParam(options, paramDefs, 'duneSize');
    const caravan = getParam(options, paramDefs, 'caravan');
    const ripples = getParam(options, paramDefs, 'ripples');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const fine = granularity ** 0.6;
    const unit = short / fine;
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 10);
    const sun = scene[0] < 0.5 ? -1 : 1;

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, ink), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.3, 0.46, 0.62].map((t) => lerpColor(ink, pale, t));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const gold = nearestHue(colors, 40);
    const rust = nearestHue(colors, 14);
    const cool = nearestHue(colors, 225);
    const green = nearestHue(colors, 130);
    const skyTop = night ? lerpColor(ink, cool, 0.32) : lerpColor(cool, pale, 0.42);
    const skyLow = night ? lerpColor(lerpColor(ink, cool, 0.6), rust, 0.28) : lerpColor(lerpColor(gold, pale, 0.6), rust, 0.14);
    const lit = (near: number) => {
      const sand = lerpColor(lerpColor(gold, pale, night ? 0.22 : 0.42), rust, 0.1 + near * 0.12);
      return lerpColor(sand, night ? lerpColor(skyLow, ink, 0.2) : skyLow, (night ? 0.62 : 0.6) * (1 - near) ** 1.2 + (night ? 0.12 : 0));
    };
    const shaded = (near: number) => {
      const shadow = lerpColor(lerpColor(rust, gold, 0.25), lerpColor(ink, cool, 0.35), night ? 0.62 : 0.46);
      return lerpColor(shadow, night ? skyLow : lerpColor(skyLow, rust, 0.3), 0.62 * (1 - near) ** 1.1);
    };

    // ── Sky ──
    const horizon = height * 0.36;
    const air = ctx.createLinearGradient(0, 0, 0, horizon * 1.1);
    air.addColorStop(0, skyTop);
    air.addColorStop(0.55, lerpColor(lerpColor(skyTop, skyLow, 0.5), night ? cool : pale, night ? 0.12 : 0.42));
    air.addColorStop(1, skyLow);
    ctx.fillStyle = air;
    ctx.fillRect(-1, -1, width + 2, height + 2);
    // The light stands on the side it shines from.
    const discR = Math.min(horizon * 0.34, Math.max(horizon * 0.2, unit * 0.1));
    const [discX, discY] = [width * (0.5 + sun * mix(0.16, 0.36, scene[1])), horizon * mix(0.34, 0.5, scene[2])];
    const discColor = night ? lerpColor(pale, gold, 0.18) : contrastRatio(rust, skyLow) > contrastRatio(gold, skyLow) ? lerpColor(rust, gold, 0.35) : gold;
    disc(ctx, withAlpha(discColor, 0.2), discX, discY, discR * 1.75);
    disc(ctx, withAlpha(discColor, 0.32), discX, discY, discR * 1.35);
    disc(ctx, discColor, discX, discY, discR);
    if (night) disc(ctx, lerpColor(skyTop, skyLow, 0.35), discX - sun * discR * 0.5, discY - discR * 0.2, discR * 0.86);
    const cells = Math.ceil(width / (unit * 0.16)) + 1;
    for (let i = 0; i < cells; i++) {
      const own = rolls(place(1, i), 5);
      const [x, y] = [(i + own[0]) * unit * 0.16, horizon * mix(0.04, 0.72, own[1])];
      if (Math.hypot(x - discX, y - discY) < discR * 2) continue;
      if (night) {
        const r = unit * mix(0.0028, 0.0075, own[2] ** 2);
        disc(ctx, withAlpha(pale, 0.9), x, y, Math.max(0.8, r));
      } else if (own[2] < 0.26) {
        const s = unit * mix(0.013, 0.022, own[3]);
        line(ctx, lerpColor(ink, cool, 0.35), Math.max(1, s * 0.17), () => {
          ctx.moveTo(x - s, y - s * 0.36);
          ctx.quadraticCurveTo(x - s * 0.4, y - s * 0.75, x, y);
          ctx.quadraticCurveTo(x + s * 0.4, y - s * 0.75, x + s, y - s * 0.36);
        });
      }
    }

    // ── Rows of dunes from the back to the front ──
    const rows = Math.max(5, Math.min(22, Math.round(5 * fine * Math.max(1, height / short) ** 0.9)));
    const caravanEvery = rows <= 6 ? 0 : 5;
    const isTrail = (row: number) => (caravanEvery === 0 ? row === 2 : row % caravanEvery === 2);
    const fleshy = [lerpColor(rust, ink, 0.45), lerpColor(rust, ink, 0.62), lerpColor(lerpColor(rust, gold, 0.4), ink, 0.3)];

    for (let row = 0; row < rows; row++) {
      const near = row / (rows - 1);
      const scale = mix(0.42, 1.12, near) * duneSize;
      const base = mix(horizon, height * 1.02, near ** 1.08);
      const trail = isTrail(row);
      const pitch = unit * (trail ? 1.5 : 0.92) * scale;
      const lift = unit * (trail ? 0.14 : 0.27) * scale;
      const [sand, shadow] = [lit(near), shaded(near)];
      const reach = Math.ceil(width / 2 / pitch) + 2;
      const slide = rolls(place(2, row), 2);

      // Low points and summits alternate; the summits are cusps.
      const lows = new Map<number, Dot>();
      const low = (i: number): Dot => {
        const known = lows.get(i);
        if (known) return known;
        const own = rolls(place(3, row, i), 2);
        const dot: Dot = [width / 2 + (i + slide[0] - 0.5 + (own[0] - 0.5) * 0.3) * pitch, base + (own[1] - 0.5) * lift * 0.3];
        lows.set(i, dot);
        return dot;
      };
      const peaks: Peak[] = [];
      for (let i = -reach; i < reach; i++) {
        const own = rolls(place(4, row, i), 16);
        const [a, b] = [low(i), low(i + 1)];
        // The steep face is turned away from the light.
        const at = sun < 0 ? mix(0.52, 0.72, own[0]) : mix(0.28, 0.48, own[0]);
        const top: Dot = [mix(a[0], b[0], at), base - lift * mix(0.62, 1.12, own[1])];
        const w = b[0] - a[0];
        const drop = Math.max(lift * 1.25, base + lift * 0.9 - top[1]);
        const foot: Dot = [top[0] - sun * w * mix(-0.06, 0.16, own[2]), top[1] + drop * mix(1.0, 1.25, own[3])];
        peaks.push({
          a,
          b,
          top,
          foot,
          c1: [top[0] + sun * w * mix(0.1, 0.2, own[4]), top[1] + drop * 0.3],
          c2: [top[0] - sun * w * mix(0.24, 0.4, own[5]), top[1] + drop * 0.55],
          own,
        });
      }
      const crest = (begin: boolean) => {
        peaks.forEach(({ a, b, top }, i) => {
          if (i === 0 && begin) ctx.moveTo(...a);
          const [up, down] = trail ? [0.5, 0.5] : [0.62, 0.4];
          ctx.bezierCurveTo(mix(a[0], top[0], 0.4), a[1], mix(a[0], top[0], up + 0.1), mix(a[1], top[1], trail ? 0.95 : 0.52), ...top);
          ctx.bezierCurveTo(mix(top[0], b[0], down - 0.1), mix(top[1], b[1], trail ? 0.05 : 0.48), mix(top[0], b[0], 0.6), b[1], ...b);
        });
      };
      shape(ctx, sand, () => {
        crest(true);
        ctx.lineTo(width + pitch * 3, height + 4);
        ctx.lineTo(-pitch * 3, height + 4);
      });

      for (const { a, b, top, foot, c1, c2, own } of peaks) {
        const away = sun < 0 ? b : a;
        const toward = sun < 0 ? a : b;
        if (Math.min(a[0], foot[0]) > width || Math.max(b[0], foot[0]) < 0) continue;
        // Ripples on the bright face run along the slope and end at the crest line.
        const count = Math.round(mix(4, 15, ripples) * Math.min(1.2, lift / 70));
        const ripple = lerpColor(sand, shadow, mix(0.2, 0.42, ripples));
        for (let k = 1; k <= count; k++) {
          const t = (k / (count + 1)) ** 0.9;
          const from = bezier(top, c1, c2, foot, t);
          const [r1, r2] = [(own[k % 16] * 7.1) % 1, (own[(k * 3) % 16] * 5.3) % 1];
          const to: Dot = [mix(from.x, toward[0], mix(0.55, 1.05, r1)), mix(toward[1], foot[1], t * 0.85) + lift * 0.03];
          const turn: Dot = [mix(from.x, to[0], 0.42), mix(from.y, to[1], 0.86)];
          line(ctx, ripple, Math.max(0.8, unit * 0.0032 * mix(0.6, 1.2, near)), () => {
            const steps = 26;
            for (let i = 1 + Math.floor(r2 * 5); i <= steps; i++) {
              const u = i / steps;
              const s = 1 - u;
              const x = s * s * from.x + 2 * s * u * turn[0] + u * u * to[0];
              const y = s * s * from.y + 2 * s * u * turn[1] + u * u * to[1] + Math.sin(u * 17 + r1 * 9 + k) * lift * 0.011;
              ctx.lineTo(x, y);
            }
          });
        }
        // The shaded face: one S-shaped crest line on its bright side, a hollow curve at its foot.
        shape(ctx, shadow, () => {
          ctx.moveTo(...top);
          const [down] = trail ? [0.5] : [0.4];
          ctx.bezierCurveTo(mix(top[0], away[0], down - 0.1), mix(top[1], away[1], trail ? 0.05 : 0.48), mix(top[0], away[0], 0.6), away[1], ...away);
          ctx.bezierCurveTo(mix(away[0], foot[0], 0.3), mix(away[1], foot[1], 0.05), mix(away[0], foot[0], 0.75), mix(away[1], foot[1], 0.3), ...foot);
          ctx.bezierCurveTo(...c2, ...c1, ...top);
        });
        line(ctx, lerpColor(shadow, sand, 0.22), Math.max(0.8, unit * 0.0028 * mix(0.6, 1.2, near)), () => {
          for (let k = 1; k < 4 * ripples + 1; k++) {
            const t = k / 5.5;
            const from = bezier(top, c1, c2, foot, t * 0.8);
            const to: Dot = [mix(from.x, away[0], 0.62 - t * 0.2), mix(from.y, away[1], 0.72)];
            ctx.moveTo(mix(from.x, to[0], 0.12), mix(from.y, to[1], 0.12));
            ctx.quadraticCurveTo(mix(from.x, to[0], 0.4), mix(from.y, to[1], 0.75), ...to);
          }
        });
        // The crest catches the light.
        line(ctx, lerpColor(sand, pale, 0.55), Math.max(1, unit * 0.0045 * mix(0.5, 1.1, near)), () => {
          ctx.moveTo(...top);
          ctx.bezierCurveTo(...c1, ...c2, ...foot);
        });
      }

      // ── The caravan follows the crest of this row ──
      if (trail) {
        /** Height and slope of the crest at x. */
        const groundAt = (x: number) => {
          const peak = peaks.find(({ a, b }) => x >= a[0] && x < b[0]) ?? peaks[0];
          const rising = x < peak.top[0];
          const [p, q] = rising ? [peak.a, peak.top] : [peak.top, peak.b];
          const [c, d]: Dot[] = rising
            ? [[mix(p[0], q[0], 0.4), p[1]], [mix(p[0], q[0], 0.6), mix(p[1], q[1], 0.95)]]
            : [[mix(p[0], q[0], 0.4), mix(p[1], q[1], 0.05)], [mix(p[0], q[0], 0.6), q[1]]];
          let [lo, hi] = [0, 1];
          for (let i = 0; i < 18; i++) {
            const mid = (lo + hi) / 2;
            if (bezier(p, c, d, q, mid).x < x) lo = mid;
            else hi = mid;
          }
          return bezier(p, c, d, q, lo).y;
        };
        const size = unit * 0.168 * mix(0.8, 1.1, near);
        const gap = size * 1.24;
        const heading = scene[3] < 0.5 ? 1 : -1;
        const members = Math.max(2, Math.round((mix(0.24, 0.95, caravan) * Math.max(width, unit * 1.6)) / gap));
        const middle = width / 2 + (rolls(place(5, row), 1)[0] - 0.5) * width * 0.3 * (1 - caravan);
        const line0 = (members - 1) / 2;
        for (const pass of ['shadow', 'figure'] as const) {
          for (let i = 0; i <= members; i++) {
            const own = rolls(place(6, row, i), 10);
            // The leader walks in front of the first camel.
            const x = middle + heading * (line0 - i + (i === 0 ? 0.36 : 0.62) + (own[0] - 0.5) * 0.14) * gap;
            const y = groundAt(x);
            const slope = Math.atan2(groundAt(x + size * 0.3) - groundAt(x - size * 0.3), size * 0.6) * 0.8;
            const cloth = colors.filter((color) => contrastRatio(color, skyLow) >= 1.3 && contrastRatio(color, sand) >= 1.15);
            const pool = cloth.length > 0 ? cloth : [ink, lerpColor(ink, pale, 0.3)];
            const rug = pick(pool, own[1]);
            const behind = shaded(near);
            const hide = contrastingColor(behind, [lerpColor(lerpColor(rust, gold, 0.55), ink, night ? 0.12 : 0.34), lerpColor(ink, gold, 0.25), pale], 1.12);
            const flat = pass === 'shadow' ? lerpColor(sand, shadow, 0.8) : undefined;
            const dress: Dress = flat
              ? { hide: flat, shade: flat, rug: flat, trim: flat, robe: flat, wrap: flat, skin: flat, ink: flat }
              : {
                  hide,
                  shade: lerpColor(hide, ink, 0.35),
                  rug,
                  trim: contrastingColor(rug, [lerpColor(gold, pale, 0.3), pale, ink], 1.6),
                  robe: contrastingColor(rug, [pick(pool, own[2]), lerpColor(pale, gold, 0.1), ink], 1.3),
                  wrap: contrastingColor(skyLow, [lerpColor(pale, gold, 0.06), pick(pool, own[3]), ink], 1.25),
                  skin: pick(fleshy, own[4]),
                  ink,
                };
            ctx.save();
            ctx.translate(x, y + size * 0.012);
            if (pass === 'shadow') {
              // Long shadows fall down the bright slope, away from the light.
              ctx.transform(1, 0, sun * 1.15, -1, 0, 0);
              ctx.scale(1, 0.72);
            }
            ctx.scale(size * heading, size);
            ctx.rotate(slope * heading);
            const step = own[5] * TAU;
            if (i === 0) drawWalker(ctx, dress, step);
            else drawCamel(ctx, dress, own[6] < 0.5 ? 'rider' : own[6] < 0.8 ? 'bags' : 'litter', step);
            ctx.restore();
          }
        }
      }

      // ── Tents and palms rest in the hollows ──
      const camp = !trail && row > 0 && (row === rows - 2 || (rows > 6 && row % 4 === 0));
      if (camp || (row === rows - 1 && rows <= 6)) {
        for (const [i, [x, y]] of [...lows.entries()].sort((p, q) => p[0] - q[0])) {
          const own = rolls(place(7, row, i), 14);
          if (own[0] > (camp ? 0.72 : 0.5) || x < -unit * 0.3 || x > width + unit * 0.3) continue;
          const s = unit * 0.17 * mix(0.7, 1.05, near);
          const ground = Math.min(y, height - s * 0.35);
          const cloth = pick(colors.filter((color) => contrastRatio(color, sand) >= 1.25).concat(ink), own[1]);
          const stripe = contrastingColor(cloth, [pale, ink], 1.6);
          const leaf = contrastingColor(sand, [lerpColor(green, ink, 0.15), lerpColor(green, ink, 0.5), lerpColor(green, ink, 0.72)], 1.7);
          const items: [number, number, () => void][] = [];
          const palms = 1 + Math.floor(own[2] * 3);
          for (let k = 0; k < palms; k++) {
            const px = (own[3] < 0.5 ? -1 : 1) * (0.55 + k * 0.42 + own[4 + k] * 0.2);
            items.push([px, (own[5 + k] - 0.4) * 0.16, () => {
              ctx.scale(mix(1.05, 1.42, own[6 + k]), mix(1.05, 1.42, own[6 + k]));
              drawPalm(ctx, (own[7 + k] - 0.5) * 0.5, leaf, lerpColor(leaf, ink, 0.3), lerpColor(rust, ink, 0.5), gold, own);
            }]);
          }
          items.push([0, 0.04, () => drawTent(ctx, own[9] < 0.5 ? 0 : 1, cloth, stripe, ink, lerpColor(gold, pale, 0.3))]);
          if (own[10] < 0.6) items.push([(own[3] < 0.5 ? 1 : -1) * 0.95, 0.12, () => drawTent(ctx, own[9] < 0.5 ? 1 : 0, stripe === pale ? lerpColor(pale, gold, 0.1) : stripe, cloth, ink, lerpColor(gold, pale, 0.3))]);
          items.sort((p, q) => p[1] - q[1]);
          for (const [dx, dy, draw] of items) {
            const [px, py] = [x + dx * s, ground + dy * s];
            poly(ctx, withAlpha(shadow, 0.6), [[px - s * 0.4, py], [px + s * 0.4, py], [px + s * (0.4 - sun * 0.7), py + s * 0.2], [px - s * (0.1 + sun * 0.7), py + s * 0.2]]);
            ctx.save();
            ctx.translate(px, py);
            ctx.scale(s, s);
            draw();
            ctx.restore();
          }
        }
      }
    }
    ctx.restore();
  },
};
