import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'houseSize', label: 'House Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'muralDetail', label: 'Mural Detail', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'street', label: 'Street Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** A brush with flat paint and a thick outline. In `sketch` mode it only leaves the pencil lines. */
interface Brush {
  ctx: Ctx;
  ink: string;
  pale: string;
  colors: readonly string[];
  lw: number;
  detail: number;
  /** Small parts are left out below this size. */
  thin: number;
  sketch: string | null;
}

function finish(b: Brush, color: string, weight = 1) {
  const { ctx } = b;
  if (b.sketch) {
    ctx.strokeStyle = b.sketch;
    ctx.lineWidth = Math.max(b.lw * 0.3, b.thin * 0.8);
    ctx.stroke();
    return;
  }
  ctx.fillStyle = color;
  ctx.fill();
  if (weight === 0) return;
  ctx.strokeStyle = b.ink;
  ctx.lineWidth = b.lw * weight;
  ctx.lineJoin = 'miter';
  ctx.miterLimit = 3;
  ctx.stroke();
}

function block(b: Brush, points: readonly Dot[], color: string, weight = 1) {
  b.ctx.beginPath();
  for (const [x, y] of points) b.ctx.lineTo(x, y);
  b.ctx.closePath();
  finish(b, color, weight);
}

const box = (b: Brush, x: number, y: number, w: number, h: number, color: string, weight = 1) => block(b, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], color, weight);

function round(b: Brush, x: number, y: number, r: number, color: string, weight = 1) {
  b.ctx.beginPath();
  b.ctx.arc(x, y, r, 0, TAU);
  finish(b, color, weight);
}

/** Outline of a stair that goes up to the middle and down again. */
function stairs(cx: number, base: number, half: number, tall: number, steps: number, dir = -1): Dot[] {
  const left: Dot[] = [];
  const right: Dot[] = [];
  for (let i = 0; i < steps; i++) {
    const x = half * (1 - i / steps);
    left.push([cx - x, base + (dir * tall * i) / steps], [cx - x, base + (dir * tall * (i + 1)) / steps]);
    right.unshift([cx + x, base + (dir * tall * (i + 1)) / steps], [cx + x, base + (dir * tall * i) / steps]);
  }
  return [...left, ...right];
}

// ── Murals ──────────────────────────────────────────────────────────────────

/** Half of a wall, from the door at `a` to the corner at `b`; the ground is y = 0 and the eaves are y = -h. */
interface Field { a: number; b: number; h: number; wx: number; wy: number }

type Mural = (b: Brush, f: Field) => void;

const stepsMural: Mural = (b, { a, b: end, h, wx }) => {
  const n = Math.round(mix(2, 5, b.detail));
  box(b, a, -h, end - a, h, b.colors[3]);
  for (let k = 0; k < n; k++) {
    const t = k / n;
    block(b, stairs(wx, 0, ((end - a) / 2) * (1 - t * 0.86), h * (0.98 - t * 0.86), 5), b.colors[k % 4 === 3 ? 4 : k % 3]);
  }
  for (const x of [a, end]) block(b, stairs(x, -h, (end - a) * 0.3, h * 0.3, 3, 1), b.pale);
};

const arrowsMural: Mural = (b, { a, b: end, h }) => {
  box(b, a, -h, end - a, h, b.pale);
  const n = Math.round(mix(3, 7, b.detail));
  const step = (end - a) / (n - 0.6);
  const lean = Math.min(h * 0.42, (end - a) * 0.6);
  for (let k = n + 3; k >= -2; k--) {
    const x = a + k * step - lean * 0.5;
    const wide = step * (k % 2 ? 0.62 : 0.86);
    block(b, [[x, -h / 2], [x + lean, 0], [x + lean + wide, 0], [x + wide, -h / 2], [x + lean + wide, -h], [x + lean, -h]], b.colors[wrapIndex(k, 4)]);
  }
};

const lampsMural: Mural = (b, { a, b: end, h, wx }) => {
  const bands = 3;
  for (let i = 0; i < bands; i++) box(b, a, -h * ((i + 1) / bands), end - a, h / bands, i % 2 ? b.colors[4] : b.pale);
  const wide = end - a;
  for (const [x, tall] of [[a + wide * 0.14, 0.82], [end - wide * 0.14, 0.82], [wx, 0.36]]) {
    const s = wide * 0.115;
    const top = -h * tall;
    block(b, stairs(x, 0, s, h * 0.12, 3), b.colors[0]);
    box(b, x - s * 0.22, top + s * 1.5, s * 0.44, -top - s * 1.5 - h * 0.1, b.colors[2]);
    block(b, [[x - s * 0.55, top + s * 1.55], [x + s * 0.55, top + s * 1.55], [x + s, top], [x - s, top]], b.colors[1]);
    block(b, [[x - s * 1.1, top], [x + s * 1.1, top], [x, top - s * 1.1]], b.colors[0]);
    if (b.detail > 0.45) block(b, [[x, top + s * 0.18], [x + s * 0.32, top + s * 0.75], [x, top + s * 1.3], [x - s * 0.32, top + s * 0.75]], b.pale, 0.7);
  }
};

const fansMural: Mural = (b, { a, b: end, h }) => {
  box(b, a, -h, end - a, h, b.colors[4]);
  const n = Math.round(mix(3, 7, b.detail));
  for (const [cx, cy, from, to, big] of [[end, 0, Math.PI, 1.5 * Math.PI, 1.02], [a, -h, 0, 0.5 * Math.PI, 0.74]] as const) {
    for (let k = 0; k < n; k++) {
      const r = Math.max(end - a, h) * big * (1 - k / n);
      b.ctx.beginPath();
      b.ctx.moveTo(cx, cy);
      b.ctx.arc(cx, cy, r, from, to);
      b.ctx.closePath();
      finish(b, k % 2 ? b.pale : b.colors[(k >> 1) % 4]);
    }
  }
};

const zigzagMural: Mural = (b, { a, b: end, h }) => {
  box(b, a, -h, end - a, h, b.colors[0]);
  const n = Math.round(mix(3, 6, b.detail));
  const step = (end - a) / n;
  const teeth = 4;
  for (let k = n; k >= 0; k--) {
    const x = a + k * step;
    const edge = (shift: number, up: boolean) => {
      const points: Dot[] = [];
      for (let i = 0; i <= teeth * 2; i++) {
        const j = up ? i : teeth * 2 - i;
        points.push([x + shift + (j % 2 ? step * 0.62 : 0), -h * (j / (teeth * 2))]);
      }
      return points;
    };
    block(b, [...edge(-step * 0.3, true), ...edge(step * 0.3, false)], k % 2 ? b.pale : b.colors[1 + ((k >> 1) % 3)]);
  }
};

