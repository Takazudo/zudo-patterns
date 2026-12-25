import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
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
import { contrastingColor, forkPlaces, forkRand, nearestHue, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beadSize', label: 'Bead Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pictures', label: 'Pictures (some to all)', min: 0.5, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'finished', label: 'Finished Boards', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

// ── Pictures ────────────────────────────────────────────────────────────────

/**
 * One letter is one bead: k black, w white, r red, o orange, y yellow, g green,
 * e deep green, b blue, s sky, p pink, v violet, n brown. A dot is an empty peg.
 */
type Picture = readonly string[];

/** Rows of the left half with the middle column last; the right half mirrors them. */
const mirrored = (rows: readonly string[]): Picture => rows.map((row) => row + [...row.slice(0, -1)].reverse().join(''));

const PICTURES: readonly Picture[] = [
  // Parrot on a branch
  [
    '....kkkk........',
    '..kkrrrrk.......',
    '.krrrrrrrk......',
    'kkkrwwrrrk......',
    'kykrwkrrrrk.....',
    'kykrwwrrrrk.....',
    '.kkrrrrrrrrk....',
    '..krrrrrryyrk...',
    '..krrrryyyyyrk..',
    '..krrrryyggggk..',
    '...krrrgggggbk..',
    '...krrrggbbbbbk.',
    '....krrrbbbbbbk.',
    'nnnnkykkykbbbbk.',
    '.nnnnnnnnnnnbbkn',
    '.........krrkbk.',
    '.........krrkbk.',
    '..........krrk..',
    '...........kk...',
  ],
  // Birthday cake
  mirrored([
    '.......o',
    '......oy',
    '.......b',
    '.......w',
    '....kkkb',
    '..kkpppp',
    '.kppprpp',
    '.kprpppp',
    '.kpwppwp',
    '.kwwpwwp',
    'kknnnnnn',
    'kppppppp',
    'kpppwppp',
    'kwppwwpp',
    'kwwpwwpw',
    'knnnnnnn',
    'kwwwwwww',
    'knnnnnnn',
    'kkkkkkkk',
  ]),
  // Rocket
  mirrored([
    '......k',
    '.....kr',
    '....krr',
    '...krrr',
    '...kwww',
    '...kwkk',
    '..kwkss',
    '..kwksw',
    '..kwwkk',
    '..kwwww',
    '.kkrrrr',
    'krkwwww',
    'krkwwww',
    'krkkkkk',
    'kk..kyy',
    '....yoo',
    '.....yo',
    '......y',
  ]),
  // Cactus in a pot
  [
    '.....ppp.....',
    '....kkpkk....',
    '...kggeggk.kk',
    '...kwgeggkkgk',
    '.kkkggegwkkgk',
    'kgkkggeggkkek',
    'kgkkwgeggkgek',
    'kekkggeggggwk',
    'kgggggegkkkk.',
    'kwgeggegwk...',
    '.kkkkgeggk...',
    '...kggeggk...',
    '..kkkkkkkkk..',
    '..kooooook..'.replace('oooooo', 'ooooooo'),
    '..kkkkkkkkk..',
    '...kowowok...',
    '...koooook...',
    '...koooook...',
    '....kkkkk....',
  ],
  // Mushroom
  mirrored([
    '....kkkk',
    '..kkrrrr',
    '.krrrwwr',
    '.krrrwwr',
    'krwrrrrr',
    'kwwwrrrw',
    'krwrrrww',
    'krrrwrrw',
    'kkrrrrrr',
    '.kkkkkkk',
    '...kwwow',
    '...kwoww',
    '...kwwow',
    'g..kwwww',
    'g.gkwwow',
    'gggkkkkk',
    '.ggggggg',
  ]),
  // Cat
  mirrored([
    'kk......',
    'kokk....',
    'kpokkkkk',
    'kpoooonn',
    'kooooonn',
    'kooooooo',
    'koogkooo',
    'koogkooo',
    'koogkooo',
    'kpoowwwp',
    'knnowwkw',
    '.koowkww',
    '.kkoowww',
    '...kkkkk',
  ]),
  // Fish
  [
    '......kkkk......',
    '.....koook......',
    '...kkkkkkkk...kk',
    '..kssbyybbsk.kok',
    '.kssbbyybbbskook',
    'kswkbbyybbyyooyk',
    'kskkbbyybbyyoyok',
    'kpssbbyybbyyooyk',
    '.kssbbyybbbskook',
    '..kssbyybbsk.kok',
    '...kkkkkkkk...kk',
    '.....kook.......',
    '......kk........',
  ],
  // Strawberry
  mirrored([
    '......e',
    '......e',
    '.gg..eg',
    '..gggeg',
    '.kkgggg',
    'krrrggr',
    'krrrrgr',
    'krwrrrr',
    'krrrrwr',
    'krrrrrr',
    'krrwrrr',
    '.krrrrw',
    '.krrrrr',
    '..krwrr',
    '...krrr',
    '....krw',
    '.....kk',
  ]),
  // Rainbow between clouds
  mirrored([
    '.....rrrr',
    '...rrrrrr',
    '..rrroooo',
    '.rrrooooo',
    '.rroooyyy',
    'rrrooyyyy',
    'rroooyygg',
    'rrooyyggg',
    'rrooyyggb',
    'rrooyygbb',
    '..wwwygb.',
    '.wwwwwwb.',
    'swwwwwww.',
    'sswwwwss.',
    '.ssssss..',
  ]),
  // Duck on the water
  [
    '....kkkk.......',
    '...kyyyyk......',
    '..kyyyyyyk.....',
    '..kywkyyyk.....',
    'ookykkyyyk.....',
    'oooyyyyyyk.....',
    '.ookyyyyyk..kk.',
    '....kyyyk.kkyk.',
    '...kyyyyykyyyyk',
    '..kyyyooyyyyyyk',
    '..kyyyyoooyoyyk',
    '..kyyyyyyooyyyk',
    's.kyyyyyyyyyyks',
    'sssyyyyyyyyyyss',
    '.bbsssbbbsssbb.',
    '...bbb...bbb...',
  ],
  // Butterfly
  mirrored([
    '....k...',
    '.....k..',
    '.kkk..k.',
    'kvvvkk.k',
    'kvppvvkk',
    'kvpwppvk',
    'kvppwpvk',
    'kvvpppvk',
    '.kvvvvvk',
    '..kkkkvk',
    '.kyyyyvk',
    '.kyooyvk',
    '.kyooyyk',
    '..kyyykk',
    '...kkk.k',
  ]),
  // Ice cream
  mirrored([
    '.....r',
    '....rr',
    '..kkkk',
    '.kwppp',
    'kwppsp',
    'kppppp',
    'kpyppp',
    'kppppy',
    'kpppsp',
    'kkpkpp',
    '.kkokk',
    '.konon',
    '..kono',
    '..knon',
    '...kno',
    '...kon',
    '....ko',
    '.....k',
  ]),
  // Snail
  [
    'k...k...........',
    '.k..k..kkkkk....',
    '.k.k.kkpppppk...',
    'kkkkkkppvvvppk..',
    'kyyyykpvvpvvpk..',
    'kykyykpvpppvpk..',
    'kyyyykpvpvvvpk..',
    'kpyyykpvpppppk..',
    '.kyyykkpvvvvkk..',
    '.kyyyykkkkkkyyk.',
    '..kyyyyyyyyyyyyk',
    '..kkkkkkkkkkkkkk',
    '.gg.gg.g.gg.gg.g',
  ],
  // Slice of melon
  mirrored([
    '.......k',
    '......kr',
    '......kr',
    '.....krr',
    '.....krk',
    '....krrr',
    '....krrr',
    '...kkrrr',
    '...krrrk',
    '..krrrrr',
    '..krkrrr',
    '.krrrrrr',
    '.kwwwwww',
    'kggggggg',
    'kegegege',
    '.kkkkkkk',
  ]),
  // Whale
  [
    '....s..s.........',
    '...s.ss.s........',
    '.....ss..........',
    '...kkkkkk....k.k.',
    '..kbbbbbbkk.kbkbk',
    '.kbbbbbbbbbk.kbk.',
    'kbbbbbbbbbbbkkbbk',
    'kbwkbbbbbbbbbbbbk',
    'kbkkbbbbbbbbbbbbk',
    'kbbbbbbbbbbbbbbk.',
    'kwwwwbbkkbbbbbbk.',
    'kwswswwkbkbbbbk..',
    '.kwswswwkbkbbk...',
    '..kkwwwwwkkkk....',
    'ss..kkkkkk..ss.ss',
    '.ssss.ssss.ss.ss.',
  ],
  // Robot
  mirrored([
    '......r',
    '......k',
    '..kkkkk',
    '..kssss',
    'kkkswks',
    'krkskks',
    'kkkssss',
    '..kskwk',
    '..kkkkk',
    '...kkkk',
    '.kkbbbb',
    'kskbyyr',
    'kskbyyr',
    'kskbbbb',
    'kskkkkk',
    'rrkbbk.',
    '..kbbk.',
    '.kkkkk.',
  ]),
  // Sunflower
  mirrored([
    '...yy.y',
    '...yoyy',
    '.yyyoyo',
    '.yooyyo',
    '..yynnn',
    'yyynnkn',
    'yoonknk',
    'yyynnkn',
    '..yynnn',
    '.yooyyo',
    '.yyyoyo',
    '...yoye',
    '...yy.e',
    '.gg...e',
    '.gggg.e',
    '...ggge',
    '.....ge',
    '......e',
  ]),
  // House at night
  mirrored([
    '...k..k.',
    '..knk..k'.slice(0, 7) + 'k',
    '..knk.kr',
    '..knkkrr',
    '..kkkrrr',
    '...krrrr',
    '..krrrrr',
    '.krrrrrr',
    'kkkkkkkk',
    '.kwwwwww',
    '.kwkkkww',
    '.kwkykkk',
    '.kwkykoo',
    '.kwkkkoo',
    '.kwwwkoo',
    '.kwwwkoo',
    'gkkkkkkk',
    'gggggggg',
  ]),
];

/** Small pieces: laid on small boards, or already ironed and lying around. */
const SMALL: readonly Picture[] = [
  // Heart
  mirrored(['.rr..', 'rrrr.', 'rwrrr', 'rrrrr', '.rrrr', '..rrr', '...rr', '....r']),
  // Star
  mirrored(['.....y', '.....y', '....yy', 'yyyyyo', '.yyyoo', '..yyyo', '..yyyy', '.yyyyy', '.yyy..', '.y....']),
  // Cherries
  ['.....ee..', '....eegg.', '...e.e.gg', '..e...e..', '.rr...e..', 'rwrr.rrr.', 'rrrrrrwrr', '.rr..rrrr', '......rr.'],
  // Flower
  mirrored(['..pp.', '.pppp', 'ppppp', 'pppyy', '.ppyy', 'pppyy', 'ppppp', '.pppp', '..pp.']),
  // Moon
  ['..vvvv...', '.vvvv....', 'vvvv.....', 'vvv......', 'vvv......', 'vvvv....v', 'vvvvvvvvv', '.vvvvvvv.', '..vvvvv..'],
  // Tulip
  mirrored(['o...o', 'oo.oo', 'ooooo', 'ooooo', '.oooo', '...oo', '....e', 'gg..e', '.gg.e', '..gge']),
  // Ladybird
  mirrored(['..k..', '...kk', '..kkk', '.rrrk', 'rrkrk', 'rrrrk', 'rkrrk', 'rrrrk', '.rkrk', '..rrk']),
  // Clover
  mirrored(['..gg.', '.gggg', '.gggg', '..ggg', '.gg.g', 'ggggg', 'ggggg', '.gg.e', '....e', '....e']),
  // Gem
  mirrored(['..ssss', '.swssb', 'swssbb', 'bbbbbb', '.bsbbb', '..bsbb', '...bbb', '....bb', '.....b']),
  // Little fish
  ['...oooo...', '..ooyooo.o', '.okoyooyoo', 'oooooyooyo', '.oooyooyoo', '..ooyooo.o', '...oooo...'],
];

// ── Colours ─────────────────────────────────────────────────────────────────

type Role = 'k' | 'w' | 'r' | 'o' | 'y' | 'g' | 'e' | 'b' | 's' | 'p' | 'v' | 'n';

/** Wished hue, and how deep the colour is when a palette has only tints to offer. */
const ROLES: readonly [Role, number, number][] = [
  ['r', 4, 0.62],
  ['y', 46, 0.2],
  ['g', 140, 0.5],
  ['b', 215, 0.72],
  ['o', 28, 0.38],
  ['p', 335, 0.3],
  ['v', 280, 0.58],
  ['s', 195, 0.24],
  ['e', 150, 0.76],
  ['n', 24, 0.8],
];

const luminance = (color: string) => contrastRatio(color, '#000000');

function far(a: string, b: string): number {
  const [p, q] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** Degrees between a colour and a hue; a grey is far from all of them. */
function hueGap(color: string, hue: number): number {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return s < 15 ? 180 : Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue));
}

