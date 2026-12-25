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
  { type: 'slider', key: 'moonSize', label: 'Moon Size', min: 0.6, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ripples', label: 'Water Ripples', min: 0.25, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'reeds', label: 'Reeds', min: 0.25, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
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

type Tint = (color: string) => string;

// ── Things on the lake. The waterline is y = 0. ─────────────────────────────

interface Wear {
  hull: string;
  plank: string;
  rim: string;
  coat: string;
  hat: string;
  skin: string;
  glow: string;
  ink: string;
}

/** Rowing boat about 1 wide that heads to the right, with a rower and a lantern. */
function drawBoat(ctx: Ctx, wear: Wear, tint: Tint) {
  const [hull, plank, rim, coat, hat, skin, glow, ink] = [wear.hull, wear.plank, wear.rim, wear.coat, wear.hat, wear.skin, wear.glow, wear.ink].map(tint);
  // Far oar
  line(ctx, plank, 0.014, () => {
    ctx.moveTo(-0.02, -0.17);
    ctx.lineTo(-0.3, -0.02);
  });
  // Lantern on the bow
  line(ctx, ink, 0.016, () => {
    ctx.moveTo(0.36, -0.13);
    ctx.quadraticCurveTo(0.37, -0.4, 0.44, -0.4);
  });
  box(ctx, ink, 0.408, -0.385, 0.066, 0.02, 0.006);
  box(ctx, glow, 0.415, -0.366, 0.052, 0.072, 0.014);
  box(ctx, ink, 0.408, -0.296, 0.066, 0.017, 0.006);
  // Rower: legs, back that leans into the stroke, arms, head with a hat
  line(ctx, ink, 0.062, () => {
    ctx.moveTo(-0.06, -0.15);
    ctx.quadraticCurveTo(0.03, -0.24, 0.12, -0.14);
  });
  shape(ctx, coat, () => {
    ctx.moveTo(-0.12, -0.1);
    ctx.bezierCurveTo(-0.17, -0.24, -0.13, -0.38, -0.07, -0.41);
    ctx.quadraticCurveTo(0, -0.41, 0.01, -0.33);
    ctx.quadraticCurveTo(0.03, -0.2, 0.02, -0.1);
  });
  line(ctx, coat, 0.05, () => {
    ctx.moveTo(-0.045, -0.355);
    ctx.quadraticCurveTo(0.02, -0.24, 0.12, -0.245);
  });
  disc(ctx, skin, 0.13, -0.243, 0.022);
  disc(ctx, skin, -0.03, -0.462, 0.046, 0.05);
  shape(ctx, hat, () => {
    ctx.moveTo(-0.115, -0.472);
    ctx.quadraticCurveTo(-0.03, -0.496, 0.055, -0.472);
    ctx.quadraticCurveTo(0.02, -0.5, 0.012, -0.535);
    ctx.quadraticCurveTo(-0.03, -0.56, -0.072, -0.535);
    ctx.quadraticCurveTo(-0.08, -0.5, -0.115, -0.472);
  });
  // Hull with a bright rim
  shape(ctx, hull, () => {
    ctx.moveTo(-0.5, -0.17);
    ctx.quadraticCurveTo(0, -0.08, 0.5, -0.2);
    ctx.quadraticCurveTo(0.44, -0.02, 0.33, 0.02);
    ctx.lineTo(-0.36, 0.02);
    ctx.quadraticCurveTo(-0.46, -0.03, -0.5, -0.17);
  });
  shape(ctx, plank, () => {
    ctx.moveTo(-0.475, -0.09);
    ctx.quadraticCurveTo(0, -0.01, 0.463, -0.11);
    ctx.quadraticCurveTo(0.45, -0.075, 0.43, -0.05);
    ctx.quadraticCurveTo(0, 0.02, -0.45, -0.04);
  });
  line(ctx, rim, 0.02, () => {
    ctx.moveTo(-0.5, -0.17);
    ctx.quadraticCurveTo(0, -0.08, 0.5, -0.2);
  });
  // Near oar with its blade in the water
  line(ctx, rim, 0.017, () => {
    ctx.moveTo(0.13, -0.245);
    ctx.lineTo(-0.27, 0.05);
  });
  disc(ctx, rim, -0.3, 0.068, 0.056, 0.02, -0.63);
}

/** Heron of height 1 that stands in the shallows and looks to the right. */
function drawHeron(ctx: Ctx, feather: string, wing: string, dark: string, bill: string, tint: Tint, preen: number) {
  const [body, fold, crest, beak] = [feather, wing, dark, bill].map(tint);
  line(ctx, crest, 0.016, () => {
    ctx.moveTo(-0.02, -0.38);
    ctx.lineTo(0.0, -0.2);
    ctx.lineTo(-0.03, 0.02);
    ctx.moveTo(0.06, -0.38);
    ctx.lineTo(0.09, -0.2);
    ctx.lineTo(0.07, 0.02);
  });
  // Tail and body
  shape(ctx, body, () => {
    ctx.moveTo(-0.3, -0.33);
    ctx.bezierCurveTo(-0.2, -0.5, -0.02, -0.63, 0.13, -0.6);
    ctx.bezierCurveTo(0.24, -0.56, 0.2, -0.4, 0.08, -0.36);
    ctx.quadraticCurveTo(-0.08, -0.32, -0.3, -0.33);
  });
  const [hx, hy] = [0.2 + preen * 0.08, -0.93 + preen * 0.12];
  // S-shaped neck
  line(ctx, body, 0.062, () => {
    ctx.moveTo(0.12, -0.53);
    ctx.bezierCurveTo(0.3, -0.62, 0.02, -0.74, 0.1, -0.88 + preen * 0.08);
    ctx.quadraticCurveTo(0.13, hy - 0.03, hx - 0.02, hy);
  });
  disc(ctx, body, hx, hy, 0.056, 0.042, 0.1);
  poly(ctx, beak, [[hx + 0.03, hy - 0.027], [hx + 0.27, hy + 0.035], [hx + 0.03, hy + 0.028]]);
  shape(ctx, crest, () => {
    ctx.moveTo(hx + 0.045, hy - 0.018);
    ctx.quadraticCurveTo(hx - 0.02, hy - 0.052, hx - 0.07, hy - 0.022);
    ctx.quadraticCurveTo(hx - 0.14, hy + 0.0, hx - 0.21, hy + 0.045);
    ctx.quadraticCurveTo(hx - 0.1, hy + 0.012, hx + 0.045, hy - 0.002);
  });
  shape(ctx, fold, () => {
    ctx.moveTo(-0.34, -0.31);
    ctx.bezierCurveTo(-0.24, -0.47, -0.08, -0.59, 0.07, -0.56);
    ctx.quadraticCurveTo(0.12, -0.46, 0.0, -0.41);
    ctx.quadraticCurveTo(-0.14, -0.36, -0.34, -0.31);
  });
  line(ctx, crest, 0.012, () => {
    for (const k of [0, 1, 2]) {
      ctx.moveTo(-0.02 - k * 0.05, -0.53 + k * 0.045);
      ctx.quadraticCurveTo(-0.13 - k * 0.05, -0.47 + k * 0.045, -0.23 - k * 0.03, -0.375 + k * 0.022);
    }
  });
  // Breast plumes
  line(ctx, body, 0.014, () => {
    for (const k of [0, 1, 2]) {
      ctx.moveTo(0.16 - k * 0.02, -0.52);
      ctx.quadraticCurveTo(0.2 - k * 0.03, -0.42, 0.17 - k * 0.04, -0.33 + k * 0.01);
    }
  });
}

/** Clump of reeds about 1 high with a few cattails. */
function drawReeds(ctx: Ctx, back: string, front: string, head: string, tint: Tint, blades: number, own: readonly number[]) {
  const [b, f, h] = [back, front, head].map(tint);
  for (let i = 0; i < blades; i++) {
    const [r1, r2, r3] = [(own[i % own.length] * 7.7 + i * 0.31) % 1, (own[(i * 5 + 1) % own.length] * 3.9 + i * 0.17) % 1, (own[(i * 3 + 2) % own.length] * 5.3 + i * 0.43) % 1];
    const x = (r1 - 0.5) * mix(0.26, 0.62, Math.min(1, blades / 16));
    const tall = mix(0.55, 1, r2);
    const lean = x * 0.7 + (r3 - 0.5) * 0.3;
    if (i % 3 === 1) {
      const top: Dot = [x + lean * 0.35, -tall];
      line(ctx, b, 0.013, () => {
        ctx.moveTo(x, 0.02);
        ctx.quadraticCurveTo(x, -tall * 0.5, ...top);
      });
      ctx.save();
      ctx.translate(...top);
      ctx.rotate(lean * 0.35);
      box(ctx, h, -0.021, -0.01, 0.042, 0.16, 0.021);
      line(ctx, b, 0.009, () => {
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -0.06);
      });
      ctx.restore();
      continue;
    }
    // Blade that tapers; some tips fold over
    const fold = i % 5 === 0 ? 0.16 : 0;
    const tip: Dot = [x + lean + Math.sign(lean) * fold, -tall + fold * 1.3];
    const half = mix(0.011, 0.018, r3);
    shape(ctx, i % 2 ? b : f, () => {
      ctx.moveTo(x - half, 0.02);
      ctx.bezierCurveTo(x - half, -tall * 0.45, x + lean * 0.5 - half, -tall * (0.9 + fold), ...tip);
      ctx.bezierCurveTo(x + lean * 0.5 + half * 1.2, -tall * (0.86 + fold * 0.6), x + half, -tall * 0.45, x + half, 0.02);
    });
  }
}

