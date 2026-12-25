import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fallWidth', label: 'Waterfall Width', min: 0.6, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'steps', label: 'Cliff Steps', min: 2, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'mist', label: 'Mist', min: 0.25, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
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

// ── Plants and people. Each stands on the origin. ───────────────────────────

/** Fern of height 1: arching fronds with paired leaflets. */
function drawFern(ctx: Ctx, light: string, dark: string, fronds: number, own: readonly number[]) {
  for (let i = 0; i < fronds; i++) {
    const roll = own[i % own.length];
    // Outer fronds first, the upright ones on top
    const order = i % 2 ? -1 : 1;
    const side = order * (1 - i / fronds) * mix(0.85, 1.1, roll);
    const end: Dot = [side * 0.95, -mix(0.95, 0.3, Math.abs(side)) - roll * 0.08];
    const peak: Dot = [side * 0.42, -mix(0.72, 0.82, roll)];
    const color = i < fronds * 0.45 ? dark : light;
    const at = (t: number): Dot => {
      const s = 1 - t;
      return [2 * s * t * peak[0] + t * t * end[0], 2 * s * t * peak[1] + t * t * end[1]];
    };
    line(ctx, color, 0.024, () => {
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(...peak, ...end);
    });
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let k = 2; k <= 11; k++) {
      const t = k / 11.5;
      const [x, y] = at(t);
      const [nx, ny] = at(Math.min(1, t + 0.06));
      const way = Math.atan2(ny - y, nx - x);
      const long = 0.2 * Math.sin(Math.PI * mix(0.18, 0.97, t));
      for (const s of [-1, 1]) {
        const a = way + s * 1.05;
        const [tx, ty] = [x + Math.cos(a) * long, y + Math.sin(a) * long];
        ctx.moveTo(x - Math.cos(way) * 0.022, y - Math.sin(way) * 0.022);
        ctx.quadraticCurveTo((x + tx) / 2 - Math.cos(way) * 0.03, (y + ty) / 2 - Math.sin(way) * 0.03, tx, ty);
        ctx.quadraticCurveTo((x + tx) / 2 + Math.cos(way) * 0.045, (y + ty) / 2 + Math.sin(way) * 0.045, x + Math.cos(way) * 0.03, y + Math.sin(way) * 0.03);
      }
    }
    ctx.fill();
  }
}

/** Vine that hangs from the origin down to y = 1. */
function drawVine(ctx: Ctx, color: string, light: string, own: readonly number[]) {
  const bend = (own[0] - 0.5) * 0.22;
  line(ctx, color, 0.024, () => {
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(bend, 0.5, bend * 0.4, 1);
  });
  for (let k = 0; k < 9; k++) {
    const t = (k + 0.6) / 9;
    const x = 2 * (1 - t) * t * bend + t * t * bend * 0.4;
    const side = k % 2 ? 1 : -1;
    disc(ctx, k % 3 === 0 ? light : color, x + side * 0.05, t, 0.066 * mix(1.15, 0.6, t), 0.034 * mix(1.15, 0.7, t), side * 0.7);
  }
}

/** Wind-shaped tree of height 1 with flat pads of leaves. */
function drawTree(ctx: Ctx, light: string, dark: string, trunk: string, own: readonly number[]) {
  const lean = (own[0] < 0.5 ? -1 : 1) * mix(0.1, 0.24, own[1]);
  line(ctx, trunk, 0.066, () => {
    ctx.moveTo(0, 0.02);
    ctx.quadraticCurveTo(-lean * 0.4, -0.35, lean, -0.72);
  });
  line(ctx, trunk, 0.036, () => {
    ctx.moveTo(-lean * 0.05, -0.36);
    ctx.quadraticCurveTo(-lean * 0.8, -0.42, -lean * 1.5, -0.55);
  });
  const pads: [number, number, number][] = [[-lean * 1.6, -0.58, 0.22], [lean * 1.7, -0.7, 0.26], [lean * 0.7, -0.9, 0.25]];
  for (const [x, y, r] of pads) {
    for (const [color, dy] of [[dark, 0.035], [light, -0.02]] as const) {
      shape(ctx, color, () => {
        ctx.moveTo(x - r, y + dy + 0.05);
        for (let i = 0; i < 5; i++) {
          const a = Math.PI + (i / 5) * Math.PI;
          const b = Math.PI + ((i + 1) / 5) * Math.PI;
          const m = (a + b) / 2;
          ctx.quadraticCurveTo(x + Math.cos(m) * r * 1.32, y + dy + 0.05 + Math.sin(m) * r * 0.78, x + Math.cos(b) * r, y + dy + 0.05 + Math.sin(b) * r * 0.55);
        }
      });
    }
  }
}