/** The same hue at the lightness of a pastel, without going grey. */
function paler(color: string): string {
  const { h, s, l } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, s, Math.max(l, 74)));
}

/** Lightest and darkest colour; a palette of pastels gets a deep shade of its own. */
function extremes(all: readonly string[]): { light: string; dark: string } {
  const light = all.reduce((best, color) => (luminance(color) > luminance(best) ? color : best));
  const dark = all.reduce((best, color) => (luminance(color) < luminance(best) ? color : best));
  return { light, dark: contrastRatio(light, dark) < 4 ? lerpColor(dark, '#000000', 0.68) : dark };
}

function beadColors(all: readonly string[], light: string, dark: string): Record<Role, string> {
  // A blue black counts as black, not as the palette's blue.
  const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
  const strongest = Math.max(...all.map(chroma));
  const vivid = all.filter((color) => chroma(color) >= Math.max(28, strongest * 0.3));
  const pool = vivid.length > 0 ? vivid : all;
  const colors: Partial<Record<Role, string>> = { k: lerpColor(dark, light, 0.06), w: lerpColor(light, dark, 0.03) };
  let unused = pool;
  for (const [role, hue, depth] of ROLES) {
    // Neighbours on the colour wheel each get a palette colour of their own while there are enough.
    const [any, own] = [nearestHue(pool, hue), nearestHue(unused, hue)];
    const near = hueGap(own, hue) < 45 ? own : any;
    const others = unused.filter((color) => color !== near);
    unused = others.length > 0 ? others : pool;
    let color = lerpColor(near, lerpColor(light, dark, depth), hueGap(near, hue) < 45 ? 0 : 0.65);
    // Orange may be mixed from red and yellow.
    if (role === 'o' && hueGap(own, hue) >= 45 && colors.r && colors.y) color = lerpColor(colors.r, colors.y, 0.5);
    if (role === 'n' || role === 'e') color = lerpColor(color, dark, 0.45);
    if (role === 's' || role === 'p') color = paler(color);
    const taken = Object.values(colors);
    for (let i = 0; i < 4 && taken.some((other) => far(other, color) < 42); i++) {
      color = lerpColor(color, depth < 0.5 ? light : dark, 0.22);
    }
    colors[role] = color;
  }
  return colors as Record<Role, string>;
}