const diamondsMural: Mural = (b, { a, b: end, h, wx }) => {
  box(b, a, -h, end - a, h, b.colors[2]);
  const n = Math.round(mix(2, 5, b.detail));
  const half = (end - a) / 2;
  const nested = (cx: number, cy: number, rx: number, ry: number, count: number, first: number) => {
    for (let k = 0; k < count; k++) {
      const t = 1 - k / count;
      block(b, [[cx, cy - ry * t], [cx + rx * t, cy], [cx, cy + ry * t], [cx - rx * t, cy]], k % 2 ? b.pale : b.colors[(first + (k >> 1)) % 5]);
    }
  };
  for (const x of [a, end]) for (const y of [0, -h]) nested(x, y, half * 0.82, h * 0.42, Math.max(2, n - 1), 3);
  nested(wx, -h / 2, half * 1.02, h * 0.56, n + 1, 0);
};

const sunriseMural: Mural = (b, { a, b: end, h }) => {
  const rays = Math.round(mix(5, 10, b.detail));
  const cy = -h * 0.3;
  const far = Math.hypot(end, h);
  for (let i = 0; i < rays; i++) {
    const [a0, a1] = [-Math.PI / 2 + (i / rays) * Math.PI * 0.68, -Math.PI / 2 + ((i + 1) / rays) * Math.PI * 0.68];
    block(b, [[0, cy], [Math.cos(a0) * far, cy + Math.sin(a0) * far], [Math.cos(a1) * far, cy + Math.sin(a1) * far]], i % 2 ? b.pale : b.colors[(i >> 1) % 4]);
  }
  for (let k = 0; k < 3; k++) {
    b.ctx.beginPath();
    b.ctx.moveTo(0, cy);
    b.ctx.arc(0, cy, a * (1.9 - k * 0.3), -Math.PI / 2 - 0.01, 0.6);
    b.ctx.closePath();
    finish(b, [b.colors[1], b.pale, b.colors[4]][k]);
  }
};

const framesMural: Mural = (b, { a, b: end, h, wx, wy }) => {
  box(b, a, -h, end - a, h, b.colors[1]);
  const n = Math.round(mix(2, 5, b.detail));
  for (let k = 0; k < n; k++) {
    const t = 1 - k / (n + 0.4);
    const [rx, ry] = [((end - a) / 2) * 0.98 * t, h * 0.5 * t];
    const c = Math.min(rx, ry) * 0.3;
    const cy = mix(-h / 2, wy, 1 - t);
    block(b, [
      [wx - rx + c, cy - ry], [wx + rx - c, cy - ry], [wx + rx - c, cy - ry + c], [wx + rx, cy - ry + c], [wx + rx, cy + ry - c], [wx + rx - c, cy + ry - c],
      [wx + rx - c, cy + ry], [wx - rx + c, cy + ry], [wx - rx + c, cy + ry - c], [wx - rx, cy + ry - c], [wx - rx, cy - ry + c], [wx - rx + c, cy - ry + c],
    ], k % 2 ? b.pale : b.colors[(k >> 1) % 2 ? 0 : 3]);
  }
};

const hourglassMural: Mural = (b, { a, b: end, h }) => {
  box(b, a, -h, end - a, h, b.pale);
  const cols = b.detail > 0.6 ? 3 : 2;
  const rows = b.detail > 0.6 ? 3 : 2;
  const [w, tall] = [(end - a) / cols, h / rows];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const [x, y] = [a + col * w, -(row + 1) * tall];
      const tone = b.colors[(row + col * 2) % 4];
      const other = b.colors[(row + col * 2 + 1) % 4];
      block(b, [[x, y], [x + w, y], [x + w / 2, y + tall / 2]], tone);
      block(b, [[x, y + tall], [x + w, y + tall], [x + w / 2, y + tall / 2]], tone);
      if (b.detail > 0.45) {
        block(b, [[x, y + tall * 0.24], [x + w * 0.26, y + tall / 2], [x, y + tall * 0.76]], other, 0.8);
        block(b, [[x + w, y + tall * 0.24], [x + w * 0.74, y + tall / 2], [x + w, y + tall * 0.76]], other, 0.8);
      }
    }
  }
};

const plantsMural: Mural = (b, { a, b: end, h, wx }) => {
  box(b, a, -h, end - a, h, b.pale);
  const wide = end - a;
  for (const [x, top, s] of [[a + wide * 0.15, 0.9, 1], [end - wide * 0.15, 0.9, 1], [wx, 0.34, 0.9]]) {
    const r = wide * 0.13 * s;
    block(b, [[x - r * 0.8, -h * 0.13], [x + r * 0.8, -h * 0.13], [x + r * 0.5, 0], [x - r * 0.5, 0]], b.colors[0]);
    box(b, x - r * 0.12, -h * top, r * 0.24, h * (top - 0.13), b.colors[2], 0.8);
    const leaves = Math.max(1, Math.round(mix(2, 5, b.detail) * top));
    for (let i = 0; i < leaves; i++) {
      const y = -h * mix(0.2, top - 0.12, leaves > 1 ? i / (leaves - 1) : 0);
      const tall = h * 0.13;
      for (const side of [-1, 1]) block(b, [[x, y], [x + side * r, y - tall], [x + side * r, y - tall * 0.1]], i % 2 ? b.colors[1] : b.colors[2], 0.9);
    }
    block(b, [[x, -h * top - r * 0.7], [x + r * 0.6, -h * top], [x, -h * top + r * 0.7], [x - r * 0.6, -h * top]], b.colors[3]);
  }
};

const MURALS = [stepsMural, arrowsMural, lampsMural, fansMural, diamondsMural, zigzagMural, sunriseMural, plantsMural, framesMural, hourglassMural];

// ── House ───────────────────────────────────────────────────────────────────

interface House {
  w: number;
  h: number;
  roof: number;
  mural: number;
  own: readonly number[];
}

