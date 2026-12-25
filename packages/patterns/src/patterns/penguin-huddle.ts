import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.8, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowding', label: 'Crowding (loose to tight)', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'chicks', label: 'Chicks', min: 0.1, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Height of a grown penguin, as a share of the canvas's short side. */
const HEIGHT = 0.41;
/** Distance between two openings in the crowd, in short sides. */
const CLEARING_X = 2.1;
const CLEARING_Y = 1.7;

type Ctx = CanvasRenderingContext2D;
type View = 'front' | 'side' | 'back';

interface Look {
  coat: string;
  /** Edge of the coat that catches the light */
  sheen: string;
  belly: string;
  /** Yellow on neck and chest */
  patch: string;
  beak: string;
  gap: string;
  gapWidth: number;
}

interface Pose {
  view: View;
  /** Where the beak points: -1 left, 0 to the viewer, 1 right */
  face: -1 | 0 | 1;
  /** Head tilt in radians; positive lifts the beak */
  lift: number;
  asleep: boolean;
  /** Distance of the wings from the body, 0 to 1 */
  wings: number;
}

function cut(ctx: Ctx, fill: string, look: { gap: string; gapWidth: number }, share = 1) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = look.gap;
  ctx.lineWidth = look.gapWidth * share;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

function traceBody(ctx: Ctx) {
  ctx.beginPath();
  ctx.moveTo(0, -0.93);
  ctx.bezierCurveTo(0.15, -0.93, 0.13, -0.76, 0.18, -0.68);
  ctx.bezierCurveTo(0.31, -0.55, 0.37, -0.33, 0.3, -0.13);
  ctx.bezierCurveTo(0.25, -0.01, 0.12, -0.01, 0, -0.01);
  ctx.bezierCurveTo(-0.12, -0.01, -0.25, -0.01, -0.3, -0.13);
  ctx.bezierCurveTo(-0.37, -0.33, -0.31, -0.55, -0.18, -0.68);
  ctx.bezierCurveTo(-0.13, -0.76, -0.15, -0.93, 0, -0.93);
  ctx.closePath();
}

function drawEye(ctx: Ctx, x: number, y: number, r: number, look: Look, asleep: boolean) {
  const white = contrastingColor(look.coat, [look.belly, look.gap], 1.8);
  if (asleep) {
    ctx.strokeStyle = white;
    ctx.lineWidth = r * 0.75;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y - r * 0.4, r * 1.15, 0.12 * Math.PI, 0.88 * Math.PI);
    ctx.stroke();
    return;
  }
  ctx.fillStyle = white;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.fillStyle = look.coat;
  ctx.beginPath();
  ctx.arc(x + r * 0.15, y, r * 0.52, 0, TAU);
  ctx.fill();
}

/** Head about (0, 0), radius 0.155. A profile looks right; the caller mirrors it. */
function drawHead(ctx: Ctx, look: Look, pose: Pose) {
  const { patch, beak, coat } = look;
  if (pose.face === 0) {
    ctx.beginPath();
    ctx.ellipse(0, 0, 0.152, 0.15, 0, 0, TAU);
    ctx.fillStyle = coat;
    ctx.fill();
    ctx.fillStyle = patch;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(side * 0.146, -0.03);
      ctx.bezierCurveTo(side * 0.09, -0.0, side * 0.09, 0.1, side * 0.055, 0.17);
      ctx.bezierCurveTo(side * 0.13, 0.15, side * 0.165, 0.07, side * 0.146, -0.03);
      ctx.fill();
    }
    drawEye(ctx, -0.066, -0.028, 0.026, look, pose.asleep);
    drawEye(ctx, 0.066, -0.028, 0.026, look, pose.asleep);
    ctx.beginPath();
    ctx.moveTo(-0.032, 0.0);
    ctx.quadraticCurveTo(0, -0.03, 0.032, 0.0);
    ctx.quadraticCurveTo(0.024, 0.07, 0, 0.1);
    ctx.quadraticCurveTo(-0.024, 0.07, -0.032, 0.0);
    ctx.fillStyle = beak;
    ctx.fill();
    return;
  }
  ctx.save();
  ctx.scale(pose.face, 1);
  ctx.rotate(-pose.lift);
  // Beak: a long dark curve with a coloured stripe below
  ctx.beginPath();
  ctx.moveTo(0.08, -0.075);
  ctx.bezierCurveTo(0.2, -0.07, 0.27, -0.035, 0.335, 0.03);
  ctx.bezierCurveTo(0.26, 0.015, 0.19, 0.045, 0.09, 0.055);
  ctx.closePath();
  cut(ctx, beak, look);
  ctx.beginPath();
  ctx.ellipse(0, 0, 0.158, 0.148, 0, 0, TAU);
  ctx.fillStyle = coat;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(0.1, -0.072);
  ctx.quadraticCurveTo(0.21, -0.062, 0.29, -0.006);
  ctx.quadraticCurveTo(0.2, -0.022, 0.12, -0.004);
  ctx.closePath();
  ctx.fillStyle = coat;
  ctx.fill();
  // Ear patch that runs down into the neck
  ctx.beginPath();
  ctx.moveTo(-0.015, -0.055);
  ctx.bezierCurveTo(-0.11, -0.06, -0.125, 0.03, -0.075, 0.09);
  ctx.bezierCurveTo(-0.045, 0.13, 0.02, 0.14, 0.055, 0.17);
  ctx.bezierCurveTo(0.03, 0.09, -0.03, 0.05, -0.015, -0.055);
  ctx.closePath();
  ctx.fillStyle = patch;
  ctx.fill();
  drawEye(ctx, 0.058, -0.045, 0.028, look, pose.asleep);
  ctx.restore();
}

