import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, nearestHue, tossLayout, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bergSize', label: 'Iceberg Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'waterDepth', label: 'Water Depth', min: 0.68, max: 0.86, step: 0.01, defaultValue: 0.79 },
  { type: 'slider', key: 'sealife', label: 'Sea Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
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

interface Vertex extends Point {
  z: number;
}

/** How much light a facet catches, 0 to 1. The light comes from above, `sun` is its side. */
function facetLight(a: Vertex, b: Vertex, c: Vertex, sun: number): number {
  const [ux, uy, uz] = [b.x - a.x, b.y - a.y, b.z - a.z];
  const [vx, vy, vz] = [c.x - a.x, c.y - a.y, c.z - a.z];
  let [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const length = Math.hypot(nx, ny, nz) || 1;
  if (nz < 0) [nx, ny, nz] = [-nx, -ny, -nz];
  return clamp01(0.42 + (nx * sun * 0.62 - ny * 0.42 + nz * 0.18) / length);
}

/** Paint a net of corners as flat ice faces. `split` picks the diagonal and which quads stay whole. */
function drawFacets(ctx: Ctx, net: readonly Vertex[][], split: Rand, sun: number, colorOf: (light: number, at: Vertex) => string) {
  ctx.lineWidth = 0.8;
  ctx.lineJoin = 'round';
  const face = (corners: readonly Vertex[], light: number) => {
    const middle = corners.reduce((sum, corner) => ({ x: sum.x + corner.x / corners.length, y: sum.y + corner.y / corners.length, z: 0 }), { x: 0, y: 0, z: 0 });
    const color = colorOf(light, middle);
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (const { x, y } of corners) ctx.lineTo(x, y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  };
  for (let j = 0; j + 1 < net.length; j++) {
    for (let i = 0; i + 1 < net[j].length; i++) {
      const [a, b, c, d] = [net[j][i], net[j][i + 1], net[j + 1][i + 1], net[j + 1][i]];
      const roll = split();
      if (roll < 0.3) face([a, b, c, d], (facetLight(a, b, c, sun) + facetLight(a, c, d, sun)) / 2);
      else if (roll < 0.65) {
        face([a, b, c], facetLight(a, b, c, sun));
        face([a, c, d], facetLight(a, c, d, sun));
      } else {
        face([a, b, d], facetLight(a, b, d, sun));
        face([b, c, d], facetLight(b, c, d, sun));
      }
    }
  }
}

interface Coat {
  back: string;
  belly: string;
  line: string;
  beak: string;
}

// ── Animals: about 1 long, heading right, centred on the origin ─────────────

function drawWhale(ctx: Ctx, { back, belly, line: ink }: Coat) {
  // Far flipper and tail
  shape(ctx, lerpColor(back, ink, 0.3), () => {
    ctx.moveTo(0.16, 0.08);
    ctx.quadraticCurveTo(0.14, 0.26, 0.0, 0.32);
    ctx.quadraticCurveTo(0.0, 0.18, 0.06, 0.08);
  });
  const body = () => {
    ctx.moveTo(0.52, 0.03);
    ctx.bezierCurveTo(0.5, -0.09, 0.32, -0.16, 0.12, -0.17);
    ctx.bezierCurveTo(-0.02, -0.18, -0.08, -0.16, -0.13, -0.15);
    ctx.quadraticCurveTo(-0.17, -0.2, -0.22, -0.185);
    ctx.quadraticCurveTo(-0.2, -0.15, -0.22, -0.125);
    ctx.bezierCurveTo(-0.31, -0.09, -0.38, -0.08, -0.43, -0.095);
    ctx.quadraticCurveTo(-0.48, -0.2, -0.6, -0.22);
    ctx.quadraticCurveTo(-0.6, -0.13, -0.52, -0.075);
    ctx.quadraticCurveTo(-0.6, -0.03, -0.62, 0.07);
    ctx.quadraticCurveTo(-0.5, 0.06, -0.425, -0.035);
    ctx.bezierCurveTo(-0.3, 0.02, -0.18, 0.12, 0.02, 0.15);
    ctx.bezierCurveTo(0.24, 0.18, 0.46, 0.16, 0.52, 0.03);
  };
  shape(ctx, back, body);
  ctx.save();
  ctx.beginPath();
  body();
  ctx.clip();
  shape(ctx, belly, () => {
    ctx.moveTo(0.54, 0.035);
    ctx.bezierCurveTo(0.4, 0.02, 0.34, 0.06, 0.22, 0.055);
    ctx.bezierCurveTo(0.06, 0.05, -0.1, 0.12, -0.24, 0.05);
    ctx.lineTo(-0.1, 0.3);
    ctx.lineTo(0.56, 0.3);
  });
  line(ctx, lerpColor(belly, back, 0.5), 0.008, () => {
    for (let i = 0; i < 6; i++) {
      ctx.moveTo(0.52 - i * 0.012, 0.055 + i * 0.018);
      ctx.bezierCurveTo(0.36, 0.05 + i * 0.022, 0.2, 0.075 + i * 0.018, 0.0 - i * 0.01, 0.09 + i * 0.016);
    }
  });
  ctx.restore();
  shape(ctx, lerpColor(back, belly, 0.14), () => {
    ctx.moveTo(0.2, 0.05);
    ctx.bezierCurveTo(0.2, 0.16, 0.12, 0.28, -0.04, 0.36);
    ctx.quadraticCurveTo(-0.06, 0.2, 0.08, 0.05);
  });
  disc(ctx, contrastingColor(back, [belly, ink], 1.6), 0.31, 0.005, 0.012);
  line(ctx, lerpColor(back, belly, 0.5), 0.007, () => {
    ctx.moveTo(0.515, 0.025);
    ctx.quadraticCurveTo(0.4, 0.0, 0.345, 0.04);
  });
}

function drawSeal(ctx: Ctx, { back, belly, line: ink }: Coat) {
  shape(ctx, lerpColor(back, ink, 0.3), () => {
    ctx.moveTo(-0.38, 0.0);
    ctx.quadraticCurveTo(-0.52, -0.1, -0.6, -0.1);
    ctx.quadraticCurveTo(-0.52, 0.0, -0.44, 0.02);
    ctx.quadraticCurveTo(-0.52, 0.06, -0.58, 0.14);
    ctx.quadraticCurveTo(-0.44, 0.12, -0.36, 0.05);
  });
  const body = () => {
    ctx.moveTo(0.5, -0.05);
    ctx.bezierCurveTo(0.48, -0.13, 0.4, -0.17, 0.31, -0.15);
    ctx.bezierCurveTo(0.2, -0.12, 0.12, -0.16, -0.02, -0.15);
    ctx.bezierCurveTo(-0.2, -0.13, -0.34, -0.05, -0.42, 0.01);
    ctx.bezierCurveTo(-0.3, 0.1, -0.1, 0.17, 0.1, 0.13);
    ctx.bezierCurveTo(0.24, 0.1, 0.32, 0.03, 0.42, 0.01);
    ctx.quadraticCurveTo(0.5, 0.0, 0.5, -0.05);
  };
  shape(ctx, back, body);
  ctx.save();
  ctx.beginPath();
  body();
  ctx.clip();
  shape(ctx, belly, () => {
    ctx.moveTo(0.4, 0.02);
    ctx.quadraticCurveTo(0.1, 0.03, -0.3, 0.05);
    ctx.lineTo(0, 0.3);
    ctx.lineTo(0.4, 0.2);
  });
  for (const [x, y, r] of [[-0.14, -0.08, 0.02], [0.0, -0.1, 0.016], [0.1, -0.06, 0.022], [-0.05, -0.03, 0.017], [-0.24, -0.02, 0.017]]) disc(ctx, lerpColor(back, ink, 0.35), x, y, r);
  ctx.restore();
  shape(ctx, lerpColor(back, ink, 0.3), () => {
    ctx.moveTo(0.16, 0.05);
    ctx.quadraticCurveTo(0.13, 0.2, -0.02, 0.27);
    ctx.quadraticCurveTo(-0.02, 0.14, 0.05, 0.06);
  });
  disc(ctx, ink, 0.39, -0.085, 0.016);
  disc(ctx, ink, 0.495, -0.065, 0.016);
}

function drawDiver(ctx: Ctx, { back, belly, beak }: Coat) {
  shape(ctx, beak, () => {
    ctx.moveTo(-0.4, -0.04);
    ctx.lineTo(-0.54, -0.07);
    ctx.lineTo(-0.5, 0.0);
    ctx.lineTo(-0.54, 0.06);
    ctx.lineTo(-0.4, 0.04);
  });
  shape(ctx, back, () => {
    ctx.moveTo(0.36, -0.06);
    ctx.bezierCurveTo(0.3, -0.18, 0.18, -0.17, 0.12, -0.14);
    ctx.bezierCurveTo(-0.1, -0.24, -0.32, -0.12, -0.46, 0.0);
    ctx.bezierCurveTo(-0.3, 0.14, -0.1, 0.2, 0.12, 0.1);
    ctx.bezierCurveTo(0.24, 0.1, 0.34, 0.06, 0.36, -0.06);
  });
  shape(ctx, belly, () => {
    ctx.moveTo(0.18, 0.02);
    ctx.bezierCurveTo(0.0, -0.02, -0.2, 0.0, -0.4, 0.03);
    ctx.bezierCurveTo(-0.24, 0.13, -0.04, 0.16, 0.12, 0.09);
  });
  disc(ctx, belly, 0.25, 0.0, 0.05, 0.035, -0.4);
  shape(ctx, beak, () => {
    ctx.moveTo(0.34, -0.09);
    ctx.lineTo(0.52, -0.02);
    ctx.lineTo(0.34, 0.0);
  });
  shape(ctx, lerpColor(back, belly, 0.18), () => {
    ctx.moveTo(0.1, -0.08);
    ctx.bezierCurveTo(0.02, -0.26, -0.12, -0.36, -0.24, -0.38);
    ctx.quadraticCurveTo(-0.2, -0.18, -0.08, -0.06);
  });
}

/** Stands on the origin, 1 high. */
function drawPenguin(ctx: Ctx, { back, belly, beak }: Coat, wave: boolean) {
  for (const x of [-0.12, 0.1]) disc(ctx, beak, x, -0.015, 0.11, 0.04);
  shape(ctx, back, () => {
    ctx.moveTo(-0.27, -0.06);
    ctx.bezierCurveTo(-0.34, -0.4, -0.24, -0.6, -0.17, -0.7);
    ctx.bezierCurveTo(-0.2, -0.95, -0.08, -1.0, 0.02, -1.0);
    ctx.bezierCurveTo(0.14, -1.0, 0.22, -0.92, 0.18, -0.7);
    ctx.bezierCurveTo(0.26, -0.6, 0.34, -0.4, 0.27, -0.06);
    ctx.quadraticCurveTo(0, 0.02, -0.27, -0.06);
  });
  shape(ctx, belly, () => {
    ctx.moveTo(-0.13, -0.07);
    ctx.bezierCurveTo(-0.22, -0.3, -0.16, -0.58, 0.02, -0.62);
    ctx.bezierCurveTo(0.2, -0.58, 0.26, -0.3, 0.17, -0.07);
    ctx.quadraticCurveTo(0, 0.0, -0.13, -0.07);
  });
  disc(ctx, belly, 0.08, -0.8, 0.08, 0.1);
  shape(ctx, beak, () => {
    ctx.moveTo(0.12, -0.87);
    ctx.lineTo(0.36, -0.79);
    ctx.lineTo(0.13, -0.75);
  });
  disc(ctx, back, 0.09, -0.85, 0.028);
  line(ctx, back, 0.09, () => {
    ctx.moveTo(-0.22, -0.56);
    ctx.quadraticCurveTo(-0.38, -0.45, wave ? -0.46 : -0.36, wave ? -0.62 : -0.22);
    ctx.moveTo(0.23, -0.55);
    ctx.quadraticCurveTo(0.36, -0.42, wave ? 0.46 : 0.34, wave ? -0.6 : -0.22);
  });
}

/** Seal at rest on the ice: the belly lies on y = 0. */
function drawRestingSeal(ctx: Ctx, { back, belly, line: ink }: Coat) {
  shape(ctx, back, () => {
    ctx.moveTo(-0.62, -0.02);
    ctx.lineTo(-0.72, -0.16);
    ctx.quadraticCurveTo(-0.58, -0.12, -0.5, -0.1);
    ctx.bezierCurveTo(-0.3, -0.24, 0.02, -0.32, 0.16, -0.34);
    ctx.bezierCurveTo(0.2, -0.46, 0.26, -0.56, 0.37, -0.55);
    ctx.quadraticCurveTo(0.5, -0.53, 0.52, -0.43);
    ctx.quadraticCurveTo(0.44, -0.36, 0.42, -0.24);
    ctx.quadraticCurveTo(0.44, -0.08, 0.36, 0);
    ctx.lineTo(-0.5, 0);
  });
  shape(ctx, belly, () => {
    ctx.moveTo(0.41, -0.32);
    ctx.quadraticCurveTo(0.44, -0.08, 0.36, 0);
    ctx.lineTo(-0.2, 0);
    ctx.quadraticCurveTo(0.24, -0.06, 0.41, -0.32);
  });
  shape(ctx, lerpColor(back, ink, 0.3), () => {
    ctx.moveTo(0.16, -0.14);
    ctx.quadraticCurveTo(0.24, -0.02, 0.4, 0.02);
    ctx.lineTo(0.14, 0.02);
    ctx.quadraticCurveTo(0.08, -0.06, 0.08, -0.13);
  });
  disc(ctx, ink, 0.4, -0.46, 0.022);
  disc(ctx, ink, 0.515, -0.44, 0.022);
}

/** Red boat of length 2; the waterline is y = 0. */
function drawBoat(ctx: Ctx, c: { hull: string; pale: string; ink: string; coat: string; window: string }) {
  line(ctx, c.ink, 0.05, () => {
    ctx.moveTo(0.18, -0.6);
    ctx.lineTo(0.18, -1.36);
    ctx.moveTo(-0.02, -1.1);
    ctx.lineTo(0.38, -1.1);
  });
  poly(ctx, c.hull, [[0.18, -1.36], [0.52, -1.27], [0.18, -1.17]]);
  box(ctx, c.pale, -0.32, -0.78, 0.68, 0.5, 0.05);
  box(ctx, c.ink, -0.4, -0.86, 0.84, 0.11, 0.04);
  for (const x of [-0.22, 0.08]) box(ctx, c.window, x, -0.66, 0.2, 0.2, 0.03);
  // Somebody at the bow
  box(ctx, c.coat, 0.54, -0.6, 0.18, 0.34, 0.07);
  disc(ctx, c.pale, 0.63, -0.68, 0.085);
  disc(ctx, c.ink, 0.63, -0.735, 0.085, 0.05);
  shape(ctx, c.hull, () => {
    ctx.moveTo(-0.98, -0.32);
    ctx.lineTo(0.9, -0.32);
    ctx.quadraticCurveTo(1.08, -0.4, 1.16, -0.46);
    ctx.quadraticCurveTo(1.0, 0.0, 0.7, 0.2);
    ctx.lineTo(-0.74, 0.2);
    ctx.quadraticCurveTo(-0.96, 0.0, -0.98, -0.32);
  });
  line(ctx, c.pale, 0.05, () => {
    ctx.moveTo(-0.95, -0.2);
    ctx.lineTo(1.03, -0.22);
  });
}

// scheme-mode: semantic — cool foregrounds tint the sea, the lightest colour is the ice in the air
export const icebergUndersides: PatternGenerator = {
  name: 'iceberg-undersides',
  displayName: 'Iceberg Undersides',
  description:
    'Icebergs with small bright tips above one water line and enormous faceted bodies below it, crossed by shafts of light, with a whale, seals, diving penguins and a small red boat. Arctic, ocean, polar, hidden depth.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bergSize = getParam(options, paramDefs, 'bergSize');
    const waterDepth = getParam(options, paramDefs, 'waterDepth');
    const sealife = getParam(options, paramDefs, 'sealife');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const fine = granularity ** 0.7;
    const unit = short / fine;
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 10);
    const sun = scene[0] < 0.5 ? -1 : 1;

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, ink), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.28, 0.45, 0.62].map((t) => lerpColor(ink, pale, t));
    const cool = nearestHue(colors, 205);
    const warm = nearestHue(colors, 32);
    const red = nearestHue(colors, 6);
    const surface = lerpColor(cool, pale, 0.3);
    const abyss = lerpColor(cool, ink, 0.62);
    const seaAt = (v: number) => (v < 0.4 ? lerpColor(surface, cool, v / 0.4) : lerpColor(cool, abyss, (v - 0.4) / 0.6));
    const sky = lerpColor(lerpColor(pale, cool, 0.24), warm, 0.1);
    const skyLow = lerpColor(lerpColor(pale, warm, 0.3), cool, 0.05);
    const iceDark = lerpColor(lerpColor(cool, ink, 0.14), pale, 0.3);
    const iceMid = lerpColor(cool, pale, 0.66);
    const airIce = (light: number) => (light < 0.5 ? lerpColor(iceDark, iceMid, light * 2) : lerpColor(iceMid, lerpColor(pale, '#ffffff', 0.4), light * 2 - 1));

    // ── Air ──
    const line0 = height * (1 - waterDepth);
    const deep = height - line0;
    const air = ctx.createLinearGradient(0, 0, 0, line0);
    air.addColorStop(0, sky);
    air.addColorStop(1, skyLow);
    ctx.fillStyle = air;
    ctx.fillRect(-1, -1, width + 2, line0 + 2);
    const sunX = width * (0.5 + sun * mix(0.12, 0.38, scene[1]));
    const sunR = Math.min(line0 * 0.24, unit * 0.06);
    // A palette without a light, warm colour gets a pale sun.
    const sunColor = contrastRatio(warm, '#000000') > contrastRatio(sky, '#000000') * 0.45 ? lerpColor(warm, pale, 0.15) : lerpColor(pale, '#ffffff', 0.5);
    disc(ctx, withAlpha(sunColor, 0.28), sunX, line0 * 0.46, sunR * 1.6);
    disc(ctx, sunColor, sunX, line0 * 0.46, sunR);
    // Pale coast far away
    const step = unit * 0.13;
    poly(ctx, lerpColor(skyLow, cool, 0.2), [
      [-2, line0],
      ...Array.from({ length: Math.ceil(width / step) + 2 }, (_, i): Dot => [i * step, line0 - unit * mix(0.012, 0.055, rolls(place(1, i), 1)[0])]),
      [width + 2, line0],
    ]);
    const lanes = Math.ceil(width / unit / 0.5) + 1;
    for (let i = 0; i < lanes; i++) {
      const own = rolls(place(2, i), 5);
      const [x, y, s] = [(i + own[0]) * unit * 0.5, line0 * mix(0.14, 0.5, own[1]), unit * mix(0.013, 0.022, own[2])];
      if (own[3] < 0.55) {
        line(ctx, lerpColor(ink, cool, 0.3), Math.max(1, s * 0.16), () => {
          ctx.moveTo(x - s, y - s * 0.4);
          ctx.quadraticCurveTo(x - s * 0.4, y - s * 0.8, x, y);
          ctx.quadraticCurveTo(x + s * 0.4, y - s * 0.8, x + s, y - s * 0.4);
        });
      } else {
        const w = unit * mix(0.07, 0.14, own[4]);
        box(ctx, withAlpha(pale, 0.75), x, y, w, w * 0.12, w * 0.06);
        box(ctx, withAlpha(pale, 0.75), x + w * 0.24, y - w * 0.09, w * 0.6, w * 0.12, w * 0.06);
      }
    }

    // ── Sea in flat, slightly curved bands ──
    const bands = 7;
    for (let i = 0; i < bands; i++) {
      const y = line0 + deep * (i / bands) ** 1.12;
      const [a, b] = rolls(place(3, i), 2);
      const dip = i === 0 ? 0 : unit * 0.05;
      shape(ctx, seaAt(i / (bands - 1)), () => {
        ctx.moveTo(-2, y + (a - 0.5) * dip);
        ctx.bezierCurveTo(width * 0.3, y + dip * (b - 0.2), width * 0.65, y - dip * (a + 0.2), width + 2, y + (b - 0.5) * dip);
        ctx.lineTo(width + 2, height + 2);
        ctx.lineTo(-2, height + 2);
      });
    }

    // Shafts of light that widen on the way down
    const slope = -sun * mix(0.2, 0.42, scene[2]);
    const shafts = (layer: number, strength: number) => {
      const pitch = unit * 0.34;
      const from = Math.floor(-Math.abs(slope) * deep / pitch) - 1;
      for (let i = from; (i - 1) * pitch < width + Math.abs(slope) * deep; i++) {
        const own = rolls(place(4, layer, i), 4);
        if (own[0] < 0.35) continue;
        const x = (i + own[1]) * pitch;
        const [w, long] = [unit * mix(0.03, 0.11, own[2]), deep * mix(0.55, 1.0, own[3])];
        const fade = ctx.createLinearGradient(0, line0, 0, line0 + long);
        fade.addColorStop(0, withAlpha(pale, strength));
        fade.addColorStop(1, withAlpha(pale, 0));
        ctx.fillStyle = fade;
        ctx.beginPath();
        ctx.moveTo(x, line0);
        ctx.lineTo(x + w, line0);
        ctx.lineTo(x + w * 2.3 + slope * long, line0 + long);
        ctx.lineTo(x - w * 0.9 + slope * long, line0 + long);
        ctx.fill();
      }
    };
    shafts(0, 0.26);

    // ── Icebergs ──
    const reach = Math.min(deep, short * 1.25) / Math.max(1, granularity) ** 0.24;
    const drawBerg = (x: number, own: readonly number[], random: Rand, size: number, far: number) => {
      const tall = Math.min(deep * 0.94, reach * mix(0.7, 0.88, own[0]) * size);
      const half = unit * mix(0.29, 0.36, own[1]) * size;
      // The tip is a seventh of the body, but it never leaves the picture.
      const tip = Math.min(tall / 6.2, line0 * 0.8);
      const tint = (color: string, v: number) => lerpColor(color, seaAt(v), far * 0.6);

      const lean = (own[2] - 0.5) * 0.7;
      const outline = (v: number) => {
        const shoulder = v < 0.3 ? mix(0.7, 1, Math.sin((v / 0.3) * (Math.PI / 2))) : 1;
        const taper = v < 0.3 ? 1 : 1 - ((v - 0.3) / 0.7) ** mix(1.1, 1.7, own[3]) * 0.97;
        return shoulder * taper;
      };
      const [rows, cols] = [8, 6];
      const net: Vertex[][] = [];
      for (let j = 0; j <= rows; j++) {
        const v = j / rows;
        const row: Vertex[] = [];
        const [sway, notch] = rolls(random, 2);
        const w = half * outline(v) * (j === 0 ? 1 : mix(0.84, 1.16, notch));
        const middle = x + lean * half * v ** 1.4 + (j > 0 ? (sway - 0.5) * half * 0.22 : 0);
        for (let i = 0; i <= cols; i++) {
          const [a, b, c] = rolls(random, 3);
          const u = (i / cols) * 2 - 1;
          const inner = i > 0 && i < cols;
          const px = middle + (u + (inner ? (a - 0.5) * 0.3 : 0)) * w;
          const py = line0 + v * tall + (j === 0 ? 0 : j === rows ? (b - 0.7) * tall * 0.05 : (b - 0.5) * tall * 0.11);
          row.push({ x: px, y: py, z: Math.sqrt(Math.max(0, 1 - u * u)) * w * 1.1 + (inner ? (c - 0.5) * half * 0.62 : 0) });
        }
        net.push(row);
      }
      const lightTop = lerpColor(pale, cool, 0.1);
      drawFacets(ctx, net, random, sun, (light, { y }) => {
        const v = clamp01((y - line0) / deep);
        const ice = light < 0.5 ? lerpColor(lerpColor(cool, ink, 0.34), lerpColor(cool, pale, 0.3), light * 2) : lerpColor(lerpColor(cool, pale, 0.3), lightTop, (light * 2 - 1) * 0.92);
        return tint(lerpColor(ice, seaAt(v), 0.1 + v * 0.5), v);
      });
      // Bright seams along a few edges
      line(ctx, withAlpha(pale, 0.4 * (1 - far)), Math.max(0.8, unit * 0.0028), () => {
        for (let j = 0; j < 5; j++) {
          const i = 1 + Math.floor(own[(j + 4) % own.length] * (cols - 1));
          ctx.moveTo(net[j][i].x, net[j][i].y);
          ctx.lineTo(net[j + 1][i].x, net[j + 1][i].y);
        }
      });

      // The tip: ridge, shoulder and foot
      const peaks = own[5] < 0.3 ? 0 : own[5] < 0.7 ? 1 : 2;
      const edge = Array.from({ length: cols + 1 }, (_, i) => net[0][i]);
      const topNet: Vertex[][] = [[], [], []];
      edge.forEach((foot, i) => {
        const [a, b, c, d] = rolls(random, 4);
        const u = (i / cols) * 2 - 1;
        const rim = i === 0 || i === cols;
        const high = [mix(0.52, 0.66, a), Math.max(0, 1 - Math.abs(u - (own[6] - 0.5) * 0.8) * 1.15) ** 0.8, Math.abs(Math.sin(u * 3.4 + own[6] * 5)) * mix(0.6, 1, a)][peaks];
        const crest = rim ? 0.12 : Math.max(0.2, high);
        const inset = foot.x - u * half * 0.1;
        topNet[0].push({ x: inset + (b - 0.5) * half * 0.14, y: line0 - crest * tip, z: 0 });
        topNet[1].push({ x: foot.x - u * half * 0.03 + (c - 0.5) * half * 0.14, y: line0 - crest * tip * mix(0.4, 0.62, d), z: half * 0.2 + (b - 0.5) * half * 0.24 });
        topNet[2].push({ x: foot.x, y: line0 + 0.5, z: half * 0.36 + (rim ? -half * 0.2 : 0) });
      });
      drawFacets(ctx, topNet, random, sun, (light) => lerpColor(airIce(clamp01(light * 1.25 - 0.08)), skyLow, far * 0.5));
      return { x, half, tip, table: peaks === 0, top: topNet[0] };
    };

    const farPitch = unit * 0.82;
    const farReach = Math.ceil(width / 2 / farPitch) + 1;
    for (let i = -farReach; i <= farReach; i++) {
      const own = rolls(place(5, i), 12);
      if (own[11] < 0.25) continue;
      drawBerg(width / 2 + (i + scene[3] + (own[10] - 0.5) * 0.3) * farPitch, own, place(6, i), 0.5 * bergSize, 1);
    }
    const pitch = unit * 1.02 * Math.max(0.86, bergSize ** 0.8);
    const nearReach = Math.ceil(width / 2 / pitch) + 1;
    const shift = (scene[4] - 0.5) * 0.7;
    const bergs: ReturnType<typeof drawBerg>[] = [];
    for (let i = -nearReach; i <= nearReach; i++) {
      const own = rolls(place(7, i), 12);
      bergs.push(drawBerg(width / 2 + (i + shift + (own[10] - 0.5) * 0.14) * pitch, own, place(8, i), bergSize * (i % 2 === 0 ? 1.08 : 0.8), 0));
    }
    shafts(1, 0.13);

    // ── Whales between the bergs, then everything smaller ──
    const coatAt = (y: number): Coat => {
      const water = seaAt(clamp01((y - line0) / deep));
      const back = contrastingColor(water, [lerpColor(ink, cool, 0.12), lerpColor(ink, cool, 0.45), lerpColor(pale, cool, 0.45)], 1.55);
      return { back, belly: contrastRatio(back, pale) > 1.5 ? lerpColor(pale, cool, 0.1) : ink, line: ink, beak: contrastingColor(water, [warm, red, pale], 1.25) };
    };
    const whales: { x: number; y: number; r: number }[] = [];
    for (let i = -nearReach - 1; i <= nearReach; i++) {
      const own = rolls(place(9, i), 6);
      if (own[0] > sealife * 0.6 && i !== (shift > 0 ? -1 : 0)) continue;
      const s = unit * mix(0.4, 0.5, own[1]);
      const x = width / 2 + (i + 0.5 + shift) * pitch;
      const y = line0 + Math.min(deep * 0.82, Math.max(s * 0.45, Math.min(deep, reach * 1.05) * mix(0.52, 0.78, own[2])));
      whales.push({ x, y, r: s * 0.5 });
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(own[3] < 0.5 ? s : -s, s);
      ctx.rotate(mix(-0.24, 0.16, own[4]));
      drawWhale(ctx, coatAt(y));
      ctx.restore();
    }
    const swimmers = tossLayout(rand, {
      width,
      height,
      granularity: fine,
      gap: 0.03,
      tiers: [{ radius: 0.095, jitter: 0.15, fill: 0.34 }, { radius: 0.05, jitter: 0.2, fill: 0.34 }, { radius: 0.045, jitter: 0.3, fill: 0.3 }, { radius: 0.008, jitter: 0.6, fill: 0.1 }],
    });
    for (const { x, y, r, tier, rand: random } of swimmers) {
      const own = rolls(random, 12);
      if (y < line0 + r * 1.6 || (tier < 3 && own[0] > sealife / Math.max(1, fine) ** 0.75)) continue;
      if (whales.some((whale) => Math.hypot((whale.x - x) * 0.85, (whale.y - y) * 1.6) < whale.r + r)) continue;
      const coat = coatAt(y);
      const face = own[1] < 0.5 ? 1 : -1;
      ctx.save();
      ctx.translate(x, y);
      if (tier === 0) {
        ctx.scale(r * 2 * face, r * 2);
        ctx.rotate(mix(-0.6, 0.45, own[2]));
        const fur = contrastingColor(seaAt(clamp01((y - line0) / deep)), [lerpColor(warm, ink, 0.45), lerpColor(pale, cool, 0.35), lerpColor(pale, warm, 0.3)], 1.6);
        drawSeal(ctx, { ...coat, back: fur, belly: lerpColor(fur, pale, 0.5) });
      } else if (tier === 1) {
        ctx.scale(r * 2 * face, r * 2);
        const dive = mix(-0.2, 1.0, own[2]);
        ctx.rotate(dive);
        ctx.fillStyle = withAlpha(pale, 0.65);
        ctx.beginPath();
        for (let i = 0; i < 9; i++) {
          const [bx, by, br] = [-0.62 - i * 0.15, (own[3 + (i % 8)] - 0.5) * 0.17, mix(0.045, 0.014, i / 9)];
          ctx.moveTo(bx + br, by);
          ctx.arc(bx, by, br, 0, TAU);
        }
        ctx.fill();
        drawDiver(ctx, coat);
      } else if (tier === 2) {
        const color = contrastingColor(seaAt(clamp01((y - line0) / deep)), [own[3] < 0.5 ? red : warm, pale], 1.4);
        for (let i = 0; i < 9; i++) {
          const [fx, fy] = [((i % 3) - 1 + (own[4 + (i % 7)] - 0.5) * 0.6) * r * 0.75, (Math.floor(i / 3) - 1 + (own[5 + (i % 6)] - 0.5) * 0.6) * r * 0.55];
          const s = Math.max(1.8, r * 0.2);
          shape(ctx, color, () => {
            ctx.moveTo(fx + s * face, fy);
            ctx.quadraticCurveTo(fx, fy - s * 0.6, fx - s * 0.7 * face, fy);
            ctx.lineTo(fx - s * 1.25 * face, fy - s * 0.4);
            ctx.lineTo(fx - s * 1.25 * face, fy + s * 0.4);
            ctx.lineTo(fx - s * 0.7 * face, fy);
            ctx.quadraticCurveTo(fx, fy + s * 0.6, fx + s * face, fy);
          });
        }
      } else if (r > 0.9) disc(ctx, withAlpha(pale, 0.4), 0, 0, r * 0.5);
      ctx.restore();
    }

    // ── On the water line ──
    const onIce: Coat = { back: ink, belly: pale, line: ink, beak: contrastingColor(pale, [warm, red, ink], 1.3) };
    const boatHull = contrastingColor(skyLow, [red, ink], 1.4);
    for (let i = -nearReach - 1; i <= nearReach; i++) {
      const own = rolls(place(10, i), 8);
      const x = width / 2 + (i + 0.5 + shift) * pitch;
      const boat = own[0] < 0.12 || i === (shift > 0 ? -1 : 0);
      ctx.save();
      if (boat) {
        const s = Math.min(unit * 0.058, line0 * 0.42);
        ctx.translate(x + (own[1] - 0.5) * unit * 0.12, line0 + unit * 0.004);
        ctx.scale(own[2] < 0.5 ? s : -s, s);
        drawBoat(ctx, { hull: boatHull, pale: lerpColor(pale, '#ffffff', 0.3), ink, coat: warm, window: cool });
      } else {
        // Flat floe with guests; the greater part of it is under water too.
        const w = unit * mix(0.085, 0.12, own[1]);
        ctx.translate(x + (own[2] - 0.5) * unit * 0.1, line0);
        poly(ctx, lerpColor(lerpColor(cool, pale, 0.45), surface, 0.3), [[-w * 0.96, 0], [w * 0.98, 0], [w * 0.7, w * 0.34], [w * 0.2, w * 0.46], [-w * 0.42, w * 0.6], [-w * 0.8, w * 0.3]]);
        poly(ctx, lerpColor(cool, pale, 0.28), [[sun * -w * 0.96, 0], [sun * -w * 0.1, 0], [-sun * w * 0.3, w * 0.5], [-sun * w * 0.76, w * 0.3]]);
        poly(ctx, airIce(1), [[-w, 0], [-w * 0.86, -w * 0.13], [w * 0.84, -w * 0.15], [w, 0]]);
        poly(ctx, airIce(0.4), [[-w, 0], [-w * 0.94, -w * 0.05], [w * 0.95, -w * 0.05], [w, 0]]);
        ctx.translate(0, -w * 0.12);
        if (own[3] < 0.45) {
          ctx.scale(w * 0.85, w * 0.85);
          drawRestingSeal(ctx, { ...onIce, back: lerpColor(warm, ink, 0.5), belly: lerpColor(lerpColor(warm, ink, 0.5), pale, 0.45) });
        } else {
          for (const [k, px] of [-0.55, -0.12, 0.42].entries()) {
            ctx.save();
            ctx.translate(px * w, 0);
            const s = w * mix(0.48, 0.62, own[4 + k]);
            ctx.scale(own[5] < 0.5 ? s : -s, s);
            drawPenguin(ctx, onIce, k === 1);
            ctx.restore();
          }
        }
      }
      ctx.restore();
    }
    // Penguins on tables of ice
    for (const [index, { x, half, tip, table, top }] of bergs.entries()) {
      if (!table) continue;
      const own = rolls(place(11, index), 6);
      const s = Math.min(unit * 0.05, tip * 0.6);
      for (let k = 0; k < 5; k++) {
        const px = x + (k - 2) * half * 0.22 + (own[k] - 0.5) * half * 0.1;
        const right = top.findIndex((corner) => corner.x > px);
        if (right < 1) continue;
        const [a, b] = [top[right - 1], top[right]];
        ctx.save();
        ctx.translate(px, mix(a.y, b.y, (px - a.x) / (b.x - a.x || 1)) + s * 0.06);
        ctx.scale(own[k] < 0.5 ? s : -s, s);
        drawPenguin(ctx, onIce, own[k] > 0.8);
        ctx.restore();
      }
    }

    // The line itself: bright, with short strokes of foam below it
    ctx.fillStyle = lerpColor(pale, '#ffffff', 0.4);
    ctx.beginPath();
    const ripple = unit * 0.09;
    ctx.moveTo(-ripple, line0 - 1);
    for (let i = 0; i * ripple < width + ripple; i++) ctx.quadraticCurveTo((i + 0.5) * ripple, line0 + unit * 0.012 * (i % 2 ? 1 : -0.35), (i + 1) * ripple, line0);
    for (let i = Math.ceil(width / ripple) + 1; i >= 0; i--) ctx.quadraticCurveTo((i + 0.5) * ripple, line0 + unit * 0.004 + unit * 0.013 * (i % 2 ? 1 : 0), i * ripple, line0 + unit * 0.005);
    ctx.fill();
    line(ctx, withAlpha(pale, 0.6), Math.max(1, unit * 0.0035), () => {
      for (let i = 0; i * unit * 0.12 < width; i++) {
        const own = rolls(place(12, i), 3);
        const [x, y] = [(i + own[0]) * unit * 0.12, line0 + unit * mix(0.022, 0.05, own[1])];
        ctx.moveTo(x, y);
        ctx.lineTo(x + unit * mix(0.02, 0.07, own[2]), y);
      }
    });
    ctx.restore();
  },
};
