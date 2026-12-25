import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sliceSize', label: 'Slice Size', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stories', label: 'Stories', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'cracks', label: 'Cracks', min: 0.2, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

// ── Shapes ──────────────────────────────────────────────────────────────────

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.stroke();
}

const rect = (ctx: Ctx, color: string, x: number, y: number, w: number, h: number) => {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
};

// ── Tiny scenes. One unit is the height of the ring, the ground is at y = 0. ─

/** Colours of one ring. All of them stand out from `sky`. */
interface Art {
  ctx: Ctx;
  sky: string;
  ground: string;
  a: string;
  b: string;
  pale: string;
  ink: string;
  leaf: string;
  fire: string;
  skins: readonly string[];
}

interface Prop {
  /** Room it needs along the ring. */
  w: number;
  draw: (art: Art, rand: Rand) => void;
}

/** A small person. `dress` gives a long skirt; `arms` lifts the hands, from 0 to 1. */
function person({ ctx, sky, skins, ink, pale }: Art, x: number, cloth: string, height: number, skinRoll: number, dress = false, arms = 0, y = 0) {
  const skin = contrastingColor(sky, [pick(skins, skinRoll), ...skins], 1.3);
  const wear = contrastingColor(skin, [cloth, ink, pale], 1.5);
  const h = height;
  for (const side of [-1, 1]) {
    line(ctx, wear, h * 0.13, [[x + side * h * 0.09, y - h * 0.68], [x + side * h * 0.26, y - h * mix(0.42, 0.98, arms)]]);
    disc(ctx, skin, x + side * h * 0.27, y - h * mix(0.38, 1.02, arms), h * 0.07);
    if (!dress) line(ctx, ink === wear ? lerpColor(ink, pale, 0.35) : ink, h * 0.13, [[x + side * h * 0.06, y - h * 0.34], [x + side * h * 0.1, y - h * 0.03]]);
  }
  if (dress) poly(ctx, wear, [[x - h * 0.1, y - h * 0.74], [x + h * 0.1, y - h * 0.74], [x + h * 0.3, y], [x - h * 0.3, y]]);
  else poly(ctx, wear, [[x - h * 0.15, y - h * 0.74], [x + h * 0.15, y - h * 0.74], [x + h * 0.13, y - h * 0.3], [x - h * 0.13, y - h * 0.3]]);
  disc(ctx, skin, x, y - h * 0.86, h * 0.135);
  ctx.fillStyle = contrastingColor(skin, [ink, pale], 1.6);
  ctx.beginPath();
  ctx.arc(x, y - h * 0.89, h * 0.14, Math.PI, TAU);
  ctx.fill();
}

function house({ ctx, ink, pale }: Art, x: number, w: number, h: number, wall: string, roof: string, lit: string, y = 0) {
  rect(ctx, wall, x - w / 2, y - h, w, h);
  poly(ctx, roof, [[x - w * 0.64, y - h], [x + w * 0.64, y - h], [x, y - h - w * 0.62]]);
  rect(ctx, lit, x - w * 0.3, y - h * 0.74, w * 0.22, h * 0.32);
  rect(ctx, lit, x + w * 0.08, y - h * 0.74, w * 0.22, h * 0.32);
  rect(ctx, contrastingColor(wall, [ink, pale], 2), x - w * 0.1, y - h * 0.36, w * 0.2, h * 0.36);
}

function pine(ctx: Ctx, color: string, trunk: string, x: number, h: number, y = 0) {
  rect(ctx, trunk, x - h * 0.04, y - h * 0.18, h * 0.08, h * 0.18);
  for (const [from, half] of [[0.12, 0.27], [0.38, 0.21], [0.62, 0.145]]) poly(ctx, color, [[x - half * h, y - from * h], [x + half * h, y - from * h], [x, y - Math.min(1, from + 0.42) * h]]);
}

function cloud(ctx: Ctx, color: string, x: number, y: number, r: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [dx, dy, s] of [[-0.9, 0.1, 0.55], [-0.2, -0.2, 0.8], [0.6, 0, 0.62], [1.15, 0.18, 0.4]]) {
    ctx.moveTo(x + dx * r + s * r, y + dy * r);
    ctx.arc(x + dx * r, y + dy * r, s * r, 0, TAU);
  }
  ctx.rect(x - r, y + r * 0.1, r * 2.2, r * 0.46);
  ctx.fill();
}

function flame({ ctx, fire, pale }: Art, x: number, y: number, h: number, sway: number) {
  for (const [color, s] of [[fire, 1], [lerpColor(fire, pale, 0.45), 0.62], [pale, 0.3]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x - 0.34 * h * s, y - 0.18 * h * s);
    ctx.bezierCurveTo(x - 0.4 * h * s, y - 0.55 * h * s, x - 0.06 * h * s, y - 0.6 * h * s, x + sway * h * s, y - h * s);
    ctx.bezierCurveTo(x + 0.1 * h * s, y - 0.66 * h * s, x + 0.44 * h * s, y - 0.5 * h * s, x + 0.34 * h * s, y - 0.16 * h * s);
    ctx.quadraticCurveTo(x, y + 0.12 * h * s, x - 0.34 * h * s, y - 0.18 * h * s);
    ctx.fill();
  }
}

const sailingShip: Prop = {
  w: 1.25,
  draw: ({ ctx, a, b, pale, ink }, rand) => {
    ctx.rotate((rand() - 0.5) * 0.24);
    line(ctx, ink, 0.03, [[-0.17, -0.12], [-0.17, -0.86]]);
    line(ctx, ink, 0.03, [[0.17, -0.12], [0.17, -0.74]]);
    for (const [x, y, w, h] of [[-0.17, -0.78, 0.28, 0.2], [-0.17, -0.54, 0.38, 0.26], [0.17, -0.68, 0.24, 0.18], [0.17, -0.47, 0.32, 0.22]]) {
      ctx.fillStyle = pale;
      ctx.beginPath();
      ctx.moveTo(x - w / 2, y);
      ctx.lineTo(x + w / 2, y);
      ctx.quadraticCurveTo(x + w * 0.72, y + h / 2, x + w / 2, y + h);
      ctx.lineTo(x - w / 2, y + h);
      ctx.quadraticCurveTo(x - w * 0.22, y + h / 2, x - w / 2, y);
      ctx.fill();
    }
    poly(ctx, a, [[-0.17, -0.94], [0.02, -0.89], [-0.17, -0.83]]);
    poly(ctx, a, [[0.36, -0.2], [0.62, -0.42], [0.36, -0.3]]);
    ctx.fillStyle = a;
    ctx.beginPath();
    ctx.moveTo(-0.52, -0.3);
    ctx.lineTo(-0.34, -0.2);
    ctx.lineTo(0.34, -0.2);
    ctx.lineTo(0.52, -0.27);
    ctx.quadraticCurveTo(0.42, 0.06, 0.26, 0.08);
    ctx.lineTo(-0.3, 0.08);
    ctx.quadraticCurveTo(-0.48, 0, -0.52, -0.3);
    ctx.fill();
    line(ctx, b, 0.045, [[-0.42, -0.09], [0.38, -0.09]]);
  },
};

