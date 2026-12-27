import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pixelSize', label: 'Pixel Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gnomeKinds', label: 'Gnome Kinds', min: 1, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'gardenRows', label: 'Garden Rows', min: 1, max: 4, step: 1, defaultValue: 3 },
  granularityParam({ min: 0.8 }),
];

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
  };
}

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;

/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

/** Strong tones for clothes and things. With few hues they differ in brightness. */
const paintsOf = (tone: Tone): string[] => [tone(4, 0.5, 0.62), tone(44, 0.7, 0.86), tone(210, 0.42, 0.34), tone(158, 0.46, 0.5), tone(300, 0.44, 0.24), tone(20, 0.66, 0.74)];

/** All numbers below are whole pixels of the picture in the picture */
const ROW = 25;
const STEP = 17;

/** Letters: H hat, h its shade, F face, f its shade, W beard, w its shade, C coat, c its shade, B boots, K dark, G gold, R red, L leaf, l dark leaf, S steel, O wood, P pink */
type Sprite = readonly string[];
const HATS: readonly Sprite[] = [
  // Tall and pointed
  ['.....h.....', '.....H.....', '....HHh....', '....HHh....', '...HHHhh...', '...HHHhh...', '..HHHHHhh..', '..HHHHHhh..', '.HHHHHHHhh.'],
  // Bent at the top
  ['...........', '..G........', '..HHh......', '...HHHh....', '...HHHHh...', '..HHHHHh...', '..HHHHHhh..', '..HHHHHhh..', '.HHHHHHHhh.'],
  // Round, and glad of it
  ['...........', '...........', '...........', '....HHh....', '..HHHHHhh..', '..HHWHHhh..', '.HHHHHHHhh.', '.HWHHHWHhh.', '.HHHHHHHhh.'],
  // Striped
  ['.....G.....', '.....H.....', '....WWW....', '....HHh....', '...WWWWW...', '...HHHhh...', '..WWWWWWW..', '..HHHHHhh..', '.WWWWWWWWW.'],
  // Wide straw
  ['...........', '...........', '...........', '...........', '...GGGGG...', '...GGGGG...', '...RRRRR...', '.GGGGGGGGG.', 'GGGGGGGGGGG'],
];
const FACES: readonly Sprite[] = [
  ['..FFFFFFF..', '..FKFFFKF..', '..FFFPFFF..', '..WWWWWWW..', '..WWWWWWW..', '...WWWWW...', '....WWW....', '.....W.....'],
  ['..FFFFFFF..', '..FKFFFKF..', '.WFFFPFFFW.', '.WWWWWWWWW.', '.WWWKKKWWW.', '.WWWWWWWWW.', '..WWWWWWW..', '...WWWWW...'],
  ['.wFFFFFFFw.', '.wFKFFFKFw.', '.wFFFPFFFw.', '.wfFKKKFfw.', '.w.FFFFF.w.', '.w.......w.', '...........', '...........'],
];
const BODY: Sprite = ['..CCCCCcc..', '.CCCCCCCcc.', '.CCCCCCCcc.', '.KKKKGKKKK.', '.CCCCCCCcc.', '..CCC.Ccc..', '..BBB.BBB..', '.BBBB.BBBB.'];
/** What the hand on the right holds; stands on the ground beside the body */
const TOOLS: readonly Sprite[] = [
  // Spade
  ['OOO', '.O.', '.O.', '.O.', '.O.', '.O.', '.O.', 'SSS', 'SSS', 'SSS', '.S.'],
  // Lantern
  ['.....', '.....', '..O..', '.O.O.', 'OOOOO', 'GGGGG', 'GWWWG', 'GWWWG', 'GGGGG', 'OOOOO'],
  // Rose with nine dots
  ['RPR', 'PRP', 'RPR', '.L.', '.LL', '.L.', 'LL.', '.L.', '.L.'],
  // Can
  ['.....', '.....', '.....', '.....', '.SSS.', '.S.S.', 'SSSSS', 'SSSS.', 'SSSS.'],
  // Rake
  ['K.K.K', 'KKKKK', '..O..', '..O..', '..O..', '..O..', '..O..', '..O..', '..O..', '..O..', '..O..'],
];
const THINGS: readonly Sprite[] = [
  // Mushroom
  ['...RRRR...', '..RRWRRRr.', '.RWRRRRWr.', '.RRRRWRRr.', 'RRRRRRRRrr', '...FFFf...', '...FFFf...', '...FFFf...'],
  // Snail that moves one square a day
  ['K.K......', 'F.F.OOO..', 'FFFOGGGO.', '.FFOGOGO.', '.FFOGGGO.', '.FFFFFFFF'],
  // Rose
  ['..RPR..', '..PRP..', '..RPR..', '...L...', '.L.L.L.', '.LLLLL.', '...L...', '...L...'],
  // Fence
  ['.W...W...W.', 'WWW.WWW.WWW', 'WWWWWWWWWWW', 'WWW.WWW.WWW', 'WWW.WWW.WWW', 'WWWWWWWWWWW', 'WWW.WWW.WWW'],
  // Sunflower
  ['..GGG..', '.GOOOG.', '.GOOOG.', '.GOOOG.', '..GGG..', '...L...', '.L.LL..', '.LLL...', '...L...', '...L...'],
  // House of a mole, the owner is at home
  ['....KK....', '...KKPK...', '..OKKKKO..', '.OOOOOOOO.', 'OOOOOOOOOO'],
];
/** Order of the dots when a tone gets lighter, 4 by 4 */
const DITHER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