/** The right half of the wall's outline, from the middle of the roof to the corner. */
function crown({ w, h, roof }: House): Dot[] {
  const half = w / 2;
  if (roof === 0) return [[0, -h - 0.15], [half * 0.22, -h - 0.15], [half * 0.22, -h - 0.105], [half * 0.44, -h - 0.105], [half * 0.44, -h - 0.06], [half * 0.7, -h - 0.06], [half * 0.7, -h - 0.02], [half, -h - 0.02]];
  if (roof === 1) return [[0, -h - 0.17], [half * 0.8, -h - 0.03], [half * 0.8, -h - 0.06], [half, -h - 0.06]];
  if (roof === 2) {
    return Array.from({ length: 13 }, (_, i): Dot => {
      const t = i / 12;
      return [half * t, -h - 0.02 - 0.15 * (t < 0.55 ? Math.sqrt(1 - (t / 0.55) ** 2) : 0) - (t > 0.6 ? 0.05 * Math.sin(((t - 0.6) / 0.4) * Math.PI) : 0)];
    });
  }
  if (roof === 3) return [[0, -h - 0.03], [half * 0.16, -h - 0.03], [half * 0.16, -h - 0.03], [half * 0.36, -h - 0.11], [half * 0.56, -h - 0.03], [half * 0.82, -h - 0.03], [half * 0.82, -h - 0.12], [half, -h - 0.12]];
  return [[0, -h - 0.1], [half * 0.5, -h - 0.1], [half * 0.5, -h - 0.04], [half * 0.84, -h - 0.04], [half * 0.84, -h - 0.1], [half * 0.92, -h - 0.14], [half, -h - 0.1]];
}

function drawHouse(base: Brush, house: House, painted: number) {
  const { ctx } = base;
  const { w, h, own } = house;
  const half = w / 2;
  const right = crown(house);
  const wall = () => {
    ctx.beginPath();
    for (const [x, y] of right) ctx.lineTo(x, y);
    ctx.lineTo(half, 0);
    ctx.lineTo(-half, 0);
    for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(-right[i][0], right[i][1]);
    ctx.closePath();
  };
  const door = { half: 0.056 + own[0] * 0.012, h: 0.235 };
  const plinth = 0.05;
  const frieze = 0.055;
  const corner = 0.042;
  const field: Field = { a: door.half + 0.022, b: half - corner, h: h - plinth - frieze, wx: 0, wy: 0 };
  field.wx = (field.a + field.b) / 2;
  field.wy = -field.h * 0.56;

  const paint = (b: Brush) => {
    wall();
    ctx.fillStyle = b.pale;
    ctx.fill();
    ctx.save();
    wall();
    ctx.clip();
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.scale(side, 1);
      ctx.save();
      ctx.translate(0, -plinth);
      ctx.beginPath();
      ctx.rect(0, -field.h, field.b, field.h);
      ctx.clip();
      MURALS[house.mural](b, field);
      ctx.restore();
      // Gable field above the eaves
      const top = -h + 0.0;
      box(b, 0, top - 0.2, half, 0.2, b.colors[3]);
      if (own[1] < 0.35) block(b, stairs(0, top, half * 0.5, 0.13, 4), b.colors[1]);
      else if (own[1] < 0.7) {
        for (const [r, color] of [[0.105, b.colors[0]], [0.07, b.pale], [0.036, b.colors[1]]] as const) {
          ctx.beginPath();
          ctx.arc(0, top, r, Math.PI, TAU);
          ctx.closePath();
          finish(b, color);
        }
      } else {
        block(b, [[0, top - 0.13], [0.1, top], [-0.1, top]], b.colors[2]);
        block(b, [[0, top - 0.075], [0.052, top], [-0.052, top]], b.pale);
      }
      // Frieze under the eaves
      box(b, 0, -h, half, frieze, b.pale);
      const teeth = Math.max(4, Math.round(half / (b.detail > 0.55 ? 0.045 : 0.07)));
      const pitch = half / teeth;
      for (let i = 0; i < teeth; i++) {
        const x = i * pitch;
        if (own[2] < 0.35) block(b, [[x, -h], [x + pitch, -h], [x + pitch / 2, -h + frieze * 0.92]], b.colors[i % 3], 0.8);
        else if (own[2] < 0.7) box(b, x, -h, pitch, frieze, i % 2 ? b.pale : b.colors[(i >> 1) % 3], 0.8);
        else block(b, [[x + pitch / 2, -h + 0.004], [x + pitch, -h + frieze / 2], [x + pitch / 2, -h + frieze - 0.004], [x, -h + frieze / 2]], b.colors[i % 3], 0.8);
      }
      // Plinth and corner post
      box(b, 0, -plinth, half, plinth, b.colors[4]);
      if (b.detail > 0.4) for (let i = 0; i < teeth; i += 2) box(b, i * pitch, -plinth, pitch, plinth, b.colors[0], 0.8);
      const blocks = Math.round(mix(4, 8, b.detail));
      for (let i = 0; i < blocks; i++) box(b, half - corner, -(i + 1) * ((h + 0.0) / blocks), corner, h / blocks, i % 2 ? b.pale : b.colors[own[3] < 0.5 ? 0 : 2], 0.85);
      if (own[3] < 0.6) box(b, half - corner, -h - 0.2, corner, 0.2, b.colors[1]);
      ctx.restore();
    }
    ctx.restore();
  };
  if (painted >= 1) paint(base);
  else {
    // Everything beyond `painted` still waits for its colours
    const edge = -half + painted * w;
    const zone = (from: number, to: number) => {
      ctx.save();
      ctx.beginPath();
      const steps = 14;
      ctx.moveTo(from, -h - 0.3);
      ctx.lineTo(from, 0.02);
      for (let i = 0; i <= steps; i++) ctx.lineTo(to + (from < to && Math.abs(to) < half ? Math.sin(i * 2.4) * 0.012 : 0), mix(0.02, -h - 0.3, i / steps));
      ctx.closePath();
      ctx.clip();
    };
    zone(-half - 0.05, half + 0.05);
    paint({ ...base, sketch: withAlpha(lerpColor(base.ink, base.pale, 0.35), 0.75) });
    ctx.restore();
    zone(-half - 0.05, edge);
    paint(base);
    ctx.restore();
  }

  // Door and windows are there before the painting starts
  const b = { ...base, sketch: null };
  box(b, -door.half - 0.016, -door.h - 0.018, (door.half + 0.016) * 2, door.h + 0.018, b.pale);
  box(b, -door.half, -door.h, door.half * 2, door.h, b.colors[own[4] < 0.5 ? 1 : 2]);
  if (door.half > b.thin * 14) {
    if (own[4] < 0.33) {
      for (const x of [-1, 0]) for (const y of [0, 1]) box(b, x * (door.half - 0.01) + (x ? 0 : 0.004), -door.h + 0.02 + y * 0.1, door.half - 0.016, 0.082, b.colors[3], 0.6);
    } else if (own[4] < 0.66) {
      block(b, [[0, -door.h + 0.02], [door.half * 0.7, -door.h * 0.52], [0, -0.03], [-door.half * 0.7, -door.h * 0.52]], b.colors[0], 0.7);
    } else {
      for (let i = 0; i < 4; i++) box(b, -door.half, -door.h + 0.022 + i * 0.054, door.half * 2, 0.026, b.pale, 0.6);
    }
    round(b, door.half * 0.66, -door.h * 0.48, 0.0075, b.pale, 0.6);
  }
  box(b, -door.half - 0.03, -0.014, (door.half + 0.03) * 2, 0.02, lerpColor(b.pale, b.ink, 0.25), 0.8);
  const ww = Math.min(0.056, (field.b - field.a) * 0.24);
  const wh = 0.062;
  for (const side of [-1, 1]) {
    const [x, y] = [side * field.wx, field.wy - plinth];
    box(b, x - ww - 0.013, y - wh - 0.013, (ww + 0.013) * 2, (wh + 0.013) * 2, b.pale);
    box(b, x - ww, y - wh, ww * 2, wh * 2, lerpColor(b.colors[2], b.ink, 0.55));
    if (ww > b.thin * 9) {
      ctx.fillStyle = withAlpha(b.pale, 0.22);
      ctx.beginPath();
      ctx.moveTo(x - ww, y + wh * 0.4);
      ctx.lineTo(x + ww * 0.3, y - wh);
      ctx.lineTo(x + ww * 0.85, y - wh);
      ctx.lineTo(x - ww, y + wh);
      ctx.fill();
    }
    ctx.strokeStyle = b.pale;
    ctx.lineWidth = Math.max(0.0075, b.thin);
    ctx.beginPath();
    ctx.moveTo(x, y - wh);
    ctx.lineTo(x, y + wh);
    ctx.moveTo(x - ww, y);
    ctx.lineTo(x + ww, y);
    ctx.stroke();
  }
  // Coping along the top
  for (const [color, wide] of [[b.ink, 0.024], [b.colors[own[5] < 0.5 ? 1 : 0], 0.013]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(wide, b.thin * (wide > 0.02 ? 2.2 : 1));
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'square';
    ctx.beginPath();
    for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(-right[i][0], right[i][1]);
    for (const [x, y] of right) ctx.lineTo(x, y);
    ctx.stroke();
  }
  ctx.strokeStyle = b.ink;
  ctx.lineWidth = b.lw * 1.2;
  ctx.beginPath();
  ctx.moveTo(-half, right[right.length - 1][1]);
  ctx.lineTo(-half, 0);
  ctx.moveTo(half, right[right.length - 1][1]);
  ctx.lineTo(half, 0);
  ctx.stroke();
}