const whale: Prop = {
  w: 1.1,
  draw: ({ ctx, b, pale, ink, sky }) => {
    const skin = contrastingColor(sky, [b, ink, pale], 1.5);
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.moveTo(-0.5, 0.05);
    ctx.bezierCurveTo(-0.5, -0.5, 0.2, -0.46, 0.34, -0.06);
    ctx.bezierCurveTo(0.42, -0.1, 0.42, -0.26, 0.34, -0.36);
    ctx.quadraticCurveTo(0.48, -0.34, 0.5, -0.26);
    ctx.quadraticCurveTo(0.56, -0.36, 0.66, -0.34);
    ctx.quadraticCurveTo(0.6, 0.02, 0.4, 0.05);
    ctx.fill();
    disc(ctx, contrastingColor(skin, [pale, ink], 2), -0.34, -0.14, 0.035);
    for (const side of [-1, 1]) {
      ctx.strokeStyle = pale;
      ctx.lineWidth = 0.05;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-0.2, -0.38);
      ctx.quadraticCurveTo(-0.2, -0.72, -0.2 + side * 0.18, -0.58);
      ctx.stroke();
    }
  },
};

const lighthouse: Prop = {
  w: 0.95,
  draw: ({ ctx, a, pale, ink, fire }) => {
    disc(ctx, ink, 0, 0.05, 0.36, 0.17);
    poly(ctx, withAlpha(pale, 0.4), [[0, -0.8], [0.62, -0.96], [0.62, -0.6]]);
    poly(ctx, pale, [[-0.12, -0.04], [0.12, -0.04], [0.075, -0.68], [-0.075, -0.68]]);
    for (const y of [-0.12, -0.36, -0.58]) rect(ctx, a, -0.1, y - 0.06, 0.2, 0.1);
    rect(ctx, fire, -0.055, -0.82, 0.11, 0.13);
    poly(ctx, a, [[-0.1, -0.82], [0.1, -0.82], [0, -0.95]]);
  },
};

const burningPine: Prop = {
  w: 0.72,
  draw: (art, rand) => {
    const [sway, tall] = rolls(rand, 2);
    pine(art.ctx, art.ink === art.sky ? art.pale : art.ink, art.ink, 0, 0.62);
    flame(art, -0.04, -0.12, mix(0.7, 0.9, tall), (sway - 0.5) * 0.34);
    flame(art, 0.2, 0.02, 0.42, 0.1);
    flame(art, -0.22, 0.02, 0.36, -0.1);
  },
};

const bucketLine: Prop = {
  w: 0.9,
  draw: (art, rand) => {
    const { ctx, a, b, pale } = art;
    person(art, -0.25, a, 0.56, rand());
    person(art, 0.14, b, 0.6, rand(), false, 0.45);
    for (const x of [-0.05, 0.34]) poly(ctx, pale, [[x - 0.07, -0.3], [x + 0.07, -0.3], [x + 0.045, -0.15], [x - 0.045, -0.15]]);
    line(ctx, pale, 0.05, [[0.36, -0.36], [0.44, -0.5], [0.5, -0.42]]);
  },
};

const weddingPair: Prop = {
  w: 1.15,
  draw: (art, rand) => {
    const { ctx, a, b, pale, ink, leaf } = art;
    ctx.strokeStyle = leaf;
    ctx.lineWidth = 0.07;
    ctx.beginPath();
    ctx.moveTo(-0.44, 0);
    ctx.lineTo(-0.44, -0.44);
    ctx.arc(0, -0.44, 0.44, Math.PI, TAU);
    ctx.lineTo(0.44, 0);
    ctx.stroke();
    for (let i = 0; i <= 8; i++) {
      const t = Math.PI * (1 + i / 8);
      disc(ctx, i % 2 ? a : b, Math.cos(t) * 0.44, -0.44 + Math.sin(t) * 0.44, 0.066);
    }
    const [one, two] = rolls(rand, 2);
    disc(ctx, withAlpha(pale, 0.55), -0.2, -0.36, 0.17, 0.27);
    person(art, -0.16, pale, 0.6, one, true);
    person(art, 0.16, ink, 0.64, two);
    disc(ctx, a, 0, -0.26, 0.055);
  },
};

const chapel: Prop = {
  w: 0.8,
  draw: (art) => {
    const { ctx, a, pale, ink, fire } = art;
    house(art, 0.08, 0.44, 0.36, pale, a, fire);
    rect(ctx, pale, -0.3, -0.6, 0.2, 0.6);
    poly(ctx, a, [[-0.34, -0.6], [-0.06, -0.6], [-0.2, -0.92]]);
    disc(ctx, ink, -0.2, -0.47, 0.055);
  },
};

const guests: Prop = {
  w: 0.85,
  draw: (art, rand) => {
    const { ctx, a, b, leaf, pale } = art;
    person(art, -0.24, b, 0.5, rand(), true, 0.9);
    person(art, 0.06, leaf, 0.56, rand(), false, 1);
    person(art, 0.33, a, 0.42, rand(), true, 0.8);
    for (let i = 0; i < 8; i++) disc(ctx, pick([a, b, pale], rand()), mix(-0.4, 0.45, rand()), -mix(0.66, 0.92, rand()), 0.03);
  },
};

