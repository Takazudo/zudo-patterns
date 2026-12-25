import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shipSize', label: 'Ship Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sails', label: 'Sail Size', min: 0.6, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'waves', label: 'Wave Height', min: 0.6, max: 1.5, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
}

/** Adds a spiral that starts on the rim of a circle and winds inwards. */
function traceSpiral(ctx: Ctx, x: number, y: number, r: number, start: number, dir: 1 | -1, turns: number, inner = 0.16) {
  const steps = Math.ceil(turns * 18);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const angle = start + dir * t * turns * TAU;
    const reach = r * mix(1, inner, t);
    ctx.lineTo(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach);
  }
}

interface Look {
  hull: string;
  hullLine: string;
  trim: string;
  /** Outline and dark parts. */
  dark: string;
  gap: string;
  cloth: string;
  clothB: string;
  clothC: string;
  shields: readonly string[];
  pale: string;
  oar: string;
  skin: readonly string[];
  helmet: string;
  tongue: string;
  beard: string;
  shade: string;
}

// ── Longship: one unit long, sails to the right, the waterline is y = 0.06 ───

const sheerAt = (u: number) => -0.055 - 0.2 * Math.abs(u) ** 3.1;
const keelAt = (u: number) => 0.15 - 0.36 * Math.abs(u) ** 2.7;
const beamAt = (u: number, s: number): Dot => [u * (0.5 - 0.035 * s * (1 - Math.abs(u) ** 4)), mix(sheerAt(u), keelAt(u), s)];

/** Neck and head of the figurehead. The neck starts at the origin; the head is about one unit wide. */
function drawFigurehead(ctx: Ctx, look: Look, thin: number, own: readonly number[]) {
  const gap = Math.max(0.05, thin * 1.6);
  // Curled mane along the back of the neck
  for (const [x, y, r] of [[-0.24, 0.42, 0.13], [-0.32, 0.12, 0.15], [-0.33, -0.2, 0.16], [-0.27, -0.52, 0.17]] as const) {
    disc(ctx, look.dark, x, y, r + gap * 0.6);
    disc(ctx, look.trim, x, y, r);
    if (thin < 0.05) {
      line(ctx, look.dark, Math.max(0.028, thin));
      ctx.beginPath();
      traceSpiral(ctx, x, y, r * 0.8, 0.4, -1, 1.3);
      ctx.stroke();
    }
  }
  // Horn that curls back
  ctx.beginPath();
  ctx.moveTo(0.02, -0.86);
  ctx.bezierCurveTo(-0.16, -1.02, -0.34, -1.06, -0.52, -0.92);
  ctx.bezierCurveTo(-0.62, -0.82, -0.56, -0.68, -0.44, -0.72);
  ctx.bezierCurveTo(-0.5, -0.8, -0.36, -0.9, -0.12, -0.72);
  ctx.closePath();
  line(ctx, look.dark, gap * 2);
  ctx.stroke();
  ctx.fillStyle = look.pale;
  ctx.fill();

  const silhouette = () => {
    ctx.beginPath();
    ctx.moveTo(-0.3, 0.62);
    ctx.bezierCurveTo(-0.2, 0.4, -0.26, 0.1, -0.26, -0.28);
    ctx.bezierCurveTo(-0.26, -0.66, -0.14, -0.9, 0.12, -0.94);
    ctx.bezierCurveTo(0.24, -0.96, 0.32, -0.92, 0.38, -0.84);
    ctx.bezierCurveTo(0.52, -0.8, 0.62, -0.84, 0.72, -0.94);
    ctx.bezierCurveTo(0.84, -1.04, 1.02, -0.96, 1.0, -0.8);
    ctx.bezierCurveTo(0.99, -0.68, 0.88, -0.62, 0.76, -0.62);
    ctx.bezierCurveTo(0.62, -0.62, 0.48, -0.6, 0.34, -0.5);
    ctx.bezierCurveTo(0.5, -0.46, 0.66, -0.44, 0.84, -0.48);
    ctx.bezierCurveTo(0.8, -0.32, 0.62, -0.26, 0.44, -0.27);
    ctx.bezierCurveTo(0.26, -0.28, 0.16, -0.16, 0.16, 0.06);
    ctx.bezierCurveTo(0.16, 0.34, 0.12, 0.56, -0.06, 0.74);
    ctx.closePath();
  };
  // Tongue
  line(ctx, look.tongue, Math.max(0.07, thin * 1.5));
  ctx.beginPath();
  ctx.moveTo(0.42, -0.52);
  ctx.bezierCurveTo(0.7, -0.56, 0.86, -0.6, 1.06, -0.52);
  ctx.bezierCurveTo(1.16, -0.48, 1.2, -0.56, 1.12, -0.62);
  ctx.stroke();
  silhouette();
  line(ctx, look.dark, gap * 2);
  ctx.stroke();
  ctx.fillStyle = look.hull;
  ctx.fill();
  if (thin > 0.09) {
    disc(ctx, look.pale, 0.2, -0.72, 0.12);
    return;
  }
  ctx.save();
  silhouette();
  ctx.clip();
  // Scales or bands on the neck
  line(ctx, look.hullLine, Math.max(0.035, thin));
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const y = 0.72 - i * 0.18;
    if (own[0] < 0.5) {
      ctx.moveTo(-0.3, y);
      ctx.quadraticCurveTo(-0.04, y + 0.14, 0.26, y - 0.04);
    } else {
      for (let k = 0; k < 4; k++) {
        const x = -0.3 + k * 0.16 + (i % 2) * 0.08;
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + 0.08, y + 0.14, x + 0.16, y);
      }
    }
  }
  ctx.stroke();
  ctx.restore();
  // Teeth
  ctx.fillStyle = look.pale;
  ctx.beginPath();
  for (const [x, y] of [[0.5, -0.6], [0.62, -0.625], [0.74, -0.635]]) {
    ctx.moveTo(x, y);
    ctx.lineTo(x + 0.045, y + 0.1);
    ctx.lineTo(x + 0.09, y - 0.005);
  }
  ctx.fill();
  // Nostril curl, brow and eye
  line(ctx, look.hullLine, Math.max(0.04, thin));
  ctx.beginPath();
  traceSpiral(ctx, 0.86, -0.8, 0.09, 2.2, 1, 1.1);
  ctx.moveTo(0.02, -0.5);
  ctx.bezierCurveTo(0.12, -0.42, 0.24, -0.44, 0.34, -0.5);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0.02, -0.68);
  ctx.quadraticCurveTo(0.14, -0.86, 0.36, -0.72);
  ctx.quadraticCurveTo(0.2, -0.58, 0.02, -0.68);
  ctx.fillStyle = look.pale;
  ctx.fill();
  disc(ctx, look.dark, 0.2, -0.71, 0.062);
}

const SHIELD_DESIGNS = 8;