function drawHiker(ctx: Ctx, coat: string, pack: string, hat: string, skin: string, ink: string, step: number) {
  const swing = Math.sin(step) >= 0 ? 0.12 : 0.08;
  line(ctx, ink, 0.1, () => {
    ctx.moveTo(0, -0.42);
    ctx.lineTo(-swing, -0.03);
    ctx.lineTo(-swing + 0.06, -0.03);
    ctx.moveTo(0, -0.42);
    ctx.lineTo(swing, -0.03);
    ctx.lineTo(swing + 0.06, -0.03);
  });
  box(ctx, pack, -0.26, -0.8, 0.2, 0.34, 0.07);
  box(ctx, hat, -0.27, -0.88, 0.22, 0.1, 0.05);
  shape(ctx, coat, () => {
    ctx.moveTo(-0.1, -0.78);
    ctx.quadraticCurveTo(0, -0.84, 0.1, -0.76);
    ctx.lineTo(0.13, -0.36);
    ctx.lineTo(-0.13, -0.36);
  });
  line(ctx, coat, 0.085, () => {
    ctx.moveTo(0.04, -0.7);
    ctx.lineTo(0.15, -0.54);
    ctx.lineTo(0.27, -0.56);
  });
  disc(ctx, skin, 0.02, -0.9, 0.085, 0.09);
  disc(ctx, hat, 0.02, -0.955, 0.17, 0.035);
  shape(ctx, hat, () => {
    ctx.moveTo(-0.08, -0.95);
    ctx.quadraticCurveTo(-0.06, -1.07, 0.03, -1.06);
    ctx.quadraticCurveTo(0.12, -1.06, 0.12, -0.95);
  });
}

interface Water {
  body: string;
  bright: string;
  deep: string;
  foam: string;
}

interface Fall {
  x: number;
  w: number;
  own: number[];
}