const drownedHouse: Prop = {
  w: 0.95,
  draw: (art, rand) => {
    const { a, b, pale, fire } = art;
    art.ctx.rotate((rand() - 0.5) * 0.2);
    house(art, 0, 0.5, 0.34, pale, a, fire, 0.1);
    person(art, 0.02, b, 0.36, rand(), false, 1, -0.5);
  },
};

const rowingBoat: Prop = {
  w: 0.95,
  draw: (art, rand) => {
    const { ctx, a, b, leaf } = art;
    person(art, -0.12, b, 0.46, rand(), false, 0.2, -0.04);
    person(art, 0.16, leaf, 0.4, rand(), true, 0.2, -0.04);
    line(ctx, a, 0.035, [[-0.2, -0.24], [-0.46, 0.08]]);
    ctx.fillStyle = a;
    ctx.beginPath();
    ctx.moveTo(-0.42, -0.18);
    ctx.quadraticCurveTo(0, -0.08, 0.42, -0.18);
    ctx.quadraticCurveTo(0.3, 0.08, 0, 0.08);
    ctx.quadraticCurveTo(-0.3, 0.08, -0.42, -0.18);
    ctx.fill();
  },
};

const biplane: Prop = {
  w: 1.15,
  draw: ({ ctx, a, b, pale, ink }, rand) => {
    ctx.translate(0, -0.52 - rand() * 0.1);
    ctx.rotate(-0.12 + rand() * 0.2);
    line(ctx, ink, 0.022, [[-0.1, -0.2], [-0.1, 0.12]]);
    line(ctx, ink, 0.022, [[0.12, -0.2], [0.12, 0.12]]);
    ctx.fillStyle = a;
    ctx.beginPath();
    ctx.moveTo(0.36, -0.07);
    ctx.quadraticCurveTo(0.42, 0.02, 0.34, 0.09);
    ctx.lineTo(-0.44, 0.04);
    ctx.lineTo(-0.44, -0.03);
    ctx.fill();
    poly(ctx, b, [[-0.34, -0.02], [-0.5, -0.2], [-0.4, -0.2], [-0.24, -0.02]]);
    ctx.fillStyle = b;
    ctx.beginPath();
    ctx.roundRect(-0.24, -0.24, 0.46, 0.065, 0.03);
    ctx.roundRect(-0.2, 0.1, 0.44, 0.065, 0.03);
    ctx.fill();
    disc(ctx, pale, 0.02, -0.09, 0.06);
    disc(ctx, ink, 0.12, 0.22, 0.045);
    disc(ctx, withAlpha(pale, 0.6), 0.43, 0.01, 0.025, 0.17);
  },
};

const airBalloon: Prop = {
  w: 0.75,
  draw: ({ ctx, a, pale, ink, fire }, rand) => {
    ctx.translate(0, -rand() * 0.1);
    disc(ctx, a, 0, -0.6, 0.27, 0.29);
    disc(ctx, pale, 0, -0.6, 0.15, 0.29);
    disc(ctx, a, 0, -0.6, 0.06, 0.29);
    line(ctx, ink, 0.02, [[-0.12, -0.35], [-0.06, -0.2]]);
    line(ctx, ink, 0.02, [[0.12, -0.35], [0.06, -0.2]]);
    rect(ctx, fire, -0.075, -0.21, 0.15, 0.11);
  },
};

const hill: Prop = {
  w: 0.95,
  draw: (art, rand) => {
    const { ctx, leaf, a, pale, fire } = art;
    disc(ctx, leaf, 0, 0.12, 0.52, 0.36 + rand() * 0.08);
    house(art, 0.02, 0.2, 0.16, pale, a, fire, -0.2);
    cloud(ctx, pale, 0, -0.76, 0.12);
  },
};

const engine: Prop = {
  w: 0.98,
  draw: ({ ctx, a, b, pale, ink }) => {
    cloud(ctx, pale, -0.12, -0.86, 0.1);
    disc(ctx, pale, 0.14, -0.72, 0.075);
    rect(ctx, a, -0.42, -0.54, 0.32, 0.42);
    rect(ctx, b, -0.47, -0.6, 0.42, 0.07);
    rect(ctx, pale, -0.34, -0.47, 0.15, 0.15);
    ctx.fillStyle = a;
    ctx.beginPath();
    ctx.roundRect(-0.14, -0.4, 0.52, 0.27, 0.08);
    ctx.fill();
    poly(ctx, ink, [[0.16, -0.4], [0.26, -0.4], [0.3, -0.6], [0.12, -0.6]]);
    poly(ctx, b, [[0.34, -0.14], [0.5, -0.03], [0.34, -0.03]]);
    for (const x of [-0.3, 0, 0.24]) {
      disc(ctx, ink, x, -0.1, 0.1);
      disc(ctx, pale, x, -0.1, 0.04);
    }
  },
};

const wagon: Prop = {
  w: 0.84,
  draw: (art, rand) => {
    const { ctx, a, b, leaf, pale, ink } = art;
    const color = pick([b, leaf, a], rand());
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(-0.38, -0.46, 0.76, 0.34, 0.05);
    ctx.fill();
    for (const x of [-0.22, 0, 0.22]) rect(ctx, pale, x - 0.07, -0.38, 0.14, 0.14);
    line(ctx, ink, 0.05, [[-0.44, -0.12], [0.44, -0.12]], 'butt');
    for (const x of [-0.22, 0.22]) {
      disc(ctx, ink, x, -0.08, 0.085);
      disc(ctx, pale, x, -0.08, 0.034);
    }
  },
};

const snowman: Prop = {
  w: 0.95,
  draw: (art, rand) => {
    const { ctx, a, pale, ink, fire } = art;
    disc(ctx, pale, -0.18, -0.15, 0.18);
    disc(ctx, pale, -0.18, -0.4, 0.13);
    disc(ctx, pale, -0.18, -0.59, 0.095);
    rect(ctx, ink, -0.27, -0.71, 0.18, 0.035);
    rect(ctx, ink, -0.24, -0.82, 0.12, 0.13);
    line(ctx, a, 0.05, [[-0.28, -0.5], [-0.08, -0.5], [-0.05, -0.36]]);
    poly(ctx, fire, [[-0.18, -0.6], [-0.02, -0.57], [-0.18, -0.55]]);
    person(art, 0.24, a, 0.48, rand(), false, 0.7);
  },
};