interface Look {
  colors: Record<Role, string>;
  bright: Role[];
  light: string;
  dark: string;
  bg: string;
  /** What a shadow on the table is made of. */
  shade: string;
  metal: string;
  /** One screen pixel in plane units. */
  px: number;
}

// ── Beads ───────────────────────────────────────────────────────────────────

/** One bead on a board, counted in pegs from the middle of the board. */
interface Bead {
  x: number;
  y: number;
  role: Role;
}

const byRole = (beads: readonly Bead[]) => {
  const groups = new Map<Role, Bead[]>();
  for (const bead of beads) {
    const group = groups.get(bead.role);
    if (group) group.push(bead);
    else groups.set(bead.role, [bead]);
  }
  return groups;
};

function discs(ctx: Ctx, color: string, beads: readonly Bead[], r: number, dx = 0, dy = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const { x, y } of beads) {
    ctx.moveTo(x + dx + r, y + dy);
    ctx.arc(x + dx, y + dy, r, 0, TAU);
  }
  ctx.fill();
}

/** Beads that stand on their pegs: a ring, its hole with the peg inside, and a glint. */
function rawBeads(ctx: Ctx, beads: readonly Bead[], look: Look, peg: string, px: number) {
  const { colors, light, dark } = look;
  if (px < 5) {
    for (const [role, group] of byRole(beads)) discs(ctx, colors[role], group, 0.5);
    return;
  }
  discs(ctx, withAlpha(look.shade, 0.35), beads, 0.48, 0.1, 0.16);
  for (const [role, group] of byRole(beads)) {
    const color = colors[role];
    discs(ctx, lerpColor(color, dark, role === 'k' ? 0.6 : 0.34), group, 0.485);
    discs(ctx, color, group, 0.44, -0.025, -0.04);
    discs(ctx, role === 'k' ? lerpColor(dark, light, 0.32) : lerpColor(color, dark, 0.55), group, 0.21);
    discs(ctx, lerpColor(peg, dark, 0.12), group, 0.125, 0.01, 0.02);
    if (px < 9) continue;
    ctx.strokeStyle = withAlpha(light, role === 'k' ? 0.45 : 0.8);
    ctx.lineWidth = 0.085;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const { x, y } of group) {
      ctx.moveTo(x + Math.cos(3.4) * 0.33 - 0.02, y + Math.sin(3.4) * 0.33 - 0.03);
      ctx.arc(x - 0.02, y - 0.03, 0.33, 3.4, 4.6);
    }
    ctx.stroke();
  }
}

