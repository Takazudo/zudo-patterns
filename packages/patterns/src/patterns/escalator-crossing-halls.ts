import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'escalatorSize', label: 'Escalator Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crossings', label: 'Crossings', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'crowd', label: 'Crowd', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const modulo = (value: number, by: number) => ((value % by) + by) % by;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

// ── Shapes ──────────────────────────────────────────────────────────────────

function shape(ctx: Ctx, color: string | CanvasGradient, trace: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace();
  ctx.fill();
}

function disc(ctx: Ctx, color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
  shape(ctx, color, () => ctx.ellipse(x, y, rx, ry, turn, 0, TAU));
}

function box(ctx: Ctx, color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  shape(ctx, color, () => ctx.roundRect(x, y, w, h, r));
}

function poly(ctx: Ctx, color: string | CanvasGradient, points: readonly Dot[]) {
  shape(ctx, color, () => points.forEach(([x, y]) => ctx.lineTo(x, y)));
}

function line(ctx: Ctx, color: string | CanvasGradient, width: number, trace: () => void, cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
}

function placed(ctx: Ctx, x: number, y: number, scale: number, draw: () => void, turn = 0, flip = 1) {
  ctx.save();
  ctx.translate(x, y);
  if (turn !== 0) ctx.rotate(turn);
  ctx.scale(scale * flip, scale);
  draw();
  ctx.restore();
}

interface Kit {
  ink: string;
  pale: string;
  wall: string;
  tread: string;
  riser: string;
  groove: string;
  edge: string;
  rubber: string;
  glass: string;
  steel: string;
  lamp: string;
  leaf: string;
  wood: string;
  coat: string;
  skins: readonly string[];
  brights: readonly string[];
}

const bright = (kit: Kit, index: number) => kit.brights[modulo(Math.floor(index), kit.brights.length)];

// ── One slanted view for everything: x to the right, y into the hall, z up ──

const DEEP_X = 0.34;
const DEEP_Y = 0.34;
const flat = (x: number, y: number, z: number): [number, number] => [x + y * DEEP_X, -z - y * DEEP_Y];

// ── Who rides. Feet at (0, 0), about 1 high, looking to the right. ──────────

interface Look { skin: string; top: string; legs: string; hair: string; extra: string; other: string; }

function person(ctx: Ctx, kit: Kit, look: Look, { arm = 0, dress = false, hat = 0 }: { arm?: number; dress?: boolean; hat?: number } = {}) {
  line(ctx, look.legs, 0.1, () => { ctx.moveTo(-0.06, -0.42); ctx.lineTo(-0.08, -0.05); ctx.moveTo(0.05, -0.42); ctx.lineTo(0.07, -0.05); });
  line(ctx, kit.ink, 0.075, () => { ctx.moveTo(-0.08, -0.035); ctx.lineTo(-0.01, -0.035); ctx.moveTo(0.07, -0.035); ctx.lineTo(0.14, -0.035); });
  shape(ctx, look.top, () => { ctx.moveTo(-0.11, -0.76); ctx.quadraticCurveTo(0, -0.81, 0.1, -0.76); ctx.lineTo(dress ? 0.19 : 0.13, dress ? -0.26 : -0.38); ctx.lineTo(dress ? -0.19 : -0.14, dress ? -0.26 : -0.38); });
  shape(ctx, withAlpha(kit.ink, 0.16), () => { ctx.moveTo(-0.11, -0.76); ctx.lineTo(-0.04, -0.78); ctx.lineTo(dress ? -0.08 : -0.06, dress ? -0.26 : -0.38); ctx.lineTo(dress ? -0.19 : -0.14, dress ? -0.26 : -0.38); });
  const hand: Dot = arm === 0 ? [0.27, -0.5] : arm === 1 ? [0.24, -0.88] : arm === 2 ? [0.02, -0.38] : [0.26, -0.62];
  line(ctx, lerpColor(look.top, kit.ink, 0.12), 0.075, () => { ctx.moveTo(0.0, -0.7); ctx.quadraticCurveTo(arm === 2 ? -0.02 : 0.06, -0.52, ...hand); });
  disc(ctx, look.skin, ...hand, 0.042);
  box(ctx, look.skin, -0.03, -0.84, 0.07, 0.1);
  disc(ctx, look.skin, 0.02, -0.92, 0.1, 0.11);
  shape(ctx, look.hair, () => { ctx.arc(-0.005, -0.935, 0.112, Math.PI * 0.62, Math.PI * 1.88); });
  if (hat === 1) { box(ctx, look.extra, -0.17, -1.0, 0.36, 0.035, 0.015); box(ctx, look.extra, -0.095, -1.12, 0.2, 0.13, 0.04); }
  if (hat === 2) { shape(ctx, look.extra, () => ctx.arc(0.0, -0.96, 0.115, Math.PI, 0)); disc(ctx, kit.pale, 0, -1.09, 0.04); }
  if (hat === 3) disc(ctx, look.hair, -0.1, -1.0, 0.065);
  if (hat === 4) shape(ctx, look.hair, () => { ctx.moveTo(-0.02, -1.04); ctx.quadraticCurveTo(-0.24, -0.96, -0.17, -0.66); ctx.lineTo(-0.06, -0.72); ctx.lineTo(-0.02, -0.9); });
}

