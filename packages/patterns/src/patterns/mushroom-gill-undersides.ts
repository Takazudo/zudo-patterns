import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  forkRand,
  nearestHue,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'capSize', label: 'Cap Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gillDensity', label: 'Gill Density', min: 0.5, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'undergrowth', label: 'Undergrowth', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function disc(ctx: Ctx, color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

interface CapTone {
  cap: string;
  capDark: string;
  capLight: string;
  wart: string;
  /** Gills where light falls through the cap, and in its shadow. */
  glow: string;
  gill: string;
  gillDark: string;
  stem: string;
  stemLight: string;
  stemDark: string;
}

interface Mushroom {
  x: number;
  y: number;
  r: number;
  /** How round the underside looks: 1 is seen straight from below. */
  open: number;
  tilt: number;
  footX: number;
  footY: number;
  tone: CapTone;
  rand: Rand;
}

/** Radial gills in a unit circle. Shorter ones fill the space near the rim. */
function drawGills(ctx: Ctx, tone: CapTone, count: number, levels: number, wave: number, phase: number) {
  const glow = ctx.createRadialGradient(0, 0, 0.12, 0, 0, 0.95);
  glow.addColorStop(0, tone.gillDark);
  glow.addColorStop(0.42, lerpColor(tone.gill, tone.glow, 0.45));
  glow.addColorStop(0.86, tone.glow);
  glow.addColorStop(1, lerpColor(tone.glow, tone.cap, 0.35));
  disc(ctx, glow, 0, 0, 0.945);
  const tones = [tone.gillDark, tone.gill, lerpColor(tone.gill, tone.gillDark, 0.5)];
  const step = TAU / count;
  tones.forEach((color, group) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let level = 0; level < levels; level++) {
      const from = [0.17, 0.52, 0.74][level];
      const each = level === 0 ? 1 : level === 1 ? 1 : 2;
      for (let i = 0; i < count * each; i++) {
        const angle = level === 0 ? i * step : level === 1 ? (i + 0.5) * step : (i / 2 + 0.25) * step;
        // One side of the cap shows the lit faces of its gills, the other the shaded ones.
        const side = Math.cos(angle - 0.7);
        if ((side < -0.35 ? 0 : side < 0.4 ? 2 : 1) !== group) continue;
        const bend = Math.sin(angle * 3 + phase) * wave;
        const half = step * [0.2, 0.13, 0.075][level];
        const at = (a: number, r: number): Dot => [Math.cos(a) * r, Math.sin(a) * r];
        const start = level === 0 ? 0.35 : 0.1;
        ctx.moveTo(...at(angle - half * start, from));
        ctx.quadraticCurveTo(...at(angle + bend * 0.2 - half * 0.7, mix(from, 0.93, 0.55)), ...at(angle + bend - half, 0.94));
        ctx.lineTo(...at(angle + bend + half, 0.94));
        ctx.quadraticCurveTo(...at(angle + bend * 0.2 + half * 0.7, mix(from, 0.93, 0.55)), ...at(angle + half * start, from));
        ctx.closePath();
      }
    }
    ctx.fill();
  });
}

