import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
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
import { contrastingColor, forkPlaces, forkRand, nearestHue, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pondSize', label: 'Pond Size', min: 14, max: 32, step: 1, defaultValue: 21 },
  { type: 'slider', key: 'crust', label: 'Salt Crust', min: 0.25, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'tintRange', label: 'Tint Range', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Wave = (t: number) => number;

/** A smooth endless wave between about -1 and 1. */
function makeWave(rand: Rand): Wave {
  const [a, b, c] = [rand() * TAU, rand() * TAU, rand() * TAU];
  return (t) => (Math.sin(t + a) + 0.7 * Math.sin(t * 2.17 + b) + 0.4 * Math.sin(t * 4.31 + c)) / 1.7;
}

/** Colours in hue order, mixed at any place on a closed loop, so close values give related tints. */
function colorLoop(colors: readonly string[], paper: string): (t: number) => string {
  const hue = (color: string) => rgbToHsl(...hexToRgb(color)).h;
  const vivid = colors.filter((color) => {
    const { s, l } = rgbToHsl(...hexToRgb(color));
    return s >= 16 && l >= 20 && l <= 86;
  });
  const stops = [...(vivid.length > 1 ? vivid : colors)].sort((a, b) => hue(a) - hue(b));
  if (stops.length < 3) {
    const [first, last] = [stops[0], stops[stops.length - 1]];
    stops.splice(0, stops.length, first, lerpColor(paper, first, 0.62), lerpColor(paper, last, 0.3), lerpColor(paper, last, 0.8));
  }
  return (t) => {
    const at = (((t % 1) + 1) % 1) * stops.length;
    const i = Math.floor(at);
    return lerpColor(stops[i], stops[(i + 1) % stops.length], at - i);
  };
}

function fillPoints(ctx: Ctx, points: readonly Point[], color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const { x, y } of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

/** One basin in its strip: `along` runs with the coast in pixels, `across` from 0 to 1. */
interface Basin {
  from: number;
  to: number;
  top: number;
  bottom: number;
}

// scheme-mode: semantic — bg tints for salt and dikes, foreground colours for the brine
export const saltEvaporationPonds: PatternGenerator = {
  name: 'salt-evaporation-ponds',
  displayName: 'Salt Evaporation Ponds',
  description:
    'Coastal salt pans from the air: long curved evaporation ponds in shifting pink, amber, green and blue brine, white salt crust in the corners, dikes, feeder channels, salt heaps and wading birds.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pondSize = getParam(options, paramDefs, 'pondSize') / 100;
    const crust = getParam(options, paramDefs, 'crust');
    const tintRange = getParam(options, paramDefs, 'tintRange');
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);
    const places = forkPlaces(rand);

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const brightness = (color: string) => contrastRatio(color, '#000000');
    const palest = [bg, ...pool].reduce((best, color) => (brightness(color) > brightness(best) ? color : best));
    const darkest = [bg, ...pool].reduce((best, color) => (brightness(color) < brightness(best) ? color : best));
    const warm = nearestHue(pool, 32);
    const lightPaper = palest === bg;
    const land = lerpColor(bg, warm, lightPaper ? 0.34 : 0.26);
    const salt = lerpColor(palest, '#ffffff', 0.55);
    const shade = lerpColor(darkest, '#000000', 0.3);
    const brine = colorLoop(pool, bg);
    const sea = pool.length > 2 ? nearestHue(pool, 205) : pool[0];

    const unit = Math.min(width, height) / granularity;
    const strip = pondSize * unit;
    const dike = strip * 0.05;
    const crustWidth = strip * (0.02 + 0.13 * crust);
    const tilt = (setting() < 0.5 ? -1 : 1) * (0.14 + setting() * 0.4);
    const shiftY = setting();
    const phase = setting();
    const drift = setting() < 0.5 ? -1 : 1;
    const seaStrip = Math.floor(setting() * 3) + 2;
    const coast = makeWave(setting);

    ctx.fillStyle = land;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(tilt);
    const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
    const inView = (x: number, y: number, r: number) =>
      Math.abs(x * cos - y * sin) < width / 2 + r && Math.abs(x * sin + y * cos) < height / 2 + r;

    // Strips between two dikes. Every dike follows the coast and adds a little wander of its own.
    const swing = unit * 0.15;
    const dikes = new Map<number, Wave>();
    const dikeY = (index: number, x: number) => {
      let wave = dikes.get(index);
      if (!wave) {
        wave = makeWave(places(index, 0, 1));
        dikes.set(index, wave);
      }
      return (index + shiftY) * strip + coast(x / (unit * 0.62)) * swing + wave(x / (unit * 0.5)) * strip * 0.2;
    };
    const half = Math.hypot(width, height) / 2;
    const rows = Math.ceil((half + swing * 1.3) / strip) + 1;
    const step = Math.max(2.5, strip * 0.055);

    const outline = (row: number, basin: Basin, lean: readonly [number, number], inset: number, corner: number, ragged: number, wave: Wave) => {
      const { from, to, top, bottom } = basin;
      const tall = strip * (bottom - top);
      const wide = to - from;
      const pad = Math.min(inset, tall * 0.3, wide * 0.3);
      const round = Math.min(corner, tall / 2 - pad, wide / 2 - pad);
      const points: Point[] = [];
      const total = 2 * (Math.max(0, wide - (pad + round) * 2) + Math.max(0, tall - (pad + round) * 2)) + round * TAU;
      let travelled = 0;
      const add = (along: number, down: number, nx: number, ny: number) => {
        // The last fifth blends into the start, so the shore closes without a notch.
        const blend = Math.max(0, (travelled / total - 0.8) / 0.2);
        const at = travelled / (strip * 0.3);
        const ripple = wave(at) * (1 - blend) + wave(at - total / (strip * 0.3)) * blend;
        const push = (ripple * 0.5 + 0.5) * ragged;
        const t = (down + ny * push) / tall;
        const across = top + (bottom - top) * t;
        const share = (along + nx * push) / wide;
        const x = from + lean[0] * (across - 0.5) + share * (wide + (lean[1] - lean[0]) * (across - 0.5));
        const upper = dikeY(row, x);
        points.push({ x, y: upper + (dikeY(row + 1, x) - upper) * across });
      };
      const sides: [number, number, number, number, number][] = [
        [pad, pad, 1, 0, wide - pad * 2],
        [wide - pad, pad, 0, 1, tall - pad * 2],
        [wide - pad, tall - pad, -1, 0, wide - pad * 2],
        [pad, tall - pad, 0, -1, tall - pad * 2],
      ];
      for (const [x, y, dx, dy, length] of sides) {
        const straight = Math.max(0, length - round * 2);
        const steps = Math.max(1, Math.ceil(straight / step));
        for (let i = 0; i <= steps; i++) {
          const at = round + (i / steps) * straight;
          travelled += straight / steps;
          add(x + dx * at, y + dy * at, -dy, dx);
        }
        const [cx, cy] = [x + dx * (length - round) - dy * round, y + dy * (length - round) + dx * round];
        for (let i = 1; i < 6; i++) {
          const angle = (i / 6) * (Math.PI / 2);
          const [ox, oy] = [Math.sin(angle), Math.cos(angle)];
          travelled += (round * Math.PI) / 10;
          const [nx, ny] = [-(dx * ox + dy * oy), -(dy * ox - dx * oy)];
          add(cx - nx * round, cy - ny * round, nx, ny);
        }
      }
      return points;
    };

    const drawPond = (row: number, basin: Basin, lean: readonly [number, number], tint: number, dry: number, spot: Rand) => {
      const [paleRoll, streakRoll, birdRoll, raftRoll] = Array.from({ length: 4 }, spot);
      const waves = [makeWave(spot), makeWave(spot), makeWave(spot)];
      const tall = strip * (basin.bottom - basin.top);
      const scale = Math.min(1, 0.45 + (0.55 * Math.min(tall, basin.to - basin.from)) / strip);
      const salty = crustWidth * scale * (0.75 + dry * 0.3);
      const color = lerpColor(brine(tint), salt, paleRoll < 0.25 ? 0.42 : dry > 0.8 ? 0.22 : 0);
      const bank = outline(row, basin, lean, dike * scale, strip * 0.13 * scale, dike * 0.4 * scale, waves[0]);
      fillPoints(ctx, bank, salt);
      const wetEdge = dike * scale + salty * 0.35;
      fillPoints(ctx, outline(row, basin, lean, wetEdge, strip * 0.26 * scale, salty * 1.1, waves[1]), lerpColor(color, salt, 0.5));
      const water = outline(row, basin, lean, wetEdge + salty * 0.55, strip * 0.3 * scale, salty * 1.2, waves[1]);
      fillPoints(ctx, water, color);

      const wide = basin.to - basin.from;
      if (tall < strip * 0.34 || wide < strip * 0.8) return;
      ctx.save();
      ctx.beginPath();
      for (const { x, y } of water) ctx.lineTo(x, y);
      ctx.closePath();
      ctx.clip();
      const at = (share: number, down: number): Point => {
        const across = basin.top + (basin.bottom - basin.top) * down;
        const x = basin.from + share * wide;
        const upper = dikeY(row, x);
        return { x, y: upper + (dikeY(row + 1, x) - upper) * across };
      };
      // Deeper water towards one side, then salt rafts and wind lines.
      const deep: Point[] = [];
      const low = 0.45 + streakRoll * 0.3;
      for (let i = 0; i <= 30; i++) deep.push(at(i / 30, low + waves[2]((i / 30) * 4) * 0.13));
      for (let i = 30; i >= 0; i--) deep.push(at(i / 30, 1.1));
      fillPoints(ctx, deep, lerpColor(color, shade, 0.13));
      ctx.lineCap = 'round';
      ctx.strokeStyle = lerpColor(color, salt, 0.4);
      ctx.lineWidth = strip * 0.014;
      ctx.beginPath();
      const streaks = Math.min(9, Math.round((wide / strip) * 2.4));
      for (let i = 0; i < 9; i++) {
        const [share, down, length] = [spot(), 0.16 + spot() * 0.68, 0.18 + spot() * 0.4];
        if (i >= streaks) continue;
        for (let k = 0; k <= 10; k++) {
          const point = at(share + ((k / 10) * length * strip) / wide, down + Math.sin(share * 40 + k * 0.7) * 0.018);
          if (k === 0) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
        }
      }
      ctx.stroke();
      if (raftRoll < 0.3 + crust * 0.5) {
        ctx.fillStyle = salt;
        ctx.beginPath();
        const corner = at(raftRoll < 0.3 ? 0.06 : 0.94, streakRoll < 0.5 ? 0.1 : 0.88);
        for (let i = 0; i < 9; i++) {
          const [angle, away] = [spot() * TAU, spot() * strip * 0.34];
          const r = strip * (0.012 + 0.035 * (1 - away / (strip * 0.34)) * (0.5 + crust));
          const [x, y] = [corner.x + Math.cos(angle) * away, corner.y + Math.sin(angle) * away * 0.6];
          ctx.moveTo(x + r * 1.6, y);
          ctx.ellipse(x, y, r * 1.6, r, 0, 0, TAU);
        }
        ctx.fill();
      }
      if (birdRoll < 0.4) {
        // A flock wades in the shallows: a body, a neck and a long shadow for each bird.
        const flock = at(0.3 + spot() * 0.4, 0.35 + spot() * 0.25);
        const plume = contrastingColor(color, [salt, nearestHue(pool, 8), shade], 1.7);
        for (let i = 0; i < 13; i++) {
          const [angle, away, turn] = [spot() * TAU, Math.sqrt(spot()) * strip * 0.3, spot() < 0.5 ? -1 : 1];
          const [x, y, r] = [flock.x + Math.cos(angle) * away * 1.7, flock.y + Math.sin(angle) * away * 0.7, strip * 0.017];
          ctx.strokeStyle = withAlpha(shade, 0.4);
          ctx.lineWidth = r * 0.7;
          ctx.beginPath();
          ctx.moveTo(x, y + r);
          ctx.lineTo(x + r * 1.8, y + r * 3);
          ctx.stroke();
          ctx.fillStyle = plume;
          ctx.strokeStyle = plume;
          ctx.beginPath();
          ctx.ellipse(x, y, r * 1.5, r, 0, 0, TAU);
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(x + turn * r, y);
          ctx.quadraticCurveTo(x + turn * r * 2.6, y - r * 0.4, x + turn * r * 2.2, y - r * 1.8);
          ctx.stroke();
        }
      }
      ctx.restore();
    };

    for (let row = -rows; row <= rows; row++) {
      const lane = places(row, 1);
      const [lengthRoll, startRoll, rowTint] = Array.from({ length: 3 }, lane);
      const cycle = ((((row + seaStrip) % 8) + 8) % 8);
      if (cycle === 0) {
        // The open lagoon that feeds the ponds, with a few swell lines.
        const shore = (inset: number) => {
          const points: Point[] = [];
          for (let x = -half; x <= half + step; x += step * 1.5) points.push({ x, y: dikeY(row, x) + inset });
          for (let x = half; x >= -half - step; x -= step * 1.5) points.push({ x, y: dikeY(row + 1, x) - inset });
          return points;
        };
        fillPoints(ctx, shore(dike * 0.6), salt);
        fillPoints(ctx, shore(dike * 1.4), lerpColor(sea, salt, 0.45));
        fillPoints(ctx, shore(dike * 3), sea);
        ctx.strokeStyle = lerpColor(sea, salt, 0.35);
        ctx.lineWidth = strip * 0.02;
        ctx.lineCap = 'round';
        ctx.beginPath();
        const swell = strip * 0.3;
        for (let i = -Math.ceil(half / swell); i <= half / swell; i++) {
          const mark = places(row, i, 2);
          const [across, shift] = [0.25 + mark() * 0.5, mark() * swell];
          for (let k = 0; k <= 8; k++) {
            const x = i * swell + shift + (k / 8) * strip * 0.36;
            const upper = dikeY(row, x);
            const y = upper + (dikeY(row + 1, x) - upper) * across + Math.sin((k / 8) * TAU) * strip * 0.018;
            if (k === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
        continue;
      }
      const long = strip * (lengthRoll < 0.35 ? 1.9 : lengthRoll < 0.75 ? 2.7 : 3.7);
      const edge = (col: number) => {
        const [shift, slant] = Array.from({ length: 2 }, places(row, col, 3));
        return { x: (col + startRoll + (shift - 0.5) * 0.5) * long, lean: (slant - 0.5) * strip * 0.5 };
      };
      const cols = Math.ceil(half / long) + 2;
      for (let col = -cols; col <= cols; col++) {
        const [left, right] = [edge(col), edge(col + 1)];
        const middle = (left.x + right.x) / 2;
        if (!inView(middle, dikeY(row, middle) + strip / 2, (right.x - left.x) / 2 + strip)) continue;
        const spot = places(row, col, 4);
        const [kindRoll, countRoll, stepRoll] = Array.from({ length: 3 }, spot);
        const wobble = Math.sin(middle / (unit * 0.45) + rowTint * 2) * 0.13;
        const tint = phase + tintRange * (row * 0.13 * drift + wobble + (rowTint - 0.5) * 0.12);
        const jump = (stepRoll < 0.5 ? -1 : 1) * 0.075 * tintRange;
        const lean = [left.lean, right.lean] as const;
        const [down, wide] = kindRoll < 0.3 ? [1, 1]
          : kindRoll < 0.56 ? [2 + Math.floor(countRoll * 2), 1]
          : kindRoll < 0.8 ? [1, 2 + Math.floor(countRoll * 3)]
          : [2, 4 + Math.floor(countRoll * 3)];
        const dry = down > 1 && wide > 1 ? 1 : 0.4;
        for (let i = 0; i < down; i++) {
          for (let k = 0; k < wide; k++) {
            const [from, to] = [k, k + 1].map((n) => left.x + ((right.x - left.x) * n) / wide);
            const lay = [k, k + 1].map((n) => lean[0] + ((lean[1] - lean[0]) * n) / wide);
            drawPond(
              row,
              { from, to, top: i / down, bottom: (i + 1) / down },
              [lay[0], lay[1]],
              tint + jump * (i * 1.3 + k),
              dry,
              places(row, col, 5 + i * 16 + k),
            );
          }
        }
      }
    }

    // A feeder channel runs on some dikes, with sluice gates and heaps of raked salt beside it.
    for (let row = -rows; row <= rows; row++) {
      if (((((row + seaStrip) % 4) + 4) % 4) !== 2) continue;
      const trace = () => {
        ctx.beginPath();
        for (let x = -half; x <= half + step; x += step * 1.5) ctx.lineTo(x, dikeY(row, x));
      };
      ctx.lineJoin = 'round';
      ctx.lineCap = 'butt';
      for (const [thick, color] of [[0.21, land], [0.12, salt], [0.08, sea]] as const) {
        trace();
        ctx.lineWidth = strip * thick;
        ctx.strokeStyle = color;
        ctx.stroke();
      }
      const gap = strip * 0.42;
      for (let i = -Math.ceil(half / gap); i <= half / gap; i++) {
        const [kind, side, size] = Array.from({ length: 3 }, places(row, i, 6));
        const x = i * gap;
        const y = dikeY(row, x);
        if (!inView(x, y, strip * 0.3)) continue;
        if (kind < 0.22) {
          const w = strip * 0.045;
          ctx.fillStyle = shade;
          ctx.fillRect(x - w / 2, y - strip * 0.085, w, strip * 0.17);
          ctx.fillStyle = warm;
          ctx.fillRect(x - w * 1.2, y - strip * 0.085, w * 2.4, w * 0.9);
          ctx.fillRect(x - w * 1.2, y + strip * 0.085 - w * 0.9, w * 2.4, w * 0.9);
        } else if (kind < 0.62) {
          const r = strip * (0.055 + size * 0.03);
          const base = y + (side < 0.5 ? -1 : 1) * strip * 0.15;
          for (let k = 0; k < 3; k++) {
            const cx = x + (k - 1) * r * 1.9;
            ctx.fillStyle = withAlpha(shade, 0.4);
            ctx.beginPath();
            ctx.moveTo(cx, base - r);
            ctx.lineTo(cx + r * 2.1, base + r * 1.3);
            ctx.lineTo(cx - r * 0.4, base + r);
            ctx.closePath();
            ctx.fill();
            for (const [share, offset, color] of [[1, 0, lerpColor(salt, lerpColor(shade, warm, 0.5), 0.28)], [0.78, 0.19, salt]] as const) {
              ctx.fillStyle = color;
              ctx.beginPath();
              ctx.arc(cx - r * offset, base - r * offset, r * share, 0, TAU);
              ctx.fill();
            }
          }
        }
      }
    }
    ctx.restore();
  },
};