/** Lily pad 1 wide that lies flat on the water, with an optional flower. */
function drawPad(ctx: Ctx, leaf: string, rim: string, dark: string, petal: string, heart: string, flower: boolean, turn: number) {
  const cut = turn * TAU;
  const pad = (color: string, dy: number, k: number) =>
    shape(ctx, color, () => {
      ctx.ellipse(0, dy, 0.5 * k, 0.19 * k, 0, cut + 0.24, cut + TAU - 0.24);
      ctx.lineTo(0, dy);
    });
  pad(dark, 0.035, 1);
  pad(rim, 0, 1);
  pad(leaf, 0.012, 0.93);
  line(ctx, rim, 0.014, () => {
    for (let k = 1; k < 6; k++) {
      const a = cut + (k / 6) * TAU;
      ctx.moveTo(0, 0.012);
      ctx.lineTo(Math.cos(a) * 0.36, 0.012 + Math.sin(a) * 0.137);
    }
  });
  if (!flower) return;
  for (const [ring, count, long] of [[0, 7, 0.3], [1, 5, 0.23]] as const) {
    for (let k = 0; k < count; k++) {
      const u = (k / (count - 1)) * 2 - 1;
      const a = -Math.PI / 2 + u * (ring ? 0.75 : 1.32);
      const [tx, ty] = [Math.cos(a) * long, -0.03 + Math.sin(a) * long * 0.95];
      const [nx, ny] = [-Math.sin(a) * 0.055, Math.cos(a) * 0.055];
      shape(ctx, ring ? petal : lerpColor(petal, dark, 0.16 + 0.1 * (k % 2)), () => {
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(tx * 0.55 + nx * 1.5, ty * 0.55 + ny * 1.5, tx, ty);
        ctx.quadraticCurveTo(tx * 0.55 - nx * 1.5, ty * 0.55 - ny * 1.5, 0, 0);
      });
    }
  }
  disc(ctx, heart, 0, -0.045, 0.045, 0.03);
}

