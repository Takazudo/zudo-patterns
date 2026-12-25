import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pieceSize', label: 'Piece Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'layers', label: 'Layers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'drips', label: 'Drips', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Size of a painted piece, as a share of the canvas's short side. */
const PIECE = 0.94;
/** Distance between two pieces, in pieces */
const PITCH_X = 1.2;
const PITCH_Y = 0.84;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

/** Centre line, half width and height above the wall (which form lies on top). */
interface Slice {
  x: number;
  y: number;
  w: number;
  z: number;
}

/** Smooth line through the knots. */
function sample(knots: readonly Slice[], steps: number): Slice[] {
  const at = (i: number) => knots[Math.min(knots.length - 1, Math.max(0, i))];
  const out: Slice[] = [];
  for (let i = 0; i < knots.length - 1; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const curve = (key: keyof Slice) =>
        0.5 * (2 * p1[key] + (p2[key] - p0[key]) * t + (2 * p0[key] - 5 * p1[key] + 4 * p2[key] - p3[key]) * t * t + (3 * p1[key] - p0[key] - 3 * p2[key] + p3[key]) * t * t * t);
      out.push({ x: curve('x'), y: curve('y'), w: curve('w'), z: curve('z') });
    }
  }
  out.push({ ...at(knots.length - 1) });
  return out;
}

/** Colour that a form fades to: another paint, or a pale tint when the two would mix to mud. */
function fadeOf(color: string, other: string, paper: string): string {
  const chroma = (hex: string) => {
    const [r, g, b] = hexToRgb(hex);
    return Math.max(r, g, b) - Math.min(r, g, b);
  };
  const usual = (chroma(color) + chroma(other)) / 2;
  return color !== other && chroma(lerpColor(color, other, 0.5)) > usual * 0.6 ? other : lerpColor(color, paper, 0.55);
}

/** One swollen form of a piece. */
interface Form {
  slices: Slice[];
  normals: { x: number; y: number }[];
  arrow: boolean;
  top: string;
  bottom: string;
}

function makeForm(knots: readonly Slice[], arrow: boolean, top: string, bottom: string, steps: number): Form {
  const slices = sample(knots, steps);
  const normals = slices.map((_, i) => {
    const [p, q] = [slices[Math.max(0, i - 1)], slices[Math.min(slices.length - 1, i + 1)]];
    const long = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    return { x: -(q.y - p.y) / long, y: (q.x - p.x) / long };
  });
  return { slices, normals, arrow, top, bottom };
}

/** Outline of the whole form, made wider by `extra`. */
function traceForm(ctx: Ctx, { slices, normals, arrow }: Form, extra: number) {
  const last = slices.length - 1;
  slices.forEach((s, i) => {
    const n = normals[i];
    if (i === 0) ctx.moveTo(s.x + n.x * (s.w + extra), s.y + n.y * (s.w + extra));
    else ctx.lineTo(s.x + n.x * (s.w + extra), s.y + n.y * (s.w + extra));
  });
  for (let i = last; i >= 0; i--) ctx.lineTo(slices[i].x - normals[i].x * (slices[i].w + extra), slices[i].y - normals[i].y * (slices[i].w + extra));
  ctx.closePath();
  const start = slices[0];
  ctx.moveTo(start.x + start.w + extra, start.y);
  ctx.arc(start.x, start.y, start.w + extra, 0, TAU);
  const end = slices[last];
  if (arrow) traceHead(ctx, end, normals[last], extra);
  else {
    ctx.moveTo(end.x + end.w + extra, end.y);
    ctx.arc(end.x, end.y, end.w + extra, 0, TAU);
  }
}

/** Fat arrow head with hooked shoulders. */
function traceHead(ctx: Ctx, { x, y, w }: Slice, n: { x: number; y: number }, extra: number) {
  const [fx, fy] = [n.y, -n.x];
  const at = (along: number, side: number): [number, number] => [x + fx * along + n.x * side, y + fy * along + n.y * side];
  const e = extra * 1.25;
  ctx.moveTo(...at(w * 2.15 + e * 1.35, 0));
  ctx.quadraticCurveTo(...at(w * 1.0, w * 1.0 + e), ...at(-w * 0.45 - e * 0.6, w * 2.0 + e * 1.1));
  ctx.quadraticCurveTo(...at(-w * 0.25 - e * 0.5, w * 1.3), ...at(-w * 0.12 - e * 0.6, w * 0.6));
  ctx.lineTo(...at(-w * 0.12 - e * 0.6, -w * 0.6));
  ctx.quadraticCurveTo(...at(-w * 0.25 - e * 0.5, -w * 1.3), ...at(-w * 0.45 - e * 0.6, -w * 2.0 - e * 1.1));
  ctx.quadraticCurveTo(...at(w * 1.0, -w * 1.0 - e), ...at(w * 2.15 + e * 1.35, 0));
  ctx.closePath();
}

