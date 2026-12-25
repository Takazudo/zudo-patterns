import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'faceSize', label: 'Face Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'expression', label: 'Expression', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'partMix', label: 'Part Mix', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
const UP = -Math.PI / 2;
type Ctx = CanvasRenderingContext2D;

/** Flat shapes in tile coordinates, where a tile runs from -1 to 1. */
function shapesFor(ctx: Ctx) {
  const paint = (color: string) => {
    ctx.fillStyle = color;
    ctx.fill();
  };
  return {
    rect(color: string, x: number, y: number, w: number, h: number): void {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    },
    disc(color: string, x: number, y: number, r: number, ry = r): void {
      ctx.beginPath();
      ctx.ellipse(x, y, r, ry, 0, 0, TAU);
      paint(color);
    },
    /** Half disc whose round side looks towards `facing`. */
    half(color: string, x: number, y: number, r: number, facing: number, depth = r): void {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(facing);
      ctx.beginPath();
      ctx.ellipse(0, 0, depth, r, 0, UP, -UP);
      ctx.closePath();
      ctx.restore();
      paint(color);
    },
    /** Quarter disc with its corner at (x, y), opening clockwise from `from`. */
    quarter(color: string, x: number, y: number, r: number, from: number): void {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.arc(x, y, r, from, from + Math.PI / 2);
      ctx.closePath();
      paint(color);
    },
    poly(color: string, ...points: (readonly [number, number])[]): void {
      ctx.beginPath();
      for (const [x, y] of points) ctx.lineTo(x, y);
      ctx.closePath();
      paint(color);
    },
    bar(color: string, x: number, y: number, w: number, h: number, angle: number): void {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.fillStyle = color;
      ctx.fillRect(-w / 2, -h / 2, w, h);
      ctx.restore();
    },
    ring(color: string, x: number, y: number, r: number, line: number): void {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.strokeStyle = color;
      ctx.lineWidth = line;
      ctx.stroke();
    },
    arc(color: string, x: number, y: number, r: number, from: number, to: number, line: number): void {
      ctx.beginPath();
      ctx.arc(x, y, r, from, to);
      ctx.strokeStyle = color;
      ctx.lineWidth = line;
      ctx.stroke();
    },
  };
}
type Shapes = ReturnType<typeof shapesFor>;

interface Look {
  field: string;
  field2: string;
  /** Skin on the left and on the right of the split. */
  skin: string;
  skin2: string;
  hair: string;
  hat: string;
  lips: string;
  coat: string;
  accent: string;
  ink: string;
  white: string;
}

interface Traits {
  /** One of `count` kinds; the part mix decides how many of them are in play. */
  kind(slot: number, count: number): number;
  /** Whether an extra part shows up. */
  has(slot: number, chance: number): boolean;
  roll(slot: number): number;
  /** 0 is calm and 1 is loud. */
  loud: number;
}

function traceHead(ctx: Ctx, kind: number): void {
  ctx.beginPath();
  if (kind === 0) {
    // Flat top, round chin.
    ctx.moveTo(-0.56, -0.56);
    ctx.lineTo(0.56, -0.56);
    ctx.lineTo(0.56, 0.18);
    ctx.arc(0, 0.18, 0.56, 0, Math.PI);
  } else if (kind === 1) {
    ctx.rect(-0.54, -0.58, 1.08, 1.26);
  } else if (kind === 2) {
    ctx.arc(0, 0.04, 0.64, 0, TAU);
  } else if (kind === 3) {
    // Shield.
    ctx.moveTo(-0.62, -0.56);
    ctx.lineTo(0.62, -0.56);
    ctx.lineTo(0.62, 0.0);
    ctx.lineTo(0.2, 0.74);
    ctx.lineTo(-0.2, 0.74);
    ctx.lineTo(-0.62, 0.0);
  } else {
    // Round top, square jaw.
    ctx.arc(0, -0.04, 0.58, Math.PI, TAU);
    ctx.lineTo(0.58, 0.68);
    ctx.lineTo(-0.58, 0.68);
  }
  ctx.closePath();
}

