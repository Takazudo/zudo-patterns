import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'laneWidth', label: 'Lane Width', min: 17, max: 36, step: 1, defaultValue: 25 },
  { type: 'slider', key: 'swimmers', label: 'Swimmers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'ripples', label: 'Light Ripples', min: 0.3, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

/** Lanes between two long sides of a pool. */
const LANES = 6;
/** Pool length and the deck behind each short side, in canvas short sides. */
const POOL_LENGTH = 2.5;
const END_DECK = 0.46;
const SIDE_DECK = 0.42;

interface Colors {
  water: string;
  tile: string;
  light: string;
  mark: string;
  foam: string;
  deck: string;
  joint: string;
  coping: string;
  ink: string;
  shadow: string;
  skins: string[];
  /** Skin made of the palette's own tints, which only lightness sets apart from clothes and water. */
  tinted: boolean;
  brights: string[];
}

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

/** Pool water: the palette's blue turned a little to cyan and lit from below. */
function poolWater(blue: string, light: boolean): string {
  const { h, s } = rgbToHsl(...hexToRgb(blue));
  const hue = h > 170 && h < 260 ? h + (190 - h) * 0.6 : h;
  return rgbToHex(...hslToRgb(hue, s < 8 ? s : Math.max(52, s * 0.8), light ? 60 : 46));
}

function limb(ctx: Ctx, points: readonly (readonly [number, number])[], width: number, color: string) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.stroke();
}

const disc = (ctx: Ctx, x: number, y: number, rx: number, ry: number, color: string) => {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
};

/** Shoulders to hips, seen from above. The body points along +x with the neck at 0. */
function traceTorso(ctx: Ctx, to = -0.98) {
  ctx.beginPath();
  ctx.moveTo(0.02, -0.14);
  ctx.bezierCurveTo(-0.02, -0.42, -0.2, -0.38, -0.34, -0.33);
  ctx.bezierCurveTo(-0.55, -0.24, -0.75, -0.25, to, -0.29);
  ctx.quadraticCurveTo(to - 0.12, 0, to, 0.29);
  ctx.bezierCurveTo(-0.75, 0.25, -0.55, 0.24, -0.34, 0.33);
  ctx.bezierCurveTo(-0.2, 0.38, -0.02, 0.42, 0.02, 0.14);
  ctx.closePath();
}

type Stroke = 'crawl' | 'back' | 'breast' | 'fly' | 'board' | 'dive';
type Limb = readonly (readonly [number, number])[];

/** Limbs of each stroke, for one half of the arm cycle. */
const POSES: Record<Stroke, { arms: Limb[]; legs: Limb[] }> = {
  crawl: {
    arms: [
      [[-0.14, -0.27], [0.32, -0.4], [0.98, -0.24]],
      [[-0.14, 0.27], [-0.42, 0.68], [-0.02, 0.74]],
    ],
    legs: [
      [[-0.95, -0.14], [-1.5, -0.22], [-1.98, -0.12]],
      [[-0.95, 0.14], [-1.45, 0.12], [-1.86, 0.27]],
    ],
  },
  back: {
    arms: [
      [[-0.14, -0.27], [0.3, -0.52], [0.86, -0.5]],
      [[-0.14, 0.28], [-0.55, 0.52], [-1, 0.46]],
    ],
    legs: [
      [[-0.95, -0.14], [-1.45, -0.12], [-1.92, -0.22]],
      [[-0.95, 0.14], [-1.5, 0.2], [-1.98, 0.1]],
    ],
  },
  breast: {
    arms: [
      [[-0.14, -0.27], [0.34, -0.66], [0.62, -0.32]],
      [[-0.14, 0.27], [0.34, 0.66], [0.62, 0.32]],
    ],
    legs: [
      [[-0.95, -0.14], [-1.16, -0.6], [-1.56, -0.5]],
      [[-0.95, 0.14], [-1.16, 0.6], [-1.56, 0.5]],
    ],
  },
  fly: {
    arms: [
      [[-0.12, -0.27], [0.1, -0.72], [0.62, -0.86]],
      [[-0.12, 0.27], [0.1, 0.72], [0.62, 0.86]],
    ],
    legs: [
      [[-0.95, -0.13], [-1.5, -0.13], [-1.95, -0.16]],
      [[-0.95, 0.13], [-1.5, 0.13], [-1.95, 0.16]],
    ],
  },
  board: {
    arms: [
      [[-0.14, -0.27], [0.35, -0.3], [0.78, -0.16]],
      [[-0.14, 0.27], [0.35, 0.3], [0.78, 0.16]],
    ],
    legs: [
      [[-0.95, -0.14], [-1.45, -0.24], [-1.9, -0.18]],
      [[-0.95, 0.14], [-1.5, 0.12], [-1.98, 0.2]],
    ],
  },
  dive: {
    arms: [
      [[-0.12, -0.24], [0.4, -0.24], [1.02, -0.05]],
      [[-0.12, 0.24], [0.4, 0.24], [1.02, 0.05]],
    ],
    legs: [
      [[-0.95, -0.13], [-1.5, -0.1], [-2.05, -0.07]],
      [[-0.95, 0.13], [-1.5, 0.1], [-2.05, 0.07]],
    ],
  },
};