// scheme-mode: semantic — a dark bg gives deep night, a light one dusk; the moon and its light take the lightest colour
export const moonlitLakeRipples: PatternGenerator = {
  name: 'moonlit-lake-ripples',
  displayName: 'Moonlit Lake Ripples',
  description:
    'Large moon over a still lake, its light broken into hundreds of flat strokes on the water, with dark hills, a rowing boat with a lantern, a heron among reeds and lily pads, all mirrored in the ripples. Calm, night, nature.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const moonSize = getParam(options, paramDefs, 'moonSize');
    const ripples = getParam(options, paramDefs, 'ripples');
    const reeds = getParam(options, paramDefs, 'reeds');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const fine = granularity ** 0.7;
    const unit = short / fine;
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 12);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, darkest] = [byLight[0], byLight[byLight.length - 1]];
    const ink = contrastRatio(darkest, '#000000') > 2.4 ? lerpColor(darkest, '#000000', 0.5) : darkest;
    const found = withoutColor(withoutColor(byLight, darkest), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.28, 0.45, 0.62].map((t) => lerpColor(ink, pale, t));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const cool = nearestHue(colors, 225);
    const rose = nearestHue(colors, 330);
    const gold = nearestHue(colors, 45);
    const green = nearestHue(colors, 140);
    const skyTop = lerpColor(ink, cool, night ? 0.22 : 0.5);
    const skyLow = night ? lerpColor(lerpColor(ink, cool, 0.72), rose, 0.14) : lerpColor(lerpColor(cool, rose, 0.42), pale, 0.26);
    const moon = lerpColor(pale, gold, 0.12);
    const waterFar = lerpColor(skyLow, ink, 0.14);
    const waterNear = lerpColor(skyTop, ink, 0.34);
    const waterAt = (v: number) => lerpColor(waterFar, waterNear, clamp01(v) ** 0.8);
    const horizon = height * 0.45;
    const depth = height - horizon;

    // ── Sky, stars and the moon ──
    const air = ctx.createLinearGradient(0, 0, 0, horizon);
    air.addColorStop(0, skyTop);
    air.addColorStop(1, skyLow);
    ctx.fillStyle = air;
    ctx.fillRect(-1, -1, width + 2, height + 2);
    const moonR = Math.min(horizon * 0.44, Math.max(unit * 0.155, horizon * 0.2) * moonSize);
    const moonX = width * mix(0.32, 0.68, scene[0]);
    const moonY = Math.max(moonR * 1.12, horizon * mix(0.4, 0.5, scene[1]));
    const stars = Math.round((70 * width * horizon * fine) / (short * short * 0.45));
    for (let i = 0; i < stars; i++) {
      const own = rolls(place(1, i), 4);
      const [x, y] = [own[0] * width, own[1] ** 1.3 * horizon * 0.86];
      if (Math.hypot(x - moonX, y - moonY) < moonR * 1.5) continue;
      const r = Math.max(0.7, unit * mix(0.0016, 0.0042, own[2] ** 3));
      const color = lerpColor(lerpColor(skyTop, skyLow, y / horizon), pale, mix(0.5, 0.95, own[3]));
      if (own[2] > 0.93) {
        const s = r * 3.6;
        shape(ctx, color, () => {
          for (let k = 0; k < 8; k++) {
            const a = (k / 8) * TAU;
            ctx.lineTo(x + Math.cos(a) * s * (k % 2 ? 0.2 : 1), y + Math.sin(a) * s * (k % 2 ? 0.2 : 1));
          }
        });
      } else disc(ctx, color, x, y, r);
    }
    for (const [k, alpha] of [[1.75, 0.08], [1.42, 0.13], [1.17, 0.22]]) disc(ctx, withAlpha(moon, alpha), moonX, moonY, moonR * k);
    disc(ctx, moon, moonX, moonY, moonR);
    ctx.save();
    ctx.beginPath();
    ctx.arc(moonX, moonY, moonR, 0, TAU);
    ctx.clip();
    const sea = lerpColor(moon, lerpColor(cool, gold, 0.4), 0.22);
    for (const [dx, dy, r] of [[-0.36, -0.3, 0.3], [-0.1, -0.5, 0.2], [0.1, -0.16, 0.2], [-0.46, 0.12, 0.17], [0.42, 0.3, 0.24], [0.2, 0.52, 0.14], [0.5, -0.34, 0.11], [-0.18, 0.56, 0.1]]) {
      disc(ctx, sea, moonX + dx * moonR, moonY + dy * moonR, r * moonR, r * moonR * 0.86, dx);
    }
    ctx.restore();
    const lens = (x: number, y: number, half: number, thick: number) => {
      ctx.moveTo(x - half, y);
      ctx.quadraticCurveTo(x, y - thick, x + half, y);
      ctx.quadraticCurveTo(x, y + thick, x - half, y);
    };
    // Thin clouds, some of them in front of the moon
    const clouds = Math.round(5 * fine * Math.max(1, width / height));
    for (let i = 0; i < clouds; i++) {
      const own = rolls(place(2, i), 6);
      const y = i < 2 ? moonY + moonR * mix(-0.1, 0.95, own[1]) : horizon * mix(0.12, 0.86, own[1]);
      const x = i < 2 ? moonX + (own[0] - 0.5) * moonR * 2.6 : own[0] * width;
      const half = unit * mix(0.1, 0.24, own[2]);
      ctx.fillStyle = lerpColor(lerpColor(skyTop, skyLow, y / horizon), pale, night ? 0.2 : 0.34);
      ctx.beginPath();
      lens(x, y, half, unit * 0.017);
      lens(x + half * (own[3] - 0.5) * 1.3, y + unit * 0.0135, half * 0.66, unit * 0.012);
      lens(x - half * (own[4] - 0.5) * 1.2, y - unit * 0.012, half * 0.5, unit * 0.01);
      ctx.fill();
    }

    // ── The lake ──
    const lake = ctx.createLinearGradient(0, horizon, 0, height);
    lake.addColorStop(0, waterFar);
    lake.addColorStop(0.55, waterAt(0.55));
    lake.addColorStop(1, waterNear);
    ctx.fillStyle = lake;
    ctx.fillRect(-1, horizon, width + 2, depth + 2);

    /** Draws upside down below `y0`, in strips that slide to the left and right. */
    const mirrored = (y0: number, reach: number, slide: number, first: number, draw: () => void) => {
      for (const phase of [0, 1]) {
        ctx.save();
        ctx.beginPath();
        let [y, h] = [y0, first];
        for (let i = 0; y < y0 + reach; i++) {
          if (i % 2 === phase) ctx.rect(-10, y, width + 20, h * 0.84);
          y += h;
          h *= 1.09;
        }
        ctx.clip();
        ctx.translate(phase ? slide : -slide, y0 * 2);
        ctx.scale(1, -1);
        draw();
        ctx.restore();
      }
    };

    // ── Hills with their mirror images ──
    const hillStep = unit * 0.02;
    const drawHills = (tint: Tint, broken = false) => {
      for (const layer of [0, 1, 2]) {
        const w = rolls(place(3, layer), 6);
        const span = unit * [1.25, 0.95, 0.7][layer];
        const tall = Math.min(horizon * 0.62, unit * 0.27) * [0.82, 0.62, 0.3][layer];
        const color = lerpColor(lerpColor(cool, ink, [0.42, 0.66, 0.9][layer]), skyLow, [0.42, 0.16, 0][layer]);
        ctx.fillStyle = tint(color);
        ctx.beginPath();
        ctx.moveTo(-5, horizon + 1);
        for (let i = 0; i * hillStep <= width + hillStep; i++) {
          const x = i * hillStep;
          const u = (x - width / 2) / span;
          const wave = 0.5 + 0.27 * Math.sin(u * TAU * 0.62 + w[0] * TAU) + 0.16 * Math.sin(u * TAU * 1.37 + w[1] * TAU) + 0.07 * Math.sin(u * TAU * 3.1 + w[2] * TAU);
          const y = horizon - tall * clamp01(wave);
          if (layer === 0 || broken) {
            ctx.lineTo(x, y);
            continue;
          }
          // Tree tops along the nearer ridges
          const own = rolls(place(4, layer, i), 2);
          const tree = own[0] < (layer === 1 ? 0.7 : 0.82) ? unit * mix(0.014, 0.042, own[1]) * (layer === 1 ? 0.7 : 1.15) : unit * 0.004;
          ctx.lineTo(x - hillStep * 0.5, y);
          ctx.lineTo(x - hillStep * 0.24, y - tree * 0.4);
          ctx.lineTo(x - hillStep * 0.32, y - tree * 0.4);
          ctx.lineTo(x, y - tree);
          ctx.lineTo(x + hillStep * 0.32, y - tree * 0.4);
          ctx.lineTo(x + hillStep * 0.24, y - tree * 0.4);
        }
        ctx.lineTo(width + 5, horizon + 1);
        ctx.closePath();
        ctx.fill();
      }
      // Small houses with lit windows
      const homes = Math.max(1, Math.round(width / (unit * 1.1)));
      for (let i = 0; i < homes; i++) {
        const own = rolls(place(5, i), 3);
        const [x, s] = [((i + mix(0.1, 0.9, own[0])) * width) / homes, unit * 0.052];
        const wall = tint(lerpColor(ink, cool, 0.55));
        box(ctx, wall, x - s * 0.7, horizon - s * 0.62, s * 1.4, s * 0.66);
        poly(ctx, tint(lerpColor(cool, pale, 0.34)), [[x - s * 0.92, horizon - s * 0.56], [x - s * 0.5, horizon - s * 1.08], [x + s * 0.5, horizon - s * 1.08], [x + s * 0.92, horizon - s * 0.56]]);
        for (const d of [-0.36, 0.14]) box(ctx, tint(gold), x + d * s, horizon - s * 0.44, s * 0.22, s * 0.24);
      }
    };
    drawHills((color) => color);
    const toWater = (color: string) => lerpColor(color, waterAt(0.25), 0.36);
    mirrored(horizon, unit * 0.36, unit * 0.005, Math.max(1.6, unit * 0.007), () => drawHills(toWater, true));

    // ── Ripples over the whole lake ──
    const near = (y: number) => clamp01((y - horizon) / depth);
    const size = (v: number) => mix(0.24, 1, v);
    const dashes = Math.round(((210 * width) / short) * ripples ** 1.3 * fine ** 1.4);
    for (const tone of [0, 1]) {
      for (let i = 0; i < dashes; i++) {
        const own = rolls(place(6, tone, i), 4);
        const v = own[1] ** 1.25;
        const y = mix(horizon, height, v) + 2;
        const half = unit * mix(0.03, 0.1, own[2]) * size(v);
        ctx.fillStyle = lerpColor(waterAt(v), tone ? lerpColor(skyLow, pale, 0.3) : ink, tone ? 0.3 : 0.34);
        ctx.beginPath();
        lens(own[0] * width, y, half, Math.max(0.8, half * 0.12));
        ctx.fill();
      }
    }

    // ── The path of light: flat strokes that grow and spread toward the viewer ──
    const bands = Math.round(mix(8, 40, ripples) * fine ** 0.8);
    for (let i = 0; i < bands; i++) {
      const v = ((i + 0.6) / bands) ** 1.35;
      const own = rolls(place(7, i), 4);
      const y = mix(horizon, height, v);
      const gap = (depth * 1.35 * ((i + 1) / bands) ** 0.35) / bands;
      // Close to the shore the strokes still build the round shape of the moon.
      const spread = moonR * mix(0.62, 1.9, v ** 0.9);
      const thick = Math.max(1, Math.min(gap * 1.05, unit * mix(0.056, 0.024, ripples) * size(v)));
      const middle = moonX + (own[0] - 0.5) * moonR * 0.35 * v;
      const strokes = 11;
      for (let k = 0; k < strokes; k++) {
        const roll = rolls(place(8, i, k), 5);
        const u = roll[0] * 2 - 1;
        const off = Math.sign(u) * Math.abs(u) ** 1.35;
        const inner = 1 - Math.abs(off);
        const half = spread * mix(0.1, 0.42, roll[1]) * mix(0.45, 1.1, inner);
        const color = lerpColor(waterAt(v), inner > 0.42 ? moon : lerpColor(moon, gold, 0.45), mix(0.5, 1, inner ** 0.7) * (roll[2] < 0.2 ? 0.6 : 1));
        ctx.fillStyle = color;
        ctx.beginPath();
        lens(middle + off * spread, y + (roll[3] - 0.5) * gap * 1.15, half, thick * mix(0.45, 1, roll[4]) * mix(0.55, 1, inner));
        ctx.fill();
      }
    }

    // ── Boats, herons, reeds and lily pads, cell by cell ──
    const cols = Math.max(1, Math.round(width / (unit * 1.75)));
    const rows = Math.max(1, Math.round(depth / (unit * 0.56)));
    const cellW = width / cols;
    const reedShare = reeds / Math.max(1, Math.min(rows, cols)) ** 0.8;
    const wears = colors.filter((color) => contrastRatio(color, waterAt(0.4)) >= 1.5);
    const coats = wears.length > 0 ? wears : [pale];
    const ring = (x: number, y: number, half: number, v: number, count: number) => {
      for (let k = 0; k < count; k++) {
        line(ctx, withAlpha(lerpColor(skyLow, pale, 0.55), 0.75 - k * 0.2), Math.max(0.8, unit * 0.0032 * size(v)), () => ctx.ellipse(x, y, half * (1 + k * 0.42), half * (0.2 + k * 0.075), 0, 0.2 + k * 0.3, Math.PI - 0.15 - k * 0.2));
      }
    };
    interface Piece {
      y: number;
      draw: () => void;
    }
    const pieces: Piece[] = [];
    for (let row = 0; row < rows; row++) {
      const stagger = cols > 1 ? (row % 2) * 0.5 : 0;
      for (let col = cols > 1 ? -1 : 0; col < cols; col++) {
        const own = rolls(place(9, row, col), 16);
        const side = own[0] < 0.5 ? -1 : 1;
        const at = (t: number, v: number): readonly [number, number, number] => {
          const deep = (row + v) / rows;
          const k = mix(0.62, 1, rows === 1 ? v : deep * 0.75 + v * 0.25);
          return [(col + 0.5 + t * 0.5 + stagger) * cellW, mix(horizon, height, deep), k * unit];
        };

        // Boat on the side that has no heron
        const [bx, by, bk] = at(-side * mix(0.24, 0.62, own[1]), mix(0.26, 0.36, own[2]));
        const boat = bk * 0.42;
        const coat = pick(coats, own[3]);
        const wear: Wear = {
          hull: contrastingColor(waterAt(near(by)), [lerpColor(nearestHue(colors, 15), ink, 0.42), lerpColor(ink, cool, 0.25), lerpColor(cool, pale, 0.4)], 1.3),
          plank: lerpColor(nearestHue(colors, 15), ink, 0.66),
          rim: lerpColor(moon, gold, 0.25),
          coat,
          hat: contrastingColor(coat, [lerpColor(gold, pale, 0.4), pale, ink], 1.5),
          skin: lerpColor(nearestHue(colors, 25), pale, 0.4),
          glow: lerpColor(gold, pale, 0.3),
          ink,
        };
        const heading = own[4] < 0.5 ? -1 : 1;
        if (row === 0 || own[5] < 0.7) {
          pieces.push({
            y: by,
            draw: () => {
              const hull = (tint: Tint) => {
                ctx.save();
                ctx.translate(bx, by);
                ctx.scale(boat * heading, boat);
                drawBoat(ctx, wear, tint);
                ctx.restore();
              };
              mirrored(by, boat * 0.62, boat * 0.018, Math.max(1.6, boat * 0.026), () => hull((color) => lerpColor(color, waterAt(near(by)), 0.42)));
              disc(ctx, withAlpha(wear.glow, 0.2), bx + heading * boat * 0.44, by - boat * 0.33, boat * 0.15);
              hull((color) => color);
              ring(bx, by + boat * 0.02, boat * 0.5, near(by), 2);
              // Lantern light on the water
              for (let k = 0; k < 6; k++) {
                ctx.fillStyle = withAlpha(wear.glow, 0.85 - k * 0.11);
                ctx.beginPath();
                lens(bx + heading * boat * (0.44 + (own[k + 6] - 0.5) * 0.07), by + boat * (0.13 + k * 0.066), boat * (0.05 + 0.018 * own[k + 7]), boat * 0.016);
                ctx.fill();
              }
            },
          });
        }

        // Heron in the shallows
        const [hx0, hy, hk] = at(side * mix(0.36, 0.56, own[7]), mix(0.5, 0.6, own[8]));
        // A pale heron would get lost in the path of light.
        const clear = moonR * 1.1 + hk * 0.1;
        const hx = Math.abs(hx0 - moonX) < clear ? moonX + (hx0 < moonX ? -clear : clear) : hx0;
        const heron = hk * 0.4;
        const [feather, wing] = [lerpColor(lerpColor(cool, pale, 0.78), pale, 0.3), lerpColor(cool, pale, 0.46)];
        const look = own[9] < 0.6 ? -side : side;
        if (row === 0 || own[10] < 0.75) {
          pieces.push({
            y: hy,
            draw: () => {
              const bird = (tint: Tint) => {
                ctx.save();
                ctx.translate(hx, hy);
                ctx.scale(heron * look, heron);
                drawHeron(ctx, feather, wing, lerpColor(ink, cool, 0.15), lerpColor(gold, nearestHue(colors, 20), 0.4), tint, own[11] < 0.5 ? 0 : 1);
                ctx.restore();
              };
              mirrored(hy, heron * 1.02, heron * 0.014, Math.max(1.6, heron * 0.02), () => bird((color) => lerpColor(color, waterAt(near(hy)), 0.5)));
              bird((color) => color);
              ring(hx + look * heron * 0.02, hy, heron * 0.12, near(hy), 3);
            },
          });
        }

        // Reeds frame the cell
        const clumps = 7;
        for (let k = 0; k < clumps; k++) {
          const mine = rolls(place(10, row, col, k), 14);
          if (mine[0] > (k > 1 ? reedShare : rows > 1 ? 0.35 + reeds * 0.6 : 1)) continue;
          const edge = k % 2 ? side : -side;
          const [rx, ry, rk] = at(edge * mix(0.74, 1.05, mine[1]), k < 2 ? mix(0.8, 0.9, mine[2]) : mix(0.42, 0.92, mine[2]));
          const tall = rk * mix(0.36, 0.56, mine[3]) * mix(0.82, 1.14, reeds);
          const blades = Math.round(mix(7, 19, reeds) * mix(0.75, 1.15, mine[4]));
          const flip = mine[5] < 0.5 ? -1 : 1;
          const leafTone = lerpColor(ink, green, night ? 0.4 : 0.34);
          const lit = contrastingColor(waterAt(near(ry)), [lerpColor(green, ink, 0.16), lerpColor(green, pale, 0.3)], 1.5);
          pieces.push({
            y: ry,
            draw: () => {
              const clump = (tint: Tint) => {
                ctx.save();
                ctx.translate(rx, ry);
                ctx.scale(tall * flip, tall);
                drawReeds(ctx, leafTone, lit, lerpColor(nearestHue(colors, 20), ink, 0.3), tint, blades, mine);
                ctx.restore();
              };
              mirrored(ry, Math.min(tall, height - ry + 4), tall * 0.012, Math.max(1.8, tall * 0.02), () => clump((color) => lerpColor(color, waterAt(near(ry)), 0.55)));
              clump((color) => color);
              ring(rx, ry, tall * 0.2, near(ry), 2);
            },
          });
        }

        // Lily pads drift in groups
        for (let k = 0; k < 11; k++) {
          const mine = rolls(place(11, row, col, k), 6);
          const nest = k < 6 ? side * 0.42 : -side * 0.46;
          const [px, py, pk] = at(nest + (mine[0] - 0.5) * 0.62, clamp01((k < 6 ? 0.82 : 0.68) + (mine[1] - 0.5) * 0.3));
          const pad = pk * mix(0.085, 0.13, mine[2]);
          const leaf = contrastingColor(waterAt(near(py)), [lerpColor(green, ink, 0.3), lerpColor(green, ink, 0.1), lerpColor(green, pale, 0.25)], 1.35);
          const petal = contrastingColor(leaf, [lerpColor(mine[3] < 0.6 ? rose : pale, pale, 0.45), pale], 1.8);
          pieces.push({
            y: py,
            draw: () => {
              ctx.save();
              ctx.translate(px, py);
              ctx.scale(pad, pad);
              drawPad(ctx, leaf, lerpColor(leaf, pale, 0.4), lerpColor(waterAt(near(py)), ink, 0.6), petal, gold, mine[4] < 0.36, mine[5]);
              ctx.restore();
            },
          });
        }
      }
    }
    pieces.sort((p, q) => p.y - q.y);
    for (const { draw } of pieces) draw();
    ctx.restore();
  },
};
