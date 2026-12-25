import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'districts', label: 'Districts', min: 1, max: 1.9, step: 0.1, defaultValue: 1.4 },
  { type: 'slider', key: 'glow', label: 'Glow', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'streetDensity', label: 'Street Density', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;

/** A quick repeatable number from 0 to 1 for one lamp. */
function chance(seed: number, a: number, b: number): number {
  let hash = Math.imul(seed ^ Math.imul(a + 0x5bd1, 0x9e3779b1), 0x85ebca6b) ^ Math.imul(b + 0x27d4, 0xc2b2ae35);
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
  return ((hash ^ (hash >>> 13)) >>> 0) / 4294967296;
}

interface District {
  x: number;
  y: number;
  strength: number;
  radius: number;
  angle: number;
  seed: number;
  accent: string;
}

// scheme-mode: semantic — the darkest colour is the night, every other colour becomes light
export const cityLightsAerial: PatternGenerator = {
  name: 'city-lights-aerial',
  displayName: 'City Lights Aerial',
  description:
    'A city at night from a plane window: glowing downtown districts, bright highways with white and red traffic, street grids of tiny lamps, dark parks, a lit stadium and a black river with bridges.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const districtCount = getParam(options, paramDefs, 'districts');
    const glow = getParam(options, paramDefs, 'glow');
    const streetDensity = getParam(options, paramDefs, 'streetDensity');
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);
    const places = forkPlaces(rand);
    const roadPlaces = forkPlaces(rand);

    // Night is the darkest colour of the palette, on light papers too: lamps only glow on dark ground.
    const brightness = (color: string) => contrastRatio(color, '#000000');
    const palette = [bg, ...fgColors];
    const darkest = palette.reduce((best, color) => (brightness(color) < brightness(best) ? color : best));
    const cool = nearestHue(palette, 225);
    const tinted = lerpColor(darkest, cool, brightness(cool) < 4.5 ? 0.62 : 0.16);
    const night = lerpColor(tinted, '#000000', brightness(tinted) > 2.4 ? 0.6 : 0.22);
    const lamps = palette.filter((color) => contrastRatio(color, night) >= 2.6);
    const lights = lamps.length > 0 ? lamps : [lerpColor(darkest, '#ffffff', 0.8)];
    const white = lights.reduce((best, color) => (brightness(color) > brightness(best) ? color : best));
    const warm = nearestHue(lights, 42);
    const tail = nearestHue(lights, 8);
    const accents = lights.filter((color) => color !== white && color !== warm);
    const land = night;
    const water = lerpColor(night, '#000000', 0.5);

    const unit = Math.min(width, height) / granularity;
    const cell = (unit * 0.98) / districtCount;
    const [shiftX, shiftY] = [setting(), setting()];
    const tilt = setting() * TAU;
    const riverShift = (setting() < 0.5 ? -1 : 1) * (0.1 + setting() * 0.3);
    const seed = Math.floor(setting() * 4294967296);
    const [bendA, bendB, bendC] = [setting() * TAU, setting() * TAU, setting() * TAU];
    const [metroX, metroY] = [(setting() - 0.5) * unit * 0.6, (setting() - 0.5) * unit * 0.4];
    const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];

    ctx.fillStyle = land;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    const [halfW, halfH] = [width / 2, height / 2];
    const inView = (x: number, y: number, r: number) => Math.abs(x) < halfW + r && Math.abs(y) < halfH + r;

    // Rivers repeat far apart, so an ordinary view has one of them.
    const period = unit * 2.7;
    const course = (along: number) => {
      const t = along / (unit * 0.34);
      return unit * (0.11 * Math.sin(t + bendA) + 0.07 * Math.sin(t * 0.57 + bendB) + 0.02 * Math.sin(t * 2.3 + bendC));
    };
    const riverWidth = (along: number) => unit * (0.042 + 0.014 * Math.sin(along / (unit * 0.27) + bendC));
    /** Distance to the middle of the nearest river, less half its width. Negative means water. */
    const shore = (x: number, y: number) => {
      const [along, across] = [x * cos + y * sin, y * cos - x * sin];
      const offset = across - course(along) - riverShift * unit;
      return Math.abs(offset - Math.round(offset / period) * period) * 0.93 - riverWidth(along);
    };

    // Towns stand on a loose grid; the strong ones are downtowns.
    const known = new Map<string, District>();
    const town = (col: number, row: number): District => {
      const key = `${col},${row}`;
      const found = known.get(key);
      if (found) return found;
      const [dx, dy, size, angle, own, accent] = Array.from({ length: 6 }, places(col, row));
      let [x, y] = [(col + shiftX + (dx - 0.5) * 0.66) * cell, (row + shiftY + (dy - 0.5) * 0.66) * cell];
      const gap = unit * 0.1 - shore(x, y);
      if (gap > 0) {
        // Centres stand beside the water, not in it.
        const side = shore(x - sin * unit * 0.01, y + cos * unit * 0.01) > shore(x, y) ? 1 : -1;
        x -= sin * gap * side;
        y += cos * gap * side;
      }
      // The metropolis fades into open country and comes back further away.
      const metro = 0.5 + 0.25 * (Math.cos((x - metroX) / (unit * 0.6)) + Math.cos((y - metroY) / (unit * 0.52)));
      const rank = (col + row) % 2 === 0 ? 0.72 + size * 0.28 : size < 0.25 ? 0.1 : 0.26 + size * 0.46;
      const strength = rank * (0.3 + 0.7 * Math.min(1, metro * 1.35));
      const district = {
        x,
        y,
        strength,
        radius: cell * (0.46 + 0.42 * strength),
        angle: angle * Math.PI,
        seed: Math.floor(own * 4294967296),
        accent: accents.length > 0 ? accents[Math.floor(accent * accents.length)] : white,
      };
      known.set(key, district);
      return district;
    };
    const cols = Math.ceil(halfW / cell) + 1;
    const rows = Math.ceil(halfH / cell) + 1;
    const towns: { col: number; row: number; district: District }[] = [];
    for (let row = -rows - 1; row <= rows; row++) {
      for (let col = -cols - 1; col <= cols; col++) towns.push({ col, row, district: town(col, row) });
    }

    // Haze over the built-up land.
    for (const { district } of towns) {
      const { x, y, radius, strength } = district;
      if (!inView(x, y, radius * 1.3)) continue;
      const haze = ctx.createRadialGradient(x, y, 0, x, y, radius * (0.8 + glow * 0.45));
      const tone = lerpColor(warm, district.accent, 0.22);
      haze.addColorStop(0, withAlpha(tone, glow * strength * 0.85));
      haze.addColorStop(0.16, withAlpha(tone, glow * strength * 0.5));
      haze.addColorStop(0.45, withAlpha(tone, glow * strength * 0.09));
      haze.addColorStop(1, withAlpha(tone, 0));
      ctx.fillStyle = haze;
      ctx.fillRect(x - radius * 1.3, y - radius * 1.3, radius * 2.6, radius * 2.6);
    }

    const block = (unit * 0.036) / streetDensity;
    /** Street lines are a little uneven, so blocks differ in width. */
    const streetAt = (own: number, street: number, crossing: number) =>
      (street + (chance(own, street, 11 + crossing) - 0.5) * 0.4) * block;
    // Blocks with lit windows: solid patches that get rarer away from downtown.
    for (const { district } of towns) {
      const { x: cx, y: cy, radius, angle, seed: own, strength } = district;
      if (!inView(cx, cy, radius)) continue;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);
      const span = Math.ceil((radius * 0.72) / block);
      for (let i = -span; i < span; i++) {
        for (let k = -span; k < span; k++) {
          const near = 1 - Math.hypot(i + 0.5, k + 0.5) / span;
          const roll = chance(own, i + 300, k + 300);
          if (near <= 0 || roll > near * near * 1.1 * (0.4 + strength)) continue;
          const [left, right] = [streetAt(own, i, 0), streetAt(own, i + 1, 0)];
          const [top, bottom] = [streetAt(own, k, 1), streetAt(own, k + 1, 1)];
          const pad = block * 0.17;
          const tone = roll * 7919 - Math.floor(roll * 7919);
          ctx.fillStyle = withAlpha(tone < 0.7 ? warm : tone < 0.88 ? white : district.accent, (0.14 + near * 0.5) * (0.45 + glow * 0.55));
          ctx.fillRect(left + pad, top + pad, right - left - pad * 2, bottom - top - pad * 2);
        }
      }
      ctx.restore();
    }

    // Water, with a faint lit rim.
    const reach = Math.hypot(halfW, halfH) + unit * 0.2;
    const riverRange = Math.ceil((reach + unit * 0.4) / period);
    const banks: { point: Point; inward: Point; river: number; index: number }[] = [];
    for (let river = -riverRange; river <= riverRange; river++) {
      const step = unit * 0.02;
      const count = Math.ceil(reach / step);
      const at = (i: number, side: number, extra: number): Point => {
        const along = i * step;
        const across = course(along) + riverShift * unit + river * period + side * (riverWidth(along) + extra);
        return { x: along * cos - across * sin, y: along * sin + across * cos };
      };
      ctx.beginPath();
      for (let i = -count; i <= count; i++) {
        const p = at(i, -1, 0);
        ctx.lineTo(p.x, p.y);
      }
      for (let i = count; i >= -count; i--) {
        const p = at(i, 1, 0);
        ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.fillStyle = water;
      ctx.fill();
      for (let i = -count; i <= count; i++) {
        for (const side of [-1, 1]) {
          const point = at(i, side, unit * 0.007);
          if (inView(point.x, point.y, 0)) banks.push({ point, inward: at(i, side, -unit * 0.03), river: river * 2 + (side + 1) / 2, index: i });
        }
      }
    }

    // Lamps are collected by colour and strength, then painted together.
    const batches = new Map<string, number[]>();
    const lamp = (x: number, y: number, r: number, color: string, alpha: number) => {
      const key = `${color}|${Math.max(1, Math.min(5, Math.ceil(alpha * 5)))}`;
      const batch = batches.get(key);
      if (batch) batch.push(x, y, r);
      else batches.set(key, [x, y, r]);
    };
    const halos: [number, number, number, string][] = [];

    /** The town whose streets cover a place, with its share of brightness there. */
    const ownerOf = (x: number, y: number) => {
      const [col, row] = [Math.round(x / cell - shiftX), Math.round(y / cell - shiftY)];
      let best: District | undefined;
      let share = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const other = town(col + dx, row + dy);
          const lit = (1 - Math.hypot(other.x - x, other.y - y) / other.radius) * (0.4 + other.strength * 0.6);
          if (lit > share) {
            best = other;
            share = lit;
          }
        }
      }
      return { best, share };
    };

    const lampGap = Math.max(block / 3.4, 2.1);
    const small = unit * 0.0019;
    for (const { district } of towns) {
      const { x: cx, y: cy, radius, angle, seed: own, strength } = district;
      if (!inView(cx, cy, radius)) continue;
      const [ax, ay] = [Math.cos(angle), Math.sin(angle)];
      const streets = Math.ceil(radius / block);
      const lampsPerStreet = Math.ceil(radius / lampGap);
      // A park is a dark rectangle of a few blocks near the centre.
      const parkX = block * (2 + Math.floor(chance(own, 1, 1) * 4)) * (chance(own, 1, 2) < 0.5 ? -1 : 1);
      const parkY = block * (1 + Math.floor(chance(own, 1, 3) * 3)) * (chance(own, 1, 4) < 0.5 ? -1 : 1);
      const [parkW, parkH] = [block * 1.6, block * (2.6 + chance(own, 1, 5) * 1.6)];
      const hasPark = strength > 0.6;
      for (const crossing of [0, 1]) {
        for (let street = -streets; street <= streets; street++) {
          const shift = streetAt(own, street, crossing);
          const main = ((street % 4) + 4) % 4 === 0;
          const bridge = main && chance(own, street, 21 + crossing) < 0.5;
          const kept = chance(own, street, 31 + crossing);
          for (let k = -lampsPerStreet; k <= lampsPerStreet; k++) {
            const run = k * lampGap;
            const [u, v] = crossing === 0 ? [shift, run] : [run, shift];
            const x = cx + u * ax - v * ay;
            const y = cy + u * ay + v * ax;
            if (!inView(x, y, 2)) continue;
            const away = Math.hypot(u, v) / radius;
            if (away > 1) continue;
            const roll = chance(own ^ (crossing * 7919), street, k);
            const near = 1 - away;
            if (!main && kept > 0.25 + near * 1.5) continue;
            if (roll > near * 1.7 + (main ? 0.24 : 0)) continue;
            if (hasPark && Math.abs(u - parkX) < parkW && Math.abs(v - parkY) < parkH) continue;
            const { best, share } = ownerOf(x, y);
            if (best !== district) continue;
            if (shore(x, y) < unit * 0.008 && !bridge) continue;
            const tint = chance(own, k, street + 97 * crossing);
            const color = tint < 0.6 ? warm : tint < 0.86 ? white : district.accent;
            const size = small * (main ? 1.35 : 0.85) * (0.75 + share * 0.9 + (roll < 0.05 ? 0.9 : 0));
            lamp(x, y, size, color, Math.min(1, 0.22 + share * 1.1 + (main ? 0.2 : 0)));
          }
        }
      }
      if (hasPark) {
        // Lamps along the park's edge keep its shape readable.
        for (let i = 0; i < 26; i++) {
          const t = (i / 26) * 4;
          const [a, b] = t < 1 ? [t * 2 - 1, -1] : t < 2 ? [1, t * 2 - 3] : t < 3 ? [5 - t * 2, 1] : [-1, 7 - t * 2];
          const [u, v] = [parkX + a * parkW * 0.96, parkY + b * parkH * 0.96];
          const [x, y] = [cx + u * ax - v * ay, cy + u * ay + v * ax];
          if (shore(x, y) > unit * 0.01) lamp(x, y, small * 1.3, warm, 0.9);
        }
      }
      if (strength > 0.55) {
        // Towers downtown.
        for (let i = 0; i < 16; i++) {
          const [turn, away, big] = [chance(own, i, 51) * TAU, chance(own, i, 52) * radius * 0.2, chance(own, i, 53)];
          const [x, y] = [cx + Math.cos(turn) * away, cy + Math.sin(turn) * away];
          if (shore(x, y) < unit * 0.012) continue;
          const r = unit * (0.0032 + big * big * 0.0055) * (0.6 + strength * 0.5);
          lamp(x, y, r, big > 0.5 ? white : warm, 1);
          halos.push([x, y, r * 3.6, warm]);
        }
      }
    }

    // Highways join neighbouring towns, white lights one way and red ones the other.
    const highway = (from: District, to: District, bendRoll: number, own: number, weight: number) => {
      const [dx, dy] = [to.x - from.x, to.y - from.y];
      const bend = (bendRoll - 0.5) * 0.7;
      const [mx, my] = [(from.x + to.x) / 2 - dy * bend, (from.y + to.y) / 2 + dx * bend];
      const length = Math.hypot(dx, dy) * (1 + bend * bend);
      if (!inView((from.x + to.x) / 2, (from.y + to.y) / 2, length)) return;
      const at = (t: number): Point => {
        const s = 1 - t;
        return { x: s * s * from.x + 2 * s * t * mx + t * t * to.x, y: s * s * from.y + 2 * s * t * my + t * t * to.y };
      };
      const trace = () => {
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.quadraticCurveTo(mx, my, to.x, to.y);
      };
      ctx.lineCap = 'round';
      for (const [thick, alpha] of [[0.034, 0.1 + glow * 0.09], [0.016, 0.16 + glow * 0.22]] as const) {
        trace();
        ctx.strokeStyle = withAlpha(warm, alpha);
        ctx.lineWidth = unit * thick * weight;
        ctx.stroke();
      }
      const gap = Math.max(unit * 0.0092, 2.4);
      const count = Math.ceil(length / gap);
      for (let i = 0; i < count; i++) {
        const p = at(i / count);
        const q = at((i + 0.5) / count);
        if (!inView(p.x, p.y, 4)) continue;
        const [tx, ty] = [q.x - p.x, q.y - p.y];
        const norm = Math.hypot(tx, ty) || 1;
        const side = unit * 0.0046 * weight;
        for (const way of [-1, 1]) {
          const roll = chance(own, i, way);
          if (roll < 0.1) continue;
          const [x, y] = [p.x - (ty / norm) * side * way, p.y + (tx / norm) * side * way];
          lamp(x, y, unit * 0.0031 * weight * (0.8 + roll * 0.5), way < 0 ? (roll > 0.45 ? white : warm) : tail, 1);
        }
        if (i % 5 === 0 && shore(p.x, p.y) < 0) {
          lamp(p.x, p.y, unit * 0.0052 * weight, white, 1);
          halos.push([p.x, p.y, unit * 0.016 * weight, warm]);
        }
      }
    };
    for (const { col, row, district } of towns) {
      const [right, down, cross, bendRight, bendDown, bendCross, own] = Array.from({ length: 7 }, roadPlaces(col, row));
      const base = Math.floor(own * 4294967296);
      const weight = (other: District, roll: number) => 0.62 + 0.42 * Math.min(1, district.strength + other.strength) * (roll < 0.6 ? 1.35 : 0.8);
      const [east, south] = [town(col + 1, row), town(col, row + 1)];
      if (right < 0.86) highway(district, east, bendRight, base, weight(east, right));
      if (down < 0.86) highway(district, south, bendDown, base ^ 0x55555555, weight(south, down));
      if (cross < 0.45) highway(district, town(col + 1, row + 1), bendCross, base ^ 0x33333333, 0.75);
      if (district.strength > 0.8 && inView(district.x, district.y, district.radius)) {
        // A ring road, a little out of round.
        const ring = district.radius * (0.44 + own * 0.12);
        const count = Math.ceil((ring * TAU) / Math.max(unit * 0.011, 2.4));
        for (let i = 0; i < count; i++) {
          const angle = (i / count) * TAU;
          const away = ring * (1 + 0.09 * Math.sin(angle * 2 + bendRight * TAU) + 0.05 * Math.sin(angle * 3 + bendDown * TAU));
          const [x, y] = [district.x + Math.cos(angle) * away, district.y + Math.sin(angle) * away];
          lamp(x, y, unit * 0.0029, i % 3 === 0 ? white : warm, 0.95);
        }
      }
    }

    // Lamps on the embankment. Their reflections break up towards the middle of the water.
    for (const { point, inward, river, index } of banks) {
      const { share } = ownerOf(point.x, point.y);
      const roll = chance(seed, index, river);
      if (roll > share * 1.6 + 0.3) continue;
      lamp(point.x, point.y, unit * 0.0027, roll < 0.2 ? white : warm, 0.55 + share * 0.5);
      const shimmer = 1 + Math.floor(chance(seed, index, river + 400) * 5 * (0.3 + share * 1.4));
      for (let i = 1; i <= shimmer; i++) {
        const away = 0.14 + i * 0.17 + chance(seed, index, river + 400 + i) * 0.08;
        const drift = (chance(seed, index, river + 500 + i) - 0.5) * unit * 0.006;
        lamp(
          point.x + (inward.x - point.x) * away + cos * drift,
          point.y + (inward.y - point.y) * away + sin * drift,
          unit * 0.0022 * (1 - i * 0.11),
          warm,
          0.24 - i * 0.02,
        );
      }
    }

    for (const [x, y, r, color] of halos) {
      const halo = ctx.createRadialGradient(x, y, 0, x, y, r);
      halo.addColorStop(0, withAlpha(color, 0.3 + glow * 0.45));
      halo.addColorStop(1, withAlpha(color, 0));
      ctx.fillStyle = halo;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    for (const [key, batch] of batches) {
      const [color, level] = key.split('|');
      ctx.fillStyle = lerpColor(land, color, 0.12 + Number(level) * 0.176);
      ctx.beginPath();
      for (let i = 0; i < batch.length; i += 3) {
        const [x, y, r] = [batch[i], batch[i + 1], batch[i + 2]];
        if (r < 0.9) {
          const side = Math.max(0.55, r * 1.77);
          ctx.rect(x - side / 2, y - side / 2, side, side);
        } else {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      }
      ctx.fill();
    }

    // Floodlit stadiums beside some downtowns.
    for (const { col, row, district } of towns) {
      const pick: Rand = places(col, row, 9);
      const [roll, turn, lean] = [pick(), pick() * TAU, pick() * Math.PI];
      if (district.strength < 0.75 || roll > 0.6) continue;
      const [x, y] = [district.x + Math.cos(turn) * district.radius * 0.42, district.y + Math.sin(turn) * district.radius * 0.42];
      if (shore(x, y) < unit * 0.04 || !inView(x, y, unit * 0.1)) continue;
      const r = unit * 0.021;
      const flood = ctx.createRadialGradient(x, y, 0, x, y, r * 3.4);
      flood.addColorStop(0, withAlpha(white, 0.35 + glow * 0.4));
      flood.addColorStop(1, withAlpha(white, 0));
      ctx.fillStyle = flood;
      ctx.fillRect(x - r * 3.4, y - r * 3.4, r * 6.8, r * 6.8);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(lean);
      for (const [rx, ry, color] of [[1.42, 1.06, night], [1.3, 0.94, white], [0.84, 0.5, lerpColor(night, nearestHue(lights, 130), 0.85)]] as const) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.ellipse(0, 0, r * rx, r * ry, 0, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