const snowPine: Prop = {
  w: 0.62,
  draw: ({ ctx, leaf, pale, ink }, rand) => {
    const h = 0.78 + rand() * 0.14;
    pine(ctx, leaf, ink, 0, h);
    for (const [y, half] of [[0.5, 0.11], [0.74, 0.08], [0.98, 0.05]]) poly(ctx, pale, [[-half * h, -(y - 0.12) * h], [half * h, -(y - 0.12) * h], [0, -y * h]]);
  },
};

const windmill: Prop = {
  w: 0.9,
  draw: ({ ctx, a, b, pale, ink }, rand) => {
    poly(ctx, a, [[-0.16, 0], [0.16, 0], [0.1, -0.52], [-0.1, -0.52]]);
    poly(ctx, b, [[-0.13, -0.51], [0.13, -0.51], [0, -0.68]]);
    rect(ctx, ink, -0.05, -0.16, 0.1, 0.16);
    ctx.save();
    ctx.translate(0, -0.52);
    ctx.rotate(rand() * 1.5);
    for (let i = 0; i < 4; i++) {
      ctx.rotate(Math.PI / 2);
      line(ctx, ink, 0.025, [[0, 0], [0.4, 0]]);
      rect(ctx, pale, 0.12, 0.012, 0.28, 0.085);
    }
    ctx.restore();
  },
};

const harvest: Prop = {
  w: 1.05,
  draw: (art, rand) => {
    const { ctx, fire, a, b } = art;
    for (const x of [-0.34, 0.36]) {
      for (let i = -3; i <= 3; i++) {
        line(ctx, fire, 0.035, [[x + i * 0.02, 0], [x + i * 0.055, -0.42 + Math.abs(i) * 0.02]]);
        disc(ctx, fire, x + i * 0.058, -0.46 + Math.abs(i) * 0.02, 0.032, 0.06, i * 0.12);
      }
      line(ctx, a, 0.05, [[x - 0.09, -0.2], [x + 0.09, -0.2]]);
    }
    person(art, 0.01, b, 0.58, rand(), true, 0.6);
  },
};

const stag: Prop = {
  w: 0.95,
  draw: ({ ctx, sky, a, pale, ink }, rand) => {
    if (rand() < 0.5) ctx.scale(-1, 1);
    const coat = contrastingColor(sky, [a, pale, ink], 1.8);
    ctx.fillStyle = coat;
    ctx.beginPath();
    ctx.moveTo(-0.34, -0.5);
    ctx.quadraticCurveTo(-0.05, -0.54, 0.12, -0.52);
    ctx.lineTo(0.26, -0.72);
    ctx.lineTo(0.44, -0.68);
    ctx.lineTo(0.42, -0.62);
    ctx.lineTo(0.3, -0.58);
    ctx.quadraticCurveTo(0.26, -0.36, 0.16, -0.3);
    ctx.lineTo(-0.3, -0.29);
    ctx.quadraticCurveTo(-0.38, -0.36, -0.34, -0.5);
    ctx.fill();
    for (const [x, d] of [[-0.29, -0.04], [-0.2, 0.05], [0.06, -0.03], [0.14, 0.07]]) line(ctx, coat, 0.052, [[x, -0.32], [x + d * 0.4, -0.16], [x + d, 0]]);
    line(ctx, coat, 0.035, [[0.27, -0.72], [0.18, -0.88], [0.24, -0.99]]);
    line(ctx, coat, 0.035, [[0.3, -0.72], [0.36, -0.88], [0.32, -0.99]]);
    line(ctx, coat, 0.03, [[0.19, -0.86], [0.09, -0.92]]);
    line(ctx, coat, 0.03, [[0.36, -0.87], [0.46, -0.92]]);
  },
};

const leafTree: Prop = {
  w: 0.72,
  draw: ({ ctx, leaf, pale, ink, a, sky }, rand) => {
    line(ctx, contrastingColor(sky, [ink, pale], 1.5), 0.08, [[0, 0], [0, -0.4]]);
    disc(ctx, leaf, 0, -0.6, 0.29, 0.27);
    disc(ctx, lerpColor(leaf, pale, 0.25), -0.08, -0.67, 0.15, 0.13);
    if (rand() < 0.6) for (const [x, y] of [[-0.12, -0.5], [0.1, -0.52], [0.04, -0.68], [0.16, -0.66]]) disc(ctx, a, x, y, 0.036);
  },
};

const tent: Prop = {
  w: 1,
  draw: ({ ctx, a, pale, ink, b }) => {
    for (let i = 0; i < 6; i++) poly(ctx, i % 2 ? a : pale, [[-0.42 + i * 0.14, -0.42], [-0.28 + i * 0.14, -0.42], [0, -0.82]]);
    for (let i = 0; i < 6; i++) rect(ctx, i % 2 ? a : pale, -0.36 + i * 0.12, -0.42, 0.122, 0.42);
    poly(ctx, ink, [[-0.09, 0], [0.09, 0], [0, -0.34]]);
    line(ctx, ink, 0.025, [[0, -0.8], [0, -0.96]]);
    poly(ctx, b, [[0, -0.98], [0.17, -0.92], [0, -0.86]]);
  },
};

const rocket: Prop = {
  w: 0.75,
  draw: (art) => {
    const { ctx, a, b, pale, ink } = art;
    cloud(ctx, pale, 0, -0.06, 0.2);
    ctx.save();
    ctx.translate(0, -0.2);
    ctx.scale(1, -1);
    flame(art, 0, -0.02, 0.24, 0);
    ctx.restore();
    ctx.fillStyle = pale;
    ctx.beginPath();
    ctx.moveTo(0, -0.98);
    ctx.bezierCurveTo(0.2, -0.76, 0.16, -0.46, 0.12, -0.28);
    ctx.lineTo(-0.12, -0.28);
    ctx.bezierCurveTo(-0.16, -0.46, -0.2, -0.76, 0, -0.98);
    ctx.fill();
    poly(ctx, a, [[-0.13, -0.46], [-0.27, -0.24], [-0.11, -0.28]]);
    poly(ctx, a, [[0.13, -0.46], [0.27, -0.24], [0.11, -0.28]]);
    disc(ctx, b, 0, -0.62, 0.075);
    disc(ctx, ink, 0, -0.62, 0.04);
  },
};