/** A round house with a thatched roof, about 0.36 wide. */
function drawHut(b: Brush, own: readonly number[], thatch: string) {
  const { ctx } = b;
  const [r, h] = [0.15, 0.19];
  box(b, -r, -h, r * 2, h, b.pale);
  const n = 5;
  for (let i = 0; i < n; i++) {
    // The wall turns away at both sides
    const at = (k: number) => Math.sin(((k / n) * 2 - 1) * 1.35) * (r / Math.sin(1.35));
    const [x0, x1] = [at(i), at(i + 1)];
    if (own[0] < 0.5) block(b, [[x0, 0], [x1, 0], [(x0 + x1) / 2, -h * 0.55]], b.colors[i % 3]);
    else block(b, [[(x0 + x1) / 2, -h * 0.72], [x1, -h * 0.4], [(x0 + x1) / 2, -h * 0.08], [x0, -h * 0.4]], b.colors[i % 3]);
  }
  box(b, -r, -h, r * 2, 0.03, b.colors[3]);
  box(b, -0.038, -0.145, 0.076, 0.145, lerpColor(b.colors[2], b.ink, 0.5));
  const roof = () => {
    ctx.beginPath();
    ctx.moveTo(0, -h - 0.2);
    ctx.quadraticCurveTo(0.1, -h - 0.09, r + 0.045, -h + 0.03);
    ctx.quadraticCurveTo(0, -h + 0.075, -r - 0.045, -h + 0.03);
    ctx.quadraticCurveTo(-0.1, -h - 0.09, 0, -h - 0.2);
    ctx.closePath();
  };
  roof();
  finish(b, thatch);
  ctx.save();
  roof();
  ctx.clip();
  ctx.strokeStyle = lerpColor(thatch, b.ink, 0.5);
  ctx.lineWidth = Math.max(0.0045, b.thin * 0.8);
  ctx.beginPath();
  const straws = b.thin > 0.006 ? 7 : 15;
  for (let i = 0; i <= straws; i++) {
    const t = (i / straws) * 2 - 1;
    ctx.moveTo(t * 0.02, -h - 0.19);
    ctx.quadraticCurveTo(t * 0.09, -h - 0.08, t * (r + 0.05), -h + 0.075);
  }
  ctx.stroke();
  ctx.restore();
  round(b, 0, -h - 0.2, 0.017, b.colors[0], 0.8);
}

// ── Street ──────────────────────────────────────────────────────────────────

/** Low yard wall with a gate, `w` wide. */
function drawYardWall(b: Brush, w: number, own: readonly number[]) {
  const h = 0.105;
  box(b, -w / 2, -h, w, h, b.pale);
  const n = Math.max(2, Math.round(w / 0.075));
  for (let i = 0; i < n; i++) {
    const [x0, x1] = [-w / 2 + (i / n) * w, -w / 2 + ((i + 1) / n) * w];
    if (own[0] < 0.5) block(b, stairs((x0 + x1) / 2, 0, (x1 - x0) / 2, h * 0.8, 3), b.colors[i % 3], 0.8);
    else block(b, [[x0, 0], [x1, 0], [x1, -h * 0.8]], b.colors[i % 3], 0.8);
  }
  box(b, -w / 2 - 0.008, -h - 0.018, w + 0.016, 0.022, b.colors[1], 0.9);
  if (own[1] > 0.66) return;
  // Gate posts with stepped caps, and a small gate
  for (const x of [-0.062, 0.062]) {
    box(b, x - 0.02, -h - 0.06, 0.04, h + 0.06, b.colors[0]);
    block(b, stairs(x, -h - 0.06, 0.03, 0.036, 2), b.colors[3]);
  }
  box(b, -0.042, -h + 0.006, 0.084, h - 0.006, b.colors[2]);
  block(b, [[0, -h + 0.018], [0.03, -h / 2], [0, -0.014], [-0.03, -h / 2]], b.pale, 0.7);
}