function dog(ctx: Ctx, kit: Kit, color: string) {
  line(ctx, color, 0.055, () => { for (const x of [-0.13, -0.07, 0.09, 0.14]) { ctx.moveTo(x, -0.18); ctx.lineTo(x, -0.02); } });
  box(ctx, color, -0.19, -0.29, 0.4, 0.15, 0.07);
  line(ctx, color, 0.045, () => { ctx.moveTo(-0.18, -0.25); ctx.quadraticCurveTo(-0.27, -0.3, -0.26, -0.4); });
  disc(ctx, color, 0.22, -0.36, 0.09, 0.08);
  box(ctx, color, 0.22, -0.38, 0.14, 0.075, 0.03);
  poly(ctx, lerpColor(color, kit.ink, 0.4), [[0.12, -0.42], [0.19, -0.43], [0.15, -0.27]]);
  disc(ctx, kit.ink, 0.36, -0.36, 0.022);
  line(ctx, bright(kit, 1), 0.03, () => { ctx.moveTo(0.13, -0.27); ctx.lineTo(0.18, -0.2); });
}

type Rider = (ctx: Ctx, kit: Kit, look: Look, slope: number) => void;

const RIDERS: readonly Rider[] = [
  // With a suitcase
  (ctx, kit, look) => { box(ctx, look.extra, -0.42, -0.32, 0.2, 0.3, 0.03); line(ctx, kit.steel, 0.025, () => { ctx.moveTo(-0.36, -0.32); ctx.lineTo(-0.36, -0.48); ctx.lineTo(-0.27, -0.48); ctx.lineTo(-0.27, -0.32); }); line(ctx, kit.pale, 0.025, () => { ctx.moveTo(-0.42, -0.22); ctx.lineTo(-0.22, -0.22); ctx.moveTo(-0.42, -0.12); ctx.lineTo(-0.22, -0.12); }, 'butt'); person(ctx, kit, look, { arm: 0, hat: 1 }); },
  // Handbag and a bun
  (ctx, kit, look) => { person(ctx, kit, look, { arm: 2, dress: true, hat: 3 }); line(ctx, look.extra, 0.025, () => { ctx.moveTo(-0.06, -0.38); ctx.lineTo(0.02, -0.5); ctx.lineTo(0.1, -0.38); }); box(ctx, look.extra, -0.09, -0.39, 0.22, 0.16, 0.03); },
  // Child with a balloon
  (ctx, kit, look) => { ctx.save(); ctx.scale(0.7, 0.7); line(ctx, kit.ink, 0.016, () => { ctx.moveTo(0.24, -0.88); ctx.quadraticCurveTo(0.4, -1.2, 0.3, -1.5); }); disc(ctx, look.extra, 0.3, -1.72, 0.21, 0.25); disc(ctx, withAlpha(kit.pale, 0.6), 0.23, -1.82, 0.05, 0.08, 0.4); person(ctx, kit, look, { arm: 1, hat: 2 }); ctx.restore(); },
  // With a dog on a lead
  (ctx, kit, look, slope) => { placed(ctx, 0.42, -0.42 * slope, 1, () => dog(ctx, kit, kit.coat)); line(ctx, look.extra, 0.02, () => { ctx.moveTo(0.27, -0.5); ctx.quadraticCurveTo(0.4, -0.5, 0.56, -0.42 * slope - 0.24); }); person(ctx, kit, look, { arm: 0 }); },
  // Reading the news
  (ctx, kit, look) => { person(ctx, kit, look, { arm: 3 }); poly(ctx, kit.pale, [[0.2, -0.82], [0.44, -0.78], [0.44, -0.48], [0.2, -0.52]]); line(ctx, withAlpha(kit.ink, 0.55), 0.016, () => { for (const y of [-0.74, -0.68, -0.62, -0.56]) { ctx.moveTo(0.23, y); ctx.lineTo(0.41, y + 0.03); } }); },
  // Cello on the back
  (ctx, kit, look) => { placed(ctx, -0.22, -0.1, 1, () => { shape(ctx, look.extra, () => { ctx.moveTo(-0.03, -1.12); ctx.lineTo(0.05, -1.12); ctx.lineTo(0.06, -0.86); ctx.bezierCurveTo(0.24, -0.8, 0.06, -0.58, 0.14, -0.5); ctx.bezierCurveTo(0.32, -0.34, 0.22, 0.02, 0.01, 0.02); ctx.bezierCurveTo(-0.2, 0.02, -0.3, -0.34, -0.12, -0.5); ctx.bezierCurveTo(-0.04, -0.58, -0.22, -0.8, -0.04, -0.86); }); line(ctx, withAlpha(kit.ink, 0.35), 0.02, () => { ctx.moveTo(0.01, -0.84); ctx.lineTo(0.01, -0.06); }); }, 0.16); person(ctx, kit, look, { arm: 0 }); },
  // The very long scarf
  (ctx, kit, look, slope) => {
    person(ctx, kit, look, { arm: 2, hat: 2 });
    const at = (t: number): Dot => [-0.04 - t * 2.3, -0.76 + (t * 2.3) * slope * 0.96 + Math.sin(t * 13) * 0.07 * (0.3 + t)];
    line(ctx, look.extra, 0.15, () => { for (let k = 0; k <= 30; k++) ctx.lineTo(...at(k / 30)); }, 'butt');
    line(ctx, kit.pale, 0.15, () => { for (let k = 1; k < 15; k++) { ctx.moveTo(...at(k / 15)); ctx.lineTo(...at(k / 15 + 0.024)); } }, 'butt');
    line(ctx, look.extra, 0.03, () => { const [x, y] = at(1); for (const d of [-0.05, 0, 0.05]) { ctx.moveTo(x, y + d); ctx.lineTo(x - 0.1, y + d + 0.05); } });
    line(ctx, look.extra, 0.13, () => { ctx.moveTo(-0.08, -0.79); ctx.lineTo(0.08, -0.77); });
  },
  // Skateboard under the arm
  (ctx, kit, look) => { person(ctx, kit, look, { arm: 2, hat: 2 }); placed(ctx, 0.02, -0.46, 1, () => { box(ctx, look.extra, -0.05, -0.32, 0.1, 0.64, 0.05); for (const y of [-0.2, 0.2]) disc(ctx, kit.pale, 0.08, y, 0.035); }, 0.18); },
  // Umbrella, just in case
  (ctx, kit, look) => { person(ctx, kit, look, { arm: 1, dress: true, hat: 4 }); line(ctx, kit.ink, 0.024, () => { ctx.moveTo(0.24, -0.8); ctx.lineTo(0.24, -1.42); }); shape(ctx, look.extra, () => { ctx.arc(0.24, -1.24, 0.38, Math.PI, 0); for (const k of [0.75, 0.25, -0.25, -0.75]) ctx.quadraticCurveTo(0.24 + (k + 0.01) * 0.38, -1.31, 0.24 + (k - 0.25) * 0.38, -1.24); }); line(ctx, withAlpha(kit.ink, 0.3), 0.016, () => { ctx.moveTo(0.24, -1.62); ctx.quadraticCurveTo(0.08, -1.46, 0.05, -1.25); ctx.moveTo(0.24, -1.62); ctx.quadraticCurveTo(0.4, -1.46, 0.43, -1.25); }); },
  // Shopping trolley bag
  (ctx, kit, look) => { box(ctx, look.extra, -0.45, -0.44, 0.24, 0.36, 0.04); box(ctx, look.other, -0.45, -0.3, 0.24, 0.06); disc(ctx, kit.ink, -0.33, -0.05, 0.05); line(ctx, kit.steel, 0.025, () => { ctx.moveTo(-0.22, -0.44); ctx.lineTo(-0.1, -0.56); }); for (const [x, y] of [[-0.4, -0.5], [-0.32, -0.55], [-0.27, -0.49]]) disc(ctx, kit.leaf, x, y, 0.05, 0.075); person(ctx, kit, look, { arm: 0, dress: true, hat: 1 }); },
  // Painter with a big picture
  (ctx, kit, look) => { person(ctx, kit, look, { arm: 3 }); box(ctx, kit.wood, 0.02, -0.86, 0.52, 0.68); box(ctx, kit.pale, 0.06, -0.82, 0.44, 0.6); disc(ctx, look.extra, 0.2, -0.64, 0.1); poly(ctx, look.other, [[0.06, -0.22], [0.28, -0.52], [0.5, -0.22]]); disc(ctx, look.skin, 0.03, -0.5, 0.045); },
  // Tower of parcels
  (ctx, kit, look) => { person(ctx, kit, look, { arm: 3, hat: 3 }); for (const [i, [x, y, w, h]] of [[0.12, -0.72, 0.36, 0.2], [0.15, -0.88, 0.28, 0.16], [0.17, -1.08, 0.24, 0.2], [0.22, -1.2, 0.15, 0.12]].entries()) { box(ctx, i % 2 ? look.extra : look.other, x, y, w, h, 0.012); line(ctx, kit.pale, 0.024, () => { ctx.moveTo(x + w / 2, y); ctx.lineTo(x + w / 2, y + h); }, 'butt'); } },
  // Backpack
  (ctx, kit, look) => { box(ctx, look.extra, -0.33, -0.84, 0.24, 0.42, 0.08); box(ctx, look.other, -0.35, -0.94, 0.27, 0.1, 0.05); box(ctx, lerpColor(look.extra, kit.ink, 0.25), -0.36, -0.62, 0.1, 0.16, 0.03); person(ctx, kit, look, { arm: 0 }); },
  // Potted palm
  (ctx, kit, look) => { person(ctx, kit, look, { arm: 3, hat: 1 }); poly(ctx, look.extra, [[0.18, -0.68], [0.42, -0.68], [0.38, -0.46], [0.22, -0.46]]); line(ctx, kit.leaf, 0.05, () => { for (const [x, y] of [[-0.02, -0.98], [0.1, -1.18], [0.3, -1.28], [0.5, -1.18], [0.62, -0.96]]) { ctx.moveTo(0.3, -0.68); ctx.quadraticCurveTo(0.3 + (x - 0.3) * 0.3, y, x, y); } }); },
  // Cook with a cake
  (ctx, kit, look) => { person(ctx, kit, { ...look, top: kit.pale }, { arm: 3 }); shape(ctx, kit.pale, () => { ctx.moveTo(-0.09, -1.0); ctx.bezierCurveTo(-0.26, -1.3, 0.3, -1.3, 0.13, -1.0); }); box(ctx, kit.steel, 0.12, -0.62, 0.42, 0.03, 0.01); box(ctx, look.extra, 0.17, -0.74, 0.32, 0.12, 0.02); box(ctx, kit.pale, 0.17, -0.76, 0.32, 0.045, 0.02); box(ctx, look.other, 0.23, -0.86, 0.2, 0.1, 0.02); disc(ctx, bright(kit, 0), 0.33, -0.89, 0.035); },
  // Surfboard
  (ctx, kit, look) => { shape(ctx, look.extra, () => { ctx.moveTo(-0.24, -1.5); ctx.bezierCurveTo(-0.02, -1.16, -0.02, -0.4, -0.2, -0.04); ctx.lineTo(-0.28, -0.04); ctx.bezierCurveTo(-0.46, -0.4, -0.46, -1.16, -0.24, -1.5); }); line(ctx, kit.pale, 0.04, () => { ctx.moveTo(-0.24, -1.4); ctx.lineTo(-0.24, -0.08); }); person(ctx, kit, look, { arm: 0, hat: 4 }); },
  // Parent and child, hand in hand
  (ctx, kit, look, slope) => { placed(ctx, -0.36, 0.36 * slope, 0.62, () => person(ctx, kit, { ...look, top: look.extra, legs: look.top }, { arm: 1, dress: true, hat: 3 })); person(ctx, kit, look, { arm: 2 }); },
  // Trumpet player
  (ctx, kit, look) => { person(ctx, kit, look, { arm: 3, hat: 1 }); line(ctx, kit.lamp, 0.035, () => { ctx.moveTo(0.12, -0.88); ctx.lineTo(0.5, -0.92); }); poly(ctx, kit.lamp, [[0.46, -0.94], [0.62, -1.04], [0.62, -0.82], [0.46, -0.9]]); line(ctx, kit.lamp, 0.03, () => ctx.ellipse(0.31, -0.84, 0.09, 0.05, 0, 0, TAU)); },
];