function drawFeet(ctx: Ctx, look: Look, reach = 0.1) {
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(side * reach, -0.012, 0.085, 0.036, 0, 0, TAU);
    cut(ctx, look.beak, look, 0.8);
  }
}

function traceWing(ctx: Ctx, side: number, spread: number) {
  const out = side * spread * 0.13;
  ctx.beginPath();
  ctx.moveTo(side * 0.185, -0.66);
  ctx.bezierCurveTo(side * 0.3 + out * 0.3, -0.58, side * 0.38 + out * 0.8, -0.36, side * 0.335 + out, -0.17);
  ctx.bezierCurveTo(side * 0.27 + out, -0.2, side * 0.25 + out * 0.4, -0.36, side * 0.185, -0.66);
  ctx.closePath();
}

/** Grown penguin. Feet at (0, 0), top at about (0, -1). */
function drawAdult(ctx: Ctx, look: Look, pose: Pose) {
  const { coat, sheen, belly, patch } = look;
  drawFeet(ctx, look);
  if (pose.view !== 'side') {
    for (const side of [-1, 1]) {
      traceWing(ctx, side, pose.wings);
      cut(ctx, sheen, look);
    }
  }
  traceBody(ctx);
  cut(ctx, coat, look, 2);
  ctx.save();
  traceBody(ctx);
  ctx.clip();
  if (pose.view === 'front') {
    ctx.beginPath();
    ctx.moveTo(0, -0.72);
    ctx.bezierCurveTo(0.15, -0.72, 0.25, -0.45, 0.235, -0.26);
    ctx.bezierCurveTo(0.225, -0.08, 0.12, -0.035, 0, -0.035);
    ctx.bezierCurveTo(-0.12, -0.035, -0.225, -0.08, -0.235, -0.26);
    ctx.bezierCurveTo(-0.25, -0.45, -0.15, -0.72, 0, -0.72);
    ctx.fillStyle = belly;
    ctx.fill();
    // Yellow glow on the chest
    ctx.beginPath();
    ctx.moveTo(0, -0.72);
    ctx.bezierCurveTo(0.1, -0.72, 0.16, -0.62, 0.19, -0.54);
    ctx.quadraticCurveTo(0, -0.44, -0.19, -0.54);
    ctx.bezierCurveTo(-0.16, -0.62, -0.1, -0.72, 0, -0.72);
    ctx.fillStyle = lerpColor(patch, belly, 0.45);
    ctx.fill();
  } else if (pose.view === 'side') {
    ctx.scale(pose.face || 1, 1);
    ctx.beginPath();
    ctx.moveTo(0.1, -0.74);
    ctx.bezierCurveTo(0.12, -0.5, 0.02, -0.3, 0.1, 0.02);
    ctx.lineTo(0.42, 0.02);
    ctx.lineTo(0.42, -0.74);
    ctx.closePath();
    ctx.fillStyle = belly;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0.1, -0.76);
    ctx.quadraticCurveTo(0.11, -0.62, 0.08, -0.54);
    ctx.quadraticCurveTo(0.2, -0.47, 0.32, -0.52);
    ctx.lineTo(0.3, -0.76);
    ctx.closePath();
    ctx.fillStyle = lerpColor(patch, belly, 0.45);
    ctx.fill();
    // Shade along the edge, so two white bellies side by side stay apart
    ctx.beginPath();
    ctx.moveTo(0.32, -0.52);
    ctx.bezierCurveTo(0.36, -0.36, 0.35, -0.24, 0.3, -0.13);
    ctx.quadraticCurveTo(0.24, 0, 0.1, -0.01);
    ctx.strokeStyle = lerpColor(belly, coat, 0.2);
    ctx.lineWidth = 0.055;
    ctx.stroke();
  } else {
    // Two lighter lines down the back
    ctx.strokeStyle = sheen;
    ctx.lineWidth = 0.03;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const side of [-1, 1]) {
      ctx.moveTo(side * 0.075, -0.6);
      ctx.bezierCurveTo(side * 0.17, -0.42, side * 0.17, -0.24, side * 0.06, -0.08);
    }
    ctx.stroke();
  }
  ctx.restore();
  if (pose.view === 'side') {
    // One wing over the middle of the body
    ctx.save();
    ctx.scale(pose.face || 1, 1);
    ctx.translate(-0.08, -0.62);
    ctx.rotate(0.12 + pose.wings * 0.25);
    ctx.beginPath();
    ctx.moveTo(-0.03, 0);
    ctx.bezierCurveTo(0.12, 0.04, 0.13, 0.25, 0.02, 0.47);
    ctx.bezierCurveTo(-0.08, 0.36, -0.14, 0.12, -0.03, 0);
    ctx.closePath();
    cut(ctx, sheen, look);
    ctx.restore();
  }
  ctx.save();
  ctx.translate(0, -0.79);
  drawHead(ctx, look, pose);
  ctx.restore();
}

