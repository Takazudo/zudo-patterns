import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  enterVisibleFrame,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wallCurve', label: 'Wall Curve', min: 0.4, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'layers', label: 'Rock Layers', min: 0.6, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lightBeam', label: 'Light Beam', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const ease = (from: number, to: number, value: number) => {
  const t = clamp01((value - from) / (to - from));
  return t * t * (3 - 2 * t);
};
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

function trace(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

/** One rock face. `edge` gives the x of its rim at a height, `end` the x of its other side. */
interface Face {
  edge: (y: number) => number;
  end: (y: number) => number;
  /** A free-standing fin of rock has a rim on both sides. */
  fin?: boolean;
  /** Where the rim meets the sand. */
  foot: number;
  /** 0 for the farthest face, 1 for the nearest. */
  near: number;
}

interface Stone {
  tone: (light: number) => string;
  ink: string;
  glow: string;
  height: number;
  /** Half the width of one canyon. */
  scale: number;
  /** Mean thickness of a layer in pixels. */
  layer: number;
  curve: number;
}

function drawFace(ctx: Ctx, face: Face, { tone, ink, glow, height, scale, layer, curve }: Stone, rand: Rand) {
  const { edge, end, fin, foot, near } = face;
  const reach = Math.abs(end(height / 2) - edge(height / 2));
  const [sweepRoll, wavePhase, waveSize, start, tilt, upward] = rolls(rand, 6);
  const steps = 40;
  const rim: Dot[] = [];
  for (let i = 0; i <= steps; i++) {
    const y = mix(-0.04 * height, foot, i / steps);
    rim.push([edge(y), y]);
  }
  const base = fin ? foot : foot + reach * 0.16;
  const opposite: Dot[] = rim.map(([, y], i): Dot => [end(y), mix(-0.04 * height, base, i / steps)]).reverse();

  // The faces behind lie in the shadow of this one.
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = withAlpha(ink, 0.075);
  for (let i = 1; i <= 7; i++) {
    ctx.lineWidth = scale * 0.032 * i * mix(0.5, 1, near);
    ctx.beginPath();
    trace(ctx, [...rim, ...opposite]);
    ctx.stroke();
  }

  ctx.save();
  ctx.beginPath();
  trace(ctx, [...rim, ...opposite]);
  ctx.closePath();
  ctx.fillStyle = tone(0.4);
  ctx.fill();
  ctx.clip();

  // Layers sweep down along the rim, because there the face turns away from the viewer.
  const soft = reach * 0.045;
  const sweep = height * mix(0.09, 0.15, sweepRoll) * curve * (upward < 0.28 && !fin ? -0.8 : 1);
  const columns = Array.from({ length: 23 }, (_, i) => (i / 22) ** (fin ? 1 : 1.8));
  const bend = columns.map((t) => {
    const a = t * reach;
    const turn = (d: number) => -Math.log((d + soft) / (reach + soft));
    const wave = Math.sin(t * 5 + wavePhase * TAU) * mix(0.012, 0.035, waveSize) * height * curve * Math.min(1, t * 5);
    return sweep * (fin ? turn(a) + turn(reach - a) : turn(a)) + wave + (tilt - 0.5) * a * 0.3;
  });
  const gloom = 0.26;
  const [highest, lowest] = [Math.max(...bend), Math.min(...bend)];
  const row = (level: number): Dot[] =>
    columns.map((t, i) => {
      const y = level + bend[i];
      return [mix(edge(y), end(y), t), y];
    });
  const walk = forkRand(rand);
  let level = -highest - layer * (1 + start);
  let drift = 0;
  let upper = row(level);
  while (level < height * 1.08 - lowest) {
    const [thick, shift, seam] = rolls(walk, 3);
    const depth = layer * mix(0.25, 1.9, thick ** 1.6);
    drift = clamp01(drift + 0.5 + (shift - 0.5) * 0.62) - 0.5;
    const lower = row(level + depth);
    const high = clamp01((level + bend[8]) / height);
    // Thin seams of pale or dark sand between the thick layers
    const spark = thick < 0.2 ? (seam < 0.5 ? 0.2 : -0.18) : 0;
    ctx.fillStyle = tone(clamp01(mix(0.88, 0.2, high ** 0.75) - near * gloom + drift * 0.34 + spark));
    ctx.beginPath();
    trace(ctx, upper);
    for (let i = lower.length - 1; i >= 0; i--) ctx.lineTo(lower[i][0], lower[i][1] + 1);
    ctx.fill();
    upper = lower;
    level += depth;
  }

  // Light from the slot wraps around the rim and fades into the face.
  const down = ctx.createLinearGradient(0, 0, 0, height);
  down.addColorStop(0, withAlpha(glow, mix(0.34, 0.16, near)));
  down.addColorStop(0.35, withAlpha(glow, 0.04));
  down.addColorStop(0.5, withAlpha(ink, 0));
  down.addColorStop(1, withAlpha(ink, mix(0.3, 0.6, near)));
  ctx.fillStyle = down;
  ctx.fillRect(Math.min(edge(0), end(0)) - reach, 0, reach * 4, height);
  for (const [width, alpha] of [[0.3, 0.05], [0.18, 0.06], [0.09, 0.09], [0.03, 0.16], [0.009, 0.6]]) {
    const shine = ctx.createLinearGradient(0, 0, 0, height);
    shine.addColorStop(0, withAlpha(glow, alpha));
    shine.addColorStop(0.55, withAlpha(glow, alpha * 0.6));
    shine.addColorStop(1, withAlpha(glow, alpha * 0.12));
    ctx.strokeStyle = shine;
    ctx.lineWidth = Math.max(1, reach * width);
    ctx.beginPath();
    trace(ctx, rim);
    if (fin) trace(ctx, opposite);
    ctx.stroke();
  }
  ctx.restore();
}

interface Clothes {
  skin: string;
  coat: string;
  pack: string;
  legs: string;
  hat: string;
  ink: string;
  glow: string;
}

/** A hiker seen from behind, 1 high, standing on the origin. */
function drawHiker(ctx: Ctx, { skin, coat, pack, legs, hat, ink, glow }: Clothes) {
  ctx.lineCap = 'round';
  const limb = (color: string, width: number, points: readonly Dot[]) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx, points);
    ctx.stroke();
  };
  limb(ink, 0.025, [[0.3, -0.02], [0.24, -0.58]]);
  limb(legs, 0.115, [[-0.06, -0.44], [-0.09, -0.24], [-0.08, -0.06]]);
  limb(legs, 0.115, [[0.07, -0.44], [0.1, -0.25], [0.08, -0.08]]);
  disc(ctx, ink, -0.09, -0.03, 0.075, 0.04);
  disc(ctx, ink, 0.09, -0.05, 0.075, 0.04);
  limb(coat, 0.09, [[-0.13, -0.68], [-0.22, -0.52], [-0.17, -0.4]]);
  limb(coat, 0.09, [[0.13, -0.68], [0.22, -0.55], [0.25, -0.5]]);
  disc(ctx, skin, 0.25, -0.49, 0.042);
  disc(ctx, skin, -0.16, -0.38, 0.042);
  ctx.fillStyle = coat;
  ctx.beginPath();
  ctx.roundRect(-0.16, -0.75, 0.32, 0.36, 0.09);
  ctx.fill();
  disc(ctx, skin, 0, -0.85, 0.095, 0.105);
  ctx.fillStyle = pack;
  ctx.beginPath();
  ctx.roundRect(-0.135, -0.77, 0.27, 0.34, 0.07);
  ctx.fill();
  ctx.fillStyle = lerpColor(pack, ink, 0.3);
  ctx.beginPath();
  ctx.roundRect(-0.09, -0.61, 0.18, 0.14, 0.03);
  ctx.fill();
  limb(glow, 0.07, [[-0.12, -0.79], [0.12, -0.79]]);
  disc(ctx, hat, 0, -0.89, 0.18, 0.045);
  ctx.fillStyle = hat;
  ctx.beginPath();
  ctx.ellipse(0, -0.89, 0.1, 0.115, 0, Math.PI, TAU);
  ctx.fill();
  limb(withAlpha(glow, 0.8), 0.018, [[-0.16, -0.915], [0, -1.0], [0.1, -0.97]]);
}