const starGazer: Prop = {
  w: 0.9,
  draw: (art, rand) => {
    const { ctx, a, pale } = art;
    person(art, -0.2, a, 0.52, rand(), false, 0.4);
    line(ctx, pale, 0.09, [[-0.02, -0.38], [0.26, -0.6]], 'butt');
    for (const x of [0.02, 0.12, 0.22]) line(ctx, pale, 0.028, [[0.12, -0.46], [x, 0]]);
  },
};

type Weather = 'rain' | 'snow' | 'stars' | 'sparks' | 'bunting' | 'birds' | 'none';

interface Theme {
  /** Hue of the ring, and whether it is a night or storm scene. */
  hue: number;
  dark: boolean;
  floor: 'sea' | 'land' | 'track' | 'snow';
  weather: Weather;
  /** Props in the order in which they come round, `gap` apart. */
  cast: readonly Prop[];
  gap: number;
}

const THEMES: readonly Theme[] = [
  { hue: 205, dark: false, floor: 'sea', weather: 'birds', cast: [sailingShip, whale, sailingShip, lighthouse], gap: 0.36 },
  { hue: 20, dark: true, floor: 'land', weather: 'sparks', cast: [burningPine, burningPine, bucketLine, burningPine, stag], gap: 0.06 },
  { hue: 340, dark: false, floor: 'land', weather: 'bunting', cast: [weddingPair, guests, chapel, guests], gap: 0.1 },
  { hue: 220, dark: true, floor: 'sea', weather: 'rain', cast: [drownedHouse, rowingBoat, drownedHouse, leafTree], gap: 0.14 },
  { hue: 190, dark: false, floor: 'land', weather: 'none', cast: [biplane, hill, airBalloon, hill], gap: 0.12 },
  { hue: 45, dark: false, floor: 'track', weather: 'birds', cast: [wagon, wagon, wagon, engine, leafTree, leafTree], gap: 0 },
  { hue: 215, dark: true, floor: 'snow', weather: 'snow', cast: [snowman, snowPine, snowPine, stag, snowPine], gap: 0.08 },
  { hue: 50, dark: false, floor: 'land', weather: 'birds', cast: [harvest, windmill, harvest, leafTree], gap: 0.1 },
  { hue: 265, dark: true, floor: 'land', weather: 'stars', cast: [starGazer, rocket, snowPine, tent], gap: 0.22 },
  { hue: 120, dark: false, floor: 'land', weather: 'none', cast: [stag, leafTree, leafTree, snowPine], gap: 0.06 },
  { hue: 300, dark: true, floor: 'land', weather: 'bunting', cast: [tent, guests, airBalloon, guests], gap: 0.1 },
];

// ── Wood ────────────────────────────────────────────────────────────────────

interface Slice {
  /** Radius without bark. */
  R: number;
  /** Distance of a ring from the pith; `f` is 0 at the pith and 1 under the bark. */
  at: (angle: number, f: number) => number;
}

function makeSlice(R: number, rand: Rand): Slice {
  const waves = [2, 3, 4, 5, 7].map((k) => ({ k, phase: rand() * TAU, size: ((0.4 + rand() * 0.6) * 0.075) / k }));
  return {
    R,
    at: (angle, f) => {
      let wave = 0;
      for (const { k, phase, size } of waves) wave += Math.sin(angle * k + phase) * size;
      return R * f * (1 + wave * (0.35 + 0.65 * f));
    },
  };
}

function ringPath(ctx: Ctx, slice: Slice, f: number, steps: number, offset: (angle: number) => number = () => 0) {
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * TAU;
    const r = slice.at(a, f) + offset(a);
    if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath();
}