/** Paint the forms slice by slice from the lowest to the highest, so that they pass over and under one another. */
function paintForms(ctx: Ctx, forms: readonly Form[], ink: string, shine: string, line: number, span: [number, number]) {
  const order: { form: Form; i: number; z: number }[] = [];
  for (const form of forms) form.slices.forEach((s, i) => order.push({ form, i, z: s.z }));
  order.sort((p, q) => p.z - q.z);
  const shade = (form: Form, y: number) => {
    const t = clamp01((y - span[0]) / (span[1] - span[0]));
    return lerpColor(form.top, form.bottom, clamp01((t - 0.28) * 2.1));
  };
  /** Piece of a form between the slices next to this one. Its sides are shares of the half width plus a fixed part. */
  const slab = ({ slices, normals }: Form, i: number, from: number, to: number, fromExtra = 0, toExtra = 0) => {
    const [p, q] = [Math.max(0, i - 1), Math.min(slices.length - 1, i + 1)];
    const at = (k: number, share: number, extra: number): [number, number] => {
      const reach = slices[k].w * share + extra;
      return [slices[k].x + normals[k].x * reach, slices[k].y + normals[k].y * reach];
    };
    ctx.beginPath();
    ctx.moveTo(...at(p, from, fromExtra));
    ctx.lineTo(...at(i, from, fromExtra));
    ctx.lineTo(...at(q, from, fromExtra));
    ctx.lineTo(...at(q, to, toExtra));
    ctx.lineTo(...at(i, to, toExtra));
    ctx.lineTo(...at(p, to, toExtra));
    ctx.closePath();
    ctx.fill();
  };
  for (const { form, i } of order) {
    const { slices, normals, arrow } = form;
    const s = slices[i];
    const last = slices.length - 1;
    const color = shade(form, s.y);
    if (i === 0 || (i === last && !arrow)) {
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.w + line, 0, TAU);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.w, 0, TAU);
      ctx.fill();
    }
    // The outline is two rims, so no dark seam shows between two slices.
    ctx.fillStyle = ink;
    slab(form, i, -1, -0.9, -line);
    slab(form, i, 0.9, 1, 0, line);
    ctx.fillStyle = color;
    slab(form, i, -1, 1);
    if (i === last && arrow) {
      ctx.fillStyle = ink;
      ctx.beginPath();
      traceHead(ctx, s, normals[i], line);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      traceHead(ctx, s, normals[i], 0);
      ctx.fill();
      const n = normals[i];
      ctx.beginPath();
      for (const [along, side] of [[-0.7, -0.97], [0.3, -0.97], [0.3, 0.97], [-0.7, 0.97]]) ctx.lineTo(s.x + s.w * (n.y * along + n.x * side), s.y + s.w * (-n.x * along + n.y * side));
      ctx.fill();
    }
    // Shine on the side that faces up
    const up = normals[i].y < 0 ? 1 : -1;
    const along = i / last;
    if ((along > 0.1 && along < 0.46) || (along > 0.53 && along < 0.6)) {
      ctx.fillStyle = shine;
      slab(form, i, up * 0.5, up * 0.74);
    }
  }
}

const dot = (ctx: Ctx, x: number, y: number, r: number) => {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};

/** Puffy cloud round an ellipse. */
function traceCloud(ctx: Ctx, rx: number, ry: number, puffs: number, turn: number, extra = 0) {
  for (let i = 0; i < puffs; i++) {
    const a = (i / puffs) * TAU + turn;
    const r = ((rx + ry) / puffs) * (1.5 + 0.35 * Math.sin(i * 2.4 + turn * 5)) + extra;
    dot(ctx, Math.cos(a) * rx, Math.sin(a) * ry, r);
  }
  ctx.moveTo(rx, 0);
  ctx.ellipse(0, 0, rx, ry, 0, 0, TAU);
}