function silhouette(ctx: Ctx, stroke: Stroke, color: string) {
  for (const arm of POSES[stroke].arms) limb(ctx, arm, 0.21, color);
  for (const leg of POSES[stroke].legs) limb(ctx, leg, 0.25, color);
  ctx.fillStyle = color;
  traceTorso(ctx);
  ctx.fill();
  disc(ctx, 0.2, 0, 0.27, 0.24, color);
}

interface Look {
  skin: string;
  cap: string;
  suit: string;
  trim: string;
  onePiece: boolean;
}

function drawSwimmer(ctx: Ctx, stroke: Stroke, look: Look, colors: Colors) {
  const { skin, cap, suit, trim } = look;
  const wet = stroke === 'dive' ? skin : lerpColor(skin, colors.water, 0.34);
  const { arms, legs } = POSES[stroke];
  legs.forEach((leg) => {
    limb(ctx, leg, 0.24, wet);
    limb(ctx, leg.slice(0, 2), 0.25, stroke === 'dive' ? skin : lerpColor(skin, colors.water, 0.14));
    const [from, to] = [leg[leg.length - 2], leg[leg.length - 1]];
    const turn = Math.atan2(to[1] - from[1], to[0] - from[0]);
    ctx.save();
    ctx.translate(to[0], to[1]);
    ctx.rotate(turn);
    disc(ctx, 0.06, 0, 0.17, 0.1, wet);
    ctx.restore();
  });
  if (stroke === 'board') {
    ctx.fillStyle = trim;
    ctx.beginPath();
    ctx.moveTo(0.56, -0.36);
    ctx.lineTo(1.02, -0.36);
    ctx.bezierCurveTo(1.5, -0.36, 1.5, 0.36, 1.02, 0.36);
    ctx.lineTo(0.56, 0.36);
    ctx.closePath();
    ctx.fill();
    limb(ctx, [[1.02, -0.2], [1.02, 0.2]], 0.07, contrastingColor(trim, [colors.foam, colors.ink], 1.5));
  }
  for (const arm of arms) {
    limb(ctx, arm, 0.2, skin);
    const [x, y] = arm[arm.length - 1];
    disc(ctx, x + 0.05, y, 0.13, 0.11, skin);
  }
  ctx.fillStyle = skin;
  traceTorso(ctx);
  ctx.fill();
  ctx.save();
  traceTorso(ctx);
  ctx.clip();
  ctx.fillStyle = suit;
  if (look.onePiece) {
    ctx.beginPath();
    ctx.moveTo(-1.2, -0.5);
    ctx.lineTo(-0.36, -0.5);
    ctx.quadraticCurveTo(-0.34, -0.2, 0.05, -0.17);
    ctx.lineTo(0.05, -0.06);
    ctx.quadraticCurveTo(-0.4, 0, 0.05, 0.06);
    ctx.lineTo(0.05, 0.17);
    ctx.quadraticCurveTo(-0.34, 0.2, -0.36, 0.5);
    ctx.lineTo(-1.2, 0.5);
    ctx.fill();
    limb(ctx, [[-0.62, -0.5], [-0.62, 0.5]], 0.07, trim);
  } else {
    ctx.fillRect(-1.3, -0.5, 0.58, 1);
    limb(ctx, [[-0.74, -0.5], [-0.74, 0.5]], 0.07, trim);
    if (stroke !== 'back') limb(ctx, [[-0.1, 0], [-0.62, 0]], 0.04, lerpColor(skin, colors.ink, 0.22));
  }
  ctx.restore();
  if (stroke === 'back') {
    // Lying on the back, so the face looks up.
    disc(ctx, 0.2, 0, 0.27, 0.24, skin);
    ctx.fillStyle = cap;
    ctx.beginPath();
    ctx.ellipse(0.2, 0, 0.28, 0.25, 0, -Math.PI * 0.42, Math.PI * 0.42);
    ctx.fill();
    limb(ctx, [[0.2, -0.1], [0.2, 0.1]], 0.05, colors.ink);
    for (const y of [-0.1, 0.1]) disc(ctx, 0.2, y, 0.055, 0.07, colors.ink);
    limb(ctx, [[0.04, -0.04], [0.04, 0.04]], 0.04, lerpColor(skin, colors.ink, 0.6));
    return;
  }
  disc(ctx, 0.2, 0, 0.28, 0.245, cap);
  ctx.strokeStyle = trim;
  ctx.lineWidth = 0.075;
  ctx.beginPath();
  ctx.moveTo(-0.06, 0);
  ctx.lineTo(0.46, 0);
  ctx.stroke();
}