function drawEye(s: Shapes, look: Look, kind: number, x: number, y: number, loud: number, side: number): void {
  const r = 0.115 + 0.08 * loud;
  const { ink, white, accent, hair } = look;
  if (kind === 0) {
    s.disc(white, x, y, r);
    s.disc(ink, x + side * r * 0.2, y + r * 0.1, r * 0.5);
    const lid = hair === ink ? accent : hair;
    if (loud < 0.62) s.half(lid, x, y - r * 0.05, r * 1.04, UP);
  } else if (kind === 1) {
    s.half(white, x, y + r * 0.45, r * 1.25, UP, r * 1.1);
    s.half(ink, x, y + r * 0.45, r * 0.62, UP);
  } else if (kind === 2) {
    s.half(white, x, y - r * 0.4, r * 1.25, -UP, r * 1.1);
    s.half(ink, x, y - r * 0.4, r * 0.62, -UP);
    s.bar(ink, x, y - r * 0.44, r * 2.6, 0.045, 0);
  } else if (kind === 3) {
    s.disc(ink, x, y, r * 1.08);
    s.disc(white, x, y, r * 0.78);
    s.disc(accent, x, y, r * 0.5);
    s.disc(ink, x, y, r * 0.26);
  } else if (kind === 4) {
    s.rect(white, x - r, y - r * 0.9, r * 2, r * 1.8);
    s.quarter(ink, x - side * r, y + r * 0.9, r * 1.35, side > 0 ? UP : Math.PI);
  } else {
    // Shut, with lashes.
    s.half(ink, x, y - r * 0.2, r * 1.15, -UP, r * 0.75);
  }
}

function drawNose(s: Shapes, look: Look, kind: number, tone: string): void {
  const { ink, skin2 } = look;
  if (kind === 0) s.poly(tone, [0, -0.28], [0, 0.18], [0.22, 0.18]);
  else if (kind === 1) {
    s.rect(tone, -0.055, -0.32, 0.11, 0.42);
    s.half(tone, 0, 0.09, 0.15, UP, 0.12);
    s.rect(tone, -0.15, 0.085, 0.3, 0.07);
  } else if (kind === 2) s.half(tone, 0, 0.02, 0.17, 0);
  else if (kind === 3) {
    s.poly(tone, [-0.17, 0.17], [0, -0.26], [0, 0.17]);
    s.poly(ink, [0.17, 0.17], [0, -0.26], [0, 0.17]);
  } else {
    // Brow and nose in one stroke.
    s.rect(tone, -0.04, -0.3, 0.08, 0.36);
    s.quarter(tone, 0.04, -0.3, 0.3, 0);
    s.quarter(skin2, 0.04, -0.3, 0.22, 0);
    s.rect(tone, 0.04, -0.34, 0.32, 0.08);
    s.disc(tone, 0, 0.08, 0.1);
  }
}

function drawMouth(s: Shapes, look: Look, kind: number, y: number, loud: number): void {
  const { ink, white, lips } = look;
  const open = 0.04 + 0.25 * loud;
  if (kind === 0) {
    s.half(ink, 0, y - open * 0.35, 0.29, -UP, open * 1.25);
    if (loud > 0.45) s.rect(white, -0.24, y - open * 0.35, 0.48, open * 0.3);
    if (loud > 0.6) s.half(lips, 0, y + open * 0.82, 0.13, UP, open * 0.4);
  } else if (kind === 1) {
    s.half(lips, -0.105, y - open * 0.3, 0.115, UP, 0.1);
    s.half(lips, 0.105, y - open * 0.3, 0.115, UP, 0.1);
    s.rect(ink, -0.2, y - open * 0.3, 0.4, open * 0.6);
    s.half(lips, 0, y + open * 0.3, 0.2, -UP, 0.12);
  } else if (kind === 2) {
    const h = open * 1.05;
    s.rect(ink, -0.27, y - h / 2, 0.54, h);
    if (loud > 0.35) {
      for (let i = 0; i < 4; i++) s.rect(white, -0.235 + i * 0.122, y - h / 2 + 0.03, 0.1, h - 0.06);
    }
  } else if (kind === 3) {
    s.disc(lips, 0, y, 0.1 + open * 0.42, 0.07 + open * 0.52);
    s.disc(ink, 0, y, 0.05 + open * 0.32, 0.025 + open * 0.4);
  } else if (kind === 4) {
    s.half(ink, 0, y + open * 0.45, 0.24, UP, open * 1.05);
    if (loud > 0.55) s.half(lips, 0, y + open * 0.45, 0.13, UP, open * 0.42);
  } else {
    s.poly(ink, [-0.24, y - open * 0.15], [0.3, y - open * 0.75], [0.3, y + open * 0.55]);
    if (loud > 0.4) s.poly(white, [-0.02, y - open * 0.32], [0.255, y - open * 0.6], [0.255, y - open * 0.12]);
  }
}

