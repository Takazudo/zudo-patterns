import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blockSize', label: 'Block Size', min: 0.8, max: 1.4, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'hazards', label: 'Hazards', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'layersDeep', label: 'Background Layers', min: 1, max: 4, step: 1, defaultValue: 3 },
  granularityParam({ min: 0.7 }),
];

/** Pixels along the side of one block. */
const T = 8;
const CELL = 10;
const STOREY = 5;
const CASTLE = { wide: 12, tall: 10, period: 56 };

type Paint = Record<string, string>;

// Letters name colours: k line, a and b body and its shade, w white, t trim, c gold.
const HEROES: readonly (readonly string[])[] = [
  [
    '...tt..tt...',
    '....tttt....',
    '...kktkkk...',
    '..kaaaaaak..',
    '.kaaaaaaaak.',
    '.kaaakaakak.',
    '.kaaakaakak.',
    '.kaaaaaaaak.',
    'tttttttttttk',
    't.kbaaaaak..',
    '..kbbaaaak..',
    '..kkkkkkkk..',
    '..kk....kk..',
    '.kkk....kkk.',
  ],
  [
    '.....cc.....',
    '.....kk.....',
    '.kkkkkkkkkk.',
    '.kaaaaaaaak.',
    '.kakkkkkkak.',
    '.kakwkkwkak.',
    '.kakwkkwkak.',
    '.kakkkkkkak.',
    '.kaaaaaaaak.',
    'kkbbbbbbbbkk',
    'k.kkkkkkkk.k',
    '...kk..kk...',
    '..kkk..kkk..',
  ],
  [
    '.kk......kk.',
    '.kak....kak.',
    '.kaakkkkaak.',
    '.kaaaaaaaak.',
    'kaawwaawwaak',
    'kaawkaawkaak',
    'kaawwaawwaak',
    'kaaaattaaaak',
    '.kaaaaaaaak.',
    'ttkbbbbbbktt',
    '.ttkbbbbktt.',
    '...kkkkkk...',
    '...kk..kk...',
  ],
  [
    '....kkkk....',
    '...ktttttk..',
    '..kttttttttk',
    '.kkkkkkkkkk.',
    '.kawkaawkak.',
    '.kawkaawkak.',
    '.kaaaaaaaak.',
    '.kaakkkkaak.',
    '..kaaaaaak..',
    '.kbbbccbbbk.',
    'kakbbbbbbkak',
    '..kbbkkbbk..',
    '..kkk..kkk..',
  ],
];

const WALKERS: readonly (readonly string[])[] = [
  ['...kkkk...', '..kaaaak..', '.kaaaaaak.', '.kakaakak.', 'kaakaakaak', 'kaaaaaaaak', 'kabbabbabk', '.kkkkkkkk.'],
  [
    '..k..k..k...',
    '..kakaka....',
    '.kaakaakak..',
    'kaaaaaaaakkk',
    'kaaaaaakwwwk',
    'kbaaaabkwkwk',
    '.kbbbbbkwwwk',
    '..kk.kk.kkk.',
  ],
  ['..kkkkkk....', '.kttttttk...', 'kttkkkttkk.k', 'ktkttktktk.k', 'ktkkttktkaka', 'kttttttkaaak', '.kkkkkkaaaak', 'kbbbbbbbbbk.'],
];
const FLYER = ['.k........k.', 'kak.k..k.kak', 'kaakaaaakaak', 'kaaakaakaaak', '.kkaaaaaakk.', '...kwaawk...', '....k..k....'];
const COIN = ['..kk..', '.kcck.', 'kcwcck', 'kcwcck', 'kcwcck', 'kcwcck', '.kcck.', '..kk..'];
const HEART = ['.kk.kk.', 'katkaak', 'kwaaaak', 'kaaaaak', '.kaaak.', '..kak..', '...k...'];
const CHEST = ['.kkkkkkkkkk.', 'kaaaaaaaaaak', 'kabbbbbbbbak', 'kkkkkcckkkkk', 'kaaakcckaaak', 'kabbbkkbbbak', 'kabbbbbbbbak', 'kkkkkkkkkkkk'];
const SPIKES = ['..k...k.', '..k...k.', '.kwk.kwk', '.kwk.kwk', '.kwk.kwk', 'kwwkkwwk', 'kwwkkwwk', 'kkkkkkkk'];
const FLAG = ['kttt....', 'ktttttt.', 'kttttttt', 'ktttttt.', 'kttt....', 'k.......', 'k.......', 'k.......', 'k.......', 'k.......', 'k.......', 'k.......', 'k.......', 'k.......'];
const CRATE = ['kkkkkkkk', 'kaaaaaak', 'kakaakak', 'kaakkaak', 'kaakkaak', 'kakaakak', 'kaaaaaak', 'kkkkkkkk'];
const SHRUB = ['....kkk.....', '..kkaaakk...', '.kaawaaaakk.', 'kaaaaaaaaaak', 'kaabaaaabaak', 'kbbbabbbbabk'];
const FLOWER = ['.tt.tt.', '.ttctt.', '..tct..', '.tt.tt.', '...g...', '.g.g.g.', '..ggg..', '...g...'];