function drawScarf(ctx: Ctx, look: Look, color: string, stripe: string, face: number) {
  const side = face || 1;
  // The hanging end first, then the wrap over it
  ctx.save();
  ctx.translate(side * 0.09, -0.62);
  ctx.rotate(-side * 0.08);
  ctx.beginPath();
  ctx.rect(-0.062, 0, 0.124, 0.31);
  cut(ctx, color, look);
  ctx.fillStyle = stripe;
  for (const y of [0.09, 0.17, 0.25]) ctx.fillRect(-0.062, y, 0.124, 0.035);
  ctx.strokeStyle = color;
  ctx.lineWidth = 0.02;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const x of [-0.045, -0.015, 0.015, 0.045]) {
    ctx.moveTo(x, 0.31);
    ctx.lineTo(x, 0.35);
  }
  ctx.stroke();
  ctx.restore();
  const wrap = () => {
    ctx.beginPath();
    ctx.moveTo(-0.165, -0.72);
    ctx.quadraticCurveTo(0, -0.63, 0.165, -0.72);
    ctx.quadraticCurveTo(0.235, -0.65, 0.2, -0.6);
    ctx.quadraticCurveTo(0, -0.49, -0.2, -0.6);
    ctx.quadraticCurveTo(-0.235, -0.65, -0.165, -0.72);
    ctx.closePath();
  };
  wrap();
  cut(ctx, color, look);
  ctx.save();
  wrap();
  ctx.clip();
  ctx.strokeStyle = stripe;
  ctx.lineWidth = 0.034;
  ctx.beginPath();
  for (const x of [-0.14, -0.05, 0.05, 0.14]) {
    ctx.moveTo(x * 0.9, -0.74);
    ctx.lineTo(x * 1.15, -0.5);
  }
  ctx.stroke();
  ctx.restore();
}

interface ChickLook extends Look {
  down: string;
  cap: string;
  mask: string;
}