/** Hair behind the head. */
function drawHairBack(s: Shapes, look: Look, kind: number, roll: number): void {
  const { hair } = look;
  const side = roll < 0.5 ? -1 : 1;
  if (kind === 0) s.half(hair, 0, -0.12, 0.8, UP, 0.78);
  else if (kind === 1) {
    s.half(hair, 0, -0.14, 0.78, UP, 0.74);
    s.rect(hair, -0.78, -0.15, 1.56, 0.78);
  } else if (kind === 2) {
    for (let i = 0; i <= 8; i++) {
      const a = Math.PI + ((i - 1) / 6) * Math.PI;
      s.disc(hair, Math.cos(a) * 0.62, -0.14 + Math.sin(a) * 0.6, 0.23);
    }
  } else if (kind === 3) {
    for (let i = 0; i < 5; i++) {
      const x = -0.56 + i * 0.28;
      s.poly(hair, [x - 0.18, -0.38], [x + 0.18, -0.38], [x + side * 0.1, -0.94]);
    }
  } else if (kind === 4) {
    for (const x of [-0.6, 0.6]) s.disc(hair, x, -0.6, 0.27);
    s.half(hair, 0, -0.3, 0.66, UP, 0.5);
  } else {
    s.disc(hair, 0, -0.76, 0.22);
    s.half(hair, 0, -0.24, 0.66, UP, 0.5);
  }
}

/** Hair on the forehead; everything stays inside the head. */
function drawFringe(s: Shapes, look: Look, kind: number, roll: number): void {
  const { hair } = look;
  const side = roll < 0.5 ? -1 : 1;
  if (kind === 0) s.rect(hair, -0.8, -0.8, 1.6, 0.36);
  else if (kind === 1) {
    s.rect(hair, -0.8, -0.8, 1.6, 0.26);
    s.quarter(hair, side * -0.64, -0.56, 0.62, side > 0 ? 0 : Math.PI / 2);
  } else if (kind === 2) {
    s.rect(hair, -0.8, -0.8, 1.6, 0.3);
    for (let i = -2; i <= 2; i++) s.half(hair, i * 0.25, -0.51, 0.125, -UP);
  } else {
    s.poly(hair, [-0.8, -0.8], [0.8, -0.8], [0.8, -0.36], [side * -0.12, -0.56], [-0.8, -0.36]);
  }
}