// scheme-mode: semantic — wood in the warmest foreground colour, every story ring in a hue of its own
export const treeRingStories: PatternGenerator = {
  name: 'tree-ring-stories',
  displayName: 'Tree Ring Stories',
  description:
    'Slices of old trees whose growth rings carry tiny scenes from their years: a sailing ship, a forest fire, a wedding, a flood, a plane and a train, with rough bark, cracks and flags. Wood, history, timeline.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sliceSize = getParam(options, paramDefs, 'sliceSize');
    const stories = getParam(options, paramDefs, 'stories');
    const cracks = getParam(options, paramDefs, 'cracks');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const px = 1 / unit;

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const bright = withoutColor(withoutColor(fgColors, ink), pale);
    const warm = nearestHue(bright, 34);
    const skins = hasWarmth(fgColors) ? ['#f2c9a0', '#c98d5f', '#8a5a3c', '#e8b48a'] : [lerpColor(pale, ink, 0.12), lerpColor(pale, ink, 0.45), lerpColor(pale, ink, 0.7)];
    const woods = [lerpColor(warm, pale, 0.62), lerpColor(lerpColor(warm, ink, 0.12), pale, 0.48), lerpColor(lerpColor(warm, nearestHue(bright, 10), 0.35), pale, 0.5)];
    const shade = lerpColor(ink, '#000000', 0.4);

    // The largest slice lies near the middle, the others fill the plane around it.
    const first = forkRand(rand);
    const [mx, my, mr] = rolls(first, 3);
    const main = { x: (mx - 0.5) * 0.9, y: (my - 0.5) * 0.24, r: mix(0.5, 0.57, mr) * sliceSize };
    const lap = 1.13;
    const others = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.004,
      tiers: [
        { radius: 0.42 * sliceSize, jitter: 0.12 },
        { radius: 0.19 * sliceSize, jitter: 0.25 },
        { radius: 0.085 * sliceSize, jitter: 0.3 },
      ],
      accept: (x, y, r) => Math.hypot((x - width / 2) / unit - main.x, (y - height / 2) / unit - main.y) > r / unit + main.r * 0.95,
    });
    const slices = [
      ...others.map((item) => ({ x: (item.x - width / 2) / unit, y: (item.y - height / 2) / unit, r: (item.r / unit) * lap, tier: item.tier, rand: item.rand, no: Math.floor((item.rotation / TAU) * 997) })),
      { x: main.x, y: main.y, r: main.r, tier: 0, rand: first, no: -1 },
    ];
    // Small slices lie below the big ones, so the overlaps hide little of the stories.
    slices.sort((a, b) => b.tier - a.tier || a.no - b.no);
    const hero = slices.findIndex((slice) => slice.no === -1);
    slices.push(...slices.splice(hero, 1));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    for (const { x, y, r, tier, rand: random, no } of slices) {
      if (Math.abs(x) > width / 2 / unit + r * 1.1 || Math.abs(y) > height / 2 / unit + r * 1.1) continue;
      const [woodRoll, barkRoll, themeRoll, ringRoll, spin, knotRoll] = rolls(random, 6);
      const barkWidth = r * mix(0.075, 0.11, barkRoll) + 0.004;
      const slice = makeSlice(r - barkWidth, random);
      const { R } = slice;
      const wood = pick(woods, woodRoll);
      const grain = lerpColor(wood, contrastingColor(wood, [lerpColor(warm, ink, 0.55), ink, pale], 2), 0.6);
      const steps = R * unit > 120 ? 140 : R * unit > 40 ? 80 : 44;
      ctx.save();
      ctx.translate(x, y);

      // Shadow and rough bark with deep furrows.
      const teeth = Math.round(mix(26, 44, barkRoll) * Math.sqrt(r / 0.5) + 8);
      const bite = Array.from({ length: teeth }, () => random());
      const rough = (a: number) => {
        const t = (((a / TAU) * teeth) % teeth + teeth) % teeth;
        const i = Math.floor(t);
        const s = t - i;
        const bump = Math.sin(s * Math.PI) ** 0.6;
        return barkWidth * (0.55 + 0.45 * bump * (0.55 + 0.45 * bite[i % teeth]));
      };
      const fineSteps = Math.min(420, Math.max(steps, teeth * 7));
      for (const [dx, dy, alpha] of [[0.018, 0.03, 0.14], [0.009, 0.015, 0.24]]) {
        ctx.save();
        ctx.translate(dx, dy);
        ctx.fillStyle = withAlpha(shade, alpha);
        ctx.beginPath();
        ringPath(ctx, slice, 1, steps, () => barkWidth);
        ctx.fill();
        ctx.restore();
      }
      const bark = lerpColor(warm, ink, 0.66);
      ctx.fillStyle = bark;
      ctx.beginPath();
      ringPath(ctx, slice, 1, fineSteps, rough);
      ctx.fill();
      ctx.lineCap = 'round';
      if (r * unit > 24) {
        for (const [color, from, to, w, shift] of [[lerpColor(bark, pale, 0.24), 0.32, 0.8, 0.3, 0.42], [lerpColor(bark, shade, 0.7), 0.1, 0.95, 0.13, 0]] as const) {
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(px, ((TAU * R) / teeth) * w);
          ctx.beginPath();
          for (let i = 0; i < teeth; i++) {
            const a = ((i + shift) / teeth) * TAU;
            const base = slice.at(a, 1);
            ctx.moveTo(Math.cos(a) * (base + barkWidth * from), Math.sin(a) * (base + barkWidth * from));
            ctx.lineTo(Math.cos(a) * (base + barkWidth * to * (0.7 + 0.3 * bite[i])), Math.sin(a) * (base + barkWidth * to * (0.7 + 0.3 * bite[i])));
          }
          ctx.stroke();
        }
      }
      ctx.fillStyle = lerpColor(wood, pale, 0.45);
      ctx.beginPath();
      ringPath(ctx, slice, 1, steps);
      ctx.fill();
      ctx.fillStyle = wood;
      ctx.beginPath();
      ringPath(ctx, slice, 0.955, steps);
      ctx.fill();

      // Years: groups of thin rings, and between them wide ones that hold a story.
      const least = 19 * px;
      const bandHeight = Math.min(R * 0.31, Math.max(least, tier === 0 ? 0.088 : 0.066)) * mix(0.9, 1.12, stories);
      const wanted = tier === 0 ? Math.round(mix(1.6, 4.4, stories)) : tier === 1 && R * unit > 48 ? 1 + (stories > 0.7 ? 1 : 0) : 0;
      const core = tier === 0 ? 0.12 : 0.3;
      const room = R * (0.95 - core);
      const bands = Math.max(tier === 0 || (tier === 1 && R * unit > 48) ? 1 : 0, Math.min(wanted, Math.floor((room * 0.88) / bandHeight)));
      const spare = (room - bands * bandHeight) / (bands + 1);
      const own = forkRand(random);
      const bandList: { f0: number; f1: number; theme: Theme }[] = [];
      const start = Math.floor(themeRoll * THEMES.length) + (no + 1) * 4;
      let from = R * core;
      const thin: number[] = [];
      const fillYears = (a: number, b: number) => {
        // Thin rings in dry years and wide ones in wet years.
        let at = a;
        let i = 0;
        while (at < b - 2.4 * px && i < 60) {
          thin.push(at / R);
          const wet = 0.5 + 0.5 * Math.sin(at * 90 + ringRoll * 20) * Math.cos(at * 37 + i);
          at += Math.max(3.2 * px, mix(0.0055, 0.019, wet));
          i++;
        }
      };
      fillYears(R * 0.03, from);
      for (let i = 0; i < 6; i++) {
        const [wide] = rolls(own, 1);
        if (i >= bands) continue;
        const pause = spare * mix(0.75, 1.25, wide);
        fillYears(from + 0.004, from + pause);
        from += pause;
        const theme = THEMES[(((start + i * 4) % THEMES.length) + THEMES.length) % THEMES.length];
        bandList.push({ f0: from / R, f1: (from + bandHeight) / R, theme });
        from += bandHeight;
      }
      fillYears(from + 0.004, R * 0.95);

      ctx.fillStyle = lerpColor(wood, warm, 0.45);
      ctx.beginPath();
      ringPath(ctx, slice, core * 0.8, steps);
      ctx.fill();
      ctx.strokeStyle = grain;
      thin.forEach((f, i) => {
        ctx.lineWidth = Math.max(0.9 * px, 0.0016 + 0.0024 * ((i * 5) % 7 === 0 ? 1 : 0.15));
        ctx.beginPath();
        ringPath(ctx, slice, f, Math.max(24, Math.round(steps * Math.sqrt(f))));
        ctx.stroke();
      });
      disc(ctx, lerpColor(warm, ink, 0.5), 0, 0, Math.max(R * 0.022, 1.2 * px));

      const flags: { a: number; f: number; color: string }[] = [];
      bandList.forEach(({ f0, f1, theme }, index) => {
        const hue = nearestHue(bright, theme.hue);
        const sky = theme.dark ? lerpColor(ink, hue, 0.24) : lerpColor(pale, hue, 0.3);
        const strong = (color: string, second: string) => contrastingColor(sky, [color, lerpColor(color, theme.dark ? pale : ink, 0.3), second, pale, ink], 1.55);
        const pool = withoutColor(bright, hue);
        const [aRoll, bRoll, turnRoll] = rolls(own, 3);
        const light = contrastingColor(sky, [pale, lerpColor(pale, '#ffffff', 0.7), ink], 1.22);
        const art: Art = {
          ctx,
          sky,
          ground: '',
          a: strong(pick(pool, aRoll), warm),
          b: strong(pick(withoutColor(pool, pick(pool, aRoll)), bRoll), ink),
          pale: light,
          ink: contrastingColor(sky, [theme.dark ? shade : ink, pale], 1.25),
          leaf: strong(nearestHue(bright, 135), ink),
          fire: strong(nearestHue(bright, theme.hue === 20 ? 22 : 44), pale),
          skins,
        };
        const h = (f1 - f0) * R;
        const seam = Math.max(1.1 * px, 0.0045);
        ctx.fillStyle = sky;
        ctx.beginPath();
        ringPath(ctx, slice, f1, steps);
        ringPath(ctx, slice, f0, steps);
        ctx.fill('evenodd');

        const middle = (f0 + f1) / 2;
        const roundAt = (a: number, lift: number): Dot => {
          const d = slice.at(a, f0) + lift * h;
          return [Math.cos(a) * d, Math.sin(a) * d];
        };
        // Weather hangs in the outer part of the ring.
        const count = Math.round((TAU * middle * R) / h);
        const drops = theme.weather === 'rain' ? count * 4 : theme.weather === 'none' ? 0 : theme.weather === 'bunting' ? 0 : theme.weather === 'birds' ? Math.ceil(count / 3) : count * 2;
        if (h * unit > 22) {
          ctx.strokeStyle = ctx.fillStyle = theme.weather === 'sparks' ? art.fire : light;
          ctx.lineWidth = Math.max(px, h * 0.022);
          ctx.beginPath();
          for (let i = 0; i < drops; i++) {
            const a = ((i + 0.5 * Math.abs(Math.sin(i * 7.3))) / drops) * TAU;
            const lift = 0.42 + 0.52 * Math.abs(Math.sin(i * 12.9898 + index));
            const [sx, sy] = roundAt(a, lift);
            if (theme.weather === 'rain') {
              ctx.moveTo(sx, sy);
              ctx.lineTo(...roundAt(a + (0.05 * h) / (middle * R), lift - 0.17));
            } else if (theme.weather === 'birds') {
              const wing = (0.1 * h) / (middle * R);
              const [lx, ly] = roundAt(a - wing, lift + 0.07);
              const [rx, ry] = roundAt(a + wing, lift + 0.07);
              ctx.moveTo(lx, ly);
              ctx.quadraticCurveTo(...roundAt(a - wing * 0.4, lift + 0.09), sx, sy);
              ctx.quadraticCurveTo(...roundAt(a + wing * 0.4, lift + 0.09), rx, ry);
            } else {
              const size = h * (theme.weather === 'stars' ? 0.018 + 0.02 * (i % 3 === 0 ? 1 : 0) : 0.026);
              ctx.moveTo(sx + size, sy);
              ctx.arc(sx, sy, size, 0, TAU);
            }
          }
          if (theme.weather === 'rain' || theme.weather === 'birds') {
            if (theme.weather === 'birds') ctx.strokeStyle = art.ink;
            ctx.stroke();
          } else ctx.fill();
          if (theme.weather === 'bunting') {
            const n = Math.round(count * 3.2);
            for (let i = 0; i < n; i++) {
              const step = TAU / n;
              const sag = (k: number) => 0.97 - 0.1 * Math.sin((((k / 6) % 1) + 1) % 1 * Math.PI);
              ctx.fillStyle = i % 3 === 0 ? art.a : i % 3 === 1 ? art.b : art.leaf;
              ctx.beginPath();
              ctx.moveTo(...roundAt(i * step, sag(i)));
              ctx.lineTo(...roundAt((i + 0.86) * step, sag(i + 0.86)));
              ctx.lineTo(...roundAt((i + 0.43) * step, sag(i + 0.43) - 0.17));
              ctx.fill();
            }
          }
        }

        // The ground follows the ring; the sea gets a second row of waves in front.
        const floor = (lift: number, wave: number, color: string, waves: number, phase: number) => {
          ctx.fillStyle = color;
          ctx.beginPath();
          const fine = theme.floor === 'sea' ? Math.min(400, waves * 8) : steps;
          for (let i = 0; i <= fine; i++) {
            const a = (i / fine) * TAU;
            const p = roundAt(a, lift + wave * Math.abs(Math.sin((a * waves) / 2 + phase)));
            if (i === 0) ctx.moveTo(...p);
            else ctx.lineTo(...p);
          }
          ringPath(ctx, slice, f0, steps);
          ctx.fill('evenodd');
        };
        const seaColor = contrastingColor(sky, [nearestHue(bright, 208), lerpColor(nearestHue(bright, 208), theme.dark ? pale : ink, 0.35), ink, pale], 1.45);
        const groundColor = theme.floor === 'snow' ? light : theme.floor === 'track' ? lerpColor(wood, ink, 0.55) : contrastingColor(sky, [lerpColor(nearestHue(bright, 110), ink, 0.25), lerpColor(warm, ink, 0.4), ink, pale], 1.45);
        const waves = Math.max(8, Math.round(count * 1.9));
        if (theme.floor === 'sea') floor(0.17, 0.09, lerpColor(seaColor, sky, 0.42), waves, 0.8);
        const lift = theme.floor === 'sea' ? 0.13 : theme.floor === 'track' ? 0.11 : 0.09;

        // The cast walks round until the ring is full.
        const size = h * 0.86;
        const total = TAU * (slice.at(0, f0) + lift * h) * 1.0;
        const lengths = theme.cast.map((prop) => (prop.w + theme.gap) * size);
        const lap = lengths.reduce((a, b) => a + b, 0);
        const turns = Math.max(0.5, Math.round((total / lap) * 2) / 2);
        const many = Math.max(2, Math.round(turns * theme.cast.length));
        const sum = Array.from({ length: many }, (_, i) => lengths[i % lengths.length]).reduce((a, b) => a + b, 0);
        const squeeze = total / sum;
        let along = turnRoll * total;
        if (theme.floor !== 'sea') floor(lift, 0.02, groundColor, 5, 1);
        if (theme.floor === 'track' && h * unit > 20) {
          ctx.strokeStyle = lerpColor(wood, pale, 0.4);
          ctx.lineWidth = Math.max(px, h * 0.03);
          ctx.beginPath();
          const ties = Math.round(count * 5);
          for (let i = 0; i < ties; i++) {
            ctx.moveTo(...roundAt((i / ties) * TAU, 0.02));
            ctx.lineTo(...roundAt((i / ties) * TAU, 0.09));
          }
          ctx.stroke();
        }
        for (let i = 0; i < many; i++) {
          const step = lengths[i % lengths.length] * squeeze;
          const a = ((along + step / 2) / total) * TAU;
          along += step;
          const stream = forkRand(own);
          const [px0, py0] = roundAt(a, lift);
          ctx.save();
          ctx.translate(px0, py0);
          ctx.rotate(a + Math.PI / 2);
          ctx.scale(size, size);
          theme.cast[i % theme.cast.length].draw(art, stream);
          ctx.restore();
        }
        if (theme.floor === 'sea') {
          floor(0.07, 0.1, seaColor, waves, 0);
          if (h * unit > 26) {
            ctx.strokeStyle = withAlpha(light, 0.7);
            ctx.lineWidth = Math.max(px, h * 0.02);
            ctx.beginPath();
            for (let i = 0; i < waves; i += 2) {
              const a = ((i + 0.25) / waves) * TAU;
              ctx.moveTo(...roundAt(a, 0.05));
              ctx.lineTo(...roundAt(a + (0.5 / waves) * TAU, 0.05));
            }
            ctx.stroke();
          }
        }
        ctx.strokeStyle = grain;
        ctx.lineWidth = seam;
        for (const f of [f0, f1]) {
          ctx.beginPath();
          ringPath(ctx, slice, f, steps);
          ctx.stroke();
        }
        flags.push({ a: turnRoll * TAU * 3 + index * 2.4, f: middle, color: art.a });
      });

      // A knot where a branch once grew.
      if (tier === 0 && (knotRoll < 0.4 || no === -1) && R * unit > 90) {
        const a = spin * TAU;
        const f = 0.8;
        const d = slice.at(a, f);
        ctx.save();
        ctx.translate(Math.cos(a) * d, Math.sin(a) * d);
        ctx.rotate(a);
        const k = R * 0.115;
        // The rings swing around it; its own rings are narrow and a little off centre.
        for (const [color, s] of [[grain, 1.42], [wood, 1.36], [grain, 1.2], [wood, 1.15], [bark, 1], [lerpColor(warm, ink, 0.3), 0.88]] as const) disc(ctx, color, 0, 0, k * s * 1.2, k * s * (s > 1.1 ? 1.2 : 0.96));
        ctx.strokeStyle = lerpColor(warm, ink, 0.55);
        ctx.lineWidth = Math.max(px, k * 0.045);
        ctx.beginPath();
        for (let i = 1; i < 6; i++) {
          const s = 0.88 * (1 - i / 6.4);
          ctx.moveTo(k * (s * 1.2 + i * 0.035), k * i * 0.02);
          ctx.ellipse(k * i * 0.035, k * i * 0.02, k * s * 1.2, k * s * 0.96, 0, 0, TAU);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Cracks open at the bark and close towards the pith.
      const most = tier === 0 ? 6 : tier === 1 ? 3 : 2;
      for (let i = 0; i < most; i++) {
        const [a0, deep, wide, bend] = rolls(own, 4);
        if (i >= Math.max(1, Math.round(most * cracks))) continue;
        const a = spin * TAU + 1.2 + ((i + a0 * 0.5) / most) * TAU;
        const inner = i === 0 ? mix(0.1, 0.35, deep) : mix(0.55, 0.86, deep);
        const half = R * mix(0.008, 0.02, wide) * mix(0.6, 1.7, cracks) * (i === 0 ? 1.35 : 0.8);
        const left: Dot[] = [];
        const right: Dot[] = [];
        for (let s = 0; s <= 9; s++) {
          const f = mix(1.02, inner, s / 9);
          const turn = a + Math.sin(s * 1.9 + bend * 9) * 0.018 + (bend - 0.5) * 0.1 * (s / 9);
          const d = slice.at(turn, f);
          const open = (half * (1 - s / 9) ** 0.8) / Math.max(d, R * 0.1);
          left.push([Math.cos(turn - open) * d, Math.sin(turn - open) * d]);
          right.unshift([Math.cos(turn + open) * d, Math.sin(turn + open) * d]);
        }
        line(ctx, lerpColor(wood, pale, 0.4), Math.max(px, half * 0.5), left);
        poly(ctx, lerpColor(bark, shade, 0.55), [...left, ...right]);
      }

      // Small flags mark the years.
      if (tier === 0 && R * unit > 70) {
        for (const { a, f, color } of flags) {
          const d = slice.at(a, f + 0.02);
          const [fx, fy] = [Math.cos(a) * d, Math.sin(a) * d];
          const s = Math.max(0.05, 13 * px);
          line(ctx, withAlpha(shade, 0.35), s * 0.07, [[fx, fy], [fx + s * 0.62, fy - s * 0.42]]);
          line(ctx, lerpColor(ink, pale, 0.12), s * 0.085, [[fx, fy], [fx, fy - s * 1.45]]);
          poly(ctx, lerpColor(pale, '#ffffff', 0.4), [[fx - s * 0.06, fy - s * 1.56], [fx + s * 1.06, fy - s * 1.14], [fx - s * 0.06, fy - s * 0.74]]);
          poly(ctx, contrastingColor(pale, [color, ink], 1.6), [[fx, fy - s * 1.46], [fx + s * 0.88, fy - s * 1.14], [fx, fy - s * 0.84]]);
          disc(ctx, pale, fx + s * 0.25, fy - s * 1.15, s * 0.1);
        }
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