/** Downy chick. Feet at (0, 0), about 1 tall. */
function drawChick(ctx: Ctx, look: ChickLook, face: -1 | 0 | 1, asleep: boolean) {
  const { down, cap, mask, beak, belly } = look;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(side * 0.15, -0.02, 0.12, 0.05, 0, 0, TAU);
    ctx.fillStyle = cap;
    ctx.fill();
  }
  ctx.beginPath();
  ctx.moveTo(0, -0.66);
  ctx.bezierCurveTo(0.26, -0.66, 0.42, -0.38, 0.38, -0.18);
  ctx.bezierCurveTo(0.34, -0.02, 0.18, -0.02, 0, -0.02);
  ctx.bezierCurveTo(-0.18, -0.02, -0.34, -0.02, -0.38, -0.18);
  ctx.bezierCurveTo(-0.42, -0.38, -0.26, -0.66, 0, -0.66);
  ctx.closePath();
  cut(ctx, down, look, 2);
  ctx.beginPath();
  ctx.ellipse(0, -0.25, 0.21, 0.2, 0, 0, TAU);
  ctx.fillStyle = lerpColor(down, belly, 0.45);
  ctx.fill();
  // Short wings
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * 0.24, -0.5);
    ctx.quadraticCurveTo(side * 0.47, -0.36, side * 0.42, -0.18);
    ctx.quadraticCurveTo(side * 0.3, -0.24, side * 0.24, -0.5);
    ctx.closePath();
    cut(ctx, down, look, 1.2);
  }
  // Big head: dark cap, pale mask
  ctx.beginPath();
  ctx.ellipse(0, -0.72, 0.265, 0.25, 0, 0, TAU);
  cut(ctx, cap, look, 2);
  const shift = face * 0.055;
  ctx.fillStyle = mask;
  ctx.beginPath();
  ctx.ellipse(shift - 0.095, -0.7, 0.125, 0.14, 0.15, 0, TAU);
  ctx.ellipse(shift + 0.095, -0.7, 0.125, 0.14, -0.15, 0, TAU);
  ctx.fill();
  const line = contrastingColor(mask, [cap, look.coat, look.gap], 2);
  ctx.fillStyle = line;
  ctx.strokeStyle = line;
  ctx.lineWidth = 0.032;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const side of [-1, 1]) {
    const x = shift * 1.5 + side * 0.1;
    if (asleep) {
      ctx.moveTo(x - 0.045, -0.715);
      ctx.quadraticCurveTo(x, -0.665, x + 0.045, -0.715);
    } else {
      ctx.moveTo(x + 0.036, -0.71);
      ctx.arc(x, -0.71, 0.036, 0, TAU);
    }
  }
  if (asleep) ctx.stroke();
  else ctx.fill();
  ctx.beginPath();
  ctx.moveTo(shift * 1.7 - 0.05, -0.665);
  ctx.quadraticCurveTo(shift * 1.7, -0.7, shift * 1.7 + 0.05, -0.665);
  ctx.quadraticCurveTo(shift * 1.9 + 0.01, -0.6, shift * 2, -0.585);
  ctx.quadraticCurveTo(shift * 1.5 - 0.02, -0.61, shift * 1.7 - 0.05, -0.665);
  ctx.closePath();
  ctx.fillStyle = contrastingColor(mask, [beak, line], 1.4);
  ctx.fill();
}