/** A mushroom from below: dome, gilled underside, and a stem that grows wider on its way to the viewer. */
function drawMushroom(ctx: Ctx, mushroom: Mushroom, density: number, sunX: number) {
  const { x, y, r, open, tilt, footX, footY, tone, rand } = mushroom;
  const [spots, wave, phase, bend, ring, hang] = rolls(rand, 6);
  const [wartRand, fibreRand] = [forkRand(rand), forkRand(rand)];
  const line = Math.max(1, r * 0.012);
  const sunSide = sunX < x ? -1 : 1;

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  // ── Dome ──
  const top = r * (open + 0.95 * (1 - open));
  const dome = () => {
    ctx.beginPath();
    ctx.moveTo(-r, 0);
    ctx.bezierCurveTo(-r * 1.0, -top * 0.72, -r * 0.62, -top, 0, -top);
    ctx.bezierCurveTo(r * 0.62, -top, r * 1.0, -top * 0.72, r, 0);
    ctx.ellipse(0, 0, r, r * open, 0, 0, Math.PI);
    ctx.closePath();
  };
  dome();
  ctx.fillStyle = tone.cap;
  ctx.fill();
  ctx.save();
  ctx.clip();
  disc(ctx, tone.capLight, sunSide * r * 0.3, -top * 0.98, r * 0.66, top * 0.3, sunSide * 0.24);
  disc(ctx, tone.cap, sunSide * r * 0.24, -top * 0.84, r * 0.72, top * 0.3, sunSide * 0.24);
  ctx.fillStyle = tone.capDark;
  ctx.beginPath();
  ctx.ellipse(0, r * 0.04, r * 1.02, r * open * 1.2, 0, Math.PI, TAU);
  ctx.fill();
  if (spots < 0.62) {
    for (let i = 0; i < 15; i++) {
      const [a, b, size] = rolls(wartRand, 3);
      const px = ((i + a) / 15) * 1.9 - 0.95;
      const reach = Math.sqrt(1 - px * px);
      const py = -mix(open * 1.02, 1.06, b) * reach;
      disc(ctx, tone.wart, px * r, py * top, r * mix(0.035, 0.085, size) * (0.4 + 0.6 * reach), r * mix(0.03, 0.06, size), px * 0.6);
    }
  } else if (spots < 0.82) {
    ctx.strokeStyle = tone.capDark;
    ctx.lineWidth = r * 0.03;
    for (const k of [0.72, 0.86]) {
      ctx.beginPath();
      ctx.ellipse(0, 0, r * k * 1.05, top * k * 1.08, 0, Math.PI, TAU);
      ctx.stroke();
    }
  }
  ctx.restore();

  // ── Underside ──
  ctx.save();
  ctx.scale(r, r * open);
  disc(ctx, tone.capDark, 0, 0, 1);
  disc(ctx, tone.cap, 0, 0.012, 0.985);
  const around = TAU * r * 0.9 * Math.sqrt((1 + open * open) / 2);
  const wanted = Math.round(34 * density);
  // Lines never get closer than a few pixels: small caps carry fewer and simpler gills.
  const levels = around / wanted > 13 ? 3 : around / wanted > 7 ? 2 : 1;
  const count = Math.max(12, Math.min(wanted, Math.floor(around / 5)));
  drawGills(ctx, tone, count, levels, 0.03 + wave * 0.06, phase * TAU);
  ctx.restore();
  // Light shines through the thin rim.
  ctx.strokeStyle = tone.capLight;
  ctx.lineWidth = line * 1.6;
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 0.985, r * open * 0.985, 0, 0.12 * Math.PI, 0.88 * Math.PI);
  ctx.stroke();
  ctx.restore();

  // ── Stem ──
  const [w0, w1] = [r * 0.13, r * 0.27];
  const length = Math.hypot(footX - x, footY - y) || 1;
  const bow = (bend - 0.5) * 0.24 * length;
  const steps = 18;
  const spine = Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const arch = 4 * t * (1 - t) * bow;
    const wide = mix(w0, w1, t ** 1.15) * (1 + 0.35 * clamp01((t - 0.78) / 0.22) ** 1.5);
    return { x: mix(x, footX, t) + arch * ((footY - y) / length), y: mix(y, footY, t) - arch * ((footX - x) / length), wide, t };
  });
  const edge = (s: number, from = 0, to = steps) => spine.slice(from, to + 1).map((p): Dot => [p.x + p.wide * s, p.y]);
  const ribbon = (color: string, a: number, b: number, from = 0, to = steps) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [i, [px, py]] of [...edge(a, from, to), ...edge(b, from, to).reverse()].entries()) {
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  };
  const shaft = (from: number, to: number) => {
    ribbon(tone.stem, -1, 1, from, to);
    ribbon(tone.stemDark, sunSide * -1, sunSide * -0.42, from, to);
    ribbon(tone.stemLight, sunSide * 0.5, sunSide * 0.86, from, to);
  };
  // Where the stem meets the gills it sits in a small dark collar.
  disc(ctx, tone.gillDark, x, y + r * open * 0.03, w0 * 2.1, w0 * 2.1 * mix(open, 1, 0.2), tilt);
  disc(ctx, lerpColor(tone.stem, tone.stemDark, 0.7), x, y, spine[0].wide * 1.02, spine[0].wide * 0.55);
  shaft(0, steps);
  // The cap keeps the upper end of the stem in its shade.
  ribbon(withAlpha(tone.stemDark, 0.7), -1, 1, 0, 1);
  ribbon(withAlpha(tone.stemDark, 0.35), -1, 1, 1, 3);
  if (r > 22) {
    ctx.strokeStyle = withAlpha(tone.stemDark, 0.8);
    ctx.lineWidth = Math.max(0.8, r * 0.009);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < 9; i++) {
      const [s, from, long] = rolls(fibreRand, 3);
      const start = Math.floor(mix(2, steps - 5, from));
      edge(mix(-0.8, 0.8, s), start, start + 2 + Math.floor(long * 4)).forEach(([px, py], j) => (j === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
    }
    ctx.stroke();
  }
  if (ring < 0.6) {
    // A skirt round the stem, also seen from below.
    const at = 4;
    const { x: sx, y: sy, wide } = spine[at];
    const flare = wide * mix(1.9, 2.4, hang);
    const drop = flare * mix(0.42, 0.62, open);
    ctx.fillStyle = tone.stemLight;
    ctx.beginPath();
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * TAU;
      const frill = 1 + 0.07 * Math.sin(a * 9 + phase * TAU);
      const [px, py] = [sx + Math.cos(a) * flare * frill, sy + Math.sin(a) * drop * frill];
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.fill();
    ctx.strokeStyle = tone.stemDark;
    ctx.lineWidth = line;
    ctx.beginPath();
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * TAU;
      ctx.moveTo(sx + Math.cos(a) * flare * 0.5, sy + Math.sin(a) * drop * 0.5);
      ctx.lineTo(sx + Math.cos(a) * flare * 0.93, sy + Math.sin(a) * drop * 0.93);
    }
    ctx.stroke();
    disc(ctx, tone.stemDark, sx, sy, wide * 1.15, wide * 0.5);
    shaft(at, steps);
  }
  return spine;
}