function drawHat(s: Shapes, look: Look, kind: number): void {
  const { hat, accent } = look;
  if (kind === 0) {
    s.half(hat, 0, -0.5, 0.5, UP, 0.42);
    s.rect(accent, -0.5, -0.58, 1, 0.09);
    s.rect(hat, -0.8, -0.5, 1.6, 0.11);
  } else if (kind === 1) {
    s.poly(hat, [-0.42, -0.42], [0.42, -0.42], [0.06, -0.96]);
    s.disc(accent, 0.05, -0.88, 0.1);
    s.disc(accent, -0.1, -0.54, 0.055);
    s.disc(accent, 0.15, -0.58, 0.055);
  } else if (kind === 2) {
    s.rect(hat, -0.44, -0.95, 0.88, 0.5);
    s.rect(accent, -0.44, -0.6, 0.88, 0.11);
    s.rect(hat, -0.74, -0.5, 1.48, 0.1);
  } else if (kind === 3) {
    s.disc(hat, -0.1, -0.62, 0.68, 0.25);
    s.rect(hat, -0.14, -0.94, 0.08, 0.14);
    s.rect(accent, -0.56, -0.5, 1.12, 0.08);
  } else {
    s.half(hat, 0, -0.44, 0.6, UP, 0.48);
    s.rect(hat, 0, -0.45, 0.92, 0.1);
    s.half(accent, 0, -0.44, 0.17, UP, 0.48);
  }
}

function drawCoat(s: Shapes, look: Look, kind: number): void {
  const { coat, accent, skin2 } = look;
  s.rect(skin2, -0.2, 0.5, 0.4, 0.5);
  if (kind === 0) {
    s.poly(coat, [-0.98, 1], [-0.62, 0.78], [-0.2, 0.78], [0, 0.95], [0.2, 0.78], [0.62, 0.78], [0.98, 1]);
  } else if (kind === 1) {
    s.half(coat, 0, 1.02, 0.86, UP, 0.26);
    for (const x of [-0.5, 0, 0.5]) s.disc(accent, x, 0.92, 0.055);
  } else if (kind === 2) {
    s.rect(coat, -0.8, 0.8, 1.6, 0.22);
    s.rect(accent, -0.8, 0.88, 1.6, 0.05);
  } else {
    s.poly(coat, [-0.9, 1], [-0.7, 0.8], [0.7, 0.8], [0.9, 1]);
    s.poly(accent, [0, 0.86], [-0.24, 0.74], [-0.24, 0.98]);
    s.poly(accent, [0, 0.86], [0.24, 0.74], [0.24, 0.98]);
  }
}