function drawShield(ctx: Ctx, x: number, y: number, r: number, look: Look, own: readonly number[], thin: number) {
  const base = pick(look.shields, own[0]);
  const other = contrastingColor(base, [pick(withoutColor(look.shields, base), own[1]), look.cloth, look.pale, look.dark], 1.7);
  disc(ctx, look.dark, x, y, r + Math.max(0.0035, thin * 0.9));
  disc(ctx, base, x, y, r);
  if (r > thin * 4.5) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.clip();
    ctx.fillStyle = other;
    const design = Math.floor(own[2] * SHIELD_DESIGNS);
    const turn = own[3] * TAU;
    ctx.beginPath();
    if (design === 0) {
      ctx.arc(x, y, r, turn, turn + Math.PI);
    } else if (design === 1) {
      for (const quarter of [0, 0.5]) {
        ctx.moveTo(x, y);
        ctx.arc(x, y, r, 0.785 + quarter * TAU, 0.785 + (quarter + 0.25) * TAU);
      }
    } else if (design === 2) {
      // Bent rays
      for (let i = 0; i < 7; i++) {
        const a = turn + (i / 7) * TAU;
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + Math.cos(a) * r * 0.6, y + Math.sin(a) * r * 0.6, x + Math.cos(a + 0.55) * r * 1.1, y + Math.sin(a + 0.55) * r * 1.1);
        ctx.lineTo(x + Math.cos(a + 1.0) * r * 1.1, y + Math.sin(a + 1.0) * r * 1.1);
        ctx.quadraticCurveTo(x + Math.cos(a + 0.5) * r * 0.6, y + Math.sin(a + 0.5) * r * 0.6, x, y);
      }
    } else if (design === 3) {
      ctx.arc(x, y, r * 0.68, 0, TAU);
    } else if (design === 4) {
      for (let i = 0; i < 6; i++) {
        const a = turn + (i / 6) * TAU;
        ctx.moveTo(x, y);
        ctx.arc(x, y, r, a, a + TAU / 12);
      }
    } else if (design === 5) {
      for (const k of [-1, 0, 1]) ctx.rect(x + k * r * 0.62 - r * 0.15, y - r, r * 0.3, r * 2);
    } else if (design === 6) {
      for (let i = 0; i < 6; i++) {
        const a = turn + (i / 6) * TAU;
        ctx.moveTo(x + Math.cos(a) * r * 0.66 + r * 0.19, y + Math.sin(a) * r * 0.66);
        ctx.arc(x + Math.cos(a) * r * 0.66, y + Math.sin(a) * r * 0.66, r * 0.19, 0, TAU);
      }
    } else {
      for (const k of [-1, 0, 1]) {
        ctx.moveTo(x - r, y + (k * 0.7 + 0.3) * r);
        ctx.lineTo(x, y + (k * 0.7 - 0.3) * r);
        ctx.lineTo(x + r, y + (k * 0.7 + 0.3) * r);
        ctx.lineTo(x + r, y + (k * 0.7 + 0.62) * r);
        ctx.lineTo(x, y + (k * 0.7 + 0.02) * r);
        ctx.lineTo(x - r, y + (k * 0.7 + 0.62) * r);
      }
    }
    ctx.fill();
    ctx.restore();
    if (r > thin * 9) {
      line(ctx, look.trim, Math.max(r * 0.1, thin));
      ctx.beginPath();
      ctx.arc(x, y, r * 0.95, 0, TAU);
      ctx.stroke();
    }
  }
  if (r > thin * 3) {
    disc(ctx, look.dark, x, y, r * 0.3);
    disc(ctx, look.pale, x, y, r * 0.2);
  }
}

const SAIL_DESIGNS = 8;