function drawFall(ctx: Ctx, { x, w, own }: Fall, top: number, foot: number, unit: number, water: Water) {
  const tall = foot - top;
  const spread = (t: number) => 0.5 * w * (1 + 0.24 * t ** 1.6);
  const wobble = (t: number, side: number) => w * 0.035 * Math.sin(t * 11 + own[0] * 9 + side * 2);
  shape(ctx, water.body, () => {
    ctx.moveTo(x - w * 0.56, top - tall * 0.02);
    for (let i = 0; i <= 10; i++) ctx.lineTo(x - spread(i / 10) + wobble(i / 10, -1), top + tall * (0.02 + 0.98 * (i / 10)));
    for (let i = 10; i >= 0; i--) ctx.lineTo(x + spread(i / 10) + wobble(i / 10, 1), top + tall * (0.02 + 0.98 * (i / 10)));
    ctx.lineTo(x + w * 0.56, top - tall * 0.02);
  });
  // Strands: long lenses that thin out at both ends
  const strands = Math.max(3, Math.min(15, Math.round((w / unit) * 48)));
  for (let i = 0; i < strands; i++) {
    const [r1, r2] = [(own[i % own.length] * 7.3 + i * 0.37) % 1, (own[(i * 3 + 1) % own.length] * 5.1 + i * 0.23) % 1];
    const u = ((i + 0.5) / strands - 0.5) * 1.72;
    const [t0, t1] = [r1 * 0.3 * (i % 3 === 0 ? 0 : 1), mix(0.66, 1.02, r2)];
    const half = Math.max(0.5, (w / strands) * mix(0.2, 0.46, r1));
    const color = i % 3 === 1 ? water.deep : i % 3 === 2 ? water.foam : water.bright;
    const at = (t: number): Dot => [x + u * spread(t) + wobble(t, u) * 0.7, top + tall * t];
    const mid = at(mix(t0, t1, 0.42));
    shape(ctx, color, () => {
      ctx.moveTo(...at(t0));
      ctx.quadraticCurveTo(mid[0] - half * 2, mid[1], ...at(t1));
      ctx.quadraticCurveTo(mid[0] + half * 2, mid[1], ...at(t0));
    });
  }
  // The strands break up into foam before the foot.
  const teeth = Math.max(4, Math.round(strands * 1.1));
  shape(ctx, water.foam, () => {
    const wide = spread(1) * 1.04;
    ctx.moveTo(x - wide, foot);
    for (let i = 0; i < teeth; i++) {
      const roll = (own[(i * 5 + 2) % own.length] * 3.7 + i * 0.41) % 1;
      const a = x - wide + ((i + 0.5) / teeth) * 2 * wide;
      ctx.lineTo(a - (wide / teeth) * 0.35, foot - tall * 0.08);
      ctx.lineTo(a, foot - Math.min(tall * 0.42, w * 1.1) * mix(0.35, 1, roll));
      ctx.lineTo(a + (wide / teeth) * 0.45, foot - tall * 0.08);
    }
    ctx.lineTo(x + wide, foot);
  });
  line(ctx, water.foam, Math.max(1, w * 0.035), () => {
    ctx.moveTo(x - w * 0.5, top);
    ctx.quadraticCurveTo(x, top + w * 0.05, x + w * 0.5, top);
  });
}

function drawFoam(ctx: Ctx, { x, w, own }: Fall, foot: number, water: Water) {
  const count = Math.max(6, Math.min(13, Math.round(7 + own[1] * 5)));
  for (const pass of [0, 1]) {
    for (let i = 0; i < count; i++) {
      const roll = (own[(i * 3 + pass) % own.length] * 6.1 + i * 0.29) % 1;
      const u = ((i + 0.5) / count) * 2 - 1;
      const r = w * mix(0.09, 0.19, roll) * (1 - 0.4 * u * u);
      disc(ctx, pass ? water.foam : water.bright, x + u * w * 0.78, foot + w * (pass ? 0 : 0.07) - r * 0.25, r, r * 0.8);
    }
  }
  for (let i = 0; i < 7; i++) {
    const [r1, r2] = [(own[i % own.length] * 9.7) % 1, (own[(i + 5) % own.length] * 4.3) % 1];
    const r = w * mix(0.016, 0.036, r1);
    if (r < 0.7) continue;
    disc(ctx, water.foam, x + (r1 - 0.5) * w * 2, foot - w * mix(0.25, 0.75, r2), r);
  }
}