function drawFront(ctx: Ctx, s: Shapes, look: Look, t: Traits): void {
  const head = t.kind(0, 5);
  const hatted = t.has(1, 0.42);
  const bald = !hatted && t.has(2, 0.12);
  const { loud } = t;
  drawCoat(s, look, t.kind(3, 4));
  if (!bald) drawHairBack(s, look, hatted ? [0, 1, 2][t.kind(4, 3)] : t.kind(4, 6), t.roll(5));
  // Ears and earrings.
  const wide = [0.56, 0.54, 0.62, 0.6, 0.58][head];
  if (t.has(6, 0.75)) {
    for (const side of [-1, 1]) {
      s.half(side < 0 ? look.skin : look.skin2, side * (wide - 0.02), -0.02, 0.15, side < 0 ? Math.PI : 0);
      if (!t.has(7, 0.45)) continue;
      if (t.roll(8) < 0.5) s.disc(look.accent, side * (wide + 0.08), 0.25, 0.085);
      else s.poly(look.accent, [side * (wide + 0.08), 0.14], [side * (wide + 0.17), 0.36], [side * (wide - 0.01), 0.36]);
    }
  }
  ctx.save();
  traceHead(ctx, head);
  ctx.clip();
  s.rect(look.skin, -1, -1, 2, 2);
  const split = t.kind(9, 4);
  if (split === 0) s.rect(look.skin2, 0, -1, 1, 2);
  else if (split === 1) s.poly(look.skin2, [-0.7, 0.8], [0.7, -0.6], [0.7, 0.8]);
  else if (split === 2) s.half(look.skin2, 0.62, 0.05, 0.75, Math.PI, 0.62);
  else s.rect(look.skin2, -1, 0.06, 2, 1);
  ctx.restore();
  ctx.save();
  // A touch wider than the skin, so no thin edge of it shows around the hair.
  ctx.scale(1.02, 1.02);
  traceHead(ctx, head);
  ctx.scale(1 / 1.02, 1 / 1.02);
  ctx.clip();
  if (t.has(10, 0.3)) s.half(look.hair, 0, 0.34, 0.66, -UP, 0.42);
  if (!bald && !hatted) drawFringe(s, look, t.kind(11, 4), t.roll(12));
  ctx.restore();

  // Cheeks, eyes and brows.
  const eyeX = 0.29;
  const eyeY = -0.16;
  if (t.has(13, 0.5)) for (const side of [-1, 1]) s.disc(look.accent, side * 0.36, 0.2, 0.095);
  const left = t.kind(14, 6);
  const right = t.has(15, 0.35) ? t.kind(16, 6) : left;
  drawEye(s, look, left, -eyeX, eyeY, loud, -1);
  drawEye(s, look, right, eyeX, eyeY, loud, 1);
  if (t.has(17, 0.22)) {
    for (const side of [-1, 1]) s.ring(look.ink, side * eyeX, eyeY, 0.235, 0.05);
    s.rect(look.ink, -0.07, eyeY - 0.03, 0.14, 0.05);
  } else {
    const mood = t.roll(18) < 0.55 ? 1 : -1;
    for (const side of [-1, 1]) {
      const lift = loud * 0.09 * (side * mood > 0 ? 1.5 : 1);
      s.bar(look.ink, side * eyeX, eyeY - 0.23 - lift, 0.33, 0.065 + 0.02 * loud, side * mood * loud * 0.42);
    }
  }
  drawNose(s, look, t.kind(19, 5), look.lips);
  const mouthY = head === 3 ? 0.4 : 0.42;
  if (t.has(20, 0.24)) {
    // Moustache.
    for (const side of [-1, 1]) s.half(look.ink, side * 0.125, 0.34, 0.15, UP, 0.13);
    drawMouth(s, look, 1, 0.47, loud * 0.4);
  } else {
    drawMouth(s, look, t.kind(21, 6), mouthY, loud);
  }
  if (hatted) drawHat(s, look, t.kind(22, 5));
}

function drawProfile(ctx: Ctx, s: Shapes, look: Look, t: Traits): void {
  const { loud } = t;
  const open = 0.03 + 0.15 * loud;
  const hatted = t.has(1, 0.45);
  s.rect(look.skin2, -0.34, 0.4, 0.44, 0.6);
  s.poly(look.coat, [-0.95, 1], [-0.6, 0.76], [0.2, 0.76], [0.55, 1]);
  s.rect(look.accent, -0.42, 0.7, 0.62, 0.1);
  const hair = t.kind(4, 4);
  if (hair === 0) s.half(look.hair, -0.12, -0.16, 0.68, Math.PI, 0.68);
  else if (hair === 1) {
    s.half(look.hair, -0.12, -0.16, 0.68, Math.PI, 0.66);
    s.rect(look.hair, -0.78, -0.16, 0.5, 0.8);
  } else if (hair === 2) {
    s.half(look.hair, -0.12, -0.16, 0.6, Math.PI, 0.6);
    s.disc(look.hair, -0.68, -0.42, 0.22);
  } else {
    for (let i = 0; i < 6; i++) s.disc(look.hair, -0.14 - Math.sin((i / 5) * Math.PI) * 0.46, -0.66 + i * 0.2, 0.2);
  }
  const face = (color: string) =>
    s.poly(
      color,
      [-0.36, -0.62], [0.3, -0.62], [0.36, -0.2], [0.66, 0.14], [0.36, 0.18],
      [0.5, 0.3], [0.32, 0.36 + open * 0.1], [0.28, 0.36 + open], [0.46, 0.42 + open], [0.36, 0.72], [-0.02, 0.72], [-0.36, 0.44],
    );
  face(look.skin);
  ctx.save();
  ctx.beginPath();
  ctx.rect(-1, 0.02, 2, 1);
  ctx.clip();
  face(look.skin2);
  ctx.restore();
  s.poly(look.lips, [0.36, -0.2], [0.66, 0.14], [0.36, 0.18]);
  s.poly(look.ink, [0.05, 0.34], [0.48, 0.33], [0.44, 0.38 + open]);
  if (t.has(13, 0.55)) s.disc(look.accent, 0.03, 0.2, 0.1);
  const eye = t.kind(14, 6);
  drawEye(s, look, eye, 0.13, -0.14, loud, 1);
  s.bar(look.ink, 0.14, -0.38 - loud * 0.05, 0.36, 0.07, (t.roll(18) - 0.5) * loud * 0.9);
  s.half(look.skin2, -0.25, 0.0, 0.14, Math.PI);
  if (t.has(7, 0.5)) s.disc(look.accent, -0.3, 0.22, 0.08);
  if (hatted) {
    ctx.save();
    ctx.translate(-0.08, 0.02);
    drawHat(s, look, t.kind(22, 5));
    ctx.restore();
  } else {
    s.rect(look.hair, -0.4, -0.84, 0.72, 0.28);
    s.quarter(look.hair, 0.02, -0.58, 0.3, 0);
  }
}