/** A square sail full of wind. `at` maps the cloth, 0 to 1 both ways, onto the picture. */
function drawSail(ctx: Ctx, look: Look, scale: number, own: readonly number[], thin: number) {
  const foot = -0.21;
  const wide = 0.29 * mix(0.75, 1, scale);
  const head = foot - 0.5 * scale;
  const at = (u: number, v: number): Dot => [
    0.005 + (u - 0.5) * wide * 2 * mix(0.92, 1.03, v) + Math.sin(v * Math.PI * 0.92) * 0.085,
    mix(head, foot, v) + Math.sin(u * Math.PI) * mix(0.012, -0.05, v),
  ];
  const cell = (u0: number, v0: number, u1: number, v1: number) => {
    const steps = 12;
    for (let i = 0; i <= steps; i++) {
      const p = at(mix(u0, u1, i / steps), v0);
      if (i === 0) ctx.moveTo(...p);
      else ctx.lineTo(...p);
    }
    for (let i = 1; i <= steps; i++) ctx.lineTo(...at(u1, mix(v0, v1, i / steps)));
    for (let i = 1; i <= steps; i++) ctx.lineTo(...at(mix(u1, u0, i / steps), v1));
    for (let i = 1; i < steps; i++) ctx.lineTo(...at(u0, mix(v1, v0, i / steps)));
    ctx.closePath();
  };
  const outline = () => {
    ctx.beginPath();
    cell(0, 0, 1, 1);
  };

  // Ropes from the yard and the foot of the sail to the hull
  line(ctx, look.oar, Math.max(0.0035, thin * 0.9));
  ctx.beginPath();
  for (const [from, to] of [[at(0.5, 0), [-0.44, -0.2]], [at(0.5, 0), [0.45, -0.21]], [at(0, 1), [-0.3, -0.08]], [at(1, 1), [0.36, -0.12]]] as const) {
    ctx.moveTo(...from);
    ctx.lineTo(to[0], to[1]);
  }
  ctx.stroke();
  // Mast
  line(ctx, look.dark, Math.max(0.026, thin * 3));
  ctx.beginPath();
  ctx.moveTo(0.005, 0);
  ctx.lineTo(0.005, head - 0.075);
  ctx.stroke();
  line(ctx, look.oar, Math.max(0.014, thin * 1.4));
  ctx.stroke();

  outline();
  line(ctx, look.dark, Math.max(0.012, thin * 2));
  ctx.stroke();
  ctx.fillStyle = look.cloth;
  ctx.fill();
  ctx.save();
  outline();
  ctx.clip();
  const design = Math.floor(own[0] * SAIL_DESIGNS);
  const many = thin * 120 > 1.4 ? 0.7 : 1;
  ctx.fillStyle = look.clothB;
  ctx.beginPath();
  if (design === 0) {
    const n = Math.round(7 * many) | 1;
    for (let i = 0; i < n; i += 2) cell(i / n, 0, (i + 1) / n, 1);
  } else if (design === 1) {
    for (let i = 1; i < 6; i += 2) cell(0, i / 6, 1, (i + 1) / 6);
  } else if (design === 2) {
    // Lattice of diamonds
    const n = Math.round(4 * many);
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        const [u, v, s] = [(col + 0.5) / n, (row + 0.5) / n, 0.42 / n];
        ctx.moveTo(...at(u - s, v));
        ctx.lineTo(...at(u, v - s));
        ctx.lineTo(...at(u + s, v));
        ctx.lineTo(...at(u, v + s));
        ctx.closePath();
      }
    }
  } else if (design === 3) {
    const n = Math.round(5 * many);
    for (let row = 0; row < n; row++) for (let col = row % 2; col < n; col += 2) cell(col / n, row / n, (col + 1) / n, (row + 1) / n);
  } else if (design === 4) {
    // Chevrons
    for (let i = -1; i < 5; i += 2) {
      const v = i / 5 + 0.12;
      for (const [u, d] of [[0, 0.24], [0.25, 0.12], [0.5, 0], [0.75, 0.12], [1, 0.24], [1, 0.44], [0.75, 0.32], [0.5, 0.2], [0.25, 0.32], [0, 0.44]]) ctx.lineTo(...at(u, v + d));
      ctx.closePath();
    }
  } else if (design === 5) {
    // Border and a sun with eight petals
    cell(0, 0, 1, 0.1);
    cell(0, 0.9, 1, 1);
    cell(0, 0, 0.09, 1);
    cell(0.91, 0, 1, 1);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      ctx.moveTo(...at(0.5 + c * 0.13, 0.5 + s * 0.13));
      ctx.quadraticCurveTo(...at(0.5 + c * 0.2 - s * 0.1, 0.5 + s * 0.2 + c * 0.1), ...at(0.5 + c * 0.34, 0.5 + s * 0.34));
      ctx.quadraticCurveTo(...at(0.5 + c * 0.2 + s * 0.1, 0.5 + s * 0.2 - c * 0.1), ...at(0.5 + c * 0.13, 0.5 + s * 0.13));
    }
  } else if (design === 6) {
    // Broad stripes under a raven
    for (const u of [0, 0.8]) cell(u, 0, u + 0.2, 1);
  } else {
    for (let i = 0; i < 5; i += 2) cell(i / 5, 0, (i + 1) / 5, 0.5);
    for (let i = 1; i < 5; i += 2) cell(i / 5, 0.5, (i + 1) / 5, 1);
  }
  ctx.fill();
  if (design === 5) {
    disc(ctx, look.clothC, ...at(0.5, 0.5), 0.032);
  }
  if (design === 2 && thin < 0.004) {
    ctx.fillStyle = look.clothC;
    ctx.beginPath();
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) {
        const [x, y] = at((col + 0.5) / 4, (row + 0.5) / 4);
        ctx.moveTo(x + 0.011, y);
        ctx.arc(x, y, 0.011, 0, TAU);
      }
    }
    ctx.fill();
  }
  if (design === 6) {
    const [x, y] = at(0.5, 0.52);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(0.155, 0.155);
    drawRaven(ctx, look.clothC, look.cloth, 0.5, thin / 0.155);
    ctx.restore();
  }
  // Folds where the wind presses, and a shadow on the lee side
  ctx.fillStyle = look.shade;
  ctx.beginPath();
  cell(0, 0, 0.13, 1);
  cell(0, 0.86, 1, 1);
  ctx.fill();
  if (thin < 0.005) {
    line(ctx, look.shade, 0.006);
    ctx.beginPath();
    for (const u of [0.3, 0.5, 0.7]) {
      ctx.moveTo(...at(u, 0.0));
      ctx.quadraticCurveTo(...at(u + 0.02, 0.12), ...at(u, 0.24));
    }
    ctx.stroke();
  }
  ctx.restore();
  // Yard, and a weather vane on the top of the mast
  const [left, right] = [at(-0.05, 0), at(1.05, 0)];
  line(ctx, look.dark, Math.max(0.026, thin * 3));
  ctx.beginPath();
  ctx.moveTo(...left);
  ctx.quadraticCurveTo(0.005, head - 0.004, ...right);
  ctx.stroke();
  line(ctx, look.trim, Math.max(0.014, thin * 1.4));
  ctx.stroke();
  const top = head - 0.085;
  ctx.beginPath();
  ctx.moveTo(0.005, top - 0.012);
  ctx.bezierCurveTo(0.05, top - 0.04, 0.08, top + 0.01, 0.15, top - 0.02);
  ctx.bezierCurveTo(0.11, top + 0.02, 0.07, top + 0.05, 0.005, top + 0.026);
  ctx.closePath();
  line(ctx, look.dark, Math.max(0.01, thin * 1.6));
  ctx.stroke();
  ctx.fillStyle = look.clothB;
  ctx.fill();
}