/** Ironed beads: pressed flat, grown together, with only a tiny hole left. */
function flatBeads(ctx: Ctx, beads: readonly Bead[], look: Look, px: number) {
  const { colors, light, dark } = look;
  const tiles = (color: string, group: readonly Bead[], half: number, dx = 0, dy = 0) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const { x, y } of group) ctx.roundRect(x - half + dx, y - half + dy, half * 2, half * 2, 0.27);
    ctx.fill();
  };
  tiles(withAlpha(look.shade, 0.35), beads, 0.54, 0.16, 0.26);
  tiles(lerpColor(dark, light, 0.12), beads, 0.545, 0.02, 0.06);
  for (const [role, group] of byRole(beads)) tiles(colors[role], group, 0.515);
  if (px < 5) return;
  for (const [role, group] of byRole(beads)) {
    const color = colors[role];
    ctx.strokeStyle = role === 'k' ? lerpColor(dark, light, 0.22) : lerpColor(color, dark, 0.2);
    ctx.lineWidth = 0.05;
    ctx.beginPath();
    for (const { x, y } of group) ctx.roundRect(x - 0.47, y - 0.47, 0.94, 0.94, 0.3);
    ctx.stroke();
    discs(ctx, role === 'k' ? lerpColor(dark, light, 0.3) : lerpColor(color, dark, 0.5), group, 0.085);
  }
}