function drawTree(b: Brush, own: readonly number[], leaf: string, bark: string, fruit: string) {
  const { ctx } = b;
  const tall = mix(0.4, 0.58, own[0]);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const flat = own[1] < 0.55;
  const trunk = () => {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(0.02, -tall * 0.3, 0, -tall * 0.55);
    for (const x of flat ? [-0.13, -0.04, 0.12] : [-0.05, 0.05]) {
      ctx.moveTo(0.004, -tall * 0.42);
      ctx.quadraticCurveTo(x * 0.3, -tall * 0.6, x, -tall * 0.88);
    }
  };
  for (const [color, w] of [[b.ink, 0.024 + b.lw], [bark, 0.024]] as const) {
    trunk();
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.stroke();
  }
  const puffs = flat
    ? [[-0.15, 0.92, 0.09, 0.036], [0.14, 0.94, 0.1, 0.038], [-0.02, 1.04, 0.15, 0.05], [0.05, 0.9, 0.08, 0.028]]
    : [[-0.075, 0.82, 0.078, 0.07], [0.075, 0.84, 0.076, 0.068], [0, 1.0, 0.092, 0.084], [0, 0.82, 0.07, 0.06]];
  for (const pass of [0, 1]) {
    ctx.beginPath();
    for (const [x, y, rx, ry] of puffs) {
      ctx.moveTo(x + rx, -tall * y);
      ctx.ellipse(x, -tall * y, rx, ry, 0, 0, TAU);
    }
    if (pass === 0) {
      ctx.strokeStyle = b.ink;
      ctx.lineWidth = b.lw * 2;
      ctx.stroke();
    } else {
      ctx.fillStyle = leaf;
      ctx.fill();
    }
  }
  if (b.thin > 0.0045) return;
  ctx.strokeStyle = lerpColor(leaf, b.ink, 0.4);
  ctx.lineWidth = b.lw * 0.7;
  ctx.beginPath();
  for (const [x, y, rx, ry] of puffs) {
    for (const [dx, dy] of [[-0.4, -0.1], [0.15, -0.35], [0.45, 0.15], [-0.1, 0.35]]) {
      ctx.moveTo(x + dx * rx - 0.016, -tall * y + dy * ry);
      ctx.quadraticCurveTo(x + dx * rx, -tall * y + dy * ry + 0.016, x + dx * rx + 0.016, -tall * y + dy * ry);
    }
  }
  ctx.stroke();
  if (!flat) for (const [x, y] of [[-0.08, 0.8], [0.09, 0.86], [0.02, 1.04], [-0.02, 0.88]]) round(b, x, -tall * y, 0.013, fruit, 0.6);
}

function drawPot(b: Brush, own: readonly number[], s: number, leaf: string) {
  const { ctx } = b;
  const body = b.colors[Math.floor(own[0] * 4)];
  if (own[1] < 0.55) {
    // Blades of an aloe
    for (const a of [-1.15, 1.15, -0.62, 0.62, -0.2, 0.26]) {
      const long = s * 1.05;
      const [tx, ty] = [Math.sin(a) * long, -s * 0.8 - Math.cos(a) * long];
      ctx.beginPath();
      ctx.moveTo(-0.12 * s, -s * 0.85);
      ctx.quadraticCurveTo(tx * 0.35 - 0.12 * s, ty * 0.6 - s * 0.35, tx, ty);
      ctx.quadraticCurveTo(tx * 0.55 + 0.14 * s, ty * 0.55 - s * 0.25, 0.14 * s, -s * 0.85);
      finish(b, leaf, 0.8);
    }
  }
  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(-0.26 * s, -s);
    ctx.bezierCurveTo(-0.72 * s, -0.86 * s, -0.66 * s, -0.2 * s, -0.26 * s, 0);
    ctx.lineTo(0.26 * s, 0);
    ctx.bezierCurveTo(0.66 * s, -0.2 * s, 0.72 * s, -0.86 * s, 0.26 * s, -s);
    ctx.closePath();
  };
  trace();
  finish(b, body);
  if (s > b.thin * 14) {
    ctx.save();
    trace();
    ctx.clip();
    box(b, -s, -0.68 * s, s * 2, 0.3 * s, b.pale, 0.7);
    for (let i = -3; i < 4; i++) block(b, [[i * 0.24 * s, -0.4 * s], [(i + 1) * 0.24 * s, -0.4 * s], [(i + 0.5) * 0.24 * s, -0.66 * s]], b.colors[(Math.floor(own[0] * 4) + 1) % 4], 0.6);
    ctx.restore();
  }
  box(b, -0.34 * s, -1.1 * s, 0.68 * s, 0.14 * s, b.colors[(Math.floor(own[0] * 4) + 2) % 4], 0.8);
}

interface PersonLook { skin: string; dress: string; second: string; scarf: string; hair: string; brush: string }