function drawShip(ctx: Ctx, look: Look, sails: number, random: Rand, thin: number) {
  const own = rolls(random, 6);
  const crew = Array.from({ length: 11 }, () => rolls(random, 5));
  const outline = Math.max(0.011, thin * 1.8);
  drawSail(ctx, look, sails, [own[0]], thin);

  // Crew behind the shields
  const seats = thin > 0.008 ? 6 : 9;
  const seatAt = (i: number) => mix(-0.33, 0.34, i / (seats - 1));
  if (thin < 0.012) {
    for (let i = 0; i < seats; i++) {
      const [tint, hood, lean, there, coat] = crew[i];
      if (there < 0.12) continue;
      const x = seatAt(i) + 0.012 + (lean - 0.5) * 0.012;
      const y = sheerAt(x * 2) - 0.066;
      const face = pick(look.skin, tint);
      // Shoulders, head, then a round helmet or a hood and a beard
      disc(ctx, look.dark, x - 0.004, y + 0.05, 0.037 + thin);
      disc(ctx, pick(look.shields, coat), x - 0.004, y + 0.05, 0.034);
      disc(ctx, look.dark, x, y - 0.002, 0.028 + thin * 0.8);
      disc(ctx, face, x, y, 0.0245);
      ctx.fillStyle = contrastingColor(face, [lean < 0.5 ? look.beard : look.dark, look.dark, look.pale], 1.5);
      if (coat > 0.35) {
        ctx.beginPath();
        ctx.moveTo(x - 0.012, y + 0.008);
        ctx.lineTo(x + 0.025, y + 0.006);
        ctx.quadraticCurveTo(x + 0.02, y + 0.036, x + 0.008, y + 0.042);
        ctx.quadraticCurveTo(x - 0.014, y + 0.032, x - 0.02, y + 0.012);
        ctx.fill();
      }
      ctx.fillStyle = hood < 0.65 ? look.helmet : pick(look.shields, hood);
      ctx.beginPath();
      ctx.moveTo(x - 0.027, y - 0.002);
      ctx.bezierCurveTo(x - 0.028, y - 0.034, x + 0.024, y - 0.036, x + 0.027, y - 0.006);
      ctx.closePath();
      ctx.fill();
      if (hood < 0.65) ctx.fillRect(x + 0.014, y - 0.008, 0.006, 0.014);
      if (thin < 0.003) disc(ctx, look.dark, x + 0.0095, y + 0.001, 0.0032);
    }
  }

  // Stem and stern: one band that runs along the keel and rises at both ends
  const stern: Dot[] = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const n = 1 - t;
    stern.push([
      -0.43 * n ** 3 - 0.525 * 3 * n * n * t - 0.585 * 3 * n * t * t - 0.555 * t ** 3,
      -0.06 * n ** 3 - 0.17 * 3 * n * n * t - 0.33 * 3 * n * t * t - 0.435 * t ** 3,
    ]);
  }
  for (let i = 1; i <= 26; i++) {
    const a = Math.PI - 0.3 + (i / 26) * TAU * 1.3;
    const reach = mix(0.072, 0.016, i / 26);
    stern.push([-0.487 + Math.cos(a) * reach, -0.455 + Math.sin(a) * reach]);
  }
  for (const [color, grow] of [[look.dark, outline * 1.5], [look.hull, 0]] as const) {
    for (let i = 1; i < stern.length; i++) {
      line(ctx, color, mix(0.05, 0.016, Math.min(1, i / 32)) + grow);
      ctx.beginPath();
      ctx.moveTo(...stern[i - 1]);
      ctx.lineTo(...stern[i]);
      ctx.stroke();
    }
  }
  ctx.save();
  ctx.translate(0.505, -0.31);
  ctx.scale(0.15, 0.15);
  drawFigurehead(ctx, look, thin / 0.15, [own[1]]);
  ctx.restore();

  const outlineHull = () => {
    ctx.beginPath();
    for (let i = 0; i <= 30; i++) ctx.lineTo(...beamAt((i / 30) * 2 - 1, 0));
    for (let i = 30; i >= 0; i--) ctx.lineTo(...beamAt((i / 30) * 2 - 1, 1));
    ctx.closePath();
  };
  outlineHull();
  line(ctx, look.dark, outline * 1.6);
  ctx.stroke();
  ctx.fillStyle = look.hull;
  ctx.fill();
  // Overlapping planks: each one has a shadow under its lower edge
  const planks = thin > 0.006 ? 3 : 5;
  ctx.fillStyle = look.shade;
  ctx.beginPath();
  for (let k = 0; k < planks; k++) {
    const s = (k + 1) / planks;
    for (let i = 0; i <= 30; i++) {
      const p = beamAt((i / 30) * 2 - 1, s);
      if (i === 0) ctx.moveTo(...p);
      else ctx.lineTo(...p);
    }
    for (let i = 30; i >= 0; i--) ctx.lineTo(...beamAt((i / 30) * 2 - 1, s - 0.34 / planks));
    ctx.closePath();
  }
  ctx.fill();
  line(ctx, look.hullLine, Math.max(0.004, thin * 0.9));
  ctx.beginPath();
  for (let k = 1; k < planks; k++) {
    for (let i = 0; i <= 30; i++) {
      const p = beamAt((i / 30) * 2 - 1, k / planks);
      if (i === 0) ctx.moveTo(...p);
      else ctx.lineTo(...p);
    }
  }
  ctx.stroke();
  if (thin < 0.0035) {
    ctx.fillStyle = look.hullLine;
    ctx.beginPath();
    for (let k = 1; k < planks; k++) {
      for (let i = 1; i < 20; i++) {
        const [x, y] = beamAt((i / 20) * 1.8 - 0.9, (k - 0.16) / planks);
        ctx.moveTo(x + 0.0034, y);
        ctx.arc(x, y, 0.0034, 0, TAU);
      }
    }
    ctx.fill();
  }
  // Gunwale
  line(ctx, look.trim, Math.max(0.013, thin * 1.4));
  ctx.beginPath();
  for (let i = 0; i <= 30; i++) ctx.lineTo(...beamAt((i / 30) * 2 - 1, 0));
  ctx.stroke();

  // Oars, all in the same stroke
  const swing = mix(-0.02, 0.07, own[3]);
  const oars = thin > 0.008 ? 5 : 8;
  for (const [color, grow] of [[look.dark, outline], [look.oar, 0]] as const) {
    line(ctx, color, Math.max(0.0085, thin * 1.1) + grow);
    ctx.beginPath();
    for (let i = 0; i < oars; i++) {
      const x = mix(-0.29, 0.31, i / (oars - 1));
      ctx.moveTo(x, 0.0);
      ctx.lineTo(x - 0.1 - swing, 0.15);
    }
    ctx.stroke();
  }
  // Steering oar at the stern
  line(ctx, look.dark, 0.026 + outline);
  ctx.beginPath();
  ctx.moveTo(-0.4, -0.1);
  ctx.lineTo(-0.45, 0.13);
  ctx.stroke();
  line(ctx, look.oar, 0.022);
  ctx.stroke();

  // Shields overlap like scales
  const count = thin > 0.008 ? 7 : 10;
  const r = thin > 0.008 ? 0.053 : 0.0405;
  for (let i = 0; i < count; i++) {
    const u = mix(-0.7, 0.72, i / (count - 1));
    const [x, y] = beamAt(u, 0);
    drawShield(ctx, x, y + 0.024, r, look, crew[i], thin);
  }
}

// ── Creatures ───────────────────────────────────────────────────────────────

/** A raven in flight, seen from the side; it fits into a circle of radius 1 and flies to the right. */
function drawRaven(ctx: Ctx, color: string, cut: string, flap: number, thin: number) {
  const lift = mix(0.15, 1, flap);
  ctx.fillStyle = color;
  // Far wing
  const wing = (x: number, tilt: number, size: number) => {
    const at = (a: number, b: number): Dot => [x + a * size + b * tilt * size * 0.4, -b * size * lift];
    ctx.beginPath();
    ctx.moveTo(...at(0.28, -0.04));
    ctx.bezierCurveTo(...at(0.3, 0.45), ...at(0.05, 0.8), ...at(-0.32, 1.12));
    ctx.lineTo(...at(-0.36, 0.86));
    ctx.lineTo(...at(-0.56, 0.98));
    ctx.lineTo(...at(-0.55, 0.7));
    ctx.lineTo(...at(-0.74, 0.76));
    ctx.lineTo(...at(-0.66, 0.48));
    ctx.lineTo(...at(-0.82, 0.48));
    ctx.bezierCurveTo(...at(-0.6, 0.2), ...at(-0.45, 0.05), ...at(-0.3, -0.06));
    ctx.closePath();
    ctx.fill();
  };
  wing(0.2, 0.9, 0.82);
  // Body, wedge tail, strong beak
  ctx.beginPath();
  ctx.moveTo(0.98, -0.06);
  ctx.bezierCurveTo(0.84, -0.16, 0.76, -0.24, 0.6, -0.24);
  ctx.bezierCurveTo(0.4, -0.24, 0.3, -0.14, 0.1, -0.12);
  ctx.bezierCurveTo(-0.2, -0.1, -0.5, -0.06, -0.62, -0.02);
  ctx.lineTo(-1.04, -0.1);
  ctx.lineTo(-0.94, 0.04);
  ctx.lineTo(-1.06, 0.16);
  ctx.lineTo(-0.62, 0.12);
  ctx.bezierCurveTo(-0.3, 0.24, 0.2, 0.26, 0.46, 0.1);
  ctx.bezierCurveTo(0.58, 0.02, 0.76, 0.02, 0.98, -0.06);
  ctx.fill();
  line(ctx, cut, Math.max(0.05, thin));
  if (thin < 0.12) {
    ctx.beginPath();
    ctx.moveTo(0.3, -0.04);
    ctx.bezierCurveTo(0.1, 0.06, -0.2, 0.06, -0.36, 0.02);
    ctx.stroke();
  }
  wing(-0.02, 0.1, 1);
  if (thin < 0.09) {
    ctx.beginPath();
    for (const [a, b, c, d] of [[-0.06, 0.12, -0.34, 0.72], [-0.18, 0.08, -0.5, 0.54], [0.06, 0.2, -0.18, 0.8]]) {
      ctx.moveTo(-0.02 + a + b * 0.04, -b * lift);
      ctx.lineTo(-0.02 + c + d * 0.04, -d * lift);
    }
    ctx.stroke();
    disc(ctx, cut, 0.64, -0.11, 0.045);
  }
}