/** The scarf is so long that one on some of the flights is enough. */
const SCARF = 6;

// ── Sizes in lattice units ──────────────────────────────────────────────────

/** From landing to landing */
const WIDE = 1.5;
const HIGH = 0.62;
/** Half a landing */
const LANDING = 0.27;
/** Width of a flight, into the hall */
const LANE = 0.42;
const STEPS = 12;
const PANEL = 0.17;
/** How far the second set of flights stands behind the first */
const BEHIND = 1.12;

// scheme-mode: semantic — a quiet mix of the lightest or darkest colour is the hall, the bright ones clad the flights and dress the people
export const escalatorCrossingHalls: PatternGenerator = {
  name: 'escalator-crossing-halls',
  displayName: 'Escalator Crossing Halls',
  description:
    'Tall halls with escalators that cross in every direction, ribbed steps, long handrails, striped floors and round lamps, and riders with suitcases, dogs, balloons, a cello and a very long scarf. Station, mall, city, crowd.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const escalatorSize = getParam(options, paramDefs, 'escalatorSize');
    const crossings = getParam(options, paramDefs, 'crossings');
    const crowd = getParam(options, paramDefs, 'crowd');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = (Math.min(width, height) / granularity) * 0.43 * escalatorSize;
    const place = forkPlaces(rand);
    const scene = rolls(place(90), 8);
    const inPicture = pictureTest({ width, height }, { unit });
    const px = 1 / unit;

    // ── Colours ──
    const light = (color: string) => contrastRatio(color, '#000000');
    const byLight = [bg, ...fgColors].sort((p, q) => light(q) - light(p));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = byLight.filter((color) => color !== pale && color !== ink);
    const plain = found.length === 0;
    const colors = plain ? [0.3, 0.5, 0.7].map((t) => lerpColor(ink, pale, t)) : found;
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const warmth = hasWarmth(colors);
    const blue = nearestHue(colors, 215);
    const wall = night ? lerpColor(ink, blue, 0.16) : lerpColor(pale, blue, 0.1);
    const apart = (a: string, b: string) => Math.hypot(...hexToRgb(a).map((part, i) => part - hexToRgb(b)[i]));
    const strong = colors.filter((color) => apart(color, wall) > 90);
    const gold = plain ? pale : nearestHue(colors, 44);
    const kitAt = (far: number): Kit => {
      const haze = (color: string) => lerpColor(color, wall, far);
      return {
        ink: haze(ink),
        pale: haze(pale),
        wall,
        tread: haze(lerpColor(pale, ink, night ? 0.36 : 0.2)),
        riser: haze(lerpColor(pale, ink, night ? 0.6 : 0.46)),
        groove: haze(lerpColor(pale, ink, night ? 0.56 : 0.42)),
        edge: haze(gold),
        rubber: haze(night && !plain ? lerpColor(ink, '#000000', 0.2) : ink),
        glass: haze(lerpColor(pale, blue, 0.3)),
        steel: haze(lerpColor(pale, ink, 0.4)),
        lamp: haze(lerpColor(gold, pale, 0.25)),
        leaf: haze(nearestHue(colors, 130)),
        wood: haze(warmth ? lerpColor(nearestHue(colors, 28), ink, 0.35) : lerpColor(pale, ink, 0.55)),
        coat: haze(warmth ? lerpColor(nearestHue(colors, 26), ink, 0.45) : lerpColor(pale, ink, 0.6)),
        skins: (warmth ? ['#e0ac84', '#a86f48', '#f0c8a4', '#7a4a30'] : [lerpColor(pale, ink, 0.1), lerpColor(pale, ink, 0.36)]).map(haze),
        brights: (strong.length > 0 ? strong : [lerpColor(ink, pale, 0.45)]).map(haze),
      };
    };
    const [front, back, far] = [kitAt(0), kitAt(0.24), kitAt(0.68)];

    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const origin: Dot = [(scene[0] - 0.5) * WIDE * 2, (scene[1] - 0.5) * HIGH * 2];
    const thin = (w: number) => Math.max(w, px * 0.7);
    const facing = scene[2] < 0.5 ? 0 : 1;

    // ── The far wall: tall arched windows and lamps between them ──
    const bay = 0.75;
    for (let r = Math.floor(-halfH / (HIGH * 2)) - 1; r * HIGH * 2 < halfH + 1.4; r++) for (let c = Math.floor(-halfW / bay) - 1; c * bay < halfW + bay; c++) {
      const [x, y] = [(c + 0.5) * bay + modulo(origin[0], bay), r * HIGH * 2 + origin[1]];
      if (!inPicture(x, y, 0.9)) continue;
      box(ctx, lerpColor(wall, night ? pale : ink, 0.07), x - 0.25, y - 0.86, 0.5, 0.86, [0.25, 0.25, 0, 0]);
      box(ctx, lerpColor(wall, night ? gold : pale, night ? 0.22 : 0.7), x - 0.21, y - 0.82, 0.42, 0.8, [0.21, 0.21, 0, 0]);
      line(ctx, lerpColor(wall, night ? pale : ink, 0.09), 0.018, () => { ctx.moveTo(x, y - 0.82); ctx.lineTo(x, y); for (const dy of [0.2, 0.41, 0.61]) { ctx.moveTo(x - 0.21, y - dy); ctx.lineTo(x + 0.21, y - dy); } }, 'butt');
      box(ctx, lerpColor(wall, night ? pale : ink, 0.1), x - bay / 2, y + 0.02, bay + 0.01, 0.045);
      box(ctx, lerpColor(wall, night ? pale : ink, 0.05), x - bay / 2, y + 0.075, bay + 0.01, 0.22);
    }

    // ── What stands in the hall ──
    interface Flight { x0: number; z0: number; y: number; way: 1 | -1; hue: string; trim: string; own: number[]; key: number[]; }
    interface Item { x: number; z: number; draw: (later: readonly Item[]) => void; shadow?: () => void; at: Dot; }
    const trace = (points: readonly Dot[]) => { points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y))); ctx.closePath(); };
    const RUN = WIDE - LANDING * 2;

    /** Colours of one rider: clothes that never look like skin. */
    const lookOf = (kit: Kit, seat: Rand): Look => {
      const own = rolls(seat, 6);
      const skin = pick(kit.skins, own[0]);
      const wear = (n: number) => contrastingColor(skin, [0, 1, 2, 3].map((k) => bright(kit, own[1] * 11 + n + k)).concat(kit.ink, kit.pale), 1.5);
      const top = wear(0);
      return { skin, top, legs: own[2] < 0.6 ? kit.ink : wear(2), hair: own[3] < 0.5 ? kit.ink : own[3] < 0.8 ? kit.coat : bright(kit, own[1] * 11 + 4), extra: contrastingColor(top, [bright(kit, own[4] * 9), bright(kit, own[4] * 9 + 1), kit.pale], 1.3), other: bright(kit, own[4] * 9 + 2) };
    };

    /** The outline of a flight, for its shadow and for shadows on it. */
    const flightShape = ({ x0, z0, y, way }: Flight): Dot[] => {
      const x1 = x0 + way * RUN;
      return [flat(x0, y, z0 - 0.12), flat(x0, y, z0 + PANEL), flat(x0, y + LANE, z0 + PANEL), flat(x1, y + LANE, z0 + HIGH + PANEL), flat(x1, y, z0 + HIGH + PANEL), flat(x1, y, z0 + HIGH - 0.12)];
    };

    const drawFlight = (kit: Kit, flight: Flight, later: readonly Item[]) => {
      const { x0, z0, y, way, hue, trim, own, key } = flight;
      const [w, h] = [RUN / STEPS, HIGH / STEPS];
      const up = HIGH / RUN;
      const on = (s: number, dy: number, dz: number) => flat(x0 + way * RUN * s, y + dy, z0 + HIGH * s + dz);
      const rail = (dy: number) => {
        const [ax, ay] = on(0, dy, PANEL);
        const [bx, by] = on(1, dy, PANEL);
        const r = 0.052;
        // The band comes out of the floor, bends round and runs along the slope
        ctx.moveTo(ax - way * 0.02, ay + PANEL * 0.75);
        ctx.quadraticCurveTo(ax - way * (0.075 + r), ay + PANEL * 0.62, ax - way * (0.065 + r * 0.6), ay + r * 0.5);
        ctx.quadraticCurveTo(ax - way * 0.06, ay, ax, ay);
        ctx.lineTo(bx, by);
        ctx.quadraticCurveTo(bx + way * 0.1, by, bx + way * (0.065 + r * 0.6), by + r * 0.9);
        ctx.quadraticCurveTo(bx + way * (0.07 + r * 0.4), by + PANEL * 0.7, bx + way * 0.01, by + PANEL * 0.75);
      };
      // Far side
      shape(ctx, lerpColor(kit.glass, hue, 0.42), () => trace([on(0, LANE, 0), on(0, LANE, PANEL), on(1, LANE, PANEL), on(1, LANE, 0)]));
      line(ctx, kit.rubber, 0.03, () => rail(LANE));
      // Steps, always from left to right, so that each one covers the one behind it
      shape(ctx, kit.riser, () => trace([on(0, 0, -0.02), on(0, LANE, 0), on(1, LANE, 0), on(1, 0, -0.02)]));
      for (let k = 0; k < STEPS; k++) {
        const i = way > 0 ? k : STEPS - 1 - k;
        const [left, z] = [x0 + (way > 0 ? i * w : -(i + 1) * w), z0 + (i + 0.55) * h];
        const [a, b] = [y + 0.02, y + LANE - 0.02];
        if (way < 0) poly(ctx, kit.riser, [flat(left + w, a, z), flat(left + w, b, z), flat(left + w, b, z - h), flat(left + w, a, z - h)]);
        poly(ctx, kit.tread, [flat(left, a, z), flat(left + w, a, z), flat(left + w, b, z), flat(left, b, z)]);
        line(ctx, kit.groove, thin(0.0045), () => { for (let g = 1; g < 7; g++) { const gy = mix(a, b, g / 7); ctx.moveTo(...flat(left + 0.004, gy, z)); ctx.lineTo(...flat(left + w - 0.004, gy, z)); } }, 'butt');
        const nose = way > 0 ? left + 0.006 : left + w - 0.006;
        line(ctx, kit.edge, thin(0.0085), () => { ctx.moveTo(...flat(nose, a, z)); ctx.lineTo(...flat(nose, b, z)); }, 'butt');
      }
      // Riders, the far lane before the near one
      const upward = own[0] < 0.5;
      const seat = place(20, ...key);
      const slots = Array.from({ length: 5 }, (_, k) => ({ s: (k * 2.3 + 1.2 + seat() * 1.1) / STEPS, lane: seat(), show: seat(), kind: seat(), own: k }));
      for (const slot of slots.sort((p, q) => q.lane - p.lane)) {
        const dealt = modulo(Math.floor(slot.kind * 6) + slot.own * 6 + key[1] * 5 + key[2] * 7, RIDERS.length);
        const kind = dealt === SCARF && own[4] < 0.35 ? Math.floor(own[5] * SCARF) : dealt;
        const look = lookOf(kit, place(21, ...key, slot.own));
        if (slot.show > crowd * 0.92) continue;
        const i = Math.min(STEPS - 1, Math.floor(slot.s * STEPS));
        const [fx, fy] = flat(x0 + way * (i + 0.5) * w, y + mix(0.1, LANE - 0.09, slot.lane), z0 + (i + 0.55) * h);
        disc(ctx, withAlpha(kit.ink, 0.26), fx, fy, 0.042, 0.013);
        const face = upward ? way : -way;
        placed(ctx, fx, fy, 0.265, () => RIDERS[kind](ctx, kit, look, upward ? up : -up), 0, face);
      }
      // Shadows of the flights above
      const shadows = later.filter((item) => item.shadow && Math.abs(item.at[0] - (x0 + (way * RUN) / 2 + y * DEEP_X)) < 1.5 && Math.abs(item.at[1] - (-z0 - HIGH / 2 - y * DEEP_Y)) < 1.3);
      const cast = () => {
        if (shadows.length === 0) return;
        ctx.save();
        ctx.beginPath();
        trace(flightShape(flight));
        ctx.clip();
        ctx.translate(0.05, 0.16);
        shape(ctx, withAlpha(ink, night ? 0.42 : 0.3), () => shadows.forEach(({ shadow }) => shadow!()));
        ctx.restore();
      };
      // Near side: cladding, glass and handrail
      shape(ctx, hue, () => trace([on(0, 0, 0.022), on(1, 0, 0.022), on(1, 0, -0.12), on(0, 0, -0.12)]));
      shape(ctx, trim, () => trace([on(0, 0, -0.052), on(1, 0, -0.052), on(1, 0, -0.078), on(0, 0, -0.078)]));
      shape(ctx, withAlpha(ink, 0.24), () => trace([on(0, 0, -0.098), on(1, 0, -0.098), on(1, 0, -0.12), on(0, 0, -0.12)]));
      if (own[1] < 0.6) for (let k = 0; k < 9; k++) { const [lx, ly] = on((k + 0.5) / 9, 0, -0.018); disc(ctx, kit.lamp, lx, ly, 0.011); }
      shape(ctx, withAlpha(kit.glass, 0.24), () => trace([on(0, 0, 0.022), on(0, 0, PANEL), on(1, 0, PANEL), on(1, 0, 0.022)]));
      shape(ctx, withAlpha(kit.pale, 0.3), () => { for (const s of [0.1, 0.14, 0.44, 0.76, 0.8]) trace([on(s, 0, 0.022), on(s + 0.05, 0, PANEL), on(s + 0.075, 0, PANEL), on(s + 0.025, 0, 0.022)]); });
      line(ctx, kit.steel, thin(0.007), () => { for (let k = 0; k <= 4; k++) { ctx.moveTo(...on(k / 4, 0, 0.02)); ctx.lineTo(...on(k / 4, 0, PANEL)); } }, 'butt');
      cast();
      line(ctx, kit.rubber, 0.036, () => rail(0));
      line(ctx, lerpColor(kit.rubber, kit.pale, 0.42), thin(0.007), () => { const [ax, ay] = on(0.02, 0, PANEL); const [bx, by] = on(0.98, 0, PANEL); ctx.moveTo(ax, ay - 0.007); ctx.lineTo(bx, by - 0.007); });
    };

    /** A flight that climbs into the hall, seen from the front. */
    const drawAway = (kit: Kit, x: number, z0: number, y0: number, y1: number, hue: string, trim: string, key: number[]) => {
      const [a, b] = [x - LANE / 2, x + LANE / 2];
      const on = (s: number, dx: number, dz: number) => flat(dx, mix(y0, y1, s), z0 + HIGH * s + dz);
      shape(ctx, lerpColor(hue, kit.ink, 0.12), () => trace([on(0, a, PANEL), on(1, a, PANEL), on(1, a, 0), on(0, a, 0)]));
      const steps = STEPS;
      const seat = place(22, ...key);
      const people = Array.from({ length: 3 }, (_, k) => ({ at: 1 + Math.floor((k + seat() * 0.8) * (steps / 3)), dx: seat(), show: seat(), kind: seat(), k }));
      for (let i = steps - 1; i >= 0; i--) {
        const [s0, z] = [i / steps, z0 + ((i + 1) * HIGH) / steps];
        const [ya, yb] = [mix(y0, y1, s0), mix(y0, y1, (i + 1) / steps)];
        poly(ctx, kit.tread, [flat(a, ya, z), flat(b, ya, z), flat(b, yb, z), flat(a, yb, z)]);
        poly(ctx, kit.riser, [flat(a, ya, z), flat(b, ya, z), flat(b, ya, z - HIGH / steps), flat(a, ya, z - HIGH / steps)]);
        line(ctx, kit.groove, thin(0.0045), () => { for (let g = 1; g < 10; g++) { const gx = mix(a, b, g / 10); ctx.moveTo(...flat(gx, ya, z - HIGH / steps)); ctx.lineTo(...flat(gx, ya, z)); ctx.lineTo(...flat(gx, yb, z)); } }, 'butt');
        line(ctx, kit.edge, thin(0.0085), () => { ctx.moveTo(...flat(a, ya, z)); ctx.lineTo(...flat(b, ya, z)); }, 'butt');
        for (const one of people) {
          if (one.at !== i || one.show > crowd) continue;
          const [fx, fy] = flat(mix(a + 0.09, b - 0.09, one.dx), mix(ya, yb, 0.5), z);
          const look = lookOf(kit, place(23, ...key, one.k));
          placed(ctx, fx, fy, 0.265, () => RIDERS[modulo(Math.floor(one.kind * 6) + one.k * 6 + key[0] * 5, RIDERS.length)](ctx, kit, look, 0), 0, one.dx < 0.5 ? 1 : -1);
        }
      }
      line(ctx, kit.rubber, 0.03, () => { ctx.moveTo(...on(-0.03, a, PANEL * 0.4)); ctx.lineTo(...on(0, a, PANEL)); ctx.lineTo(...on(1, a, PANEL)); });
      shape(ctx, hue, () => trace([on(0, b, PANEL), on(1, b, PANEL), on(1, b, -0.1), on(0, b, -0.1)]));
      shape(ctx, trim, () => trace([on(0, b, 0.03), on(1, b, 0.03), on(1, b, 0), on(0, b, 0)]));
      poly(ctx, lerpColor(hue, kit.ink, 0.2), [flat(b, y0, z0 + PANEL), flat(b + 0.035, y0, z0 + PANEL), flat(b + 0.035, y0, z0), flat(b, y0, z0)]);
      line(ctx, kit.rubber, 0.036, () => { ctx.moveTo(...on(-0.03, b, PANEL * 0.4)); ctx.lineTo(...on(0, b, PANEL)); ctx.lineTo(...on(1, b, PANEL)); });
    };

    const drawLanding = (kit: Kit, cx: number, z: number, y: number, key: number[]) => {
      const own = rolls(place(24, ...key), 12);
      const [l, r, n, f] = [cx - LANDING, cx + LANDING, y - 0.05, y + LANE + 0.16];
      const n1 = own[0] * 9;
      const [one, two] = [lerpColor(bright(kit, n1), kit.pale, 0.12), own[1] < 0.6 ? kit.pale : lerpColor(bright(kit, n1), kit.pale, 0.62)];
      // Pillar down to the landing below
      const pillar = bright(kit, key[1] * 2 + scene[3] * 9);
      const [top, foot] = [flat(cx, y + LANE * 0.5, z - 0.04), flat(cx, y + LANE * 0.5, z - HIGH * 2)];
      box(ctx, lerpColor(pillar, kit.pale, 0.2), top[0] - 0.045, top[1], 0.09, foot[1] - top[1]);
      box(ctx, withAlpha(ink, 0.2), top[0] + 0.012, top[1], 0.033, foot[1] - top[1]);
      for (let k = 0; k < 6; k++) box(ctx, kit.pale, top[0] - 0.045, top[1] + 0.2 + k * 0.17, 0.09, 0.028);
      disc(ctx, lerpColor(pillar, kit.ink, 0.25), foot[0], foot[1], 0.075, 0.03);
      // Floor in stripes, its front and its side
      poly(ctx, two, [flat(l, n, z), flat(r, n, z), flat(r, f, z), flat(l, f, z)]);
      const bars = 7;
      for (let k = 0; k < bars; k += 2) { const [a, b] = [mix(l, r, k / bars), mix(l, r, (k + 1) / bars)]; poly(ctx, one, [flat(a, n, z), flat(b, n, z), flat(b, f, z), flat(a, f, z)]); }
      poly(ctx, lerpColor(one, kit.ink, 0.35), [flat(r, n, z), flat(r, f, z), flat(r, f, z - 0.085), flat(r, n, z - 0.085)]);
      poly(ctx, lerpColor(one, kit.ink, 0.14), [flat(l, n, z), flat(r, n, z), flat(r, n, z - 0.085), flat(l, n, z - 0.085)]);
      line(ctx, kit.lamp, 0.016, () => { for (let k = 0; k < 6; k++) { const [x, yy] = flat(mix(l, r, (k + 0.3) / 6), n, z - 0.045); ctx.moveTo(x, yy); ctx.lineTo(x + 0.03, yy); } });
      // Glass at the back edge
      shape(ctx, withAlpha(kit.glass, 0.5), () => trace([flat(l, f, z), flat(l, f, z + PANEL), flat(r, f, z + PANEL), flat(r, f, z)]));
      line(ctx, kit.steel, thin(0.012), () => { ctx.moveTo(...flat(l, f, z + PANEL)); ctx.lineTo(...flat(r, f, z + PANEL)); for (let k = 0; k <= 3; k++) { ctx.moveTo(...flat(mix(l, r, k / 3), f, z)); ctx.lineTo(...flat(mix(l, r, k / 3), f, z + PANEL)); } }, 'butt');
      // Globe lamp under the floor
      const [gx, gy] = flat(cx + (own[2] < 0.5 ? -0.17 : 0.17), y + 0.12, z - 0.085);
      line(ctx, kit.ink, thin(0.008), () => { ctx.moveTo(gx, gy); ctx.lineTo(gx, gy + 0.16); });
      disc(ctx, withAlpha(kit.lamp, 0.22), gx, gy + 0.22, 0.14);
      disc(ctx, kit.lamp, gx, gy + 0.22, 0.068);
      disc(ctx, kit.pale, gx - 0.018, gy + 0.2, 0.026);
      box(ctx, kit.ink, gx - 0.03, gy + 0.145, 0.06, 0.02, 0.008);
      // Things and people on the floor
      if (own[3] < 0.6) {
        const [bx, by] = flat(l + 0.1, f - 0.1, z);
        poly(ctx, bright(kit, n1 + 2), [[bx - 0.05, by - 0.09], [bx + 0.05, by - 0.09], [bx + 0.036, by], [bx - 0.036, by]]);
        line(ctx, kit.leaf, 0.017, () => { for (const [dx, dy] of [[-0.09, -0.17], [-0.045, -0.25], [0.01, -0.28], [0.06, -0.23], [0.09, -0.16]]) { ctx.moveTo(bx, by - 0.09); ctx.quadraticCurveTo(bx + dx * 0.3, by + dy, bx + dx, by + dy); } });
      } else { const [bx, by] = flat(cx + 0.02, f - 0.1, z); box(ctx, bright(kit, n1 + 3), bx - 0.12, by - 0.075, 0.24, 0.024, 0.01); box(ctx, kit.ink, bx - 0.1, by - 0.055, 0.016, 0.055); box(ctx, kit.ink, bx + 0.084, by - 0.055, 0.016, 0.055); }
      const seat = place(25, ...key);
      for (let k = 0; k < 2; k++) {
        const [at, show, kind] = rolls(seat, 3);
        const look = lookOf(kit, place(26, ...key, k));
        if (show > crowd * 0.85) continue;
        const [fx, fy] = flat(mix(l + 0.08, r - 0.08, (k + at) / 2), y + 0.2 - k * 0.13, z);
        disc(ctx, withAlpha(ink, 0.24), fx, fy, 0.05, 0.015);
        placed(ctx, fx, fy, 0.265, () => RIDERS[modulo(Math.floor(kind * 9) + key[1] * 4 + key[2] * 7 + k * 9, RIDERS.length)](ctx, kit, look, 0), 0, at < 0.5 ? 1 : -1);
      }
    };

    // Three sets of flights, one behind the other
    const reachR = halfH / HIGH + 2;
    const sets = [{ kit: far, y: BEHIND * 2, parity: 0, id: 0 }, { kit: back, y: BEHIND, parity: 1, id: 1 }, { kit: front, y: 0, parity: 0, id: 2 }];
    const layersOf = sets.map(({ kit, y, parity, id }) => {
      const items: Item[] = [];
      const [ox, oy] = [origin[0] + y * DEEP_X, -origin[1] - y * DEEP_Y];
      for (let k = Math.floor(-reachR + oy / HIGH) - 1; k <= Math.ceil(reachR + oy / HIGH) + 1; k++) for (let i = Math.floor((-halfW - ox) / WIDE) - 2; i <= Math.ceil((halfW - ox) / WIDE) + 2; i++) {
        if (modulo(i + k, 2) !== parity) continue;
        const [x, z] = [origin[0] + i * WIDE, k * HIGH - origin[1]];
        const [sx, sy] = flat(x, y, z);
        if (inPicture(sx, sy, 0.95)) items.push({ x, z, at: [sx, sy], draw: () => drawLanding(kit, x, z, y, [id, i, k]) });
        for (const way of [1, -1] as const) {
          const own = rolls(place(27, id, i, k, way), 6);
          const share = id === 2 ? mix(0.42, 0.94, (crossings - 0.4) / 0.6) : id === 1 ? mix(0.62, 1, (crossings - 0.4) / 0.6) : 0.8;
          if (own[2] > share) continue;
          const n = i * 2 + k * 3 + (way > 0 ? 0 : 1) + facing;
          const hue = bright(kit, n + Math.floor(own[3] * 2));
          const flight: Flight = { x0: x + way * LANDING, z0: z, y, way, hue, trim: contrastingColor(hue, [bright(kit, n + 2), kit.pale, kit.ink], 1.4), own, key: [id, i, k, way] };
          const middle = flat(x + way * (LANDING + RUN / 2), y, z + HIGH / 2);
          if (inPicture(...middle, 1.1)) items.push({ x: x + (way * WIDE) / 2, z: z + HIGH / 2, at: middle, draw: (later) => drawFlight(kit, flight, later), shadow: () => trace(flightShape(flight)) });
        }
      }
      return { id, kit, y, items: items.sort((p, q) => p.x - q.x || p.z - q.z) };
    });
    layersOf.forEach(({ id, items }, at) => {
      const later = layersOf[at + 1]?.items.filter((item) => item.shadow) ?? [];
      items.forEach((item) => item.draw(later));
      // From this set of landings back to the one behind it
      if (id !== 1) return;
      const ahead = layersOf[2];
      const spots: { x: number; z: number; i: number; k: number }[] = [];
      for (let k = Math.floor(-reachR - origin[1] / HIGH) - 1; k <= Math.ceil(reachR - origin[1] / HIGH) + 2; k++) for (let i = Math.floor((-halfW - origin[0]) / WIDE) - 2; i <= Math.ceil((halfW - origin[0]) / WIDE) + 2; i++) if (modulo(i + k, 2) === 0) spots.push({ x: origin[0] + i * WIDE, z: k * HIGH - origin[1], i, k });
      for (const { x, z, i, k } of spots.sort((p, q) => q.z - p.z)) {
        const own = rolls(place(28, i, k), 3);
        const [mx, my] = flat(x, BEHIND / 2, z + HIGH / 2);
        if (own[0] > crossings * 0.62 || !inPicture(mx, my, 0.8)) continue;
        const hue = bright(front, i + k * 2 + own[1] * 3);
        drawAway(ahead.kit, x, z, LANE + 0.16, BEHIND - 0.05, hue, contrastingColor(hue, [front.pale, front.ink], 1.4), [i, k]);
      }
    });
    ctx.restore();
  },
};