// scheme-mode: semantic — bg snow and gaps, foregrounds as coats, warm hues for beaks and neck patches
export const penguinHuddle: PatternGenerator = {
  name: 'penguin-huddle',
  displayName: 'Penguin Huddle',
  description:
    'A tight crowd of round emperor penguins keeps warm in the snow: beaks point every way, downy grey chicks peek out between their parents and a few birds wear striped scarves. Winter, Antarctica, birds.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const crowding = getParam(options, paramDefs, 'crowding');
    const chicks = getParam(options, paramDefs, 'chicks');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= (night ? 2.1 : 1.3));
    const pool = visible.length > 0 ? visible : fgColors;
    const byContrast = [...pool].sort((a, b) => contrastRatio(b, bg) - contrastRatio(a, bg));
    const strongest = byContrast[0];
    // White feathers are the light end of the palette, coats the dark end.
    const belly = night ? strongest : bg;
    const others = withoutColor(pool, strongest);
    const cold = [nearestHue(others, 215), nearestHue(others, 265), nearestHue(others, 180)];
    const coats = night
      ? pool.length > 1
        ? cold.map((color) => lerpColor(color, bg, 0.3))
        : [lerpColor(strongest, bg, 0.62), lerpColor(strongest, bg, 0.72)]
      : [strongest, strongest, ...cold.filter((color) => contrastRatio(color, bg) >= 4)];
    const patch = nearestHue(others, 45);
    const beak = nearestHue(others, 14);
    const scarves = [nearestHue(others, 0), nearestHue(others, 140), nearestHue(others, 45)];
    const grey = lerpColor(strongest, bg, night ? 0.45 : 0.55);

    const size = HEIGHT * birdSize * unit;
    const stepX = HEIGHT * birdSize ** 0.6 * (0.94 - 0.32 * crowding);
    const stepY = HEIGHT * birdSize ** 0.6 * (0.62 - 0.2 * crowding);
    const seen = pictureTest(options, { unit });

    // Openings in the crowd where the snow shows
    const clearing = (x: number, y: number) => {
      const row = Math.round(y / CLEARING_Y);
      for (let r = row - 1; r <= row + 1; r++) {
        const own = place(1, r);
        const slide = own();
        const col = Math.round(x / CLEARING_X - slide);
        for (let c = col - 1; c <= col + 1; c++) {
          const random = place(2, r, c);
          const cx = (c + slide + (random() - 0.5) * 0.3) * CLEARING_X;
          const cy = (r + (random() - 0.5) * 0.3 + 0.2) * CLEARING_Y;
          const rx = 0.24 + random() * 0.14;
          const ry = 0.26 + random() * 0.07;
          const angle = Math.atan2(y - cy, x - cx);
          const edge = 1 + 0.14 * Math.sin(angle * 3 + random() * TAU);
          if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 < edge * edge) return true;
        }
      }
      return false;
    };

    interface Bird {
      x: number;
      y: number;
      random: Rand;
      col: number;
      row: number;
    }
    const birds: Bird[] = [];
    const rows = Math.ceil(height / unit / 2 / stepY) + 1;
    const below = Math.ceil((HEIGHT * birdSize) / stepY) + 1;
    const cols = Math.ceil(width / unit / 2 / stepX) + 2;
    for (let row = -rows; row <= rows + below; row++) {
      for (let col = -cols; col <= cols; col++) {
        const random = place(0, row, col);
        const x = (col + (row % 2 ? 0.5 : 0) + (random() - 0.5) * 0.24) * stepX;
        const y = (row + (random() - 0.5) * 0.3 + 0.5) * stepY + HEIGHT * 0.4;
        if (!seen(x, y - (HEIGHT * birdSize) / 2, HEIGHT * birdSize * 0.75)) continue;
        if (clearing(x, y)) continue;
        birds.push({ x, y, random, row, col });
      }
    }
    birds.sort((a, b) => a.y - b.y || a.x - b.x);

    // A tinted ground, so the white bellies stand out from the snow
    const snow = lerpColor(bg, cold[0], night ? 0.1 : 0.17);
    ctx.fillStyle = snow;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);

    const shadow = lerpColor(snow, night ? cold[0] : strongest, night ? 0.22 : 0.2);
    ctx.fillStyle = shadow;
    for (const { x, y } of birds) {
      ctx.beginPath();
      ctx.ellipse(x * unit + size * 0.1, y * unit, size * 0.4, size * 0.09, 0, 0, TAU);
      ctx.fill();
    }

    for (const { x, y, random, row, col } of birds) {
      const [viewPick, facePick, liftPick, sleepPick, wingPick, coatPick, sizePick, chickPick, chickFace, chickSize, side] =
        Array.from({ length: 11 }, random);
      const coat = coats[Math.floor(coatPick * coats.length)];
      const look: Look = {
        coat,
        sheen: lerpColor(coat, night ? strongest : bg, 0.2),
        belly,
        patch: contrastingColor(coat, [patch, belly], 1.5),
        beak: contrastingColor(coat, [beak, patch, belly], 1.5),
        gap: bg,
        gapWidth: Math.max(0.016, 1 / size),
      };
      const view: View = viewPick < 0.44 ? 'front' : viewPick < 0.82 ? 'side' : 'back';
      const face = view === 'front' && facePick < 0.45 ? 0 : facePick < 0.72 ? 1 : -1;
      const pose: Pose = {
        view,
        face,
        lift: liftPick < 0.2 ? 0.75 : (liftPick - 0.5) * 0.7,
        asleep: sleepPick < 0.24,
        wings: wingPick,
      };
      ctx.save();
      ctx.translate(x * unit, y * unit);
      const own = size * (0.9 + sizePick * 0.2);
      ctx.save();
      ctx.scale(own, own);
      ctx.rotate((wingPick - 0.5) * 0.12);
      drawAdult(ctx, look, pose);
      const slot = (((col * 2 + row * 5) % 13) + 13) % 13;
      if (slot === 0) {
        const color = contrastingColor(coat, [scarves[((row % 3) + 3) % 3], scarves[1], belly], 1.4);
        drawScarf(ctx, look, color, contrastingColor(color, [belly, bg, coat], 1.5), face);
      }
      ctx.restore();
      if (chickPick < chicks * 0.62) {
        const tall = size * (0.5 + chickSize * 0.08);
        ctx.translate((side - 0.5) * size * 0.24, size * 0.035);
        ctx.scale(tall, tall);
        const chickLook: ChickLook = {
          ...look,
          down: grey,
          cap: night ? coats[0] : strongest,
          mask: night ? belly : bg,
          gapWidth: Math.max(0.03, 1 / tall),
        };
        drawChick(ctx, chickLook, chickFace < 0.33 ? -1 : chickFace < 0.66 ? 0 : 1, sleepPick > 0.8);
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