interface SerpentLook {
  skin: string;
  belly: string;
  fin: string;
  dark: string;
  pale: string;
}

/** A sea serpent that swims to the right in loops above the waterline y = 0. About 2.6 units long. */
function drawSerpent(ctx: Ctx, look: SerpentLook, own: readonly number[], thin: number) {
  const outline = Math.max(0.035, thin * 1.8);
  const hoops: [number, number, number][] = [[-1.05, 0.2, 0.13], [-0.5, 0.3, 0.17], [0.16, 0.38, 0.2]];
  const hoop = (x: number, r: number, w: number, color: string) => {
    line(ctx, color, w);
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(x - r, 0.3);
    ctx.lineTo(x - r, 0);
    ctx.bezierCurveTo(x - r, -r * 1.5, x + r, -r * 1.5, x + r, 0);
    ctx.lineTo(x + r, 0.3);
    ctx.stroke();
  };
  // Tail
  ctx.beginPath();
  ctx.moveTo(-1.5, 0.3);
  ctx.bezierCurveTo(-1.5, 0, -1.52, -0.16, -1.66, -0.24);
  ctx.bezierCurveTo(-1.7, -0.36, -1.64, -0.44, -1.56, -0.46);
  ctx.bezierCurveTo(-1.54, -0.4, -1.52, -0.36, -1.5, -0.33);
  ctx.bezierCurveTo(-1.45, -0.38, -1.38, -0.4, -1.32, -0.38);
  ctx.bezierCurveTo(-1.32, -0.26, -1.38, -0.18, -1.42, -0.12);
  ctx.bezierCurveTo(-1.4, 0, -1.4, 0.1, -1.4, 0.3);
  ctx.closePath();
  line(ctx, look.dark, outline * 2);
  ctx.stroke();
  ctx.fillStyle = look.skin;
  ctx.fill();
  for (const [x, r, w] of hoops) {
    // Fins on the back
    ctx.fillStyle = look.fin;
    line(ctx, look.dark, outline);
    for (let i = 0; i < 5; i++) {
      const a = Math.PI * (1.18 + i * 0.16);
      const [cx, cy] = [x + Math.cos(a) * r, Math.sin(a) * r * 1.12];
      const [nx, ny] = [Math.cos(a), Math.sin(a)];
      const base = w * 0.42;
      ctx.beginPath();
      ctx.moveTo(cx + nx * base - ny * -0.07, cy + ny * base + nx * -0.07);
      ctx.lineTo(cx + nx * (w * 0.5 + 0.12) + ny * 0.05, cy + ny * (w * 0.5 + 0.12) - nx * 0.05);
      ctx.lineTo(cx + nx * base - ny * 0.07, cy + ny * base + nx * 0.07);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
    }
    hoop(x, r, w + outline * 2, look.dark);
    hoop(x, r, w, look.skin);
    ctx.save();
    ctx.translate(0, w * 0.32);
    hoop(x, r - w * 0.32, w * 0.3, look.belly);
    ctx.restore();
    if (thin < 0.03) {
      ctx.fillStyle = look.fin;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = Math.PI * (1.08 + i * 0.17);
        const [px, py] = [x + Math.cos(a) * (r + w * 0.14), Math.sin(a) * (r * 1.12 + w * 0.14)];
        ctx.moveTo(px + w * 0.13, py);
        ctx.arc(px, py, w * 0.13, 0, TAU);
      }
      ctx.fill();
    }
  }
  // Neck and head
  const nod = own[0] * 0.08;
  const neck = (w: number, color: string) => {
    line(ctx, color, w);
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(0.76, 0.3);
    ctx.bezierCurveTo(0.72, -0.2, 0.62, -0.5, 0.8, -0.78 - nod);
    ctx.stroke();
  };
  ctx.fillStyle = look.fin;
  line(ctx, look.dark, outline);
  for (const [x, y] of [[0.66, -0.12], [0.61, -0.34], [0.6, -0.56]]) {
    ctx.beginPath();
    ctx.moveTo(x, y + 0.1);
    ctx.lineTo(x - 0.17, y - 0.06);
    ctx.lineTo(x + 0.02, y - 0.09);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
  }
  neck(0.21 + outline * 2, look.dark);
  neck(0.21, look.skin);
  ctx.save();
  ctx.translate(0.055, 0.02);
  neck(0.07, look.belly);
  ctx.restore();
  ctx.save();
  ctx.translate(0.8, -0.86 - nod);
  ctx.beginPath();
  ctx.moveTo(-0.14, 0.12);
  ctx.bezierCurveTo(-0.2, -0.06, -0.1, -0.2, 0.06, -0.2);
  ctx.bezierCurveTo(0.2, -0.2, 0.28, -0.1, 0.4, -0.12);
  ctx.bezierCurveTo(0.52, -0.14, 0.56, 0.0, 0.46, 0.04);
  ctx.bezierCurveTo(0.34, 0.08, 0.24, 0.04, 0.14, 0.08);
  ctx.bezierCurveTo(0.24, 0.12, 0.34, 0.12, 0.42, 0.1);
  ctx.bezierCurveTo(0.38, 0.22, 0.2, 0.24, 0.08, 0.2);
  ctx.bezierCurveTo(0, 0.2, -0.1, 0.2, -0.14, 0.12);
  ctx.closePath();
  line(ctx, look.dark, outline * 2);
  ctx.stroke();
  ctx.fillStyle = look.skin;
  ctx.fill();
  // Ear fin
  ctx.beginPath();
  ctx.moveTo(-0.04, -0.1);
  ctx.lineTo(-0.34, -0.26);
  ctx.lineTo(-0.24, -0.1);
  ctx.lineTo(-0.36, -0.02);
  ctx.lineTo(-0.06, 0.04);
  ctx.closePath();
  line(ctx, look.dark, outline);
  ctx.stroke();
  ctx.fillStyle = look.fin;
  ctx.fill();
  disc(ctx, look.pale, 0.1, -0.07, 0.056);
  disc(ctx, look.dark, 0.118, -0.066, 0.03);
  if (thin < 0.05) disc(ctx, look.dark, 0.42, -0.05, 0.02);
  ctx.restore();
}