// scheme-mode: semantic — rock takes a warm foreground, plants the greenest, water the bluest; bg tints the sky
export const waterfallGorgeSteps: PatternGenerator = {
  name: 'waterfall-gorge-steps',
  displayName: 'Waterfall Gorge Steps',
  description:
    'Tall stepped cliffs with waterfalls that drop from pool to pool, white foam and drifting mist, ferns and hanging vines on the ledges, and a rope bridge with a tiny hiker high above the water. Canyon, jungle, adventure.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fallWidth = getParam(options, paramDefs, 'fallWidth');
    const steps = Math.round(getParam(options, paramDefs, 'steps'));
    const mist = getParam(options, paramDefs, 'mist');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const fine = granularity ** 0.55;
    const unit = short / fine;
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, darkest] = [byLight[0], byLight[byLight.length - 1]];
    const ink = contrastRatio(darkest, '#000000') > 2.4 ? lerpColor(darkest, '#000000', 0.45) : darkest;
    const found = withoutColor(withoutColor(byLight, darkest), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.3, 0.46, 0.62].map((t) => lerpColor(ink, pale, t));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const cool = nearestHue(colors, 205);
    const green = nearestHue(colors, 130);
    const warm = nearestHue(colors, scene[0] < 0.6 ? 18 : 300);
    const skyTop = night ? lerpColor(ink, cool, 0.42) : lerpColor(lerpColor(cool, pale, 0.62), bg, 0.3);
    const skyLow = night ? lerpColor(lerpColor(ink, cool, 0.62), warm, 0.24) : lerpColor(lerpColor(pale, bg, 0.5), warm, 0.1);
    const haze = night ? lerpColor(skyLow, cool, 0.3) : lerpColor(skyLow, cool, 0.24);
    const water: Water = {
      body: lerpColor(cool, pale, night ? 0.4 : 0.48),
      bright: lerpColor(cool, pale, 0.72),
      deep: lerpColor(cool, pale, night ? 0.12 : 0.2),
      foam: lerpColor(pale, cool, 0.05),
    };

    // ── Sky with far cliffs ──
    const air = ctx.createLinearGradient(0, 0, 0, height * 0.62);
    air.addColorStop(0, skyTop);
    air.addColorStop(1, skyLow);
    ctx.fillStyle = air;
    ctx.fillRect(-1, -1, width + 2, height + 2);

    const tiers = Math.max(2, Math.min(17, Math.round(steps * fine * Math.max(1, height / short) ** 0.8)));
    const gorge = unit * 1.7;
    const shift = (scene[1] - 0.5) * 0.3 * unit;
    const gorges = Math.ceil(width / 2 / gorge) + 1;
    const middleOf = (j: number) => width / 2 + shift + j * gorge;
    /** 0 in the middle of a gorge, 1 at the wall between two. */
    const wallAt = (x: number) => {
      const t = (x - width / 2 - shift) / gorge;
      return Math.abs(t - Math.round(t)) * 2;
    };
    const sunX = middleOf(0) + (scene[2] - 0.5) * unit * 0.3;
    disc(ctx, withAlpha(night ? pale : lerpColor(pale, warm, 0.3), 0.55), sunX, height * 0.13, unit * 0.09);
    disc(ctx, night ? pale : lerpColor(pale, warm, 0.45), sunX, height * 0.13, unit * 0.066);
    for (const layer of [0, 1]) {
      const far = lerpColor(lerpColor(warm, ink, night ? 0.45 : 0.12), haze, 0.8 - layer * 0.18);
      const slab = unit * 0.13;
      for (let i = -1; i < width / slab + 1; i++) {
        const own = rolls(place(1, layer, i), 3);
        const top = height * mix(0.13, 0.27, own[0]) + layer * height * 0.05 - wallAt((i + 0.5) * slab) * unit * 0.12;
        poly(ctx, far, [[i * slab, top + own[1] * slab * 0.3], [(i + own[2] * 0.6 + 0.2) * slab, top], [(i + 1.04) * slab, top + own[2] * slab * 0.24], [(i + 1.04) * slab, height * 0.8], [i * slab, height * 0.8]]);
      }
    }
    for (let i = 0; i < Math.round(3 * fine); i++) {
      const own = rolls(place(2, i), 3);
      const s = unit * mix(0.014, 0.022, own[2]);
      const [x, y] = [own[0] * width, height * mix(0.04, 0.17, own[1])];
      line(ctx, lerpColor(ink, haze, night ? 0.75 : 0.2), Math.max(1, s * 0.17), () => {
        ctx.moveTo(x - s, y - s * 0.4);
        ctx.quadraticCurveTo(x - s * 0.4, y - s * 0.8, x, y);
        ctx.quadraticCurveTo(x + s * 0.4, y - s * 0.8, x + s, y - s * 0.4);
      });
    }

    // ── Tiers from the back to the front. The first one is the tallest. ──
    const first = tiers <= 6 ? 1.75 : 1.3;
    const start = height * 0.17;
    const stride = (height * 0.92 - start) / (tiers - 1 + first);
    const lipOf = (tier: number) => (tier === 0 ? start : start + stride * (first + tier - 1));
    const pool = stride * 0.3;
    const fernShare = 0.42 / Math.max(1, tiers / 4) ** 0.7;
    const bridgeTiers = Math.max(1, Math.min(tiers - 1, tiers <= 4 ? 1 : 2));

    for (let tier = 0; tier < tiers; tier++) {
      const near = tiers === 1 ? 1 : tier / (tiers - 1);
      const [lip, foot] = [lipOf(tier), lipOf(tier + 1) - pool];
      const air2 = 0.5 * (1 - near) ** 1.1;
      const rockLit = lerpColor(lerpColor(warm, pale, night ? 0.22 : 0.36), haze, air2);
      const rockMid = lerpColor(lerpColor(warm, ink, night ? 0.3 : 0.14), haze, air2);
      const rockDark = lerpColor(lerpColor(warm, ink, night ? 0.66 : 0.56), haze, air2);
      const leaf = lerpColor(contrastingColor(rockMid, [lerpColor(green, ink, 0.12), lerpColor(green, pale, 0.3), lerpColor(green, ink, 0.5)], 1.25), haze, air2 * 0.7);
      const leafDark = lerpColor(lerpColor(leaf, ink, 0.42), haze, air2 * 0.4);

      // Falls step from side to side on the way down.
      const falls: Fall[] = [];
      for (let j = -gorges; j <= gorges; j++) {
        const own = rolls(place(3, tier, j), 16);
        const way = (tier + j + (scene[3] < 0.5 ? 0 : 1)) % 2 === 0 ? -1 : 1;
        const main = middleOf(j) + way * unit * mix(0.06, 0.2, own[0]);
        const w = unit * (tier === 0 ? 0.2 : 0.165) * fallWidth * mix(0.85, 1.15, own[1]);
        falls.push({ x: main, w, own });
        for (const side of [-1, 1]) {
          const more = rolls(place(4, tier, j, side), 16);
          if (more[0] < 0.3) continue;
          const thin = unit * mix(0.05, 0.085, more[1]) * fallWidth;
          falls.push({ x: main + side * (w * 0.5 + thin * 0.5 + unit * mix(0.09, 0.26, more[2])), w: thin, own: more });
        }
      }

      // Rock columns made of blocks with a bright, a plain and a shaded plane
      const slab = unit * mix(0.105, 0.125, near);
      const plants: (() => void)[] = [];
      for (let i = -1; i < width / slab + 1; i++) {
        const own = rolls(place(5, tier, i), 14);
        const x0 = (i + (tier % 2) * 0.5) * slab;
        const x1 = x0 + slab * mix(1.02, 1.22, own[0]);
        const center = (x0 + x1) / 2;
        const wet = falls.some(({ x, w }) => Math.abs(x - center) < w * 0.5 + slab * 0.42);
        const wall = clamp01((wallAt(center) - (tier === 0 ? 0.26 : 0.4)) / 0.6);
        const level = Math.round(wall * (tier === 0 ? 4.6 : 3.2) + (own[1] * 1.6 - 0.3) * (0.45 + wall)) * 0.085;
        const top = wet ? lip + slab * 0.06 : lip - unit * (Math.max(0, level) * (tiers > 6 ? 0.75 : 1) + mix(0.012, 0.04, own[2]));
        const split = mix(x0, x1, mix(0.5, 0.74, own[3]));
        const chip = slab * mix(0.06, 0.2, own[4]);
        let y = top;
        for (let b = 0; y < foot + pool * 0.3 && b < 14; b++) {
          const roll = (own[5 + (b % 5)] * 3.3 + b * 0.31) % 1;
          const next = Math.min(foot + pool * 0.4, y + slab * mix(0.62, 1.5, roll));
          const out = slab * 0.05 * (b % 2);
          const plain = roll < 0.42 ? rockLit : roll < 0.8 ? lerpColor(rockLit, rockMid, 0.55) : rockMid;
          poly(ctx, plain, [[x0 - out, y + chip * 0.4], [x0 + chip, y], [split, y], [split - out, next + 1], [x0 - out, next + 1]]);
          poly(ctx, roll > 0.7 ? lerpColor(rockDark, rockMid, 0.35) : rockDark, [[split, y], [x1 - chip * 0.6, y], [x1 + out, y + chip], [x1 + out, next + 1], [split - out, next + 1]]);
          if (roll > 0.5) poly(ctx, lerpColor(plain, rockDark, 0.4), [[x0 - out, next + 1], [x0 - out, next - slab * 0.3], [split - out, next + 1]]);
          else poly(ctx, lerpColor(plain, pale, night ? 0.14 : 0.34), [[x0 + chip, y], [split, y], [split - slab * 0.06, y + slab * 0.13], [x0 + chip * 0.8, y + slab * 0.09]]);
          y = next;
        }
        if (wet) continue;
        // Moss on the top, then ferns, trees and vines
        shape(ctx, leaf, () => {
          ctx.moveTo(x0 - slab * 0.05, top + slab * 0.02);
          ctx.quadraticCurveTo(center, top - slab * 0.17, x1 + slab * 0.03, top + slab * 0.03);
          const drips = 5;
          for (let k = drips; k > 0; k--) {
            const [a, c] = [mix(x0, x1, (k - 0.5) / drips), mix(x0 - slab * 0.05, x1, (k - 1) / drips)];
            ctx.quadraticCurveTo(a, top + slab * mix(0.2, 0.46, own[(k * 2) % 14]), c, top + slab * 0.09);
          }
        });
        const s = unit * mix(0.09, 0.14, own[10]) * mix(0.8, 1.15, near);
        const plant = own[11];
        plants.push(() => {
          ctx.save();
          ctx.translate(center, top - slab * 0.02);
          if (plant < fernShare) {
            ctx.scale(s, s);
            drawFern(ctx, leaf, leafDark, 7, own);
          } else if (plant > 0.84 && level > 0.05) {
            ctx.scale(s * 1.5, s * 1.5);
            drawTree(ctx, leaf, leafDark, lerpColor(lerpColor(warm, ink, 0.72), haze, air2), own);
          }
          ctx.restore();
          if (own[12] < 0.4 && level > 0.05) {
            const long = Math.min(foot - top, unit * mix(0.12, 0.24, own[13]));
            for (const k of [0, 1]) {
              ctx.save();
              ctx.translate(mix(x0, x1, 0.25 + k * 0.4), top + slab * 0.1);
              ctx.scale(long * (k ? 0.72 : 1), long * (k ? 0.72 : 1));
              drawVine(ctx, k ? leaf : leafDark, leaf, own);
              ctx.restore();
            }
          }
        });
      }

      // ── The pool in front of this tier ──
      const poolTop = lerpColor(lerpColor(cool, ink, night ? 0.42 : 0.24), haze, air2 * 0.6);
      const poolLow = lerpColor(lerpColor(cool, pale, 0.2), haze, air2 * 0.5);
      const surface = ctx.createLinearGradient(0, foot, 0, foot + pool * 1.1);
      surface.addColorStop(0, poolTop);
      surface.addColorStop(1, poolLow);
      ctx.fillStyle = surface;
      ctx.fillRect(-1, foot, width + 2, height - foot + 2);
      for (const fall of falls) drawFall(ctx, fall, lip, foot, unit, water);
      for (const draw of plants) draw();
      for (const { x, w, own } of falls) {
        for (let k = 0; k < 6; k++) {
          const [r1, r2] = [(own[k] * 3.1) % 1, (own[k + 6] * 2.7) % 1];
          const y = foot + pool * mix(0.24, 0.92, (k + r1) / 6);
          const half = w * mix(0.4, 0.95, r2) * mix(1.1, 0.7, k / 6);
          const cx = x + (r2 - 0.5) * w * 1.3;
          shape(ctx, k % 2 ? water.foam : water.bright, () => {
            ctx.moveTo(cx - half, y);
            ctx.quadraticCurveTo(cx, y - pool * 0.075, cx + half, y);
            ctx.quadraticCurveTo(cx, y + pool * 0.075, cx - half, y);
          });
        }
        drawFoam(ctx, { x, w, own }, foot + pool * 0.08, water);
      }
      // Mist hides the foot of every fall and drifts along the pool.
      for (const { x, w, own } of falls) {
        const puffs = 5;
        for (let k = 0; k < puffs; k++) {
          const [r1, r2] = [(own[k + 2] * 5.7) % 1, (own[k + 8] * 3.9) % 1];
          const size = (w * 0.5 + unit * 0.05) * mix(0.8, 1.5, r1) * mix(0.7, 1.3, mist);
          disc(ctx, withAlpha(water.foam, 0.1 + 0.3 * mist * (1 - k / puffs)), x + (r2 - 0.5) * w * 2.2, foot - pool * mix(-0.05, 0.4, r1) * mix(0.6, 1.5, mist), size * 1.5, size * 0.5);
        }
      }

      // ── The rope bridge hangs in front of a back tier ──
      if (tier === bridgeTiers - 1 || (tiers > 6 && tier % 5 === 3)) {
        for (let j = -gorges; j <= gorges; j++) {
          const own = rolls(place(6, tier, j), 8);
          if (j !== 0 && tiers > 6 && own[0] < 0.45) continue;
          const half = gorge * 0.4;
          const c = middleOf(j);
          const level = foot - unit * 0.12;
          const left: Dot = [c - half, level - unit * mix(0, 0.05, own[1])];
          const right: Dot = [c + half, level - unit * mix(0, 0.05, own[2])];
          const sag = unit * mix(0.07, 0.11, own[3]);
          const at = (t: number, up = 0): Dot => [mix(left[0], right[0], t), mix(left[1], right[1], t) + sag * 4 * t * (1 - t) - up];
          const wood = contrastingColor(rockMid, [lerpColor(ink, warm, 0.16), pale], 1.8);
          const thick = Math.max(1, unit * 0.0045);
          const rail = unit * 0.045;
          for (const [px, side] of [[left, -1], [right, 1]] as const) {
            // Pillars that carry the ends
            const [a, b] = side < 0 ? [px[0] - slab * 1.25, px[0] + slab * 0.12] : [px[0] - slab * 0.12, px[0] + slab * 1.25];
            const cut = mix(a, b, 0.62);
            const bottom = foot + pool * 1.6;
            poly(ctx, rockLit, [[a, px[1] + slab * 0.1], [a + slab * 0.1, px[1]], [cut, px[1]], [cut, bottom], [a - slab * 0.08, bottom]]);
            poly(ctx, rockDark, [[cut, px[1]], [b, px[1] + slab * 0.05], [b + slab * 0.06, bottom], [cut, bottom]]);
            for (let k = 1; k < 5; k++) {
              const y = px[1] + (k / 5) * (bottom - px[1]);
              poly(ctx, lerpColor(rockLit, rockMid, 0.7), [[a - slab * 0.04, y], [cut, y - slab * 0.12], [cut, y + slab * 0.1]]);
            }
            shape(ctx, leaf, () => {
              ctx.moveTo(a - slab * 0.06, px[1] + slab * 0.1);
              ctx.quadraticCurveTo((a + b) / 2, px[1] - slab * 0.12, b + slab * 0.04, px[1] + slab * 0.06);
              ctx.quadraticCurveTo(b - slab * 0.2, px[1] + slab * 0.42, cut, px[1] + slab * 0.16);
              ctx.quadraticCurveTo(a + slab * 0.4, px[1] + slab * 0.5, a - slab * 0.06, px[1] + slab * 0.1);
            });
            box(ctx, wood, px[0] - thick * 1.4, px[1] - rail * 1.3, thick * 2.8, rail * 1.4);
          }
          line(ctx, wood, thick, () => {
            for (const up of [rail, rail * 0.5]) for (let i = 0; i <= 24; i++) (i === 0 ? ctx.moveTo : ctx.lineTo).call(ctx, ...at(i / 24, up * (1 + (i % 24 === 0 ? 0.2 : 0))));
            for (let i = 1; i < 14; i++) {
              ctx.moveTo(...at(i / 14, rail));
              ctx.lineTo(...at(i / 14));
            }
          });
          const walk = mix(0.24, 0.76, own[4]);
          const hikers = own[5] < 0.35 ? 2 : 1;
          for (let k = 0; k < hikers; k++) {
            const [x, y] = at(walk - k * 0.075);
            const s = Math.max(9, unit * 0.086);
            const coat = contrastingColor(rockLit, [colors[Math.floor(own[6 + k] * colors.length) % colors.length], ...colors, ink], 1.7);
            ctx.save();
            ctx.translate(x, y - thick);
            ctx.scale(s, s);
            drawHiker(ctx, coat, contrastingColor(coat, [warm, green, pale, ink], 1.4), contrastingColor(coat, [pale, ink], 1.4), lerpColor(warm, pale, 0.45), ink, own[6] * TAU);
            ctx.restore();
          }
          for (let i = 0; i < 26; i++) {
            const [x, y] = at((i + 0.5) / 26);
            const [nx, ny] = at((i + 0.95) / 26);
            line(ctx, wood, thick * 1.8, () => {
              ctx.moveTo(x, y);
              ctx.lineTo(nx, ny);
            });
          }
        }
      }
    }

    // ── Foreground: round stones and large ferns at the sides ──
    const stones = Math.ceil(width / (unit * 0.2)) + 1;
    const nearLeaf = lerpColor(green, ink, night ? 0.35 : 0.42);
    const nearDark = lerpColor(green, ink, 0.74);
    for (let i = 0; i < stones; i++) {
      const own = rolls(place(7, i), 14);
      const x = (i + own[0] - 0.4) * unit * 0.2;
      const side = wallAt(x);
      const y = height + unit * 0.01;
      if (own[1] < 0.35 + side * 0.4) {
        const r = unit * mix(0.045, 0.085, own[2]);
        const stone = lerpColor(warm, ink, 0.6);
        shape(ctx, stone, () => {
          ctx.moveTo(x - r * 1.3, y);
          ctx.lineTo(x - r, y - r * 0.7);
          ctx.lineTo(x - r * 0.2, y - r * 1.05);
          ctx.lineTo(x + r * 0.8, y - r * 0.75);
          ctx.lineTo(x + r * 1.35, y);
        });
        poly(ctx, lerpColor(stone, pale, 0.28), [[x - r, y - r * 0.7], [x - r * 0.2, y - r * 1.05], [x + r * 0.2, y - r * 0.7], [x - r * 0.5, y - r * 0.4]]);
      }
      if (own[3] < (side > 0.45 ? 0.85 : 0.16)) {
        const s = unit * mix(0.17, 0.27, own[4]) * mix(0.8, 1.15, side);
        ctx.save();
        ctx.translate(x + unit * 0.05, y + s * 0.08);
        ctx.scale(s, s);
        drawFern(ctx, nearLeaf, nearDark, 9, own);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