// scheme-mode: semantic — bg tints sky and lawn, foregrounds for hats, coats and flowers
export const pixelGardenGnomes: PatternGenerator = {
  name: 'pixel-garden-gnomes',
  displayName: 'Pixel Garden Gnomes',
  description:
    'The gnomes have been saved in few squares and are glad of the round hats. A rose has nine dots, one gnome has a missing row and limps, and the snail moves one square a day.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'pixelSize');
    const kinds = getParam(options, paramDefs, 'gnomeKinds');
    const garden = getParam(options, paramDefs, 'gardenRows');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tone = toneOf(look);
    const paints = paintsOf(tone);
    const raw = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.0149 * size, 3.4);
    // Whole pixels, so that every edge is sharp; only tiny pictures need finer steps
    const px = raw < 3 ? Math.max(0.75, Math.round(raw * 4) / 4) : Math.round(raw);
    const [slideX, slideY, turnKind, turnThing, turnColor] = rolls(forkRand(rand), 5);
    const kindDeck = deckOf(rand, 10);
    const thingDeck = deckOf(rand, THINGS.length);
    const placeAt = forkPlaces(rand);

    const line = lerpColor(ink, tone(230, 0.12, 0.05), 0.4);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const shade = (color: string, by = 0.28) => lerpColor(color, line, by);
    const gold = tone(44, 0.74, 0.84);
    const common: Record<string, string> = {
      W: white, w: lerpColor(white, tone(220, 0.6, 0.6), 0.45), K: line, G: gold, R: tone(4, 0.5, 0.42), r: tone(4, 0.38, 0.3), L: tone(135, 0.44, 0.38), l: tone(150, 0.3, 0.26),
      F: tone(36, 0.86, 0.9), f: tone(30, 0.66, 0.7), S: lerpColor(white, tone(210, 0.5, 0.5), 0.5), O: tone(26, 0.4, 0.36), P: tone(350, 0.74, 0.82), B: shade(tone(26, 0.34, 0.28), 0.2),
    };
    const sky = night ? [tone(225, 0.13, 0.09), tone(222, 0.22, 0.17)] : [tone(200, 0.7, 0.72), tone(196, 0.84, 0.9)];
    const lawn = night ? [tone(150, 0.17, 0.13), tone(140, 0.28, 0.24)] : [tone(140, 0.54, 0.52), tone(105, 0.68, 0.68)];
    const earth = night ? [tone(28, 0.16, 0.12), tone(28, 0.26, 0.2)] : [tone(28, 0.46, 0.4), tone(32, 0.6, 0.56)];

    ctx.save();
    ctx.translate(Math.round(width / 2), Math.round(height / 2));
    const [hx, hy] = [Math.ceil(width / 2 / px) + 1, Math.ceil(height / 2 / px) + 1];
    const batch = new Map<string, number[]>();
    const dot = (color: string, x: number, y: number, w = 1, h = 1) => {
      if (x + w < -hx || x > hx || y + h < -hy || y > hy) return;
      const list = batch.get(color);
      if (list) list.push(x, y, w, h);
      else batch.set(color, [x, y, w, h]);
    };
    const flush = () => {
      for (const [color, list] of batch) {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let i = 0; i < list.length; i += 4) ctx.rect(list[i] * px, list[i + 1] * px, list[i + 2] * px, list[i + 3] * px);
        ctx.fill();
      }
      batch.clear();
    };
    const stamp = (sprite: Sprite, x: number, y: number, colors: Record<string, string>, flip = false, edge?: string) => {
      // Runs of one colour are one rectangle
      const each = (draw: (color: string, i: number, j: number, n: number) => void) => sprite.forEach((text, j) => {
        for (let i = 0; i < text.length; ) {
          let n = 1;
          while (text[i + n] === text[i]) n++;
          if (text[i] !== '.') draw(colors[text[i]] ?? common[text[i]], flip ? text.length - i - n : i, j, n);
          i += n;
        }
      });
      if (edge) {
        each((_, i, j, n) => {
          dot(edge, x + i - 1, y + j, n + 2);
          dot(edge, x + i, y + j - 1, n, 3);
        });
        flush();
      }
      each((color, i, j, n) => dot(color, x + i, y + j, n));
      flush();
    };
    /** Rows from one tone to another by an ordered dither */
    const fade = ([from, to]: readonly string[], top: number, tall: number) => {
      ctx.fillStyle = from;
      ctx.fillRect(-hx * px, top * px, hx * 2 * px, tall * px);
      for (let j = Math.max(0, -hy - top); j < tall && top + j <= hy; j++) {
        const level = (Math.floor((j / tall) * 5) / 4) * 16;
        if (level >= 16) dot(to, -hx, top + j, hx * 2);
        else for (let i = -hx; i <= hx; i++) if (DITHER[wrap(top + j, 4) * 4 + wrap(i, 4)] < level) dot(to, i, top + j);
      }
      flush();
    };

    const [offX, offY] = [Math.round((slideX - 0.5) * STEP * 6), Math.round((slideY - 0.5) * ROW)];
    for (const row of repeats(offY, ROW, hy, ROW)) {
      const floor = offY + row * ROW + 9;
      fade(sky, floor - 19, 15);
      // Hedge line, lawn, and a bed of earth: as many rows of plants as the control says
      for (const i of repeats(offX, 7, hx, 7)) {
        const own = rolls(placeAt(row, i, 60), 2);
        const x = offX + i * 7;
        const high = 2 + Math.floor(own[0] * 3);
        dot(lawn[0], x, floor - 4 - high, 7, high);
        dot(lawn[0], x + 1, floor - 5 - high, 4);
      }
      flush();
      fade(lawn, floor - 4, 6);
      fade(earth, floor + 2, 4);
      const flowers = [common.R, common.G, common.W, common.P];
      for (const i of repeats(offX, 4, hx, 4)) {
        const x = offX + i * 4;
        for (let k = 0; k < garden; k++) {
          // Rows of small flowers: in the earth, in the hedge, on the lawn and in the sky as stars
          const y = [floor + 3, floor - 7, floor - 2, floor - 16][k];
          if (k === 3) {
            if (wrap(i, 3) === 0) dot(night ? gold : white, x + 1, y, 1);
          } else if (k === 0) {
            dot(common.L, x + 1, y, 1, 2);
            dot(common.l, x, y + 1, 3);
            dot(flowers[wrap(i + row + Math.floor(turnColor * 4), 4)], x + 1, y - 1);
          } else if (k === 2 || wrap(i, 2) === 1) {
            const color = flowers[wrap(Math.floor(i / 2) + row + k, 4)];
            dot(color, x, y);
            if (k === 1) dot(color, x + 1, y - 1);
          }
        }
      }
      flush();

      const shift = offX + wrap(row, 2) * 8;
      for (const col of repeats(shift, STEP, hx, STEP)) {
        const own = rolls(placeAt(row, col), 6);
        const id = col + row * 3;
        const x = shift + col * STEP;
        const kind = kindDeck[wrap(id + Math.floor(turnKind * 10), 10) % kinds];
        const hat = paints[wrap(kind + (kinds > 1 ? id : 0) + Math.floor(turnColor * 6), 6)];
        const coat = distinct(hat, [paints[wrap(kind * 2 + 1 + Math.floor(turnColor * 6), 6)], paints[wrap(kind + 3, 6)], white], 80);
        const skin = distinct(night ? sky[1] : sky[0], [look.skins[Math.floor(own[1] * look.skins.length)], look.skins[0]], 30);
        const colors = { H: hat, h: shade(hat), C: coat, c: shade(coat), F: skin, f: shade(skin, 0.2) };
        const flip = own[2] < 0.5;
        const foot = floor + 1;
        if (own[0] < 0.07) {
          stamp(THINGS[thingDeck[wrap(id, 6)]], x + 2, foot - THINGS[thingDeck[wrap(id, 6)]].length, common, flip, line);
          continue;
        }
        const face = FACES[[0, 1, 0, 2, 1, 0, 1, 2, 0, 1][kind]];
        const top = HATS[[0, 2, 1, 3, 4, 2, 0, 1, 3, 2][kind]];
        const gnome = [...top, ...BODY.map(() => '...........'), '', '', ''].slice(0, 20).map((text, j) => {
          const over = (a: string | undefined, b: string | undefined) => Array.from({ length: 11 }, (_, i) => (b?.[i] && b[i] !== '.' ? b[i] : (a?.[i] ?? '.'))).join('');
          return over(over(text, BODY[j - 12]), face[j - 9]);
        });
        const limps = wrap(id + Math.floor(turnThing * 8), 8) === 2;
        const tool = TOOLS[[0, 3, 1, 2, 4, 2, 4, 3, 1, 0][kind]];
        if (limps) {
          // A row is missing: the legs stand one square beside the rest
          stamp(gnome.slice(16), x + 2, foot - 4, colors, flip, line);
          stamp(gnome.slice(0, 15), x + 1, foot - 20, colors, flip, line);
        } else stamp(gnome, x + 1, foot - 20, colors, flip, line);
        stamp(tool, flip ? x - 2 : x + 11, foot - tool.length, common, flip, line);
        // Between two gnomes: something that grows, or the snail
        if (own[3] < 0.5) {
          const thing = THINGS[thingDeck[wrap(id * 2 + 1 + Math.floor(turnThing * 6), 6)]];
          stamp(thing, x + (flip ? 9 : -6), foot + 2 - thing.length, common, own[4] < 0.5, line);
        }
      }
    }
    ctx.restore();
  },
};