/** A tile of four loose parts: eye, mouth, nose and a plain shape. */
function drawParts(ctx: Ctx, s: Shapes, look: Look, t: Traits): void {
  const turn = Math.floor(t.roll(5) * 4);
  const fields = [look.skin, look.skin2, look.field, look.hat];
  const parts = [
    () => drawEye(s, look, t.kind(14, 5), 0, 0, 1, 1),
    () => drawMouth(s, look, t.kind(21, 6), 0, 0.3 + t.loud * 0.6),
    () => drawNose(s, look, t.kind(19, 3), look.lips),
    () => {
      s.half(look.hair, 0, 0.35, 0.36, UP, 0.36);
      s.half(look.accent, 0, -0.02, 0.36, UP, 0.36);
    },
  ];
  parts.forEach((draw, i) => {
    const place = (i + turn) % 4;
    const x = place % 2 === 0 ? -0.5 : 0.5;
    const y = place < 2 ? -0.5 : 0.5;
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.rect(-0.485, -0.485, 0.97, 0.97);
    ctx.clip();
    s.rect(fields[i], -0.5, -0.5, 1, 1);
    const zoom = [1.75, 1.35, 1.35, 1][i];
    ctx.scale(zoom, zoom);
    draw();
    ctx.restore();
  });
}