// scheme-mode: ramp — warm foregrounds make the rock from its shadows to its lit rims, the coolest one tints the depths
export const slotCanyonWalls: PatternGenerator = {
  name: 'slot-canyon-walls',
  displayName: 'Slot Canyon Walls',
  description:
    'Deep inside a narrow sandstone canyon: curved walls overlap from both sides, their thin rock layers bend with the surface, a dusty beam of light falls through the slot and a tiny hiker walks on the sand. Warm, calm, desert.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wallCurve = getParam(options, paramDefs, 'wallCurve');
    const layers = getParam(options, paramDefs, 'layers');
    const lightBeam = getParam(options, paramDefs, 'lightBeam');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    /** Width of one canyon with half a fin of rock on either side. */
    const span = (2 * short) / granularity ** 0.7;
    const scale = span / 2;

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, ink), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.35, 0.5, 0.65].map((t) => lerpColor(ink, pale, t));
    const warm = colors.filter((color) => {
      const { h, s } = rgbToHsl(...hexToRgb(color));
      return s > 20 && (h < 62 || h > 325);
    });
    const rock = [...new Set(warm.length > 1 ? warm : colors)];
    const depths = lerpColor(ink, nearestHue(colors, 285), 0.42);
    const glow = lerpColor(pale, nearestHue(colors, 45), 0.12);
    // From the shadows (0) to the brightest layers (1)
    const stops = [lerpColor(depths, rock[0], 0.12), ...rock.map((_, i) => rock[rock.length - 1 - i]), lerpColor(rock[0], glow, 0.62)];
    const tone = (light: number) => {
      const at = clamp01(light) * (stops.length - 1);
      const i = Math.min(stops.length - 2, Math.floor(at));
      return lerpColor(stops[i], stops[i + 1], at - i);
    };
    const natural = hasWarmth([bg, ...fgColors]);
    const sand = lerpColor(tone(0.8), glow, 0.35);

    const layer = Math.max(4, scale * 0.026) / layers;
    const stone: Stone = { tone, ink: depths, glow, height, scale, layer, curve: wallCurve };
    const [shift] = rolls(place(0), 1);
    const count = Math.ceil(width / 2 / span) + 1;
    const middle = (k: number) => width / 2 + (k + (shift - 0.5) * 0.12) * span;

    for (let k = -count; k <= count; k++) {
      const cx = middle(k);
      if (cx < -span * 0.75 || cx > width + span * 0.75) continue;
      const own = place(1, k);
      const [windPhase, windSize, beamAt, beamLean, hikerAt, hikerSide, coatRoll, packRoll, second] = rolls(own, 9);
      const wind = (y: number) => Math.sin((y / height) * 4.6 + windPhase * TAU) * mix(0.03, 0.055, windSize) * span * wallCurve;

      // ── The bright end of the canyon ──
      const back = ctx.createLinearGradient(0, 0, 0, height);
      back.addColorStop(0, glow);
      back.addColorStop(0.3, lerpColor(tone(1), glow, 0.4));
      back.addColorStop(0.7, tone(0.78));
      back.addColorStop(1, tone(0.5));
      ctx.fillStyle = back;
      ctx.fillRect(cx - span / 2 - 1, 0, span + 2, height);

      const depth = 5;
      const beam = (from: number, wide: number, lean: number, strength: number) => {
        const [x, ground] = [cx + wind(0) + from * span, height * 0.9];
        const light = ctx.createLinearGradient(0, 0, 0, ground);
        light.addColorStop(0, withAlpha(glow, 0.85 * strength));
        light.addColorStop(0.6, withAlpha(glow, 0.5 * strength));
        light.addColorStop(1, withAlpha(glow, 0.36 * strength));
        for (const grow of [1, 0.6]) {
          ctx.fillStyle = light;
          ctx.beginPath();
          trace(ctx, [
            [x - wide * 0.3 * grow * span, -2], [x + wide * 0.3 * grow * span, -2],
            [x + (lean + wide * 0.62 * grow) * span, ground], [x + (lean - wide * 0.62 * grow) * span, ground],
          ]);
          ctx.fill();
        }
        return x + lean * span;
      };

      // ── Sand ──
      const ground = (near: number) => height * mix(0.8, 1.04, near ** 1.5);
      const floor = ctx.createLinearGradient(0, height * 0.78, 0, height);
      floor.addColorStop(0, lerpColor(sand, tone(0.6), 0.3));
      floor.addColorStop(0.45, sand);
      floor.addColorStop(1, tone(0.42));
      ctx.fillStyle = floor;
      ctx.fillRect(cx - span / 2 - 1, height * 0.8, span + 2, height * 0.2 + 1);
      ctx.strokeStyle = withAlpha(tone(0.3), 0.3);
      ctx.lineCap = 'round';
      for (let i = 0; i < 12; i++) {
        const [rx, rl, rb] = rolls(own, 3);
        const y = height * mix(0.815, 0.99, (i / 11) ** 1.3);
        ctx.lineWidth = Math.max(0.8, scale * mix(0.002, 0.006, i / 11));
        ctx.beginPath();
        const [x, half] = [cx + (rx - 0.5) * span * 0.3, span * mix(0.03, 0.1, rl)];
        ctx.moveTo(x - half, y);
        ctx.quadraticCurveTo(x, y - scale * 0.014 * (rb + 0.3), x + half, y + scale * 0.004);
        ctx.stroke();
      }

      // ── Walls, from the far end to the front ──
      const faces: Face[] = [];
      for (let i = 0; i < depth; i++) {
        const near = i / depth;
        for (const side of (i + k) % 2 === 0 ? ([-1, 1] as const) : ([1, -1] as const)) {
          const [p1, p2, size, shiftX] = rolls(place(2, k, i, side + 1), 4);
          const base = mix(0.018, 0.36, near ** 1.12) + (shiftX - 0.5) * 0.035;
          const swing = wallCurve * mix(0.022, 0.042, size) * mix(0.8, 1.25, near);
          const edge = (y: number) => {
            const v = y / height;
            const wave = Math.sin(v * 5.2 + p1 * TAU) + 0.45 * Math.sin(v * 10.5 + p2 * TAU);
            // The slot is narrow at the top and opens towards the ground.
            return cx + wind(y) * (1 - near) + side * span * (base + swing * wave + 0.075 * ease(0.45, 1, v) - 0.045 * (1 - v));
          };
          faces.push({ edge, end: () => cx + side * span * 0.51, foot: ground(near), near });
        }
      }
      const bright = mix(0.35, 1, lightBeam);
      let pool = cx;
      faces.forEach((face, i) => {
        if (i === 4) {
          pool = beam((beamAt - 0.5) * 0.05, mix(0.05, 0.11, lightBeam), (beamLean - 0.5) * 0.16, bright);
          disc(ctx, withAlpha(glow, 0.75 * bright), pool, height * 0.895, span * 0.085, height * 0.022);
        }
        drawFace(ctx, face, stone, place(3, k, i));
      });
      if (lightBeam > 0.4) beam((second - 0.5) * 0.08 + 0.03, 0.022, (second - 0.5) * 0.3, (lightBeam - 0.3) * 0.9);

      // ── Dust in the light ──
      const dust = place(4, k);
      for (let i = 0; i < 70; i++) {
        const [dx, dy, size, shine] = rolls(dust, 4);
        if (i > lightBeam * 70) continue;
        const y = height * dy * 0.92;
        const x = mix(cx + wind(0), pool, dy) + (dx - 0.5) * span * mix(0.05, 0.16, dy);
        disc(ctx, withAlpha(glow, mix(0.35, 0.95, shine)), x, y, Math.max(0.6, scale * mix(0.0016, 0.0065, size ** 3)));
      }

      // ── A hiker in the pool of light ──
      const size = scale * 0.125;
      const [hx, hy] = [pool + (hikerAt - 0.5) * span * 0.04, height * 0.915];
      for (let i = 0; i < 7; i++) {
        const t = i / 6;
        disc(ctx, withAlpha(tone(0.22), 0.5), hx + (i % 2 ? 1 : -1) * size * 0.1 + (t * t * 0.4) * size * (hikerSide - 0.5), mix(hy + size * 0.12, height * 1.0, t), size * 0.06, size * 0.028);
      }
      ctx.save();
      ctx.translate(hx, hy);
      disc(ctx, withAlpha(depths, 0.5), 0.1 * size, 0, size * 0.32, size * 0.06);
      ctx.scale(hikerSide < 0.5 ? -size : size, size);
      const cool = [...withoutColor(colors, rock[0])].sort((p, q) => contrastRatio(q, sand) - contrastRatio(p, sand));
      drawHiker(ctx, {
        skin: natural ? lerpColor(nearestHue(colors, 24), pale, 0.45) : lerpColor(ink, pale, 0.7),
        coat: cool[Math.floor(coatRoll * Math.min(2, cool.length))],
        pack: nearestHue(colors, packRoll < 0.5 ? 200 : 130),
        legs: lerpColor(ink, colors[colors.length - 1], 0.25),
        hat: lerpColor(depths, sand, 0.25),
        ink: depths,
        glow,
      });
      ctx.restore();
    }

    // ── Fins of rock between two canyons stand closest to the viewer ──
    for (let k = -count - 1; k <= count; k++) {
      const x = middle(k) + span / 2;
      if (x < -span * 0.3 || x > width + span * 0.3) continue;
      const own = place(5, k);
      const [p1, p2, p3, p4] = rolls(own, 4);
      const rim = (side: 1 | -1, a: number, b: number) => (y: number) => {
        const v = y / height;
        return x + side * span * (0.1 + wallCurve * 0.03 * (Math.sin(v * 4.8 + a * TAU) + 0.4 * Math.sin(v * 9.4 + b * TAU)) - 0.03 * ease(0.5, 1, v));
      };
      drawFace(ctx, { edge: rim(-1, p1, p2), end: rim(1, p3, p4), fin: true, foot: height * 1.05, near: 1 }, stone, forkRand(own));
    }
    ctx.restore();
  },
};