/** One unit tall, feet at the origin, facing right. `pose` 0 paints with a raised arm, 1 stands, 2 walks with a basket. */
function drawPerson(b: Brush, look: PersonLook, pose: number, own: readonly number[]) {
  const { ctx } = b;
  const limb = (points: readonly Dot[], w: number, color: string) => {
    for (const [paint, extra] of [[b.ink, b.lw * 1.3], [color, 0]] as const) {
      ctx.strokeStyle = paint;
      ctx.lineWidth = w + extra;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      points.forEach(([x, y]) => ctx.lineTo(x, y));
      ctx.stroke();
    }
  };
  const stride = pose === 2 ? 0.1 : 0.04;
  // Far arm
  if (pose === 0) limb([[0.04, -0.74], [0.16, -0.62], [0.24, -0.52]], 0.062, look.skin);
  if (pose === 2) limb([[0.02, -0.74], [0.12, -0.58], [0.23, -0.55]], 0.062, look.skin);
  limb([[-0.05, -0.4], [-0.05 - stride, -0.02], [-0.0 - stride, -0.02]], 0.07, look.skin);
  limb([[0.05, -0.4], [0.05 + stride, -0.02], [0.1 + stride, -0.02]], 0.07, look.skin);
  const dress = () => {
    ctx.beginPath();
    ctx.moveTo(-0.09, -0.81);
    ctx.quadraticCurveTo(0, -0.85, 0.09, -0.81);
    ctx.bezierCurveTo(0.14, -0.66, 0.11, -0.56, 0.13, -0.46);
    ctx.lineTo(0.2, -0.2);
    ctx.quadraticCurveTo(0, -0.14, -0.2, -0.2);
    ctx.lineTo(-0.13, -0.46);
    ctx.bezierCurveTo(-0.11, -0.56, -0.14, -0.66, -0.09, -0.81);
    ctx.closePath();
  };
  dress();
  finish(b, look.dress);
  ctx.save();
  dress();
  ctx.clip();
  const flat = { ...b, lw: b.lw * 0.7 };
  box(flat, -0.3, -0.34, 0.6, 0.075, look.second);
  if (b.lw < 0.06) for (let i = -3; i < 4; i++) block(flat, [[i * 0.08, -0.27], [i * 0.08 + 0.08, -0.27], [i * 0.08 + 0.04, -0.34]], b.pale, 0.6);
  box(flat, -0.3, -0.56, 0.6, 0.04, look.second);
  ctx.restore();
  // Neck, head, scarf
  limb([[0.005, -0.84], [0.01, -0.88]], 0.07, look.skin);
  round(b, 0.015, -0.93, 0.088, look.skin);
  ctx.beginPath();
  if (own[0] < 0.6) {
    ctx.moveTo(0.1, -0.955);
    ctx.bezierCurveTo(0.1, -1.06, -0.05, -1.09, -0.09, -0.98);
    ctx.bezierCurveTo(-0.17, -1.0, -0.17, -0.9, -0.09, -0.92);
    ctx.quadraticCurveTo(0.0, -0.98, 0.1, -0.955);
  } else {
    ctx.moveTo(0.085, -0.965);
    ctx.bezierCurveTo(0.09, -1.06, -0.09, -1.07, -0.085, -0.92);
    ctx.quadraticCurveTo(-0.02, -0.98, 0.085, -0.965);
  }
  ctx.closePath();
  finish(b, own[0] < 0.6 ? look.scarf : look.hair, 0.8);
  if (b.lw < 0.05) {
    ctx.fillStyle = b.ink;
    ctx.beginPath();
    ctx.arc(0.062, -0.93, 0.012, 0, TAU);
    ctx.fill();
  }
  // Near arm
  if (pose === 0) {
    limb([[-0.05, -0.75], [0.1, -0.86], [0.23, -1.02]], 0.066, look.skin);
    ctx.lineCap = 'butt';
    for (const [paint, w] of [[b.ink, 0.028 + b.lw], [b.pale, 0.028]] as const) {
      ctx.strokeStyle = paint;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(0.18, -0.98);
      ctx.lineTo(0.34, -1.14);
      ctx.stroke();
    }
    round(b, 0.36, -1.16, 0.032, look.brush, 0.8);
    // Paint tin in the other hand
    block(b, [[0.18, -0.52], [0.32, -0.52], [0.3, -0.4], [0.2, -0.4]], look.second);
    box(b, 0.18, -0.545, 0.14, 0.03, look.brush, 0.8);
  } else if (pose === 1) {
    limb([[-0.07, -0.75], [-0.15, -0.6], [-0.06, -0.5]], 0.062, look.skin);
    limb([[0.07, -0.75], [0.17, -0.62], [0.13, -0.46]], 0.062, look.skin);
  } else {
    ctx.beginPath();
    ctx.moveTo(0.1, -0.56);
    ctx.lineTo(0.38, -0.56);
    ctx.quadraticCurveTo(0.36, -0.38, 0.24, -0.38);
    ctx.quadraticCurveTo(0.12, -0.38, 0.1, -0.56);
    ctx.closePath();
    finish(b, look.second);
    for (const x of [0.16, 0.24, 0.32]) round(b, x, -0.585, 0.038, look.scarf, 0.7);
    limb([[-0.06, -0.75], [0.0, -0.6], [0.16, -0.5]], 0.062, look.skin);
  }
}

/** A hen, one unit long, looking right. */
function drawHen(b: Brush, body: string, comb: string) {
  const { ctx } = b;
  ctx.strokeStyle = b.ink;
  ctx.lineWidth = Math.max(b.lw * 0.6, 0.05);
  ctx.beginPath();
  for (const x of [-0.05, 0.12]) {
    ctx.moveTo(x, -0.24);
    ctx.lineTo(x, 0);
    ctx.lineTo(x + 0.1, 0);
  }
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0.3, -0.94);
  ctx.bezierCurveTo(0.24, -1.12, 0.5, -1.1, 0.5, -0.94);
  ctx.closePath();
  finish(b, comb, 0.8);
  ctx.beginPath();
  ctx.moveTo(0.52, -0.84);
  ctx.bezierCurveTo(0.5, -1.02, 0.26, -1.02, 0.24, -0.82);
  ctx.bezierCurveTo(0.22, -0.62, 0.0, -0.58, -0.2, -0.62);
  ctx.bezierCurveTo(-0.3, -0.66, -0.36, -0.82, -0.56, -0.92);
  ctx.bezierCurveTo(-0.56, -0.6, -0.5, -0.22, -0.06, -0.18);
  ctx.bezierCurveTo(0.34, -0.16, 0.5, -0.4, 0.48, -0.72);
  ctx.closePath();
  finish(b, body);
  block(b, [[0.5, -0.86], [0.66, -0.8], [0.5, -0.76]], comb, 0.7);
  ctx.beginPath();
  ctx.moveTo(0.18, -0.46);
  ctx.bezierCurveTo(0.12, -0.26, -0.2, -0.26, -0.3, -0.5);
  ctx.closePath();
  finish(b, lerpColor(body, b.ink, 0.25), 0.7);
  round(b, 0.4, -0.86, 0.02, b.ink, 0);
}