/** A beetle from above, crawling to the right, about 1 long. */
function drawBeetle(ctx: Ctx, shell: string, dark: string, spot: string, dots: number) {
  ctx.strokeStyle = dark;
  ctx.lineWidth = 0.06;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const side of [-1, 1]) {
    for (const [x, reach] of [[0.18, 0.16], [-0.04, 0.02], [-0.24, -0.18]]) {
      ctx.moveTo(x, side * 0.2);
      ctx.lineTo(x + reach * 0.6, side * 0.42);
      ctx.lineTo(x + reach * 1.5, side * 0.54);
    }
    ctx.moveTo(0.42, side * 0.06);
    ctx.quadraticCurveTo(0.56, side * 0.1, 0.62, side * 0.22);
  }
  ctx.stroke();
  disc(ctx, dark, 0.36, 0, 0.15, 0.16);
  disc(ctx, shell, -0.06, 0, 0.42, 0.32);
  ctx.fillStyle = dark;
  ctx.beginPath();
  ctx.ellipse(0.3, 0, 0.13, 0.21, 0, -Math.PI / 2, Math.PI / 2);
  ctx.fill();
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  ctx.moveTo(0.3, 0);
  ctx.lineTo(-0.47, 0);
  ctx.stroke();
  for (const [x, y] of [[0.08, 0.15], [-0.16, 0.2], [-0.24, 0.08]].slice(0, dots)) {
    for (const side of [-1, 1]) disc(ctx, spot, x, y * side, 0.055);
  }
}

interface GrassTone {
  body: string;
  light: string;
}