// scheme-mode: semantic — darkest colour for pupils and mouths, palest for eyes, tints fill up short palettes
export const geometricFaceTiles: PatternGenerator = {
  name: 'geometric-face-tiles',
  displayName: 'Geometric Face Tiles',
  description:
    'A wall of abstract geometric portraits on square tiles, built from half circles, triangles and bars: endless mixes of eyes, noses, mouths, hair and hats across split colour fields, some in profile.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const size = 0.31 * getParam(options, paramDefs, 'faceSize');
    const expression = getParam(options, paramDefs, 'expression');
    const partMix = getParam(options, paramDefs, 'partMix');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const unit = Math.min(width, height) / granularity;
    const tile = size * unit;
    const places = forkPlaces(rand);
    const s = shapesFor(ctx);

    const inks = [...new Set(fgColors)];
    // Two inks are too few to tell hair, skin and field apart, so they lend their tints.
    const swatches = [...new Set([...inks, ...(inks.length < 4 ? inks.flatMap((c) => [lerpColor(c, bg, 0.36), lerpColor(c, bg, 0.7)]) : []), bg])];
    const onWhite = (color: string) => contrastRatio(color, '#ffffff');
    const ink = swatches.reduce((best, color) => (onWhite(color) > onWhite(best) ? color : best));
    const white = swatches.reduce((best, color) => (onWhite(color) < onWhite(best) ? color : best));
    const lit = swatches.filter((color) => contrastRatio(color, ink) >= 1.9);
    const faces = lit.length > 0 ? lit : swatches;

    /** From a random start, the first colour that stands apart from all of `others`. */
    const apart = (pool: readonly string[], roll: number, others: readonly string[], ratio: number): string => {
      const start = Math.floor(roll * pool.length);
      let best = pool[start];
      let bestGap = 0;
      for (let i = 0; i < pool.length; i++) {
        const color = pool[(start + i) % pool.length];
        const gap = Math.min(...others.map((other) => contrastRatio(color, other)));
        if (gap >= ratio) return color;
        if (gap > bestGap) [best, bestGap] = [color, gap];
      }
      return best;
    };

    const drawTile = (x: number, y: number, side: number, ...place: number[]) => {
      const next = places(...place);
      const rolls = Array.from({ length: 24 }, next);
      const tints = Array.from({ length: 10 }, next);
      const field = swatches[Math.floor(tints[0] * swatches.length)];
      const skin = apart(faces, tints[1], [field], 1.3);
      const skin2 = apart(faces, tints[2], [field, skin], 1.18);
      const hair = apart(swatches, tints[3], [field, skin, skin2], 1.3);
      const look: Look = {
        field,
        field2: apart(swatches, tints[4], [field, skin, skin2, hair], 1.12),
        skin,
        skin2,
        hair,
        hat: apart(swatches, tints[5], [field, skin, hair], 1.3),
        lips: apart(swatches, tints[6], [skin, skin2, ink, field], 1.25),
        coat: apart(swatches, tints[7], [field, skin2], 1.3),
        accent: apart(swatches, tints[8], [skin, skin2, hair], 1.2),
        ink,
        white: apart([white, ...swatches], 0, [skin, skin2, ink], 1.22),
      };
      const traits: Traits = {
        kind: (slot, count) => Math.floor(rolls[slot] * Math.max(1, Math.round(count * partMix))),
        has: (slot, chance) => rolls[slot] < chance * Math.min(1, partMix * 1.15),
        roll: (slot) => rolls[slot],
        loud: Math.min(1, Math.max(0, expression + (rolls[23] - 0.5) * 0.5)),
      };
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(side / 2, side / 2);
      ctx.beginPath();
      ctx.rect(-0.97, -0.97, 1.94, 1.94);
      ctx.clip();
      s.rect(look.field, -1, -1, 2, 2);
      const backdrop = Math.floor(tints[9] * 4);
      if (backdrop === 0) s.rect(look.field2, 0, -1, 1, 2);
      else if (backdrop === 1) s.poly(look.field2, [-1, 1], [1, -1], [1, 1]);
      else if (backdrop === 2) s.quarter(look.field2, -1, -1, 1.35, 0);
      if (place[2] > 0 && rolls[3] > 1 - 0.1 * partMix) {
        s.rect(bg, -1, -1, 2, 2);
        drawParts(ctx, s, look, traits);
      } else if (rolls[0] > 0.99 - 0.22 * partMix) {
        if (rolls[5] < 0.5) ctx.scale(-1, 1);
        drawProfile(ctx, s, look, traits);
      } else {
        drawFront(ctx, s, look, traits);
      }
      ctx.restore();
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    // Blocks of two by two tiles; every other row of blocks is pushed over by one tile.
    const rows = Math.ceil(height / 2 / tile / 2) + 1;
    const cols = Math.ceil(width / 2 / tile / 2) + 1;
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const x = (col * 2 + (row % 2 === 0 ? 0 : 1)) * tile;
        const y = row * 2 * tile;
        if (Math.abs(x) > width / 2 + tile || Math.abs(y) > height / 2 + tile) continue;
        // One hero in every three blocks of a row.
        const group = Math.floor(col / 3);
        if (col - group * 3 === Math.floor(places(group, row)() * 3)) {
          drawTile(x, y, tile * 2, col, row, 0);
          continue;
        }
        for (let i = 0; i < 4; i++) {
          drawTile(x + ((i % 2) - 0.5) * tile, y + (Math.floor(i / 2) - 0.5) * tile, tile, col, row, i + 1);
        }
      }
    }
    ctx.restore();
  },
};