// scheme-mode: semantic — five foregrounds per house on a pale wall, darkest tone for outlines, tints of bg for sky and hills
export const paintedHouseFronts: PatternGenerator = {
  name: 'painted-house-fronts',
  displayName: 'Painted House Fronts',
  description:
    'A village street of houses with bold geometric murals: steps, arrows, fans, lamps and rays in thick outlines around the doors and windows, with yard gates, pots, trees, hens and a painter at work. African wall painting, architecture.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const houseSize = getParam(options, paramDefs, 'houseSize');
    const muralDetail = getParam(options, paramDefs, 'muralDetail');
    const street = getParam(options, paramDefs, 'street');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 10);

    // ── Colours ──
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    const [pale, ink] = [tones[0], tones[tones.length - 1]];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const single = new Set(pool).size === 1;
    const strong = withoutColor(withoutColor(pool, ink), pale);
    const shades = single ? [lerpColor(pale, ink, 0.62), lerpColor(pale, ink, 0.3), lerpColor(pale, ink, 0.8), lerpColor(pale, ink, 0.16), lerpColor(pale, ink, 0.45)] : strong;
    const water = nearestHue(strong, 212);
    const warm = nearestHue(strong, 32);
    const sand = lerpColor(lerpColor(warm, pale, single ? 0.72 : 0.5), bg, night ? 0.45 : 0.15);
    const sky = night ? lerpColor(bg, water, 0.16) : lerpColor(bg, water, single ? 0.1 : 0.2);
    const leaf = single ? lerpColor(pale, ink, 0.55) : nearestHue(strong, 135);
    const bark = lerpColor(warm, ink, 0.45);
    const thatch = lerpColor(nearestHue(strong, 42), pale, single ? 0.5 : 0.22);
    const skins = hasWarmth(fgColors) ? ['#6b4430', '#8a5a3d', '#533222'] : [lerpColor(ink, pale, 0.42), lerpColor(ink, pale, 0.32)];

    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const unit = (short / granularity ** 0.82) * 0.8;
    ctx.fillStyle = sky;
    ctx.fillRect(-1, -1, width + 2, height + 2);

    // ── Rows of houses climb the slope ──
    const rowsUp: { y: number; s: number }[] = [];
    let base = height - unit * 0.12 * houseSize;
    const highest = height * mix(0.1, 0.15, Math.min(1, granularity / 3));
    do {
      const s = unit * houseSize * mix(1, 0.78, (height - base) / height);
      rowsUp.push({ y: base, s });
      base -= s * 0.53;
    } while (base - unit * houseSize * 0.12 > highest && rowsUp.length < 40);
    const rowCount = rowsUp.length;
    const topRow = rowsUp[rowsUp.length - 1];
    const horizon = topRow.y - topRow.s * 0.2;

    // ── Sun, birds and hills ──
    const sunR = Math.min(short * 0.09, topRow.s * 0.17);
    const sun = { x: width * mix(0.18, 0.82, scene[0]), y: Math.max(sunR * 1.3, topRow.y - topRow.s * mix(0.62, 0.78, scene[1])) };
    const sunColor = nearestHue(strong, 42);
    for (const [r, t] of [[1.55, 0.2], [1.25, 0.4], [1, 1]]) {
      ctx.fillStyle = lerpColor(sky, sunColor, t);
      ctx.beginPath();
      ctx.arc(sun.x, sun.y, sunR * r, 0, TAU);
      ctx.fill();
    }
    for (const [layer, tint, tall] of [[0, 0.24, 0.42], [1, 0.42, 0.26]] as const) {
      const step = topRow.s * (layer ? 0.42 : 0.62);
      const reach = Math.ceil(width / step) + 2;
      ctx.fillStyle = lerpColor(sky, layer ? (single ? ink : leaf) : water, tint);
      ctx.beginPath();
      ctx.moveTo(-step, height);
      for (let i = -1; i <= reach; i++) {
        const [a, b] = rolls(place(1, layer, i), 2);
        const [x, y] = [(i + a * 0.4) * step, horizon - topRow.s * tall * mix(0.45, 1, b)];
        ctx.lineTo(x - step * 0.22, y);
        ctx.quadraticCurveTo(x, y - topRow.s * 0.03, x + step * 0.22, y + topRow.s * 0.02);
      }
      ctx.lineTo(width + step, height);
      ctx.closePath();
      ctx.fill();
    }

    const brushFor = (s: number, list: readonly string[]): Brush => ({
      ctx,
      ink: night && !single ? lerpColor(ink, bg, 0.5) : ink,
      pale,
      colors: list,
      lw: Math.max(0.0085, 1.15 / s),
      detail: Math.min(muralDetail, s > 260 ? 1 : s > 170 ? 0.62 : 0.4),
      thin: 1 / s,
      sketch: null,
    });
    const paletteFor = (start: number) => Array.from({ length: 5 }, (_, i) => shades[wrapIndex(start + i, shades.length)]);
    const personLook = (own: readonly number[]): PersonLook => {
      const dress = pick(shades, own[1]);
      return {
        skin: pick(skins, own[2]),
        dress,
        second: contrastingColor(dress, [pick(shades, own[3]), pale, ink], 1.5),
        scarf: contrastingColor(pick(skins, own[2]), [pick(shades, own[4]), pale], 1.4),
        hair: ink,
        brush: pick(shades, own[5]),
      };
    };

    for (let k = rowCount - 1; k >= 0; k--) {
      const { y, s } = rowsUp[k];
      const lane = place(2, k);
      const [first, firstColor, firstMural, flow, firstRoof, aim] = rolls(lane, 6);
      const heart = width * mix(0.22, 0.78, aim);
      // Ground of this row: a yard behind, then the road
      const near = k === 0;
      const soil = lerpColor(sand, sky, near ? 0 : 0.12 * (k / rowCount));
      ctx.fillStyle = lerpColor(soil, leaf, 0.28);
      ctx.beginPath();
      ctx.moveTo(-2, height + 2);
      const swell = (x: number) => y - s * 0.05 + Math.sin((x / s) * 1.7 + flow * TAU) * s * 0.018;
      for (let i = 0; i <= 40; i++) ctx.lineTo((i / 40) * (width + 4) - 2, swell((i / 40) * width));
      ctx.lineTo(width + 2, height + 2);
      ctx.fill();
      ctx.fillStyle = soil;
      ctx.fillRect(-2, y - s * 0.012, width + 4, height - y + s);
      ctx.fillStyle = lerpColor(soil, ink, 0.12);
      ctx.fillRect(-2, y + s * 0.036, width + 4, Math.max(1, s * 0.006));

      interface Item { kind: 'house' | 'hut' | 'yard'; x: number; w: number; house?: House; own: number[]; index: number }
      const items: Item[] = [];
      let x = -s * mix(0.1, 1.0, first);
      for (let i = 0; x < width + s * 0.2 && i < 400; i++) {
        const own = rolls(place(3, k, i), 16);
        const w = mix(0.64, 0.86, own[0]);
        const house: House = {
          w,
          h: mix(0.35, 0.41, own[1]),
          roof: wrapIndex(Math.floor(firstRoof * 5) + i * 2, 5),
          mural: wrapIndex(Math.floor(firstMural * MURALS.length) + i * 3 + (i >> 2), MURALS.length),
          own: own.slice(2, 8),
        };
        items.push({ kind: 'house', x: x + (w * s) / 2, w, house, own, index: i });
        x += w * s;
        const gap = own[8] < 0.36 ? 0.4 : mix(0.16, 0.24, own[9]);
        items.push({ kind: own[8] < 0.36 ? 'hut' : 'yard', x: x + (gap * s) / 2, w: gap, own, index: i });
        x += gap * s;
      }

      const at = (px: number, py: number, draw: () => void, flip = 1, size = s) => {
        ctx.save();
        ctx.translate(px, py);
        ctx.scale(size * flip, size);
        draw();
        ctx.restore();
      };
      const colorsOf = (i: number) => paletteFor(Math.floor(firstColor * shades.length) + i);
      // Trees stand behind the houses
      for (const item of items) {
        if (item.kind !== 'yard' || item.own[10] > street * 0.95) continue;
        at(item.x, y - s * 0.02, () => drawTree(brushFor(s, colorsOf(item.index)), [item.own[11], item.own[12]], lerpColor(leaf, item.own[13] < 0.5 ? pale : ink, 0.12), bark, nearestHue(strong, 20)));
      }
      const houses = items.filter((item) => item.kind === 'house');
      const middle = houses.reduce((best, item) => (Math.abs(item.x - heart) < Math.abs(best.x - heart) ? item : best));
      const busy = (item: Item) => item === middle || (item.index - middle.index) % 5 === 0;
      for (const item of items) {
        const b = brushFor(s, colorsOf(item.index));
        // Shadow on the ground
        ctx.fillStyle = withAlpha(ink, 0.2);
        ctx.fillRect(item.x - (item.w * s) / 2, y - s * 0.004, item.w * s + s * 0.015, s * 0.018);
        at(item.x, y, () => {
          if (item.house) drawHouse(b, item.house, busy(item) ? 0.6 : 1);
          else if (item.kind === 'hut') drawHut(b, [item.own[9]], thatch);
          else drawYardWall(b, item.w, [item.own[9], item.own[13]]);
        });
      }

      // ── Life in the street ──
      for (const item of items) {
        const own = rolls(place(4, k, item.index, item.kind === 'house' ? 0 : 1), 12);
        const b = brushFor(s, colorsOf(item.index + 1));
        if (item.house) {
          const half = (item.w * s) / 2;
          if (busy(item)) {
            // The painter stands on a bench in front of the wall that is half done
            const px = item.x + half * 0.3;
            const bench = 0.075;
            at(px, y + s * 0.022, () => {
              const plank = { ...b, sketch: null };
              for (const lx of [-0.075, 0.065]) box(plank, lx, -bench, 0.012, bench, bark, 0.8);
              box(plank, -0.1, -bench - 0.014, 0.2, 0.016, lerpColor(warm, pale, 0.3), 0.8);
            });
            const tall = 0.215;
            at(px, y + s * (0.022 - bench - 0.014), () => drawPerson({ ...b, lw: b.lw / tall * 0.85 }, personLook(own), 0, [0.2]), -1, s * tall);
            for (const [dx, ds] of [[0.15, 0.036], [0.21, 0.03]]) {
              at(px + s * dx, y + s * 0.034, () => {
                box(b, -ds * 0.6, -ds * 1.3, ds * 1.2, ds * 1.3, pale, 0.8);
                box(b, -ds * 0.7, -ds * 1.45, ds * 1.4, ds * 0.4, pick(shades, own[6] + dx * 0.5), 0.8);
              });
            }
          } else if (own[0] < street * 0.9) {
            for (const side of own[1] < 0.5 ? [-1, 1] : [1]) at(item.x + side * s * 0.125, y + s * 0.018, () => drawPot(b, [own[2], own[3]], mix(0.05, 0.068, own[4]), leaf));
          }
          if (!busy(item) && own[5] < street * 0.55) {
            const tall = own[6] < 0.35 ? 0.145 : 0.205;
            const pose = own[7] < 0.5 ? 1 : 2;
            at(item.x + (own[8] < 0.5 ? -1 : 1) * half * 0.62, y + s * 0.04, () => drawPerson({ ...b, lw: b.lw / tall * 0.85 }, personLook([0, own[9], own[10], own[11], own[2], own[3]]), pose, [own[4]]), own[9] < 0.5 ? 1 : -1, s * tall);
          }
        } else if (own[0] < street * 0.85) {
          const n = own[1] < 0.5 ? 2 : 1;
          if (own[2] < 0.5) for (let i = 0; i < n; i++) at(item.x + (i - 0.5) * s * 0.1, y + s * (0.045 + i * 0.02), () => drawHen({ ...b, lw: b.lw / 0.062 * 0.8 }, i ? shades[0] : pale, nearestHue(strong, 8)), own[3 + i] < 0.5 ? 1 : -1, s * 0.062);
          else at(item.x + s * 0.03, y + s * 0.03, () => drawPot(b, [own[4], own[5]], mix(0.06, 0.08, own[6]), leaf));
        }
      }
      // Pebbles
      if (near) {
        ctx.fillStyle = lerpColor(soil, ink, 0.22);
        ctx.beginPath();
        const stones = Math.ceil(width / (s * 0.07));
        for (let i = 0; i < stones; i++) {
          const [a, b, c] = rolls(place(5, i), 3);
          const [px, py, r] = [(i + a) * s * 0.07, y + s * mix(0.055, 0.115, b), s * mix(0.0025, 0.006, c)];
          ctx.moveTo(px + r * 1.6, py);
          ctx.ellipse(px, py, r * 1.6, r, 0, 0, TAU);
        }
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