// scheme-mode: semantic — sea and wood by hue, shields and sails from all foregrounds, tints of bg for the sky
export const vikingLongshipFleet: PatternGenerator = {
  name: 'viking-longship-fleet',
  displayName: 'Viking Longship Fleet',
  description:
    'Longships with dragon heads, patterned sails, painted round shields and oars ride bands of curling spiral waves under a rayed sun, with ravens and a sea serpent. Norse, Nordic, saga, boat, voyage.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shipSize = getParam(options, paramDefs, 'shipSize');
    const sails = getParam(options, paramDefs, 'sails');
    const waves = getParam(options, paramDefs, 'waves');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 12);

    // ── Colours ──
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    const [pale, ink] = [tones[0], tones[tones.length - 1]];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.35);
    const pool = visible.length > 0 ? visible : fgColors;
    const single = new Set(pool).size === 1;
    const colors = withoutColor(withoutColor(pool, ink), pale);
    const water = nearestHue(colors, 212);
    const warm = withoutColor(colors, water);
    const sunColor = nearestHue(warm, scene[0] < 0.5 ? 14 : 42);
    const wood = nearestHue(warm, 22);
    const sky = night ? lerpColor(bg, water, 0.12) : lerpColor(bg, sunColor, single ? 0.06 : 0.1);
    const deepSea = night ? lerpColor(water, bg, 0.42) : lerpColor(water, ink, 0.12);
    const farSea = lerpColor(water, sky, night ? 0.62 : 0.5);
    const foam = lerpColor(pale, water, night ? 0.12 : 0.05);
    const skin = hasWarmth(fgColors) ? ['#f1cfae', '#d9a378', '#a86f47'] : [lerpColor(pale, ink, 0.1), lerpColor(pale, ink, 0.26)];

    const frame = enterVisibleFrame(ctx, options);
    const { width, height } = frame;
    const short = Math.min(width, height);
    const unit = short / granularity ** 0.86;
    const face = scene[1] < 0.5 ? 1 : -1;
    ctx.fillStyle = sky;
    ctx.fillRect(-1, -1, width + 2, height + 2);

    // ── Rows of water ──
    const horizon = (height * mix(0.33, 0.4, scene[2])) / granularity ** 0.35;
    const deep = height - horizon;
    const rowCount = Math.max(5, Math.min(22, Math.round(6 * granularity ** 0.72 * Math.max(1, deep / short / 0.75))));
    const seaRows = Array.from({ length: rowCount }, (_, i) => {
      const t = i / (rowCount - 1);
      return { y: horizon + deep * (0.05 + 0.9 * t ** 1.18), t, scale: mix(0.42, 1, t), shift: rolls(place(1, i), 3) };
    });

    // ── Sky: a rayed sun, clouds that end in spirals, far fjords ──
    const sunR = (short * mix(0.15, 0.19, scene[3])) / granularity ** 0.3;
    const sun = { x: width / 2 + face * width * mix(-0.02, 0.24, scene[4]), y: horizon - sunR * mix(0.45, 0.95, scene[5]) };
    const rayCount = Math.max(16, Math.round(28 / granularity ** 0.25));
    ctx.fillStyle = lerpColor(sky, sunColor, 0.34);
    ctx.beginPath();
    for (let i = 0; i < rayCount; i++) {
      const a = ((i + scene[6]) / rayCount) * TAU;
      const long = i % 2 ? 1.75 : 1.5;
      ctx.moveTo(sun.x + Math.cos(a - 0.07) * sunR * 1.22, sun.y + Math.sin(a - 0.07) * sunR * 1.22);
      ctx.lineTo(sun.x + Math.cos(a) * sunR * long, sun.y + Math.sin(a) * sunR * long);
      ctx.lineTo(sun.x + Math.cos(a + 0.07) * sunR * 1.22, sun.y + Math.sin(a + 0.07) * sunR * 1.22);
    }
    ctx.fill();
    line(ctx, lerpColor(sky, sunColor, 0.6), Math.max(1, sunR * 0.045));
    ctx.beginPath();
    ctx.arc(sun.x, sun.y, sunR * 1.13, 0, TAU);
    ctx.stroke();
    disc(ctx, sunColor, sun.x, sun.y, sunR);
    const sunDetail = lerpColor(sunColor, contrastingColor(sunColor, [pale, ink], 1.4), 0.42);
    line(ctx, sunDetail, Math.max(1, sunR * 0.05));
    ctx.beginPath();
    ctx.arc(sun.x, sun.y, sunR * 0.8, 0, TAU);
    for (let i = 0; i < 9; i++) {
      const a = ((i + scene[7]) / 9) * TAU;
      ctx.moveTo(sun.x + Math.cos(a) * sunR * 0.3, sun.y + Math.sin(a) * sunR * 0.3);
      ctx.quadraticCurveTo(
        sun.x + Math.cos(a + 0.12) * sunR * 0.56,
        sun.y + Math.sin(a + 0.12) * sunR * 0.56,
        sun.x + Math.cos(a + 0.5) * sunR * 0.68,
        sun.y + Math.sin(a + 0.5) * sunR * 0.68,
      );
    }
    ctx.stroke();
    disc(ctx, sunDetail, sun.x, sun.y, sunR * 0.17);

    const cloudColor = lerpColor(sky, night ? pale : water, night ? 0.2 : 0.26);
    const cloudPitch = short * 0.62;
    const cloudReach = Math.ceil(width / 2 / cloudPitch) + 1;
    for (let i = -cloudReach; i <= cloudReach; i++) {
      const own = rolls(place(5, i), 6);
      const x = width / 2 + (i + (own[0] - 0.5) * 0.5) * cloudPitch;
      const size = (short * mix(0.09, 0.15, own[1])) / granularity ** 0.3;
      const y = horizon * mix(0.14, 0.5, own[2]);
      const dir = own[3] < 0.5 ? 1 : -1;
      line(ctx, cloudColor, Math.max(1.2, size * 0.13));
      ctx.beginPath();
      for (const [dy, from, to, r] of [[0, -1.5, 1.1, 0.34], [0.3, -0.9, 1.5, 0.24], [-0.3, -0.5, 0.5, 0.26]]) {
        ctx.moveTo(x + dir * from * size, y + dy * size);
        ctx.lineTo(x + dir * to * size, y + dy * size);
        for (let k = 0; k <= 26; k++) {
          const a = Math.PI / 2 - (k / 26) * TAU * 1.25;
          const reach = r * mix(1, 0.3, k / 26);
          ctx.lineTo(x + dir * (to + Math.cos(a) * reach) * size, y + (dy - r + Math.sin(a) * reach) * size);
        }
      }
      ctx.stroke();
    }

    for (const [layer, tint, tall] of [[0, 0.26, 0.4], [1, 0.46, 0.25]] as const) {
      const step = (short * (layer ? 0.2 : 0.3)) / granularity ** 0.4;
      const reach = Math.ceil(width / 2 / step) + 1;
      const peaks = Array.from({ length: reach * 2 + 2 }, (_, i) => rolls(place(6, layer, i - reach), 3));
      ctx.fillStyle = lerpColor(sky, night ? water : lerpColor(water, ink, 0.2), tint);
      ctx.beginPath();
      ctx.moveTo(-step, horizon + 4);
      peaks.forEach(([roll, slant, notch], i) => {
        const x = width / 2 + (i - reach) * step;
        // Leave the sun free: the mountains sink where it stands.
        const near = Math.min(1, Math.abs(x + step * 0.5 - sun.x) / (sunR * 2.6)) ** 2;
        const h = horizon * tall * (0.25 + roll * 0.75) * mix(0.15, 1, near);
        ctx.lineTo(x, horizon - h * 0.12);
        ctx.lineTo(x + step * mix(0.25, 0.42, slant), horizon - h);
        ctx.lineTo(x + step * mix(0.55, 0.64, notch), horizon - h * 0.62);
        ctx.lineTo(x + step * mix(0.68, 0.76, notch), horizon - h * 0.76);
      });
      ctx.lineTo(width + step, horizon + 4);
      ctx.closePath();
      ctx.fill();
    }

    // ── Ravens ──
    const birdPitch = (short * 0.42) / granularity ** 0.5;
    const birdReach = Math.ceil(width / 2 / birdPitch) + 1;
    for (let i = -birdReach; i <= birdReach; i++) {
      const own = rolls(place(7, i), 6);
      const size = (short * mix(0.035, 0.07, own[0])) / granularity ** 0.45;
      const x = width / 2 + (i + (own[1] - 0.5) * 0.7) * birdPitch;
      const y = horizon * mix(0.16, 0.72, own[2]);
      if (own[3] < 0.3) continue;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((own[4] - 0.5) * 0.5);
      ctx.scale(size * face, size);
      drawRaven(ctx, night ? lerpColor(pale, bg, 0.12) : ink, sky, own[5], 1 / size);
      ctx.restore();
    }

    // ── Who sails where ──
    interface Mark { kind: 'ship' | 'serpent'; row: number; x: number; size: number; rand: Rand; order: number; dir: 1 | -1 }
    const marks: Mark[] = [];
    const frontRow = mix(0.82, 0.95, Math.min(1, Math.max(0, (granularity - 1) / 2)));
    const shipRows = Math.max(3, Math.round(3.6 * granularity ** 0.72));
    for (let k = shipRows - 1; k >= 0; k--) {
      const t = k / (shipRows - 1);
      const row = Math.min(rowCount - 1, Math.round(mix(0, frontRow, t) * (rowCount - 1)));
      const size = unit * mix(0.28, 0.76, t ** 1.1) * shipSize;
      const pitch = size * mix(1.7, 1.75, t);
      const [lead] = rolls(place(2, k), 1);
      const start = k === shipRows - 1 ? face * -mix(0.06, 0.2, lead) * width : (k % 2 ? 0.5 : 0) * pitch + (lead - 0.5) * pitch * 0.7;
      const reach = Math.ceil(width / 2 / pitch) + 1;
      for (let i = -reach; i <= reach; i++) {
        const own = place(3, k, i);
        const [slip, there, kind] = rolls(own, 3);
        const x = width / 2 + start + (i + (i === 0 && k === shipRows - 1 ? 0 : (slip - 0.5) * 0.22)) * pitch;
        const serpent = i !== 0 || k !== shipRows - 1 ? kind < 0.24 : false;
        if (there < 0.08 && i !== 0) continue;
        const hides = marks.some((other) => Math.abs(other.x - x) < (other.size * 0.5 + size * 0.5) * 0.62 && other.row > row && seaRows[other.row].y - other.size * 0.72 < seaRows[row].y - size * 0.1);
        if (hides) continue;
        marks.push({ kind: serpent ? 'serpent' : 'ship', row, x, size, rand: own, order: i + k * 3, dir: slip < 0.5 ? 1 : -1 });
      }
    }
    // Serpents swim in open water, not behind a hull. Every picture shows at least one if there is room.
    const swimming: Mark[] = [];
    const openWater = (serpent: Mark, home: number): number | undefined => {
      // Its head and first loop have to be free; the tail may pass behind a hull.
      const free = (x: number, front = x + serpent.dir * serpent.size * 0.22) =>
        front > serpent.size * 0.24 &&
        front < width - serpent.size * 0.24 &&
        swimming.every((other) => Math.abs(other.x - x) > (other.size + serpent.size) * 0.56 || Math.abs(seaRows[other.row].y - seaRows[serpent.row].y) > serpent.size * 0.5) &&
        marks.every((other) => {
          if (other === serpent || other.kind === 'serpent' || Math.abs(other.x - front) >= other.size * 0.55 + serpent.size * 0.26) return true;
          const below = seaRows[other.row].y - seaRows[serpent.row].y;
          return other.row < serpent.row ? below < -serpent.size * 0.3 : below > other.size * 0.75;
        });
      for (let step = 0; step <= 60; step++) {
        const x = home + (step % 2 ? 1 : -1) * Math.ceil(step / 2) * serpent.size * 0.12;
        if (free(x)) return x;
      }
      return undefined;
    };
    const settled = marks.filter((mark) => {
      if (mark.kind === 'ship' || mark.x < 0 || mark.x > width) return true;
      const x = openWater(mark, mark.x);
      if (x === undefined) return false;
      mark.x = x;
      swimming.push(mark);
      return true;
    });
    if (!settled.some((mark) => mark.kind === 'serpent' && mark.x > 0 && mark.x < width)) {
      const own = place(8);
      const [side, turn] = rolls(own, 2);
      const tries = [1, 0.78, 0.6].flatMap((share) => [0.42, 0.6, 0.25, 0.8, 0.1].map((t) => ({ t, size: unit * mix(0.4, 0.68, t) * share })));
      for (const { t, size } of tries) {
        const serpent: Mark = { kind: 'serpent', row: Math.round(t * (rowCount - 1)), x: 0, size, rand: own, order: 0, dir: turn < 0.5 ? 1 : -1 };
        const x = openWater(serpent, side * width);
        if (x === undefined) continue;
        settled.push({ ...serpent, x });
        break;
      }
    }

    const lookFor = (mark: Mark, t: number): Look => {
      const cloth = pale;
      const strong = single ? colors : colors.filter((color) => contrastRatio(color, pale) >= 1.7);
      const sailPool = strong.length > 0 ? strong : colors;
      const clothB = contrastingColor(cloth, [sailPool[wrapIndex(mark.order, sailPool.length)], ink], 1.5);
      const clothC = contrastingColor(cloth, [sailPool[wrapIndex(mark.order + 2, sailPool.length)], ink], 1.8);
      const hull = single ? lerpColor(pool[0], bg, night ? 0.25 : 0.12) : lerpColor(wood, ink, mix(0.14, 0.4, ((mark.order * 0.37) % 1 + 1) % 1));
      const trim = contrastingColor(hull, [nearestHue(withoutColor(warm, wood), 44), pale], 1.6);
      const haze = (color: string) => lerpColor(color, sky, mix(0.24, 0, Math.min(1, t * 2.4)));
      return {
        hull: haze(hull),
        hullLine: haze(lerpColor(hull, contrastingColor(hull, [ink, pale], 1.5), 0.55)),
        trim: haze(trim),
        dark: haze(night ? lerpColor(bg, ink, 0.6) : ink),
        gap: sky,
        cloth: haze(cloth),
        clothB: haze(clothB),
        clothC: haze(clothC),
        shields: single ? [pool[0], pale, lerpColor(pool[0], pale, 0.5)] : colors.map(haze),
        pale: haze(pale),
        oar: haze(lerpColor(contrastingColor(water, [nearestHue(warm, 40), pale], 1.5), pale, 0.25)),
        skin: skin.map(haze),
        helmet: haze(lerpColor(ink, pale, 0.55)),
        tongue: haze(contrastingColor(sky, [nearestHue(warm, 5), ink], 1.3)),
        beard: haze(lerpColor(wood, ink, 0.45)),
        shade: withAlpha(ink, 0.2),
      };
    };

    // ── Paint from the horizon to the front ──
    seaRows.forEach(({ y, t, scale, shift }, i) => {
      const rise = unit * 0.062 * scale * waves;
      for (const mark of settled) {
        if (mark.row !== i || mark.x < -mark.size * 0.9 || mark.x > width + mark.size * 0.9) continue;
        const roll = rolls(mark.rand, 2);
        ctx.save();
        ctx.translate(mark.x, y - rise * 0.35);
        if (mark.kind === 'ship') {
          ctx.rotate((roll[0] - 0.5) * 0.09);
          ctx.scale(mark.size * face, mark.size);
          ctx.translate(0, -0.055);
          drawShip(ctx, lookFor(mark, t), sails, mark.rand, 1 / mark.size);
        } else {
          const s = mark.size * 0.36;
          ctx.scale(s * mark.dir, s);
          const skinColor = single ? pool[0] : contrastingColor(lerpColor(farSea, deepSea, t), [nearestHue(withoutColor(colors, water), 150), ...warm], 1.35);
          drawSerpent(
            ctx,
            { skin: skinColor, belly: lerpColor(skinColor, pale, 0.65), fin: contrastingColor(skinColor, [nearestHue(withoutColor(warm, skinColor), 30), pale], 1.4), dark: night ? lerpColor(bg, ink, 0.6) : ink, pale },
            roll,
            1 / s,
          );
        }
        ctx.restore();
      }

      // One band of running spirals
      const wavelength = unit * 0.27 * scale;
      const r = rise * 0.78;
      const start = -wavelength * (1 + shift[0]);
      const count = Math.ceil(width / wavelength) + 3;
      const sea = lerpColor(farSea, deepSea, Math.min(1, t * 0.85 + (i % 2) * 0.16));
      const heights = Array.from({ length: count }, (_, k) => 0.86 + 0.28 * Math.sin(k * 2.1 + shift[1] * TAU));
      const swellOf = (k: number) => {
        const [x, h] = [start + k * wavelength, heights[k]];
        return { x, cx: x + wavelength * 0.72, cy: y - rise * 0.35 * h, r: r * h };
      };
      const X = (value: number) => (face > 0 ? value : width - value);
      ctx.fillStyle = sea;
      ctx.beginPath();
      ctx.moveTo(X(-wavelength * 3), height + 2);
      for (let k = 0; k < count; k++) {
        const { x, cx, cy, r: curl } = swellOf(k);
        ctx.lineTo(X(x - wavelength * 0.06), y + rise * 0.72);
        ctx.bezierCurveTo(X(x + wavelength * 0.2), y + rise * 0.72, X(x + wavelength * 0.34), cy - curl, X(cx), cy - curl);
        ctx.lineTo(X(cx), cy + curl * 0.8);
        ctx.quadraticCurveTo(X(cx + wavelength * 0.04), y + rise * 0.72, X(x + wavelength * 0.94), y + rise * 0.72);
      }
      ctx.lineTo(X(width + wavelength * 3), height + 2);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      for (let k = 0; k < count; k++) {
        const { cx, cy, r: curl } = swellOf(k);
        ctx.moveTo(X(cx) + curl, cy);
        ctx.arc(X(cx), cy, curl, 0, TAU);
      }
      ctx.fill();
      const pen = Math.max(1.1, unit * 0.0095 * scale);
      const trace = (inset: number, turns: number) => {
        ctx.beginPath();
        for (let k = 0; k < count; k++) {
          const { x, cx, cy, r: curl } = swellOf(k);
          const reach = curl - inset;
          if (reach <= 0) continue;
          const points: Dot[] = [];
          const turnsSteps = Math.ceil(turns * 16);
          for (let j = 0; j <= turnsSteps; j++) {
            const a = -Math.PI / 2 + (j / turnsSteps) * turns * TAU;
            const d = reach * mix(1, 0.2, (j / turnsSteps) ** 1.2);
            points.push([X(cx + Math.cos(a) * d), cy + Math.sin(a) * d]);
          }
          ctx.moveTo(X(x - wavelength * 0.06), y + rise * 0.72 + inset * 1.2);
          ctx.bezierCurveTo(X(x + wavelength * 0.2), y + rise * 0.72 + inset * 1.2, X(x + wavelength * 0.34), cy - reach, ...points[0]);
          for (const p of points) ctx.lineTo(...p);
        }
        ctx.stroke();
      };
      line(ctx, lerpColor(sea, foam, night ? 0.76 : 0.88), pen * 1.25);
      trace(pen * 0.4, 1.7);
      if (rise > 9) {
        // Echo lines run along inside the wave
        line(ctx, lerpColor(sea, foam, night ? 0.26 : 0.36), pen * 0.85);
        ctx.beginPath();
        for (let k = 0; k < count; k++) {
          const { x, cx, cy, r: curl } = swellOf(k);
          for (const [n, to] of [[1, 0.8], [2, 0.6]]) {
            const drop = curl * (0.2 + 0.36 * n);
            const [x0, x1, x2, x3] = [x + wavelength * 0.02 * n, x + wavelength * 0.22, x + wavelength * 0.36, cx];
            const [low, top] = [y + rise * 0.72 + drop * 0.75, cy - curl + drop * 1.25];
            for (let j = 0; j <= 8; j++) {
              const q = (j / 8) * to;
              const m = 1 - q;
              const px = X(x0 * m ** 3 + 3 * x1 * m * m * q + 3 * x2 * m * q * q + x3 * q ** 3);
              const py = low * (m ** 3 + 3 * m * m * q) + top * (3 * m * q * q + q ** 3);
              if (j === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
          }
        }
        ctx.stroke();
      }
    });
    ctx.restore();
  },
};