function traceBurst(ctx: Ctx, rx: number, ry: number, points: number, rolls: readonly number[], extra = 0) {
  for (let i = 0; i < points * 2; i++) {
    const a = (i / (points * 2)) * TAU - Math.PI / 2;
    const far = i % 2 ? 0.74 : 1 + 0.24 * rolls[i % rolls.length];
    const [x, y] = [Math.cos(a) * (rx * far + extra * (i % 2 ? 1 : 2)), Math.sin(a) * (ry * far + extra * (i % 2 ? 1 : 2))];
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

// ── Small marks, each about one unit wide ───────────────────────────────────

type Mark = (ctx: Ctx) => void;

const crown: Mark = (ctx) => {
  ctx.moveTo(-0.42, 0.3);
  ctx.lineTo(-0.5, -0.22);
  ctx.lineTo(-0.2, 0.02);
  ctx.lineTo(0.02, -0.4);
  ctx.lineTo(0.2, 0.02);
  ctx.lineTo(0.5, -0.24);
  ctx.lineTo(0.42, 0.3);
  ctx.closePath();
};
const star: Mark = (ctx) => {
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * TAU - Math.PI / 2;
    const r = i % 2 ? 0.23 : 0.5;
    if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath();
};
const bolt: Mark = (ctx) => {
  ctx.moveTo(0.12, -0.52);
  ctx.lineTo(-0.3, 0.08);
  ctx.lineTo(-0.04, 0.06);
  ctx.lineTo(-0.14, 0.52);
  ctx.lineTo(0.32, -0.12);
  ctx.lineTo(0.06, -0.1);
  ctx.closePath();
};
const cloud: Mark = (ctx) => {
  ctx.moveTo(-0.34, 0.24);
  ctx.bezierCurveTo(-0.62, 0.22, -0.56, -0.14, -0.32, -0.1);
  ctx.bezierCurveTo(-0.3, -0.4, 0.1, -0.44, 0.16, -0.16);
  ctx.bezierCurveTo(0.34, -0.3, 0.52, -0.08, 0.42, 0.02);
  ctx.bezierCurveTo(0.6, 0.1, 0.5, 0.28, 0.34, 0.24);
  ctx.closePath();
};
const heart: Mark = (ctx) => {
  ctx.moveTo(0, 0.44);
  ctx.bezierCurveTo(-0.62, 0.02, -0.46, -0.44, -0.18, -0.4);
  ctx.quadraticCurveTo(-0.03, -0.38, 0, -0.2);
  ctx.quadraticCurveTo(0.03, -0.38, 0.18, -0.4);
  ctx.bezierCurveTo(0.46, -0.44, 0.62, 0.02, 0, 0.44);
};
const FILLED: readonly Mark[] = [crown, star, bolt, cloud, heart];

/** Marks made with one line of the can. */
const swoosh: Mark = (ctx) => {
  ctx.moveTo(-0.5, 0.1);
  ctx.bezierCurveTo(-0.2, -0.2, 0.0, 0.3, 0.42, -0.1);
  ctx.moveTo(0.2, -0.16);
  ctx.lineTo(0.45, -0.12);
  ctx.lineTo(0.38, 0.12);
};
const curl: Mark = (ctx) => {
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const [r, a] = [0.06 + 0.4 * t, t * TAU * 2.1];
    if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
};
const loops: Mark = (ctx) => {
  ctx.moveTo(-0.55, 0.12);
  for (let i = 0; i < 4; i++) {
    const x = -0.5 + i * 0.26;
    ctx.bezierCurveTo(x + 0.3, 0.2, x + 0.34, -0.36, x + 0.12, -0.3);
    ctx.bezierCurveTo(x - 0.04, -0.24, x + 0.06, 0.2, x + 0.27, 0.12);
  }
};
const waves: Mark = (ctx) => {
  for (let k = 0; k < 3; k++) {
    ctx.moveTo(-0.45, -0.2 + k * 0.2);
    for (let i = 0; i < 3; i++) ctx.bezierCurveTo(-0.4 + i * 0.3, -0.36 + k * 0.2, -0.24 + i * 0.3, -0.04 + k * 0.2, -0.15 + i * 0.3, -0.2 + k * 0.2);
  }
};
const LINED: readonly Mark[] = [swoosh, curl, loops, waves];

/** Shape with a thick outline outside it. */
function outlined(ctx: Ctx, ink: string, color: string, trace: () => void, line = 0.032) {
  ctx.beginPath();
  trace();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = ink;
  ctx.lineWidth = line * 2;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
}

/** A blob with flame hair, big eyes that look two ways and its tongue out. One unit high. */
function drawBlob(ctx: Ctx, skin: string, hair: string, tongue: string, ink: string, paper: string, look: number) {
  const shape = (color: string, trace: () => void, line?: number) => outlined(ctx, ink, color, trace, line);
  shape(hair, () => {
    ctx.moveTo(-0.38, 0.0);
    ctx.quadraticCurveTo(-0.6, -0.2, -0.5, -0.42);
    ctx.quadraticCurveTo(-0.38, -0.34, -0.3, -0.36);
    ctx.quadraticCurveTo(-0.28, -0.56, -0.12, -0.68);
    ctx.quadraticCurveTo(-0.06, -0.52, 0.02, -0.46);
    ctx.quadraticCurveTo(0.12, -0.6, 0.32, -0.6);
    ctx.quadraticCurveTo(0.26, -0.46, 0.32, -0.36);
    ctx.quadraticCurveTo(0.44, -0.38, 0.56, -0.28);
    ctx.quadraticCurveTo(0.42, -0.16, 0.38, 0.0);
  });
  shape(skin, () => {
    ctx.moveTo(0, -0.34);
    ctx.bezierCurveTo(0.36, -0.34, 0.46, -0.06, 0.44, 0.14);
    ctx.bezierCurveTo(0.44, 0.36, 0.26, 0.42, 0, 0.42);
    ctx.bezierCurveTo(-0.26, 0.42, -0.44, 0.36, -0.44, 0.14);
    ctx.bezierCurveTo(-0.46, -0.06, -0.36, -0.34, 0, -0.34);
  });
  shape(ink, () => {
    ctx.moveTo(-0.27, 0.15);
    ctx.quadraticCurveTo(0, 0.22, 0.27, 0.15);
    ctx.quadraticCurveTo(0.24, 0.36, 0, 0.36);
    ctx.quadraticCurveTo(-0.24, 0.36, -0.27, 0.15);
  }, 0.012);
  shape(tongue, () => {
    ctx.moveTo(-0.02, 0.27);
    ctx.quadraticCurveTo(0.1, 0.2, 0.2, 0.28);
    ctx.bezierCurveTo(0.26, 0.5, 0.2, 0.58, 0.11, 0.58);
    ctx.bezierCurveTo(0.02, 0.58, -0.04, 0.46, -0.02, 0.27);
  }, 0.02);
  ctx.beginPath();
  ctx.moveTo(0.1, 0.34);
  ctx.lineTo(0.11, 0.48);
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.02;
  ctx.stroke();
  ctx.fillStyle = paper;
  ctx.beginPath();
  for (const x of [-0.16, -0.06]) ctx.roundRect(x, 0.18, 0.08, 0.08, 0.015);
  ctx.fill();
  for (const [x, y, r] of [
    [-0.17, -0.09, 0.19],
    [0.19, -0.07, 0.15],
  ]) {
    shape(paper, () => dot(ctx, x, y, r), 0.024);
    ctx.fillStyle = ink;
    ctx.beginPath();
    dot(ctx, x + look * r * 0.32, y + r * 0.1, r * 0.46);
    ctx.fill();
    ctx.fillStyle = paper;
    ctx.beginPath();
    dot(ctx, x + look * r * 0.32 + r * 0.14, y - r * 0.08, r * 0.15);
    ctx.fill();
  }
}

/** A round fellow with big eyes, a cap and a spray can. One unit high. */
function drawCharacter(ctx: Ctx, skin: string, cap: string, can: string, ink: string, paper: string, look: number) {
  const shape = (color: string, trace: () => void, line?: number) => outlined(ctx, ink, color, trace, line);
  // Ears
  shape(skin, () => {
    dot(ctx, -0.36, 0.0, 0.1);
    dot(ctx, 0.36, 0.0, 0.1);
  });
  // Head, wider at the cheeks
  shape(skin, () => {
    ctx.moveTo(0, -0.4);
    ctx.bezierCurveTo(0.32, -0.4, 0.34, -0.12, 0.35, 0.02);
    ctx.bezierCurveTo(0.46, 0.2, 0.34, 0.42, 0, 0.42);
    ctx.bezierCurveTo(-0.34, 0.42, -0.46, 0.2, -0.35, 0.02);
    ctx.bezierCurveTo(-0.34, -0.12, -0.32, -0.4, 0, -0.4);
  });
  // Grin
  shape(paper, () => {
    ctx.moveTo(-0.22, 0.2);
    ctx.quadraticCurveTo(0, 0.27, 0.24, 0.17);
    ctx.quadraticCurveTo(0.16, 0.37, -0.02, 0.36);
    ctx.quadraticCurveTo(-0.18, 0.35, -0.22, 0.2);
  }, 0.018);
  ctx.beginPath();
  for (const x of [-0.13, -0.045, 0.045, 0.13]) {
    ctx.moveTo(x, 0.22);
    ctx.lineTo(x * 0.92, 0.35);
  }
  ctx.lineWidth = 0.018;
  ctx.stroke();
  // Eyes touch in the middle
  for (const side of [-1, 1]) {
    shape(paper, () => ctx.ellipse(side * 0.15, -0.05, 0.15, 0.19, 0, 0, TAU), 0.022);
    ctx.fillStyle = ink;
    ctx.beginPath();
    dot(ctx, side * 0.15 + look * 0.05, 0.0, 0.075);
    ctx.fill();
    ctx.fillStyle = paper;
    ctx.beginPath();
    dot(ctx, side * 0.15 + look * 0.05 + 0.026, -0.03, 0.024);
    ctx.fill();
    // Sleepy lid
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(side * 0.15, -0.05, 0.15, 0.19, 0, 0, TAU);
    ctx.clip();
    ctx.fillStyle = skin;
    ctx.fillRect(side * 0.15 - 0.2, -0.26, 0.4, 0.13);
    ctx.fillStyle = ink;
    ctx.fillRect(side * 0.15 - 0.2, -0.13, 0.4, 0.028);
    ctx.restore();
  }
  // Cap with its peak to one side
  shape(cap, () => {
    ctx.moveTo(-0.37, -0.17);
    ctx.bezierCurveTo(-0.4, -0.62, 0.34, -0.66, 0.36, -0.2);
    ctx.quadraticCurveTo(0, -0.34, -0.37, -0.17);
  });
  shape(cap, () => {
    ctx.moveTo(0.1, -0.26);
    ctx.quadraticCurveTo(0.42, -0.3, 0.62, -0.13);
    ctx.quadraticCurveTo(0.62, -0.05, 0.5, -0.07);
    ctx.quadraticCurveTo(0.34, -0.16, 0.08, -0.17);
  });
  // Can and hand
  ctx.save();
  ctx.translate(-0.5, 0.3);
  ctx.rotate(-0.22);
  shape(can, () => ctx.roundRect(-0.09, -0.2, 0.18, 0.36, 0.03));
  shape(paper, () => {
    ctx.roundRect(-0.06, -0.26, 0.12, 0.06, 0.02);
    ctx.rect(-0.03, -0.32, 0.06, 0.06);
  }, 0.02);
  ctx.fillStyle = ink;
  ctx.fillRect(-0.09, -0.1, 0.18, 0.035);
  shape(skin, () => {
    for (let i = 0; i < 3; i++) ctx.roundRect(-0.05, -0.05 + i * 0.066, 0.17, 0.062, 0.03);
  }, 0.018);
  ctx.restore();
}

// scheme-mode: semantic — bg for the wall, the ends of the lightness range for outline and glow, foregrounds for the paint
export const graffitiWallBurst: PatternGenerator = {
  name: 'graffiti-wall-burst',
  displayName: 'Graffiti Wall Burst',
  description:
    'A brick wall under layers of spray paint: big swollen forms locked into one another with thick outlines, shine and deep shadow, arrows, crowns, clouds, stars, a wide-eyed character and long drips. Street art, mural, urban.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pieceSize = getParam(options, paramDefs, 'pieceSize');
    const layers = getParam(options, paramDefs, 'layers');
    const drips = getParam(options, paramDefs, 'drips');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [paper, ink] = night ? [strongest, bg] : [bg, strongest];
    const wall = lerpColor(bg, night ? paper : ink, 0.1);
    const mortar = lerpColor(bg, night ? paper : ink, night ? 0.02 : 0.24);
    const distinct = [...new Set(fgColors)].filter((color) => contrastRatio(color, ink) >= 1.6);
    const paints = distinct.length > 1 ? distinct : [distinct[0] ?? paper, lerpColor(paper, ink, 0.35), lerpColor(paper, ink, 0.12), lerpColor(paper, ink, 0.55)];

    const unit = Math.min(width, height) / granularity;
    // Pieces shrink more slowly once they get small, so the forms stay readable.
    const size = PIECE * pieceSize * Math.hypot(unit, 170);
    const brickH = Math.max(9, 0.058 * Math.hypot(unit, 60));
    const brickW = brickH * 2.7;
    const [slideX, slideY, firstPaint, firstKind] = [whole(), whole(), whole(), Math.floor(whole() * 4)];

    // The wall
    ctx.fillStyle = mortar;
    ctx.fillRect(0, 0, width, height);
    const joint = Math.max(1, brickH * 0.09);
    const [halfCols, halfRows] = [Math.ceil(width / brickW / 2) + 1, Math.ceil(height / brickH / 2) + 1];
    const bricks = [0, 0.05, 0.1, 0.16].map((t) => lerpColor(wall, night ? paper : ink, t));
    ctx.save();
    ctx.translate(width / 2, height / 2);
    for (let row = -halfRows; row <= halfRows; row++) {
      for (let col = -halfCols; col <= halfCols; col++) {
        const roll = placeOf(0, row, col)();
        ctx.fillStyle = bricks[Math.floor(roll * roll * bricks.length)];
        ctx.fillRect((col + (row & 1) * 0.5) * brickW + joint / 2, row * brickH + joint / 2, brickW - joint, brickH - joint);
      }
    }
    /** The joints between the bricks stay visible through the paint. */
    const joints = (alpha: number) => {
      ctx.fillStyle = withAlpha(mortar, alpha);
      ctx.beginPath();
      for (let row = -halfRows; row <= halfRows; row++) {
        ctx.rect(-width / 2 - 1, row * brickH - joint / 2, width + 2, joint);
        for (let col = -halfCols; col <= halfCols; col++) ctx.rect((col + (row & 1) * 0.5) * brickW - joint / 2, row * brickH + joint / 2, joint, brickH - joint);
      }
      ctx.fill();
    };

    const visible = pictureTest(options, { unit: size });
    const cols = Math.ceil(width / size / PITCH_X / 2) + 2;
    const rows = Math.ceil(height / size / PITCH_Y / 2) + 2;
    const places: { col: number; row: number; x: number; y: number }[] = [];
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const [dx, dy] = Array.from({ length: 2 }, placeOf(1, row, col));
        const x = (col + slideX - 0.5 + (row & 1) * 0.5) * PITCH_X + (dx - 0.5) * 0.12;
        const y = (row + slideY - 0.5) * PITCH_Y + (dy - 0.5) * 0.08;
        if (visible(x, y, 1.05)) places.push({ col, row, x, y });
      }
    }
    const paint = (i: number) => paints[((Math.floor(firstPaint * paints.length) + i) % paints.length + paints.length) % paints.length];
    const px = 1 / size;
    const steps = Math.max(5, Math.min(18, Math.round(size / 32)));
    ctx.scale(size, size);

    /** Soft line of a can held away from the wall. */
    const mist = (trace: () => void, color: string, wide: number, alpha: number) => {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      trace();
      for (const [grow, share] of [[1.5, 0.25], [1.25, 0.35], [1, 0.8]]) {
        ctx.strokeStyle = withAlpha(color, alpha * share);
        ctx.lineWidth = wide * grow;
        ctx.stroke();
      }
    };

    // Old paint, faded by weather
    for (const { col, row, x, y } of places) {
      for (let k = 0; k < 11; k++) {
        const random = placeOf(2, row, col, k);
        const [rx, ry, kind, turn, big, tone, on] = Array.from({ length: 7 }, random);
        if (k / 11 > layers * 1.2 - 0.2) continue;
        const color = lerpColor(wall, paint(Math.floor(tone * 8)), 0.38 + on * 0.26);
        ctx.save();
        ctx.translate(x + (((k * 4) % 11) / 11 - 0.45) * PITCH_X + (rx - 0.5) * 0.12, y + PITCH_Y / 2 + (ry - 0.5) * 0.46);
        ctx.rotate((turn - 0.5) * 0.7);
        const s = mix(0.3, 0.56, big);
        ctx.scale(s, s);
        if (kind < 0.5) {
          ctx.fillStyle = color;
          ctx.strokeStyle = lerpColor(color, ink, 0.4);
          ctx.lineWidth = 0.05;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          FILLED[Math.floor(kind * 2 * FILLED.length)](ctx);
          ctx.fill();
          ctx.stroke();
        } else mist(() => LINED[Math.floor((kind - 0.5) * 2 * LINED.length)](ctx), color, 0.1, 1);
        ctx.restore();
      }
    }
    ctx.save();
    ctx.scale(px, px);
    joints(0.8);
    ctx.restore();

    const dripFrom = (random: Rand, x: number, y: number, color: string, wide: number, edge: string | undefined) => {
      const [on, long, thick] = [random(), random(), random()];
      if (on > drips * 1.1 || drips === 0) return;
      const reach = mix(0.05, 0.34, long * long) * mix(0.6, 1.3, drips);
      const w = wide * mix(0.6, 1.2, thick);
      const run = (grow: number, tone: string) => {
        ctx.fillStyle = tone;
        ctx.beginPath();
        ctx.moveTo(x - w * 1.8 - grow, y);
        ctx.quadraticCurveTo(x - w * 0.6 - grow, y + w, x - w * 0.55 - grow, y + w * 4);
        ctx.lineTo(x - w * 0.5 - grow, y + reach);
        ctx.arc(x, y + reach, w * 0.85 + grow, Math.PI * 0.9, Math.PI * 0.1, true);
        ctx.lineTo(x + w * 0.55 + grow, y + w * 4);
        ctx.quadraticCurveTo(x + w * 0.6 + grow, y + w, x + w * 1.8 + grow, y);
        ctx.fill();
      };
      if (edge) run(px * 1.5, edge);
      run(0, color);
    };

    for (const { col, row, x, y } of places) {
      const random = placeOf(3, row, col);
      const rolls = Array.from({ length: 60 }, random);
      const id = (((col * 2 + row * 3 + firstKind) % 4) + 4) % 4;
      const base = col * 3 + row * 2;
      const [cA, cB, cC, cD] = [paint(base), paint(base + 1), paint(base + 2), paint(base + 3)];
      const line = Math.max(0.0125, 1.4 * px);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((rolls[0] - 0.5) * 0.34);
      const grow = mix(0.9, 1.1, rolls[48]);
      ctx.scale(grow, grow);

      // Ground of the piece: a puffy cloud or a burst
      const ground = (extra: number) => (id % 2 ? traceCloud(ctx, 0.46, 0.25, 11, rolls[1] * TAU, extra) : traceBurst(ctx, 0.62, 0.42, 11, rolls.slice(2, 14), extra));
      for (let i = 0; i < 9; i++) dripFrom(placeOf(4, row, col, i), (i - 4) * 0.105, 0.2 + 0.08 * Math.cos((i - 4) * 0.35), cD, 0.012, undefined);
      ctx.fillStyle = paper;
      ctx.beginPath();
      ground(line * 2.4);
      ctx.fill();
      ctx.fillStyle = ink;
      ctx.beginPath();
      ground(line * 1.1);
      ctx.fill();
      ctx.fillStyle = cD;
      ctx.beginPath();
      ground(0);
      ctx.fill();

      // Swollen forms: arms that spread out behind, then hooks that lock into one another
      const forms: Form[] = [];
      const arms = 5;
      for (let i = 0; i < arms; i++) {
        const t = i / (arms - 1);
        const angle = mix(-Math.PI * 0.97, -Math.PI * 0.03, t) + (rolls[14 + i] - 0.5) * 0.3;
        const long = mix(0.5, 0.36, Math.sin(t * Math.PI)) + rolls[19 + i] * 0.08;
        const bend = (rolls[24 + i] < 0.5 ? -1 : 1) * mix(0.05, 0.1, rolls[29 + i]);
        const w = 0.044 + 0.014 * rolls[34 + i];
        const knots: Slice[] = [0.1, 0.4, 0.72, 1].map((s, k) => ({
          x: Math.cos(angle) * long * s - Math.sin(angle) * bend * [0, 1, -0.3, 0.2][k],
          y: 0.06 + Math.sin(angle) * long * s * 0.92 + Math.cos(angle) * bend * [0, 1, -0.3, 0.2][k],
          w: w * [0.9, 1.15, 0.85, 0.95][k],
          z: -6 + i * 0.1 + s,
        }));
        const low = i % 2 ? cC : cA;
        forms.push(makeForm(knots, true, fadeOf(low, i % 2 ? cB : cC, paper), low, steps));
      }
      // The row of hooks runs left or right and starts up or down, and some of them lie on their side.
      const hooks = rolls[49] < 0.4 ? 4 : 5;
      const [run, first] = [rolls[50] < 0.5 ? -1 : 1, rolls[51] < 0.5 ? 0 : 1];
      for (let i = 0; i < hooks; i++) {
        const side = (i + first) % 2 ? -1 : 1;
        const cx = run * (i - (hooks - 1) / 2) * (hooks === 4 ? 0.2 : 0.17);
        const lying = rolls[52 + i] < 0.36;
        const tilt = (rolls[39 + i] - 0.5) * 1 + (lying ? 1.15 * side : 0);
        const w = lying ? 0.058 : 0.066;
        const arrow = i % 2 === 1;
        const shape: [number, number, number, number][] = [
          [-0.15, 0.13, 1.25, 1],
          [-0.13, -0.04, 0.82, 1],
          [0.0, -0.13, 1.3, 0],
          [0.12, -0.04, 0.86, -1],
          arrow ? [0.16, 0.15, 0.8, 2] : [0.12, 0.11, 1.3, -1],
        ];
        const knots = shape.map(([u, v, grow, z]) => {
          const [a, b] = [u * 0.95 * run, v * side];
          return { x: cx + a * Math.cos(tilt) - b * Math.sin(tilt), y: 0.03 + a * Math.sin(tilt) + b * Math.cos(tilt), w: w * grow, z: lying ? 5 + i * 0.01 : z + i * 0.01 };
        });
        const low = side > 0 ? cB : cC;
        forms.push(makeForm(knots, arrow, fadeOf(low, side > 0 ? cA : cB, paper), low, steps));
      }
      const outline = (extra: number, color: string, edge = 0) => {
        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        ctx.lineWidth = edge;
        for (const form of forms) {
          ctx.beginPath();
          traceForm(ctx, form, extra);
          ctx.fill();
          if (edge) ctx.stroke();
        }
      };
      // Glow line, then the deep shadow that falls to one side
      outline(line * 3.2, paper);
      const depth = 0.05;
      const cuts = Math.max(3, Math.min(14, Math.round((depth * size) / 3)));
      for (let k = cuts; k > 0; k--) {
        ctx.save();
        ctx.translate((-depth * k) / cuts, (depth * k) / cuts);
        outline(line, ink, (depth / cuts) * 1.6);
        ctx.restore();
      }
      for (const [i, form] of forms.entries()) {
        const low = form.slices.reduce((best, s) => (s.y + s.w > best.y + best.w ? s : best));
        dripFrom(placeOf(5, row, col, i), low.x, low.y + low.w * 0.8, form.bottom, 0.012, ink);
        dripFrom(placeOf(6, row, col, i), low.x + 0.04, low.y + low.w * 0.6, form.bottom, 0.009, ink);
      }
      paintForms(ctx, forms, ink, paper, line, [-0.4, 0.26]);
      ctx.restore();
    }

    // Marks and characters over the joins between the pieces
    for (const { col, row, x, y } of places) {
      const id = (((col * 2 + row * 3 + firstKind) % 4) + 4) % 4;
      const random = placeOf(7, row, col);
      const rolls = Array.from({ length: 24 }, random);
      const base = col * 3 + row * 2 + 4;
      const line = Math.max(0.0125, 1.4 * px);
      if (id === 1 || id === 2) {
        ctx.save();
        ctx.translate(x + PITCH_X * 0.5, y + 0.06 + (rolls[0] - 0.5) * 0.1);
        ctx.rotate((rolls[1] - 0.5) * 0.3);
        ctx.scale(id === 1 ? 0.44 : -0.44, 0.44);
        (id === 1 ? drawCharacter : drawBlob)(ctx, paint(base), paint(base + 1), paint(base + 2), ink, paper, rolls[2] < 0.5 ? -1 : 1);
        ctx.restore();
      }
      for (let k = 0; k < 3; k++) {
        const [mx, my] = [
          [-0.12, 0.42],
          [0.26, 0.44],
          [-0.5, 0.36],
        ][k];
        const [r1, r2, r3, r4] = rolls.slice(4 + k * 4, 8 + k * 4);
        const s = mix(0.13, 0.2, r3);
        ctx.save();
        ctx.translate(x + mx + (r1 - 0.5) * 0.12, y + my + (r2 - 0.5) * 0.06);
        ctx.rotate((r4 - 0.5) * 0.6);
        ctx.scale(s, s);
        const kind = (((base + k * 2) % FILLED.length) + FILLED.length) % FILLED.length;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        FILLED[kind](ctx);
        ctx.strokeStyle = paper;
        ctx.lineWidth = (line * 5) / s;
        ctx.stroke();
        ctx.strokeStyle = ink;
        ctx.lineWidth = (line * 2.6) / s;
        ctx.stroke();
        ctx.fillStyle = paint(base + k);
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.scale(px, px);
    joints(0.1);
    ctx.restore();
  },
};