/** Bow wave, splashes at hands and feet, and bubbles left behind. */
function drawWake(ctx: Ctx, stroke: Stroke, rand: Rand, colors: Colors) {
  const spray = (x: number, y: number, size: number) => {
    for (let i = 0; i < 5; i++) {
      const [a, d, r] = [rand() * TAU, rand(), rand()];
      disc(ctx, x + Math.cos(a) * d * size, y + Math.sin(a) * d * size * 0.8, size * (0.2 + r * 0.24), size * (0.17 + r * 0.2), colors.foam);
    }
  };
  ctx.strokeStyle = colors.light;
  ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    ctx.lineWidth = 0.075;
    ctx.beginPath();
    ctx.moveTo(0.5, side * 0.36);
    ctx.quadraticCurveTo(0.1, side * 0.78, -1.1, side * 0.86);
    ctx.stroke();
    ctx.lineWidth = 0.05;
    ctx.beginPath();
    ctx.moveTo(-0.7, side * 0.56);
    ctx.quadraticCurveTo(-1.5, side * 0.66, -2.35, side * 0.6);
    ctx.stroke();
  }
  const kick = stroke === 'fly' ? 0.52 : stroke === 'breast' ? 0.2 : 0.36;
  spray(-2.02, 0, kick);
  spray(-2.3, 0.05, kick * 0.8);
  const [first, second] = POSES[stroke].arms.map((arm) => arm[arm.length - 1]);
  spray(first[0] + 0.12, first[1], stroke === 'breast' || stroke === 'board' ? 0.08 : 0.2);
  spray(second[0], second[1], stroke === 'fly' ? 0.22 : 0.12);
  for (let i = 0; i < 5; i++) {
    const [x, y, r] = [rand(), rand(), rand()];
    disc(ctx, -2.5 - x * 0.75, (y - 0.5) * 0.7, 0.03 + r * 0.05, 0.03 + r * 0.05, colors.foam);
  }
}

/** Somebody dozing in a striped swim ring. */
function drawFloatRing(ctx: Ctx, look: Look, colors: Colors, occupied: boolean) {
  const stripes = 8;
  disc(ctx, 0.12, 0.2, 0.92, 0.92, withAlpha(colors.shadow, 0.22));
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 === 0 ? look.suit : colors.foam;
    ctx.beginPath();
    ctx.arc(0, 0, 0.88, (i / stripes) * TAU, ((i + 1.03) / stripes) * TAU);
    ctx.arc(0, 0, 0.42, ((i + 1.03) / stripes) * TAU, (i / stripes) * TAU, true);
    ctx.fill();
  }
  ctx.strokeStyle = withAlpha(colors.foam, 0.75);
  ctx.lineWidth = 0.07;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, 0, 0.74, -2.5, -1.4);
  ctx.stroke();
  if (!occupied) return;
  const { skin, cap, suit, trim } = look;
  for (const side of [-1, 1]) {
    limb(ctx, [[-0.2, side * 0.14], [-0.72, side * 0.2], [-1.2, side * 0.3]], 0.22, skin);
    disc(ctx, -1.26, side * 0.3, 0.14, 0.1, skin);
  }
  disc(ctx, 0.02, 0, 0.42, 0.3, skin);
  disc(ctx, -0.2, 0, 0.24, 0.27, contrastingColor(suit, [trim, colors.ink], 1.4));
  for (const side of [-1, 1]) limb(ctx, [[0.24, side * 0.24], [0.2, side * 0.72], [-0.16, side * 0.82]], 0.17, skin);
  disc(ctx, 0.52, 0, 0.27, 0.25, cap);
  disc(ctx, 0.46, 0, 0.21, 0.2, skin);
  limb(ctx, [[0.46, -0.11], [0.46, 0.11]], 0.1, colors.ink);
}