/** A long blade from its root to a tip that hangs over. */
function drawGrass(ctx: Ctx, tone: GrassTone, x: number, y: number, height: number, lean: number, width: number, droop: number) {
  const tip: Dot = [x + lean * height, y - height * (1 - droop * 0.35)];
  const knee: Dot = [x + lean * height * 0.28, y - height * 0.82];
  const half = width / 2;
  ctx.fillStyle = tone.body;
  ctx.beginPath();
  ctx.moveTo(x - half, y);
  ctx.quadraticCurveTo(knee[0] - half * 0.9, knee[1] - half * 0.3, ...tip);
  ctx.quadraticCurveTo(knee[0] + half * 0.9, knee[1] + half * 0.9, x + half, y);
  ctx.fill();
  ctx.fillStyle = tone.light;
  ctx.beginPath();
  ctx.moveTo(x - half, y);
  ctx.quadraticCurveTo(knee[0] - half * 0.9, knee[1] - half * 0.3, ...tip);
  ctx.quadraticCurveTo(knee[0], knee[1] + half * 0.2, x - half * 0.15, y);
  ctx.fill();
  return tip;
}

// scheme-mode: semantic — the greenest foreground makes the forest, the others the caps, the lightest colour the sun
export const mushroomGillUndersides: PatternGenerator = {
  name: 'mushroom-gill-undersides',
  displayName: 'Mushroom Gill Undersides',
  description:
    'Mushrooms as a beetle sees them: huge caps from below with fans of fine gills that glow in the light from above, thick stems with frilled skirts, tall grass and tiny beetles. Forest floor, fungi, toadstool, woodland.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const capSize = getParam(options, paramDefs, 'capSize');
    const gillDensity = getParam(options, paramDefs, 'gillDensity');
    const undergrowth = getParam(options, paramDefs, 'undergrowth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity ** 0.7;
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 6);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, ink), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.3, 0.5, 0.68].map((t) => lerpColor(ink, pale, t));
    const green = nearestHue(colors, 125);
    const sun = lerpColor(nearestHue(colors, 48), pale, 0.55);
    const deep = lerpColor(green, ink, 0.72);
    const middle = lerpColor(green, ink, 0.32);
    const haze = lerpColor(lerpColor(green, pale, 0.35), sun, 0.2);
    const capColors = withoutColor(colors, green);

    // ── Light from above ──
    const sunX = width * mix(0.3, 0.7, scene[0]);
    const sky = ctx.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, lerpColor(haze, middle, 0.25));
    sky.addColorStop(0.5, middle);
    sky.addColorStop(1, deep);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    const reach = Math.max(height * 1.05, unit * 1.05);
    const light = ctx.createRadialGradient(sunX, -height * 0.05, 0, sunX, -height * 0.05, reach);
    light.addColorStop(0, withAlpha(sun, 0.95));
    light.addColorStop(0.3, withAlpha(sun, 0.42));
    light.addColorStop(1, withAlpha(sun, 0));
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, width, height);
    const bokeh = place(1);
    for (let i = 0; i < 46; i++) {
      const [x, y, r, a, tone] = rolls(bokeh, 5);
      const down = y ** 1.6;
      disc(ctx, withAlpha(tone < 0.5 ? sun : haze, mix(0.05, 0.2, a) * (1 - down * 0.7)), x * width, down * height * 0.9, unit * mix(0.02, 0.085, r));
    }
    const shine = (random: Rand, strength: number) => {
      for (let i = 0; i < 6; i++) {
        const [at, wide, a] = rolls(random, 3);
        const angle = mix(-0.85, 0.85, (i + at) / 6);
        const [half, far] = [mix(0.02, 0.06, wide), height * 1.5];
        const ray = ctx.createLinearGradient(0, 0, 0, height);
        ray.addColorStop(0, withAlpha(sun, mix(0.12, 0.3, a) * strength));
        ray.addColorStop(1, withAlpha(sun, 0));
        ctx.fillStyle = ray;
        ctx.beginPath();
        ctx.moveTo(sunX, -height * 0.2);
        ctx.lineTo(sunX + Math.tan(angle - half) * far, height * 1.3);
        ctx.lineTo(sunX + Math.tan(angle + half) * far, height * 1.3);
        ctx.fill();
      }
    };
    shine(place(2), 1);

    // ── Rows of mushrooms, the far ones first ──
    const pitch = unit * 0.6;
    const front = height + unit * 0.1;
    const rows = Math.max(2, Math.min(24, Math.ceil((front - unit * 0.6) / pitch) + 1));
    for (let depth = rows - 1; depth >= 0; depth--) {
      const far = clamp01(depth / Math.max(2, rows - 1));
      const ground = front - (depth === 0 ? 0 : unit * 0.4 + (depth - 1) * pitch);
      const scale = mix(1, 0.72, Math.min(1, depth * 0.6));
      const fade = depth === 0 ? 0 : mix(0.28, 0.62, far);
      const air = lerpColor(middle, haze, clamp01(1 - ground / height) * 0.8);
      const veil = (color: string) => lerpColor(color, air, fade);
      const own = place(3, depth);
      const toneFor = (roll: number): CapTone => {
        const base = pick(capColors, roll);
        const flesh = lerpColor(pale, base, 0.16);
        return {
          cap: veil(base),
          capDark: veil(lerpColor(base, ink, 0.42)),
          capLight: veil(lerpColor(base, pale, 0.5)),
          wart: veil(contrastingColor(base, [lerpColor(pale, base, 0.08), pale, ink], 1.4)),
          glow: veil(lerpColor(flesh, sun, 0.35)),
          gill: veil(lerpColor(lerpColor(base, flesh, 0.42), ink, 0.12)),
          gillDark: veil(lerpColor(lerpColor(base, flesh, 0.15), ink, 0.45)),
          stem: veil(lerpColor(flesh, middle, 0.2)),
          stemLight: veil(lerpColor(flesh, sun, 0.3)),
          stemDark: veil(lerpColor(lerpColor(flesh, middle, 0.3), ink, 0.42)),
        };
      };
      const blades: GrassTone[] = [0.04, 0.34, 0.6].map((t) => ({
        body: veil(lerpColor(green, ink, t)),
        light: veil(lerpColor(lerpColor(green, sun, 0.28), ink, t * 0.72)),
      }));
      const grass = (random: Rand, count: number, tall: readonly [number, number], thick: readonly [number, number], share: number) => {
        for (let i = 0; i < count; i++) {
          const [at, high, lean, wide, tone, droop, show] = rolls(random, 7);
          if (show > share) continue;
          const x = ((i + at) / count) * (width + unit * 0.4) - unit * 0.2;
          const h = unit * scale * mix(tall[0], tall[1], high);
          const tip = drawGrass(ctx, pick(blades, tone), x, ground + unit * 0.03, h, (lean - 0.5) * 0.9, unit * scale * mix(thick[0], thick[1], wide), droop);
          // Dew on some of the tips.
          if (droop > 0.8 && unit * scale * 0.012 > 1.4) {
            disc(ctx, withAlpha(sun, 0.9), tip[0], tip[1] + unit * scale * 0.01, unit * scale * 0.011, unit * scale * 0.014);
          }
        }
      };
      // Some light still falls between the far rows and the front one.
      if (depth === 0) shine(place(6), 0.8);
      const across = width / (unit * scale);
      const lush = mix(0.55, 1.3, undergrowth);
      grass(forkRand(own), Math.ceil(across * 18), [0.4 * lush, lush], [0.016 * lush, 0.04 * lush], undergrowth ** 1.4 * 0.85);

      // Large, small and middle-sized mushrooms take turns along the row.
      const spots: { mushroom: Mushroom; order: number }[] = [];
      const pitchX = unit * scale * 0.38;
      const places = Math.ceil(width / pitchX) + 2;
      const shift = own();
      for (let i = -1; i < places; i++) {
        const [dx, high, size, color, round, lean, sway] = rolls(own, 7);
        const inner = forkRand(own);
        const kind = [0, 1, 2, 1][(i + depth + 4) % 4];
        const r = unit * scale * capSize * [mix(0.37, 0.45, size), mix(0.12, 0.16, size), mix(0.2, 0.27, size)][kind];
        const x = (i + shift + (dx - 0.5) * 0.35) * pitchX;
        const rise = unit * scale * [mix(0.66, 0.84, high), mix(0.24, 0.4, high), mix(0.4, 0.62, high)][kind];
        const away = (x - sunX) / Math.max(width, unit * 1.5);
        const y = ground - rise;
        const open = mix(0.46, 0.68, round) + (kind === 0 ? 0.06 : 0);
        spots.push({
          order: r,
          mushroom: {
            x: x + away * unit * 0.1,
            y,
            r,
            open,
            tilt: away * 0.5 + (lean - 0.5) * 0.4,
            footX: x + away * unit * 0.34 + (sway - 0.5) * r * 0.5,
            footY: ground + unit * 0.06,
            tone: toneFor(color),
            rand: inner,
          },
        });
      }
      const crawl = place(4, depth);
      spots
        .sort((p, q) => q.order - p.order)
        .forEach(({ mushroom }) => {
          const { x, y, r, open } = mushroom;
          const [beetle, where, tint, dots, face] = rolls(crawl, 5);
          if (x < -r * 1.6 || x > width + r * 1.6) return;
          const spine = drawMushroom(ctx, mushroom, gillDensity, sunX);
          const size = Math.max(r * 0.2, unit * 0.045);
          if (beetle > 0.6 || size < 7 || depth > 2) return;
          const shell = veil(contrastingColor(mushroom.tone.stem, [pick(capColors, tint), ...capColors, ink], 1.6));
          ctx.save();
          if (where < 0.6) {
            const at = spine[Math.floor(mix(6, 13, where / 0.6))];
            ctx.translate(at.x + at.wide * mix(-0.35, 0.35, dots), at.y);
            ctx.rotate(-Math.PI / 2 + (face - 0.5) * 0.7);
          } else {
            const angle = mix(0.05, 0.95, face) * Math.PI;
            ctx.translate(x + Math.cos(angle) * r * 0.62, y + Math.sin(angle) * r * open * 0.62);
            ctx.rotate(angle + (tint - 0.5));
          }
          ctx.scale(size, size);
          drawBeetle(ctx, shell, veil(ink), veil(contrastingColor(shell, [ink, pale], 1.8)), 1 + Math.floor(dots * 3));
          ctx.restore();
        });
      // A mossy bank covers the feet of the row and sinks into the shade.
      const [hump, swell] = rolls(own, 2);
      if (depth > 0) {
        const moss = ctx.createLinearGradient(0, ground - unit * 0.06, 0, ground + pitch * 1.05);
        const ground0 = veil(lerpColor(green, ink, 0.5));
        moss.addColorStop(0, ground0);
        moss.addColorStop(0.35, lerpColor(ground0, deep, 0.35));
        moss.addColorStop(1, withAlpha(lerpColor(ground0, deep, 0.7), 0));
        ctx.fillStyle = moss;
        ctx.beginPath();
        ctx.moveTo(0, ground + pitch * 1.1);
        const steps = Math.min(400, Math.ceil(width / Math.max(3, unit * 0.02)));
        for (let i = 0; i <= steps; i++) {
          const x = (i / steps) * width;
          const wave = Math.sin((x / unit) * 2.3 + hump * TAU) * 0.03 + Math.sin((x / unit) * 5.1 + swell * TAU) * 0.014 + Math.abs(Math.sin((x / unit) * 21 + hump * 9)) * 0.012;
          ctx.lineTo(x, ground - unit * (0.012 + wave));
        }
        ctx.lineTo(width, ground + pitch * 1.1);
        ctx.fill();
      }
      grass(forkRand(own), Math.ceil(across * 26), [0.16 * lush, 0.5 * lush], [0.02 * lush, 0.052 * lush], undergrowth ** 1.4);
    }

    // Specks of dust and spores float in the light.
    const motes = place(5);
    for (let i = 0; i < 70; i++) {
      const [x, y, r, a] = rolls(motes, 4);
      const radius = unit * mix(0.002, 0.007, r * r);
      if (radius > 0.7) disc(ctx, withAlpha(sun, mix(0.3, 0.8, a)), x * width, y * height, radius);
    }
    ctx.restore();
  },
};