/** A loose bead with its hole up, or lying on its side. */
function looseBead(ctx: Ctx, x: number, y: number, size: number, role: Role, turn: number, look: Look) {
  if (size < 2.2 * look.px) return;
  const { colors, light, dark } = look;
  const color = colors[role];
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  if (turn < 0.35) {
    rawBeads(ctx, [{ x: 0, y: 0, role }], look, lerpColor(color, dark, 0.7), size / look.px);
  } else {
    ctx.rotate(turn * TAU * 2);
    ctx.fillStyle = withAlpha(look.shade, 0.35);
    ctx.beginPath();
    ctx.roundRect(-0.4, -0.36, 1.0, 0.96, 0.18);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.strokeStyle = lerpColor(color, dark, 0.45);
    ctx.lineWidth = 0.12;
    ctx.beginPath();
    ctx.roundRect(-0.5, -0.46, 1, 0.92, 0.18);
    ctx.stroke();
    ctx.fill();
    ctx.fillStyle = withAlpha(light, 0.55);
    ctx.fillRect(-0.4, -0.3, 0.8, 0.17);
    ctx.fillStyle = lerpColor(color, dark, 0.4);
    ctx.fillRect(-0.44, 0.24, 0.88, 0.13);
    ctx.beginPath();
    ctx.ellipse(0.47, 0, 0.12, 0.44, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = lerpColor(color, dark, 0.8);
    ctx.beginPath();
    ctx.ellipse(0.48, 0, 0.055, 0.2, 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function spill(ctx: Ctx, rand: Rand, x: number, y: number, spread: number, count: number, size: number, look: Look, role?: Role) {
  for (let i = 0; i < count; i++) {
    const [a, d, c, turn] = rolls(rand, 4);
    const r = spread * Math.sqrt(d);
    looseBead(ctx, x + Math.cos(a * TAU) * r, y + Math.sin(a * TAU) * r, size, role ?? pick(look.bright, c), turn, look);
  }
}

// ── Boards ──────────────────────────────────────────────────────────────────

type Shape = 'square' | 'circle' | 'hexagon';

const inside: Record<Shape, (x: number, y: number, half: number) => boolean> = {
  square: (x, y, half) => Math.max(Math.abs(x), Math.abs(y)) <= half,
  circle: (x, y, half) => Math.hypot(x, y) <= half + 0.15,
  hexagon: (x, y, half) => Math.abs(y) <= half * 0.88 && Math.abs(x) + Math.abs(y) * 0.577 <= half * 1.04,
};

function traceBoard(ctx: Ctx, shape: Shape, half: number) {
  const edge = half + 0.95;
  if (shape === 'square') ctx.roundRect(-edge, -edge, edge * 2, edge * 2, 0.9);
  else if (shape === 'circle') ctx.arc(0, 0, edge + 0.1, 0, TAU);
  else {
    const corners = Array.from({ length: 6 }, (_, i) => [Math.cos((i * TAU) / 6), Math.sin((i * TAU) / 6)].map((v) => v * (edge * 1.08)));
    const [lx, ly] = corners[5];
    ctx.moveTo((lx + corners[0][0]) / 2, (ly + corners[0][1]) / 2);
    for (let i = 0; i < 6; i++) {
      const [next, after] = [corners[i], corners[(i + 1) % 6]];
      ctx.arcTo(next[0], next[1], (next[0] + after[0]) / 2, (next[1] + after[1]) / 2, 0.8);
      ctx.lineTo((next[0] + after[0]) / 2, (next[1] + after[1]) / 2);
    }
    ctx.closePath();
  }
}

/** The beads of a picture in the order a child lays them: outline first, then the inside from the top. */
function pictureBeads(picture: Picture, offX: number, offY: number): Bead[] {
  const outline: Bead[] = [];
  const filling: Bead[] = [];
  picture.forEach((row, y) =>
    [...row].forEach((letter, x) => {
      if (letter === '.') return;
      const bead = { x: x + offX, y: y + offY, role: letter as Role };
      (letter === 'k' ? outline : filling).push(bead);
    }),
  );
  return [...outline, ...filling];
}

const RINGS: readonly ((x: number, y: number) => number)[] = [
  (x, y) => Math.max(Math.abs(x), Math.abs(y)) / 1.5,
  (x, y) => (Math.abs(x) + Math.abs(y)) / 2,
  (x, y) => (Math.hypot(x, y) * (1 + 0.2 * Math.cos(4 * Math.atan2(y, x)))) / 1.7,
  (x, y) => Math.max(Math.max(Math.abs(x), Math.abs(y)), (Math.abs(x) + Math.abs(y)) * 0.72) / 1.5,
  (x, y) => (Math.hypot(x, y) * (1 + 0.16 * Math.cos(6 * Math.atan2(y, x)))) / 1.7,
];

interface Board {
  half: number;
  shape: Shape;
  beads: Bead[];
  empty: Dot[];
}

function planBoard(rand: Rand, look: Look, half: number, controls: { pictures: number; finished: number }, picture: Picture): Board {
  const [asPicture, shapeRoll, ringRoll, done, progress, border, ground] = rolls(rand, 7);
  const [first, second, third] = rolls(rand, 3).map((roll, i) => (Math.floor(roll * look.bright.length) + i * 3) % look.bright.length);
  const cycle = [first, second, third, second].map((i) => look.bright[i]);
  const isPicture = asPicture < controls.pictures;
  let shape: Shape = shapeRoll < 0.4 ? 'circle' : shapeRoll < 0.75 ? 'hexagon' : 'square';
  let beads: Bead[] = [];
  const offset = half % 1;
  if (isPicture) {
    shape = 'square';
    const wide = Math.max(...picture.map((row) => row.length));
    const center = (length: number) => Math.round(-(length - 1) / 2 - offset) + offset;
    const [offX, offY] = [center(wide), center(picture.length)];
    beads = pictureBeads(picture, offX, offY);
    const taken = new Set(beads.map(({ x, y }) => `${x},${y}`));
    const used = new Set(beads.map(({ role }) => role));
    const free = (['s', 'w', 'p', 'y', 'g', 'v', 'b', 'o'] as Role[]).filter((role) => !used.has(role));
    const fill = pick(free, ground);
    const [frame, other] = [cycle[0] === fill ? 'w' : cycle[0], cycle[1] === fill ? 'k' : cycle[1]];
    const extra: Bead[] = [];
    for (let y = -half; y <= half; y++) {
      for (let x = -half; x <= half; x++) {
        if (taken.has(`${x},${y}`)) continue;
        const ring = half - Math.max(Math.abs(x), Math.abs(y));
        if (ring === 0) extra.push({ x, y, role: (x + y + half * 2) % 2 === 0 ? frame : other });
        else if (border > 0.42) extra.push({ x, y, role: fill });
      }
    }
    // Some boards show the bare picture among the pegs.
    if (border > 0.16) beads = [...beads, ...extra.sort((a, b) => a.y - b.y)];
  } else {
    const rings = pick(RINGS, ringRoll);
    for (let y = -half; y <= half; y++) {
      for (let x = -half; x <= half; x++) {
        if (!inside[shape](x, y, half)) continue;
        beads.push({ x, y, role: cycle[Math.floor(rings(x, y) + 0.35) % cycle.length] });
      }
    }
    beads.sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
  }
  const share = done < controls.finished ? 1 : mix(0.45, 0.82, progress);
  const laid = beads.filter(({ x, y }) => inside[shape](x, y, half)).slice(0, Math.ceil(beads.length * share));
  const used = new Set(laid.map(({ x, y }) => `${x},${y}`));
  const empty: Dot[] = [];
  for (let y = -half; y <= half; y++) {
    for (let x = -half; x <= half; x++) {
      if (inside[shape](x, y, half) && !used.has(`${x},${y}`)) empty.push([x, y]);
    }
  }
  return { half, shape, beads: laid, empty };
}

function drawIron(ctx: Ctx, look: Look, body: string) {
  const { light, dark, metal, px } = look;
  const sole = (grow: number) => {
    ctx.beginPath();
    ctx.moveTo(0, -1 - grow);
    ctx.bezierCurveTo(0.42, -0.62, 0.56 + grow, -0.1, 0.56 + grow, 0.78);
    ctx.quadraticCurveTo(0.56 + grow, 0.96 + grow, 0.38, 0.96 + grow);
    ctx.lineTo(-0.38, 0.96 + grow);
    ctx.quadraticCurveTo(-0.56 - grow, 0.96 + grow, -0.56 - grow, 0.78);
    ctx.bezierCurveTo(-0.56 - grow, -0.1, -0.42, -0.62, 0, -1 - grow);
    ctx.closePath();
  };
  // Cord
  ctx.lineCap = 'round';
  for (const [color, width] of [[lerpColor(dark, light, 0.1), 0.12], [lerpColor(dark, light, 0.45), 0.05]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(0.05, 0.9);
    ctx.bezierCurveTo(0.1, 1.5, 0.9, 1.0, 0.95, 1.5);
    ctx.bezierCurveTo(1.0, 1.95, 0.1, 1.75, -0.2, 2.1);
    ctx.stroke();
  }
  ctx.save();
  ctx.translate(0.1, 0.14);
  sole(0.06);
  ctx.fillStyle = withAlpha(look.shade, 0.35);
  ctx.fill();
  ctx.restore();
  sole(0.05);
  ctx.fillStyle = metal;
  ctx.fill();
  ctx.lineWidth = Math.max(0.025, px);
  ctx.strokeStyle = lerpColor(metal, dark, 0.45);
  ctx.stroke();
  sole(-0.045);
  ctx.fillStyle = body;
  ctx.fill();
  ctx.save();
  sole(-0.045);
  ctx.clip();
  ctx.fillStyle = lerpColor(body, light, 0.45);
  ctx.beginPath();
  ctx.moveTo(-0.6, 1);
  ctx.bezierCurveTo(-0.5, -0.1, -0.35, -0.6, 0, -1);
  ctx.bezierCurveTo(-0.2, -0.5, -0.36, -0.1, -0.38, 1);
  ctx.fill();
  ctx.fillStyle = lerpColor(body, dark, 0.28);
  ctx.beginPath();
  ctx.moveTo(0.6, 1);
  ctx.bezierCurveTo(0.5, -0.1, 0.35, -0.6, 0, -1);
  ctx.bezierCurveTo(0.24, -0.5, 0.36, -0.1, 0.4, 1);
  ctx.fill();
  ctx.restore();
  // Dial and handle
  ctx.fillStyle = light;
  ctx.beginPath();
  ctx.arc(0, -0.42, 0.13, 0, TAU);
  ctx.fill();
  ctx.fillStyle = dark;
  ctx.fillRect(-0.02, -0.53, 0.04, 0.12);
  ctx.fillStyle = withAlpha(dark, 0.3);
  ctx.beginPath();
  ctx.roundRect(-0.1, -0.2, 0.36, 1.06, 0.16);
  ctx.fill();
  ctx.fillStyle = lerpColor(dark, light, 0.12);
  ctx.beginPath();
  ctx.roundRect(-0.17, -0.24, 0.34, 1.06, 0.16);
  ctx.fill();
  ctx.fillStyle = lerpColor(dark, light, 0.42);
  ctx.beginPath();
  ctx.roundRect(-0.1, -0.16, 0.09, 0.88, 0.045);
  ctx.fill();
}

function drawTweezers(ctx: Ctx, look: Look, color: string, bead: Role) {
  const { light, dark } = look;
  looseBead(ctx, 0, -1.02, 0.2, bead, 0.1, look);
  const arms = (offset: number, fill: string, edge: string) => {
    ctx.save();
    ctx.translate(offset, offset * 1.2);
    ctx.fillStyle = fill;
    ctx.strokeStyle = edge;
    ctx.lineWidth = 0.025;
    ctx.lineJoin = 'round';
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(side * 0.09, -1.04);
      ctx.bezierCurveTo(side * 0.17, -0.7, side * 0.36, -0.2, side * 0.26, 0.2);
      ctx.quadraticCurveTo(side * 0.17, 0.62, 0, 1.02);
      ctx.lineTo(0, 0.72);
      ctx.quadraticCurveTo(side * 0.1, 0.4, side * 0.13, 0.12);
      ctx.bezierCurveTo(side * 0.2, -0.24, side * 0.09, -0.7, side * 0.05, -1.04);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  };
  arms(0.07, withAlpha(look.shade, 0.35), withAlpha(look.shade, 0));
  arms(0, color, lerpColor(color, dark, 0.5));
  ctx.strokeStyle = lerpColor(color, dark, 0.5);
  ctx.lineWidth = 0.022;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    for (const side of [-1, 1]) {
      ctx.moveTo(side * 0.17, -0.08 + i * 0.07);
      ctx.lineTo(side * 0.27, -0.08 + i * 0.07);
    }
  }
  ctx.stroke();
  ctx.strokeStyle = withAlpha(light, 0.8);
  ctx.beginPath();
  ctx.moveTo(-0.11, -0.86);
  ctx.bezierCurveTo(-0.18, -0.6, -0.31, -0.3, -0.27, -0.14);
  ctx.stroke();
}

/** A round tub full of beads of one colour. */
function drawTub(ctx: Ctx, look: Look, rand: Rand, role: Role, rim: string) {
  const { light, dark } = look;
  const circle = (r: number, color: string, dx = 0, dy = 0) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(dx, dy, r, 0, TAU);
    ctx.fill();
  };
  circle(1, withAlpha(look.shade, 0.35), 0.1, 0.16);
  circle(1, rim);
  circle(0.95, lerpColor(rim, light, 0.4), -0.02, -0.03);
  circle(0.86, lerpColor(look.colors[role], dark, 0.6));
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, 0.86, 0, TAU);
  ctx.clip();
  for (let i = 0; i < 38; i++) {
    const turn = rand();
    const r = Math.sqrt((i + 0.5) / 38) * 0.84;
    const mixed = turn > 0.92 ? pick(look.bright, turn * 97 - Math.floor(turn * 97)) : role;
    looseBead(ctx, Math.cos(i * 2.4) * r, Math.sin(i * 2.4) * r, 0.27, mixed, turn, look);
  }
  ctx.restore();
}

// scheme-mode: semantic — bg for the table, all foreground colours and their tints for beads, boards and tools
export const fuseBeadBoards: PatternGenerator = {
  name: 'fuse-bead-boards',
  displayName: 'Fuse Bead Boards',
  description:
    'Peg boards with pictures made of small melting beads: parrot, cake, rocket, cactus, mushroom, cat and whale, some half finished, with loose beads, tubs, tweezers and an iron. Craft, pixel art, kids.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beadSize = getParam(options, paramDefs, 'beadSize');
    const pictures = getParam(options, paramDefs, 'pictures');
    const finished = getParam(options, paramDefs, 'finished');
    const granularity = getParam(options, paramDefs, 'granularity');

    const all = [bg, ...fgColors];
    const { light, dark } = extremes(all);
    const unit = Math.min(width, height) / granularity;
    const colors = beadColors(all, light, dark);
    const night = contrastRatio(bg, light) > contrastRatio(bg, dark);
    const look: Look = {
      colors,
      bright: ['r', 'y', 'g', 'b', 'o', 'p', 'v', 's'],
      light,
      dark,
      bg,
      shade: lerpColor(dark, '#000000', night ? 0.5 : 0),
      metal: lerpColor(light, dark, 0.26),
      px: 1 / unit,
    };
    const places = forkPlaces(rand);
    const turnOfPictures = Math.floor(places(0)() * PICTURES.length);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    // Cutting mat under everything
    const line = lerpColor(bg, contrastingColor(bg, [dark, light], 3), night ? 0.12 : 0.09);
    ctx.fillStyle = line;
    const step = unit * 0.1;
    for (let i = -Math.ceil(width / 2 / step); i <= width / 2 / step; i++) {
      const w = Math.max(i % 5 === 0 ? 0.0035 * unit : 0.0014 * unit, 0.6);
      ctx.fillRect(i * step - w / 2, -height / 2, w, height);
    }
    for (let i = -Math.ceil(height / 2 / step); i <= height / 2 / step; i++) {
      const w = Math.max(i % 5 === 0 ? 0.0035 * unit : 0.0014 * unit, 0.6);
      ctx.fillRect(-width / 2, i * step - w / 2, width, w);
    }
    ctx.restore();

    const items = tossLayout(forkRand(rand), {
      width,
      height,
      granularity,
      gap: 0.006,
      tiers: [
        { radius: 0.25, jitter: 0.05 },
        { radius: 0.228, jitter: 0 },
        { radius: 0.165, jitter: 0.08 },
        { radius: 0.1, jitter: 0.12 },
        { radius: 0.045, jitter: 0.3 },
      ],
    });
    const pitch = 0.0215 * beadSize;
    const bead = pitch * 0.98;

    for (const item of [...items].reverse()) {
      const { rand: own } = item;
      const large = item.tier < 2;
      const tier = Math.max(0, item.tier - 2);
      const r = item.r / unit;
      // Neighbours get different pictures: a lattice over the plane counts through the list.
      const cell = [Math.floor((item.x - width / 2) / unit / 0.6), Math.floor((item.y - height / 2) / unit / 0.6)];
      const choice = (((cell[0] * 5 + cell[1] * 7 + turnOfPictures) % PICTURES.length) + PICTURES.length) % PICTURES.length;
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.scale(unit, unit);
      if (tier === 0) {
        const [turn, tint, ironing, side] = rolls(own, 4);
        ctx.rotate((turn - 0.5) * 0.36);
        const picture = large ? PICTURES[choice] : SMALL[choice % SMALL.length];
        const needed = Math.max(picture.length, ...picture.map((row) => row.length));
        const half = Math.max(Math.ceil(needed / 2), Math.round((r * 0.78) / pitch) - 1);
        const plan = planBoard(own, look, half, { pictures, finished }, picture);
        const tones = night ? [light, colors.s, colors.p, colors.y] : [colors.s, colors.p, colors.y, colors.g];
        const plate = lerpColor(lerpColor(light, dark, night ? (fgColors.length > 1 ? 0.12 : 0.42) : 0.02), pick(tones, tint), 0.24);
        const peg = lerpColor(plate, dark, 0.22);
        ctx.save();
        ctx.scale(pitch, pitch);
        ctx.save();
        ctx.translate(0.35, 0.6);
        ctx.fillStyle = withAlpha(look.shade, 0.32);
        ctx.beginPath();
        traceBoard(ctx, plan.shape, half);
        ctx.fill();
        ctx.restore();
        ctx.beginPath();
        traceBoard(ctx, plan.shape, half);
        ctx.fillStyle = plate;
        ctx.fill();
        ctx.strokeStyle = lerpColor(plate, dark, 0.3);
        ctx.lineWidth = Math.max(0.12, 1 / (pitch * unit));
        ctx.stroke();
        const px = pitch * unit;
        const pegs = plan.empty.map(([x, y]) => ({ x, y, role: 'w' as Role }));
        if (px >= 5) {
          discs(ctx, peg, pegs, 0.17, 0.03, 0.05);
          discs(ctx, lerpColor(plate, light, 0.55), pegs, 0.13, -0.02, -0.03);
        } else discs(ctx, peg, pegs, 0.2);
        rawBeads(ctx, plan.beads, look, plate, px);
        ctx.restore();
        const full = plan.empty.length < plan.beads.length * 0.12;
        const edge = half * pitch;
        if (plan.shape === 'square' && large && ironing < 0.3 && full) {
          // Baking paper and a hot iron on top
          const dir = side < 0.5 ? -1 : 1;
          ctx.scale(dir, 1);
          const paper = () => {
            ctx.beginPath();
            ctx.moveTo(edge * 0.02, -edge * 1.16);
            ctx.lineTo(edge * 1.2, -edge * 1.1);
            ctx.lineTo(edge * 1.16, edge * 1.18);
            ctx.lineTo(edge * 0.24, edge * 1.14);
            ctx.quadraticCurveTo(edge * 0.02, edge * 0.94, edge * 0.05, edge * 0.8);
            ctx.closePath();
          };
          paper();
          ctx.fillStyle = withAlpha(lerpColor(light, dark, 0.05), 0.62);
          ctx.fill();
          ctx.strokeStyle = withAlpha(dark, 0.35);
          ctx.lineWidth = Math.max(0.002, look.px);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(edge * 0.24, edge * 1.14);
          ctx.quadraticCurveTo(edge * 0.02, edge * 0.94, edge * 0.05, edge * 0.8);
          ctx.quadraticCurveTo(edge * 0.2, edge * 0.86, edge * 0.32, edge * 0.84);
          ctx.quadraticCurveTo(edge * 0.32, edge * 1.0, edge * 0.24, edge * 1.14);
          ctx.fillStyle = lerpColor(light, dark, 0.1);
          ctx.fill();
          ctx.stroke();
          ctx.translate(edge * 0.68, -edge * 0.05);
          ctx.rotate(-0.35);
          ctx.scale(edge * 0.56, edge * 0.56);
          drawIron(ctx, { ...look, px: look.px / (edge * 0.56) }, colors[pick(['r', 'b', 'g', 'v'] as Role[], tint)]);
        } else if (!full) {
          spill(ctx, own, edge * 0.55, edge * 0.7, edge * 0.42, 7, bead, look);
        }
      } else if (tier === 1) {
        const [kind, which, tone, turn] = rolls(own, 4);
        ctx.rotate((turn - 0.5) * 1.1);
        if (kind < 0.42) {
          const picture = pick(SMALL, which);
          const wide = Math.max(...picture.map((row) => row.length));
          const scale = Math.min(pitch, (r * 1.62) / Math.max(wide, picture.length));
          const swap = [colors.r, colors.p, colors.y, colors.v, colors.b, colors.g, colors.o, colors.s];
          const beads = pictureBeads(picture, -(wide - 1) / 2, -(picture.length - 1) / 2);
          ctx.scale(scale, scale);
          // The same piece in another main colour
          const main = beads[0].role;
          const painted = tone < 0.5 ? look : { ...look, colors: { ...colors, [main]: pick(swap, tone * 2 - 1) } };
          flatBeads(ctx, beads, painted, scale * unit);
        } else if (kind < 0.7) {
          ctx.scale(r * 0.94, r * 0.94);
          const role = pick(look.bright, which);
          drawTub(ctx, { ...look, px: look.px / r }, own, role, lerpColor(light, pick([colors.s, colors.w, colors.y, colors.p], tone), 0.4));
        } else if (kind < 0.84) {
          ctx.rotate(tone * 2 - 1);
          ctx.scale(r * 0.98, r * 0.98);
          drawTweezers(ctx, { ...look, px: look.px / r }, night ? look.metal : lerpColor(light, dark, 0.42), pick(look.bright, which));
        } else {
          spill(ctx, own, 0, 0, r * 0.95, 17, bead, look, tone < 0.4 ? pick(look.bright, which) : undefined);
        }
      } else {
        spill(ctx, own, 0, 0, r * 0.9, 3, bead, look);
      }
      ctx.restore();
    }
  },
};