// scheme-mode: semantic — water from the bluest foreground, bg for the deck, the rest for caps, suits and lane floats
export const poolLaneSwimmers: PatternGenerator = {
  name: 'pool-lane-swimmers',
  displayName: 'Pool Lane Swimmers',
  description:
    'Swimming pool from above: lane ropes with coloured floats over tiles and light ripples, people doing crawl, backstroke, breaststroke and butterfly, a diver leaving the block and someone in a swim ring.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const lane = getParam(options, paramDefs, 'laneWidth') / 100;
    const busy = getParam(options, paramDefs, 'swimmers');
    const ripples = getParam(options, paramDefs, 'ripples');

    const plan = forkRand(rand);
    const laneAt = forkPlaces(rand);
    const slotAt = forkPlaces(rand);
    const deckAt = forkPlaces(rand);
    const rippleRand = forkRand(rand);

    const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const glow = (color: string) => contrastRatio(color, '#000000');
    const palest = [bg, ...pool].reduce((best, color) => (glow(color) > glow(best) ? color : best));
    const darkest = [bg, ...pool].reduce((best, color) => (glow(color) < glow(best) ? color : best));
    const lightPaper = glow(bg) > 6;
    const rich = pool.length > 2;
    const blue = nearestHue(pool, 205);
    const water = rich ? poolWater(blue, lightPaper) : lerpColor(bg, pool[0], lightPaper ? 0.5 : 0.4);
    const foam = lerpColor(palest, '#ffffff', 0.45);
    const ink = lerpColor(darkest, '#000000', 0.25);
    const suits = withoutColor(pool, blue).filter((color) => contrastRatio(color, water) >= 1.45);
    const tinted = rich && !hasWarmth([bg, ...fgColors]);
    const tints = [0.06, 0.24, 0.44, 0.64].map((share) => lerpColor(palest, darkest, share));
    const dry = tints.filter((tone) => contrastRatio(tone, water) >= 1.5);
    const colors: Colors = {
      water,
      foam,
      ink,
      tile: lerpColor(water, foam, 0.2),
      light: lerpColor(water, foam, 0.5),
      mark: lerpColor(water, rich ? blue : darkest, 0.55),
      deck: lightPaper ? lerpColor(bg, palest, 0.3) : lerpColor(bg, palest, 0.16),
      joint: lerpColor(bg, lightPaper ? ink : palest, lightPaper ? 0.1 : 0.27),
      coping: rich ? lerpColor(blue, ink, 0.12) : lightPaper ? pool[0] : lerpColor(bg, pool[0], 0.75),
      shadow: lerpColor(rich ? blue : darkest, '#000000', 0.45),
      skins: tinted
        ? dry.length > 0 ? dry : [contrastingColor(water, tints)]
        : rich
          ? ([[27, 66, 80], [25, 58, 68], [22, 48, 50], [18, 42, 32]] as const).map(([hue, s, l]) => rgbToHex(...hslToRgb(hue, s, l)))
          : [foam],
      tinted,
      brights: rich && suits.length > 0 ? suits : [ink],
    };

    const angle = (plan() < 0.5 ? -1 : 1) * (0.12 + plan() * 0.3);
    const periodX = POOL_LENGTH + END_DECK;
    const periodY = LANES * lane + SIDE_DECK;
    // Keep the decks near the picture's edge, so the water fills its middle.
    const deckX = (plan() < 0.5 ? -1 : 1) * (0.42 + plan() * 0.34);
    const deckY = (plan() < 0.5 ? -1 : 1) * (0.5 + plan() * 0.45);
    const [waveA, waveB, waveC] = [plan() * TAU, plan() * TAU, plan() * TAU];

    const reach = Math.hypot(width, height) / 2 / unit;
    const firstX = Math.floor((-reach - deckX) / periodX) - 1;
    const lastX = Math.ceil((reach - deckX) / periodX);
    const firstY = Math.floor((-reach - deckY) / periodY) - 1;
    const lastY = Math.ceil((reach - deckY) / periodY);
    const shows = pictureTest({ width, height }, { unit, angle });

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(angle);
    ctx.scale(unit, unit);
    ctx.fillStyle = colors.water;
    ctx.fillRect(-reach, -reach, reach * 2, reach * 2);

    // Everything on the pool floor is bent by the moving surface.
    const bend = 0.003 + ripples * 0.009;
    const bentX = (x: number, y: number) => x + bend * (Math.sin(y * 23 + x * 7 + waveA) + 0.6 * Math.sin(y * 41 - x * 11 + waveB));
    const bentY = (x: number, y: number) => y + bend * (Math.sin(x * 19 - y * 6 + waveC) + 0.6 * Math.sin(x * 37 + y * 9 + waveA));
    const step = 0.018;
    const steps = Math.ceil((reach * 2) / step);
    const bentLine = (at: number, along: 'x' | 'y', from = -reach, count = steps) => {
      let started = false;
      for (let i = 0; i <= count; i++) {
        const t = from + i * step;
        const [x, y] = along === 'x' ? [t, at] : [at, t];
        if (!shows(x, y, 0.1)) {
          started = false;
          continue;
        }
        if (!started) ctx.moveTo(bentX(x, y), bentY(x, y));
        else ctx.lineTo(bentX(x, y), bentY(x, y));
        started = true;
      }
    };
    const tile = lane / 4;
    ctx.strokeStyle = colors.tile;
    ctx.lineWidth = 0.0045;
    ctx.beginPath();
    for (let i = Math.ceil((-reach - deckX) / tile); i * tile + deckX < reach; i++) bentLine(i * tile + deckX, 'y');
    for (let i = Math.ceil((-reach - deckY) / tile); i * tile + deckY < reach; i++) bentLine(i * tile + deckY, 'x');
    ctx.stroke();

    const poolX = (col: number) => deckX + END_DECK / 2 + col * periodX;
    const poolY = (row: number) => deckY + SIDE_DECK / 2 + row * periodY;
    const eachLane = (draw: (left: number, middle: number, place: [number, number, number]) => void) => {
      for (let row = firstY; row <= lastY; row++) {
        for (let i = 0; i < LANES; i++) {
          const middle = poolY(row) + (i + 0.5) * lane;
          if (Math.abs(middle) > reach + lane) continue;
          for (let col = firstX; col <= lastX; col++) {
            if (poolX(col) > reach || poolX(col) + POOL_LENGTH < -reach) continue;
            draw(poolX(col), middle, [col, row, i]);
          }
        }
      }
    };

    ctx.strokeStyle = colors.mark;
    ctx.lineWidth = lane * 0.13;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    eachLane((left, middle) => {
      bentLine(middle, 'x', left + 0.16, Math.floor((POOL_LENGTH - 0.32) / step));
      for (const x of [left + 0.16, left + 0.16 + Math.floor((POOL_LENGTH - 0.32) / step) * step]) {
        bentLine(x, 'y', middle - lane * 0.22, Math.max(2, Math.round((lane * 0.44) / step)));
      }
    });
    ctx.stroke();

    // Light ripples: loose loops, thicker on the side that faces the sun.
    ctx.lineCap = 'round';
    ctx.strokeStyle = colors.light;
    const size = Math.ceil(reach * 2 * unit);
    for (const item of tossLayout(rippleRand, {
      width: size,
      height: size,
      granularity: size / unit,
      gap: 0.004,
      tiers: [
        { radius: 0.07, jitter: 0.25, fill: ripples * 0.85 },
        { radius: 0.034, jitter: 0.3, fill: ripples * 0.55 },
      ],
    })) {
      const [x, y, r] = [(item.x - size / 2) / unit, (item.y - size / 2) / unit, item.r / unit];
      if (!shows(x, y, r * 2)) continue;
      const [squash, wobble, open] = Array.from({ length: 3 }, item.rand);
      const start = -2.4 + (open - 0.5);
      const at = (t: number) => {
        const a = start + t;
        const rr = r * (1 + 0.2 * Math.sin(a * 3 + wobble * TAU));
        return [x + Math.cos(a) * rr * 1.15, y + Math.sin(a) * rr * (0.5 + squash * 0.25)] as const;
      };
      for (const [from, to, weight] of [[0, 5.2, 0.35], [0.5, 2.9, 0.8]]) {
        ctx.lineWidth = r * 0.17 * weight * (0.7 + ripples * 0.5);
        ctx.beginPath();
        for (let i = 0; i <= 22; i++) ctx.lineTo(...at(from + ((to - from) * i) / 22));
        ctx.stroke();
      }
    }

    // Swimmers, each lane in one direction.
    const body = lane * 0.42;
    const slots = Math.max(1, Math.round(POOL_LENGTH / (lane * 1.75 + 0.1)));
    const lookFor = (own: Rand): Look => {
      const [skin, cap, suit, trim, onePiece] = Array.from({ length: 5 }, own);
      const skinColor = pick(colors.skins, skin);
      const beside = (color: string) =>
        colors.tinted ? contrastingColor(skinColor, [color, ...colors.brights, colors.foam, colors.ink], 1.6) : color;
      const suitColor = beside(pick(colors.brights, suit));
      const others = withoutColor([...colors.brights, colors.foam], suitColor);
      return {
        skin: skinColor,
        cap: beside(pick(others, cap)),
        suit: suitColor,
        trim: contrastingColor(suitColor, [pick(others, trim), colors.foam, colors.ink], 1.4),
        onePiece: onePiece < 0.5,
      };
    };
    /** 1 when somebody leaves the left block, -1 for the right one, 0 for nobody. */
    const diverIn = (place: [number, number, number]) => {
      const [there, side] = Array.from({ length: 2 }, deckAt(...place, 5));
      return there < 0.1 + busy * 0.3 ? (side < 0.5 ? 1 : -1) : 0;
    };
    const STROKES: Stroke[] = ['crawl', 'crawl', 'back', 'breast', 'fly', 'board'];
    eachLane((left, middle, place) => {
      const [empty, way, laneStroke] = Array.from({ length: 3 }, laneAt(...place));
      const direction = way < 0.5 ? 1 : -1;
      for (let slot = 0; slot < slots; slot++) {
        const own = slotAt(...place, slot);
        const [there, dx, dy, kind, mixed, spin] = Array.from({ length: 6 }, own);
        const look = lookFor(own);
        if (empty < 0.17 || there > busy) continue;
        const space = POOL_LENGTH / slots;
        const x = left + (slot + 0.5 + (dx - 0.5) * 0.34) * space;
        if (!shows(x, middle, lane * 4)) continue;
        const diver = diverIn(place);
        if (diver !== 0 && (diver > 0 ? x - left : left + POOL_LENGTH - x) < body * 5) continue;
        ctx.save();
        ctx.translate(x, middle + (dy - 0.5) * lane * 0.12);
        ctx.scale(body * direction, body);
        if (kind < 0.11) {
          ctx.rotate((spin - 0.5) * 2.4);
          drawFloatRing(ctx, look, colors, mixed < 0.75);
        } else {
          const stroke = pick(STROKES, mixed < 0.45 ? laneStroke : spin);
          ctx.translate(0.5, 0);
          ctx.rotate((kind - 0.55) * 0.14);
          if (dy < 0.5) ctx.scale(1, -1);
          ctx.save();
          ctx.translate(-0.12, 0.3 * (dy < 0.5 ? -1 : 1));
          silhouette(ctx, stroke, lerpColor(colors.water, colors.shadow, 0.24));
          ctx.restore();
          drawWake(ctx, stroke, own, colors);
          drawSwimmer(ctx, stroke, look, colors);
        }
        ctx.restore();
      }
    });

    // Lane ropes: floats threaded on a cable that sways a little.
    const bead = 0.03;
    const ropeColors = rich
      ? [nearestHue(colors.brights, 8), colors.foam, contrastingColor(colors.water, withoutColor(colors.brights, nearestHue(colors.brights, 8)), 1.5)]
      : [colors.ink, colors.foam, colors.ink];
    const beads = Math.floor(POOL_LENGTH / bead);
    for (let row = firstY; row <= lastY; row++) {
      for (let i = 1; i < LANES; i++) {
        const y = poolY(row) + i * lane;
        if (Math.abs(y) > reach + 0.05) continue;
        for (let col = firstX; col <= lastX; col++) {
          const sway = laneAt(col, row, i, 7)() * TAU;
          const at = (x: number) => y + Math.sin(x * 5.5 + sway) * 0.007;
          const from = Math.max(0, Math.floor((-reach - poolX(col)) / bead));
          const to = Math.min(beads, Math.ceil((reach - poolX(col)) / bead));
          if (to <= from) continue;
          ctx.strokeStyle = lerpColor(colors.water, colors.shadow, 0.26);
          ctx.lineWidth = 0.02;
          ctx.beginPath();
          for (let b = from; b <= to; b++) {
            const x = poolX(col) + b * bead;
            if (shows(x, y, 0.2)) ctx.lineTo(bentX(x, at(x)) - 0.012, bentY(x, at(x)) + 0.035);
          }
          ctx.stroke();
          ropeColors.forEach((color, tone) => {
            ctx.fillStyle = color;
            ctx.beginPath();
            for (let b = from; b < to; b++) {
              const end = Math.min(b, beads - 1 - b);
              const own = end < 12 ? 0 : Math.floor(b / 4) % 2 === 0 ? 1 : 2;
              if (own !== tone) continue;
              const x = poolX(col) + (b + 0.5) * bead;
              if (!shows(x, y, 0.05)) continue;
              ctx.moveTo(x + bead * 0.44, at(x));
              ctx.ellipse(x, at(x), bead * 0.44, 0.0135, 0, 0, TAU);
            }
            ctx.fill();
          });
        }
      }
    }

    // The deck covers whatever reached past the pool walls.
    const edge = 0.034;
    const slab = SIDE_DECK / 3;
    const deckBand = (x: number, y: number, w: number, h: number) => {
      ctx.fillStyle = colors.coping;
      ctx.fillRect(x - edge, y - edge, w + edge * 2, h + edge * 2);
    };
    const each = (first: number, last: number, draw: (index: number) => void) => {
      for (let i = first; i <= last; i++) draw(i);
    };
    each(firstX, lastX + 1, (col) => deckBand(poolX(col) - END_DECK, -reach, END_DECK, reach * 2));
    each(firstY, lastY + 1, (row) => deckBand(-reach, poolY(row) - SIDE_DECK, reach * 2, SIDE_DECK));
    ctx.fillStyle = colors.deck;
    each(firstX, lastX + 1, (col) => ctx.fillRect(poolX(col) - END_DECK, -reach, END_DECK, reach * 2));
    each(firstY, lastY + 1, (row) => ctx.fillRect(-reach, poolY(row) - SIDE_DECK, reach * 2, SIDE_DECK));
    ctx.save();
    ctx.beginPath();
    each(firstX, lastX + 1, (col) => ctx.rect(poolX(col) - END_DECK, -reach, END_DECK, reach * 2));
    each(firstY, lastY + 1, (row) => ctx.rect(-reach, poolY(row) - SIDE_DECK, reach * 2, SIDE_DECK));
    ctx.clip();
    ctx.strokeStyle = colors.joint;
    ctx.lineWidth = 0.005;
    ctx.beginPath();
    for (let i = Math.floor((-reach - deckX) / slab); i * slab + deckX < reach; i++) {
      ctx.moveTo(i * slab + deckX, -reach);
      ctx.lineTo(i * slab + deckX, reach);
    }
    for (let i = Math.floor((-reach - deckY) / slab); i * slab + deckY < reach; i++) {
      ctx.moveTo(-reach, i * slab + deckY);
      ctx.lineTo(reach, i * slab + deckY);
    }
    ctx.stroke();
    ctx.restore();

    // Starting blocks on both walls, now and then with somebody leaving them.
    eachLane((left, middle, place) => {
      for (const side of [1, -1]) {
        const own = deckAt(...place, side);
        const lean = own();
        const look = lookFor(own);
        const wall = side > 0 ? left : left + POOL_LENGTH;
        if (!shows(wall, middle, lane * 3)) continue;
        const block = lane * 0.5;
        const color = pick(colors.brights, laneAt(place[0], place[1], 0, 3)());
        ctx.save();
        ctx.translate(wall, middle);
        ctx.scale(side, 1);
        ctx.fillStyle = withAlpha(colors.shadow, 0.28);
        ctx.fillRect(-block * 0.9 + 0.012, -block / 2 + 0.02, block, block);
        ctx.fillStyle = color;
        ctx.fillRect(-block * 0.95, -block / 2, block, block);
        ctx.fillStyle = contrastingColor(color, [colors.foam, colors.ink], 1.5);
        for (const x of [0.2, 0.42, 0.64]) ctx.fillRect(-block * 0.95 + block * x, -block * 0.36, block * 0.09, block * 0.72);
        if (diverIn(place) === side) {
          ctx.scale(body * 1.06, body * 1.06);
          ctx.save();
          ctx.beginPath();
          ctx.rect(0, -2, 6, 4);
          ctx.clip();
          ctx.translate(1.95, 0.42 * side);
          silhouette(ctx, 'dive', lerpColor(colors.water, colors.shadow, 0.3));
          ctx.restore();
          ctx.rotate((lean - 0.5) * 0.12);
          ctx.translate(1.75, 0);
          drawSwimmer(ctx, 'dive', look, colors);
        }
        ctx.restore();
      }
    });

    // Ladders, towels and life rings along the long sides.
    for (let row = firstY; row <= lastY + 1; row++) {
      for (let i = Math.floor((-reach - deckX) / 0.52); i * 0.52 + deckX < reach + 0.3; i++) {
        const own = deckAt(row, i, 77, 77);
        const [kind, dx, turn, shade] = Array.from({ length: 4 }, own);
        const look = lookFor(own);
        const x = i * 0.52 + deckX + 0.26;
        const y = poolY(row) - SIDE_DECK / 2;
        if (!shows(x, y, 0.4)) continue;
        const inPool = (((x - poolX(0)) % periodX) + periodX) % periodX;
        ctx.save();
        ctx.translate(x + (dx - 0.5) * 0.12, y);
        if (kind < 0.55) {
          ctx.rotate((turn - 0.5) * 0.7);
          const [w, h] = [0.3, 0.13];
          ctx.fillStyle = withAlpha(colors.shadow, 0.22);
          ctx.fillRect(-w / 2 + 0.01, -h / 2 + 0.014, w, h);
          ctx.fillStyle = look.suit;
          ctx.fillRect(-w / 2, -h / 2, w, h);
          ctx.fillStyle = look.trim;
          for (let s = 0; s < 4; s++) ctx.fillRect(-w / 2 + 0.03 + s * 0.07, -h / 2, 0.028, h);
        } else if (kind < 0.8) {
          const r = 0.085;
          ctx.lineWidth = 0.045;
          ctx.lineCap = 'butt';
          ctx.strokeStyle = withAlpha(colors.shadow, 0.25);
          ctx.beginPath();
          ctx.arc(0.012, 0.018, r - 0.022, 0, TAU);
          ctx.stroke();
          for (let s = 0; s < 8; s++) {
            ctx.strokeStyle = s % 2 === 0 ? pick(colors.brights, shade) : colors.foam;
            ctx.beginPath();
            ctx.arc(0, 0, r - 0.022, turn + (s / 8) * TAU, turn + ((s + 1) / 8) * TAU);
            ctx.stroke();
          }
        } else {
          for (const side of [-1, 1]) {
            disc(ctx, side * 0.028 + 0.005, 0.008 + side * 0.012, 0.02, 0.046, withAlpha(colors.shadow, 0.25));
            disc(ctx, side * 0.028, side * 0.012, 0.02, 0.046, look.suit);
            limb(ctx, [[side * 0.028 - 0.012, side * 0.012 + 0.006], [side * 0.028, side * 0.012 - 0.018], [side * 0.028 + 0.012, side * 0.012 + 0.006]], 0.007, look.trim);
          }
        }
        ctx.restore();
        if (shade < 0.4 && inPool > 0.3 && inPool < POOL_LENGTH - 0.3) {
          for (const side of [-1, 1]) {
            const wall = y + side * (SIDE_DECK / 2 + edge);
            for (const rail of [-0.045, 0.045]) {
              limb(ctx, [[x + rail, wall - side * 0.075], [x + rail, wall + side * 0.05]], 0.013, colors.ink);
              limb(ctx, [[x + rail - 0.003, wall - side * 0.075], [x + rail - 0.003, wall + side * 0.05]], 0.005, colors.foam);
            }
            limb(ctx, [[x - 0.045, wall + side * 0.05], [x + 0.045, wall + side * 0.05]], 0.012, colors.ink);
          }
        }
      }
    }
    ctx.restore();
  },
};