const TUFT = [3, 4, 3, 2, 3, 4, 4, 2];

const pick = <V,>(list: readonly V[], roll: number): V => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

// scheme-mode: semantic — bg sky, green turf and gold coins where the palette has them, tints for the far layers
export const sideScrollerLevel: PatternGenerator = {
  name: 'side-scroller-level',
  displayName: 'Side-Scroller Level',
  description:
    'A pixel-art platform game level: turf and brick platforms to jump on, ladders, coins, spikes, a castle with flags, clouds, pale hills and small invented heroes and critters. Retro 8-bit video game, arcade.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const hazards = getParam(options, paramDefs, 'hazards');
    const layersDeep = getParam(options, paramDefs, 'layersDeep');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);
    const oversample = getOversampleScale(options);

    // ── Colours
    const depth = (color: string) => contrastRatio(color, '#000000');
    const pool = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const seen = pool.length > 0 ? pool : fgColors;
    const ink = seen.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = depth(bg) < depth(ink);
    const [line, white] = night ? [bg, ink] : [ink, bg];
    const spare = withoutColor(seen, ink);
    /** A fill that lets black lines and white eyes show on it. */
    const fill = (color: string) => (contrastRatio(color, line) < 2 ? lerpColor(color, white, 0.42) : color);
    const solids = spare.map(fill);
    const shade = (color: string, amount = 0.28) => lerpColor(color, line, amount);
    const turf = whole() < 0.62 ? nearestHue(solids, 135) : pick(solids, whole());
    const notTurf = withoutColor(solids, turf);
    const earth = notTurf === solids ? turf : whole() < 0.6 ? nearestHue(notTurf, 22) : pick(notTurf, whole());
    const soil = earth === turf ? lerpColor(turf, night ? line : white, 0.5) : lerpColor(earth, line, night ? 0.45 : 0.12);
    const rest = withoutColor(notTurf, earth);
    const brick = pick(rest, whole());
    const gold = nearestHue(solids, 47);
    const danger = nearestHue(solids, 5);
    const stone = lerpColor(brick, white, 0.35);
    const cool = nearestHue(spare, 215);

    // ── Whole pixels, counted from the middle of the picture's bottom edge
    const { width, height } = enterVisibleFrame(ctx, options);
    const margin = { x: ((oversample - 1) * width) / 2, y: ((oversample - 1) * height) / 2 };
    ctx.translate(Math.round(margin.x) - margin.x, Math.round(margin.y) - margin.y);
    const p = Math.max(1, Math.round((Math.min(width, height) * 0.0081 * blockSize) / granularity));
    const middle = Math.round(width / 2);
    const floor = Math.ceil(height);
    const left = -Math.ceil((width / 2 + margin.x) / p) - 1;
    const right = -left;
    const top = Math.ceil((height + margin.y) / p) + 1;
    const below = -Math.ceil(margin.y / p) - 1;
    const colL = Math.floor(left / T);
    const colR = Math.ceil(right / T);
    const viewCols = width / p / T;
    /** Fills a box whose bottom left pixel is (x, y); y points up. */
    const box = (x: number, y: number, w: number, h: number, color: string) => {
      if (w <= 0 || h <= 0 || x > right || x + w < left || y > top) return;
      ctx.fillStyle = color;
      ctx.fillRect(middle + x * p, floor - (y + h) * p, w * p, h * p);
    };
    const sprite = (rows: readonly string[], x: number, y: number, paint: Paint, flip = false) => {
      if (x > right || x + rows[0].length < left || y > top) return;
      rows.forEach((row, r) => {
        for (let i = 0; i < row.length; ) {
          const letter = row[i];
          let end = i + 1;
          while (row[end] === letter) end++;
          if (letter !== '.') box(flip ? x + row.length - end : x + i, y + rows.length - 1 - r, end - i, 1, paint[letter]);
          i = end;
        }
      });
    };

    // ── Sky: sun or moon, stars, clouds
    const discR = 13 + Math.floor(whole() * 5);
    const discX = Math.round((whole() - 0.5) * viewCols * T * 0.7);
    const discY = Math.round((height / p) * (0.72 + whole() * 0.1));
    const disc = (r: number, color: string) => {
      for (let y = -r; y < r; y++) {
        const half = Math.round(Math.sqrt(Math.max(0, r * r - (y + 0.5) ** 2)));
        box(discX - half, discY + y, half * 2, 1, color);
      }
    };
    disc(discR + 3, lerpColor(bg, gold, night ? 0.24 : 0.16));
    disc(discR, lerpColor(bg, gold, night ? 0.88 : 0.5));
    if (night) {
      for (let c = colL; c <= colR; c++) {
        for (let r = 3; r * T < top; r++) {
          const random = place(9, c, r);
          const [chance, x, y] = [random(), Math.floor(random() * T), Math.floor(random() * T)];
          if (chance < 0.1) box(c * T + x, r * T + y, 1, 1, lerpColor(bg, white, 0.6));
        }
      }
    }
    const cloudTone = night ? lerpColor(bg, cool, 0.34) : lerpColor(white, cool, 0.2);
    const cloud = (x: number, y: number, size: number, bumps: number[]) => {
      const w = Math.round(size * 2.6);
      for (let i = 0; i < w; i++) {
        let h = 0;
        for (const [k, at] of [0.24, 0.52, 0.78].entries()) {
          const r = size * (k === 1 ? 0.62 : 0.4) * (0.85 + bumps[k] * 0.3);
          const dx = i + 0.5 - at * w;
          if (Math.abs(dx) < r) h = Math.max(h, Math.sqrt(r * r - dx * dx) + 1);
        }
        const tall = Math.round(h);
        if (tall === 0) continue;
        box(x + i, y, 1, tall, cloudTone);
        box(x + i, y + tall - 1, 1, 1, lerpColor(cloudTone, white, night ? 0.35 : 0.9));
        box(x + i, y, 1, 1, lerpColor(cloudTone, night ? bg : cool, 0.3));
      }
    };
    for (let c = Math.floor(left / 46) - 1; c * 46 <= right; c++) {
      for (let r = 0; (r + 1) * 22 < top + 20; r++) {
        const random = place(8, c, r);
        const [chance, x, y, size, ...bumps] = Array.from({ length: 7 }, random);
        if (chance < 0.42) cloud(Math.round((c + x * 0.6 + (r % 2) * 0.5) * 46), 46 + r * 22 + Math.round(y * 9), Math.round(9 + size * size * 9), bumps);
      }
    }

    // ── Paler layers behind
    for (let layer = 3; layer >= 0; layer--) {
      const random = place(7, layer);
      const [a, b, c, tone] = [random() * 6, random() * 6, random() * 6, random()];
      if (layer >= layersDeep) continue;
      const near = 1 - layer / 4;
      const base = lerpColor(cool, layer % 2 === 0 ? turf : earth, tone < 0.5 ? 0.35 : 0.7);
      const tint = lerpColor(bg, base, (night ? 0.12 : 0.14) + near * 0.24);
      const crest = lerpColor(tint, night ? base : white, 0.28);
      const height0 = 24 + layer * 13;
      for (let x = left; x <= right; x++) {
        let h: number;
        if (layer === 3) {
          // Jagged peaks
          const u = x / 34 + a;
          const v = x / 21 + b;
          h = height0 + 15 * Math.abs((((u % 2) + 2) % 2) - 1) * 1.4 + 7 * Math.abs((((v % 2) + 2) % 2) - 1);
        } else if (layer === 1) {
          // Tree tops
          const i = Math.floor(x / 13);
          const tree = place(6, i);
          const r = 7 + tree() * 3;
          const dx = x - (i + 0.5) * 13;
          h = height0 - 6 + tree() * 9 + Math.sqrt(Math.max(0, r * r - dx * dx));
        } else {
          h = height0 + 10 * Math.sin(x / 23 + a) + 5 * Math.sin(x / 11 + b) + 3 * Math.sin(x / 47 + c);
        }
        const tall = Math.round(h);
        box(x, below, 1, tall - below, tint);
        box(x, tall - 1, 1, layer === 3 && tall > height0 + 17 ? tall - height0 - 16 : 1, crest);
      }
    }

    // ── Ground, in blocks
    const side = whole() < 0.5 ? -1 : 1;
    const castleAt = Math.round(side * viewCols * (0.16 + whole() * 0.2) - CASTLE.wide / 2);
    const castleSpot = (col: number) => wrapIndex(col - castleAt, CASTLE.period);
    const byCastle = (col: number, room = 0) => castleSpot(col + room) < CASTLE.wide + room * 2;
    const groundCell = (cell: number) => {
      const random = place(1, cell);
      const [level, pit, pitAt, pitWide, wet] = Array.from({ length: 5 }, random);
      return { level: 2 + Math.floor(level * 2.6), pit: pit < 0.15 + hazards * 0.7, from: 3 + Math.floor(pitAt * 3), wide: pitWide < 0.6 ? 2 : 3, wet: wet < 0.4 };
    };
    const castleLevel = (col: number) => groundCell(Math.floor((col - castleSpot(col)) / CELL)).level;
    /** Height of the ground in blocks; 0 over a pit. */
    const groundAt = (col: number) => {
      if (byCastle(col, 1)) return castleLevel(col + 1);
      const cell = groundCell(Math.floor(col / CELL));
      const at = wrapIndex(col, CELL);
      return cell.pit && at >= cell.from && at < cell.from + cell.wide ? 0 : cell.level;
    };

    const drawCastle = (col: number) => {
      const x = col * T;
      const y = castleLevel(col) * T;
      const wall = stone;
      const dark = shade(wall, 0.3);
      const lit = fill(gold);
      const roof = danger === brick ? turf : danger;
      const speckle = place(5, col);
      const bricks = (bx: number, by: number, w: number, h: number) => {
        for (let i = 0; i < (w * h) / 46; i++) {
          const [sx, sy] = [Math.floor(speckle() * (w - 6)), Math.floor((speckle() * (h - 4)) / 4) * 4];
          box(bx + 2 + sx, by + 2 + sy, 4, 1, dark);
          box(bx + 2 + sx, by + 3 + sy, 1, 1, dark);
        }
      };
      const block = (bx: number, by: number, w: number, h: number) => {
        box(bx - 1, by, w + 2, h + 1, line);
        box(bx, by, w, h, wall);
        box(bx + w - 3, by, 3, h, dark);
        bricks(bx, by, w - 3, h);
      };
      const battlements = (bx: number, by: number, w: number) => {
        for (let i = 0; i * 6 < w; i++) {
          box(bx + i * 6 - 1, by, 6, 6, line);
          box(bx + i * 6, by - 1, 4, 6, wall);
        }
      };
      const cone = (bx: number, by: number, w: number) => {
        const half = w / 2;
        for (let i = 0; i <= w; i++) {
          const reach = Math.max(1, Math.round(half * (1 - i / w)));
          box(bx + half - reach - 1, by + i, reach * 2 + 2, 1, line);
          if (i < w) {
            box(bx + half - reach, by + i, reach * 2, 1, roof);
            box(bx + half, by + i, reach, 1, shade(roof, 0.22));
          }
        }
        box(bx + half - 1, by + w, 1, 9, line);
        box(bx + half, by + w + 5, 7, 4, lit);
      };
      const windowAt = (bx: number, by: number) => {
        box(bx - 1, by - 1, 6, 9, line);
        box(bx, by, 4, 7, lit);
        box(bx, by + 6, 1, 1, line);
        box(bx + 3, by + 6, 1, 1, line);
        box(bx, by + 3, 4, 1, line);
      };
      block(x + 36, y, 24, 58);
      cone(x + 33, y + 58, 30);
      windowAt(x + 46, y + 44);
      block(x + 12, y, 72, 34);
      battlements(x + 12, y + 34, 72);
      for (const tx of [2, 74]) {
        block(x + tx, y, 20, 46);
        cone(x + tx - 3, y + 46, 26);
        windowAt(x + tx + 8, y + 31);
        windowAt(x + tx + 8, y + 14);
      }
      // Gate with a portcullis
      for (let i = 0; i < 20; i++) {
        const h = 14 + Math.round(Math.sqrt(100 - (i - 9.5) ** 2) * 0.9);
        box(x + 38 + i, y, 1, h, line);
        if (i > 1 && i < 18 && i % 4 !== 1) for (let k = 0; k * 4 < h - 4; k++) box(x + 38 + i, y + k * 4, 1, 1, dark);
        if (i > 1 && i < 18 && i % 4 === 1) box(x + 38 + i, y + 1, 1, h - 4, dark);
      }
      windowAt(x + 27, y + 17);
      windowAt(x + 65, y + 17);
    };
    for (let col = castleAt + Math.floor((colL - castleAt) / CASTLE.period) * CASTLE.period; col <= colR; col += CASTLE.period) drawCastle(col);

    for (let col = colL; col <= colR; col++) {
      const h = groundAt(col);
      const random = place(4, col);
      const x = col * T;
      if (h === 0) {
        const cell = groundCell(Math.floor(col / CELL));
        box(x, below, T, 6 - below, shade(soil, 0.35));
        if (cell.wet) {
          const wave = [6, 7, 7, 6, 5, 4, 4, 5];
          const water = lerpColor(fill(cool), line, 0.1);
          for (let i = 0; i < T; i++) {
            box(x + i, below, 1, wave[i] + 3 - below, water);
            box(x + i, wave[i] + 2, 1, 1, white);
          }
        } else sprite(SPIKES, x, 5, { k: line, w: danger });
        continue;
      }
      const y = h * T;
      box(x, below, T, y - below, soil);
      // Pebbles
      for (let r = Math.floor(below / T); r < h; r++) {
        const stones = place(3, col, r);
        const [chance, sx, sy] = [stones(), Math.floor(stones() * 4), Math.floor(stones() * 4)];
        if (chance > 0.6 || r === h - 1) continue;
        box(x + 1 + sx, r * T + sy, 3, 2, shade(soil, 0.3));
        box(x + 1 + sx, r * T + sy + 1, 2, 1, lerpColor(soil, white, 0.35));
      }
      const teeth = [3, 4, 5, 4, 3, 5, 4, 3];
      for (let i = 0; i < T; i++) {
        const deep = teeth[(i + Math.floor(random() * 2)) % T];
        box(x + i, y - deep - 1, 1, 1, shade(soil, 0.45));
        box(x + i, y - deep, 1, deep, turf);
      }
      box(x, y - 1, T, 1, lerpColor(turf, white, 0.45));
      box(x, y, T, 1, line);
      for (const [next, edge] of [[groundAt(col - 1), 0], [groundAt(col + 1), T - 1]]) if (next < h) box(x + edge, next * T, 1, (h - next) * T, line);
    }

    // ── Platforms, storey by storey. Neighbours lie two or three blocks apart, which a hero can jump.
    interface Platform {
      from: number;
      to: number;
      /** Height of its upper side, in blocks. */
      y: number;
      kind: number;
    }
    const storeys = Math.ceil(top / T / STOREY) + 1;
    const cells = new Map<string, Platform>();
    const cellL = Math.floor(colL / CELL) - 1;
    const cellR = Math.ceil(colR / CELL) + 1;
    const startOf = (storey: number, cell: number) => cell * CELL + ((storey * 7) % CELL) + Math.floor(place(2, storey, cell)() * 4);
    for (let storey = 1; storey <= storeys; storey++) {
      for (let cell = cellL - 1; cell <= cellR; cell++) {
        const random = place(2, storey, cell);
        random();
        const [here, gap, rise, kind, cut] = Array.from({ length: 5 }, random);
        const from = startOf(storey, cell);
        const to = startOf(storey, cell + 1) - (gap < 0.5 ? 2 : 3) - (cut < 0.3 ? 2 : 0);
        const y = 3 + storey * STOREY - (rise < 0.5 ? 1 : 0);
        if (here > 0.76) continue;
        const nearCastle = Array.from({ length: to - from + 2 }, (_, i) => from - 1 + i).some((col) => byCastle(col) && y < castleLevel(col) + CASTLE.tall + 3);
        if (!nearCastle) cells.set(`${storey},${cell}`, { from, to, y, kind: Math.floor(kind * 3) });
      }
    }
    const platformUnder = (col: number, y: number) => {
      let best: Platform | undefined;
      for (const other of cells.values()) if (other.y < y && col >= other.from && col < other.to && (!best || other.y > best.y)) best = other;
      return best;
    };
    const ladderPaint = { rail: line, step: fill(gold) };
    const ladder = (col: number, from: number, to: number) => {
      const x = col * T;
      box(x, from * T, 1, (to - from) * T + 2, ladderPaint.rail);
      box(x + 7, from * T, 1, (to - from) * T + 2, ladderPaint.rail);
      box(x + 1, from * T, 1, (to - from) * T + 1, ladderPaint.step);
      box(x + 6, from * T, 1, (to - from) * T + 1, ladderPaint.step);
      for (let y = from * T + 1; y < to * T; y += 3) box(x + 1, y, 6, 1, ladderPaint.step);
    };
    const drawPlatform = ({ from, to, y, kind }: Platform, seed: number) => {
      const [x, w, yy] = [from * T, (to - from) * T, y * T];
      if (kind === 0) {
        // Floating island: turf on a lump of earth that narrows downwards
        const random = place(0, seed, from);
        const lumps = [random() * 6, random() * 6];
        for (let i = 0; i < w; i++) {
          const edge = Math.min(i, w - 1 - i);
          const deep = Math.min(5 + edge * 1.1, 9 + 2.4 * Math.sin(i / 4 + lumps[0]) + 1.6 * Math.sin(i / 2.2 + lumps[1]));
          const d = Math.max(4, Math.round(deep));
          box(x + i, yy - d - 1, 1, d + 1, line);
          box(x + i, yy - d, 1, d, soil);
          if (d > 8) box(x + i, yy - d, 1, 2, shade(soil, 0.3));
          box(x + i, yy - TUFT[i % T], 1, TUFT[i % T], turf);
        }
        for (const ex of [x - 1, x + w]) box(ex, yy - 4, 1, 4, line);
        box(x, yy - 1, w, 1, lerpColor(turf, white, 0.45));
        box(x, yy, w, 1, line);
      } else {
        const body = kind === 1 ? brick : lerpColor(fill(gold), earth, 0.35);
        box(x - 1, yy - T + 1, w + 2, T - 2, line);
        box(x, yy - T, w, T, line);
        box(x, yy - T + 1, w, T - 2, body);
        box(x, yy - 2, w, 1, lerpColor(body, white, 0.5));
        box(x, yy - T + 1, w, 1, shade(body));
        if (kind === 1) {
          box(x, yy - 5, w, 1, line);
          for (let i = 0; i < w / 4; i++) box(x + i * 4 + (i % 2 ? 3 : 1), i % 2 ? yy - 4 : yy - T + 1, 1, i % 2 ? 3 : 2, line);
        } else {
          for (let i = 1; i < w / T; i++) box(x + i * T, yy - T + 1, 1, T - 2, line);
          for (let i = 0; i < w / T; i++) for (const nail of [2, 6]) box(x + i * T + nail, yy - 4, 1, 1, shade(body, 0.6));
          for (const post of [x + 3, x + w - 6]) {
            box(post, yy - T - 5, 3, 5, line);
            box(post + 1, yy - T - 5, 1, 5, body);
          }
        }
      }
    };

    for (const [key, platform] of cells) {
      const [storey, cell] = key.split(',').map(Number);
      const random = place(10, storey, cell);
      const [want, at] = [random(), random()];
      const inner = platform.to - platform.from - 2;
      for (let i = 0; i < inner && want < 0.7; i++) {
        const col = platform.from + 1 + ((Math.floor(at * inner) + i) % inner);
        const foot = Math.max(platformUnder(col, platform.y)?.y ?? 0, groundAt(col));
        if (foot === 0 || platform.y - foot > 7 || byCastle(col)) continue;
        ladder(col, foot, platform.y);
        break;
      }
    }
    for (const [key, platform] of cells) drawPlatform(platform, Number(key.split(',')[0]));

    // ── What stands on it all
    const paintOf = (a: string): Paint => {
      const others = withoutColor(solids, a);
      return { k: line, a, b: shade(a), w: white, t: contrastingColor(a, [danger, ...others, white], 1.25), c: gold, g: shade(turf, 0.2) };
    };
    const coins = (x: number, y: number, count: number, arch: number) => {
      for (let i = 0; i < count; i++) {
        const lift = arch * Math.round(8 * Math.sin((Math.PI * (i + 0.5)) / count));
        sprite(COIN, x + i * 9, y + lift, { k: line, c: gold, w: lerpColor(gold, white, 0.75) });
      }
    };
    /** Fills one stretch of flat floor, from column `from` up to `to`. */
    const people = (from: number, to: number, y: number, random: () => number, heroTime: boolean) => {
      const [who, color, spot, flip, extra, extraAt, foe, foeAt, money] = Array.from({ length: 9 }, random);
      const x0 = from * T;
      const room = (to - from) * T;
      if (room < 16) return;
      const slots = Math.floor(room / 16);
      const heroSlot = Math.floor(spot * slots);
      if (heroTime) sprite(pick(HEROES, who), x0 + heroSlot * 16 + 2, y, paintOf(pick(solids, color)), flip < 0.4);
      if (byCastle(from)) return;
      const other = (roll: number) => {
        const slot = Math.floor(roll * slots);
        return slot === heroSlot && heroTime ? (slots > 1 ? (slot + 1) % slots : -1) : slot;
      };
      const foeSlot = other(foeAt);
      const hasFoe = foe < hazards * 0.72 && foeSlot >= 0;
      if (hasFoe) {
        if (foe < hazards * 0.24) for (const i of [0, 1]) sprite(SPIKES, x0 + foeSlot * 16 + i * T, y, { k: line, w: danger });
        else sprite(pick(WALKERS, foe * 31 % 1), x0 + foeSlot * 16 + 2, y, paintOf(contrastingColor(soil, [danger, ...solids], 1.2)), flip > 0.5);
      }
      const slot = other(extraAt);
      if (slot >= 0 && !(hasFoe && slot === foeSlot)) {
        const x = x0 + slot * 16 + 2;
        if (extra < 0.2) sprite(SHRUB, x, y, paintOf(turf));
        else if (extra < 0.38) sprite(FLOWER, x + 3, y, paintOf(turf));
        else if (extra < 0.52) sprite(CHEST, x, y, paintOf(earth));
        else if (extra < 0.68) for (const [cx, cy] of extra < 0.6 ? [[0, 0], [T, 0], [4, T]] : [[2, 0]]) sprite(CRATE, x + cx - 2, y + cy, paintOf(lerpColor(fill(gold), earth, 0.35)));
        else if (extra < 0.8) sprite(FLAG, x + 3, y, paintOf(brick));
      }
      if (money < 0.62) {
        const count = Math.min(slots * 2 - 1, 3 + Math.floor(money * 5));
        coins(x0 + Math.floor((room - count * 9) / 2), y + (heroTime ? 21 : 13), count, money < 0.3 ? 1 : 0);
      }
    };
    for (const [key, platform] of cells) {
      const [storey, cell] = key.split(',').map(Number);
      const random = place(11, storey, cell);
      people(platform.from, platform.to, platform.y * T + 1, random, random() < 0.42);
    }
    for (let cell = cellL; cell <= cellR; cell++) {
      const random = place(12, cell);
      // Flat stretches of the ground in this cell
      let from = cell * CELL;
      for (let col = from; col <= (cell + 1) * CELL; col++) {
        if (col < (cell + 1) * CELL && groundAt(col) === groundAt(from) && byCastle(col) === byCastle(from)) continue;
        const h = groundAt(from);
        if (h > 0) people(from, col, h * T + 1, random, random() < 0.5);
        from = col;
      }
      // Coins over a pit show where to jump.
      const { pit, from: at, wide } = groundCell(cell);
      const col = cell * CELL + at;
      if (pit && groundAt(col) === 0 && groundAt(col + wide - 1) === 0) coins(col * T + (wide * T - 27) / 2, (groundCell(cell).level + 1) * T + 4, 3, 1);
    }
    // Flyers and hearts in the open air
    for (let c = Math.floor(colL / 9) - 1; c * 9 <= colR; c++) {
      for (let r = 1; r * STOREY * T < top; r++) {
        const random = place(13, c, r);
        const [chance, dx, color] = Array.from({ length: 3 }, random);
        const col = c * 9 + Math.floor(dx * 7);
        const y = 3 + r * STOREY;
        const blocked = [0, 1].some((i) => [...cells.values()].some((q) => col + i >= q.from - 1 && col + i <= q.to && Math.abs(q.y - y) < 4) || byCastle(col + i, 1));
        if (blocked) continue;
        if (chance < hazards * 0.34) sprite(FLYER, col * T + 2, y * T + 2, paintOf(pick(solids, color)));
        else if (chance > 0.93) sprite(HEART, col * T, y * T + 4, { k: line, a: danger, t: danger, w: white });
      }
    }
    ctx.restore();
  },
};
