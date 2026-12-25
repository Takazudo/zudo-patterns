import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'windowSize', label: 'Window Size', min: 0.8, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stacking', label: 'Stacking', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'clutter', label: 'Clutter', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

/** Screen dots along the short side at granularity 1. All sizes below are in these dots. */
const DOTS = 160;
const CELL_X = 112;
const CELL_Y = 88;
const TRAIL_X = 330;
const TRAIL_Y = 230;
const TITLE = 9;
type Ctx = CanvasRenderingContext2D;

/** Pictures dot by dot: # outline, a and b colours, o light, . nothing. */
const ICONS = {
  folder: ['..####........', '.#aaaa#.......', '#aaaaaa######.', '#aaaaaaaaaaaa#', '#oooooooooooo#', '#aaaaaaaaaaaa#', '#aaaaaaaaaaaa#', '#aaaaaaaaaaaa#', '#aaaaaaaaaaaa#', '#aaaaaaaaaaaa#', '.############.'],
  floppy: ['###########..', '#aa#oo#ooaa#.', '#aa#oo#ooaaa#', '#aa#oo#ooaaa#', '#aa#######aa#', '#aaaaaaaaaaa#', '#aaaaaaaaaaa#', '#a#########a#', '#a#ooooooo#a#', '#a#obbbbbo#a#', '#a#ooooooo#a#', '#a#obbbooo#a#', '#############'],
  bin: ['....###....', '.#########.', '#aaaaaaaaa#', '.#########.', '.#aaaaaaa#.', '.#a#a#a#a#.', '.#a#a#a#a#.', '.#a#a#a#a#.', '.#a#a#a#a#.', '.#a#a#a#a#.', '.#aaaaaaa#.', '..#######..'],
  page: ['########...', '#oooooo##..', '#oooooo#o#.', '#obbbbo####', '#ooooooooo#', '#obbbbbbbo#', '#ooooooooo#', '#obbbbbbbo#', '#ooooooooo#', '#obbbbbooo#', '#ooooooooo#', '###########'],
  computer: ['##############', '#oooooooooooo#', '#o##########o#', '#o#aaaaaaaa#o#', '#o#abbaaaaa#o#', '#o#aaaaabba#o#', '#o#aaaaaaaa#o#', '#o##########o#', '#oooooooobboo#', '##############', '...#oooooo#...', '.############.'],
  letter: ['##############', '##oooooooooo##', '#o##oooooo##o#', '#ooo##oo##ooo#', '#ooooo##ooooo#', '#ooooooaooooo#', '#oooooooooooo#', '#oooooooooooo#', '##############'],
  globe: ['....#####....', '..##aabaa##..', '.#abbbaabaa#.', '.#bbbbaabba#.', '#aabbbaaabba#', '#aaabbaaabba#', '#aaaabaaaaba#', '#aaaabbbaaaa#', '#aaaabbbbaaa#', '.#aaaabbbaa#.', '.#aaaabbaaa#.', '..##aabaa##..', '....#####....'],
  hourglass: ['###########', '.#ooooooo#.', '.#oaaaaao#.', '..#aaaaa#..', '...#aaa#...', '....#a#....', '....#a#....', '...#oao#...', '..#ooaoo#..', '.#ooaaaoo#.', '.#aaaaaaa#.', '###########'],
  note: ['...########', '...#aaaaaa#', '...########', '...#......#', '...#......#', '...#......#', '.###...####', '#aa#..#aaa#', '#aa#..#aaa#', '.##....###.'],
  heart: ['.aa.aa.', 'aaaaaaa', 'aaaaaaa', '.aaaaa.', '..aaa..', '...a...'],
  diamond: ['...a...', '..aaa..', '.aaaaa.', 'aaaaaaa', '.aaaaa.', '..aaa..', '...a...'],
  spade: ['...a...', '..aaa..', '.aaaaa.', 'aaaaaaa', 'aaaaaaa', '.a.a.a.', '..aaa..'],
  club: ['..aaa..', '..aaa..', 'aa.a.aa', 'aaaaaaa', 'aa.a.aa', '...a...', '..aaa..'],
  arrow: ['#..........', '##.........', '#o#........', '#oo#.......', '#ooo#......', '#oooo#.....', '#ooooo#....', '#oooooo#...', '#ooooooo#..', '#oooo#####.', '#oo#oo#....', '#o#.#oo#...', '##..#oo#...', '#....#oo#..', '.....#oo#..', '......##...'],
  warning: ['.......##.......', '......#aa#......', '......#aa#......', '.....#aaaa#.....', '.....#a##a#.....', '....#aa##aa#....', '....#aa##aa#....', '...#aaa##aaa#...', '...#aaa##aaa#...', '..#aaaaaaaaaa#..', '..#aaaa##aaaa#..', '.#aaaaa##aaaaa#.', '.#aaaaaaaaaaaa#.', '.##############.'],
} as const;
type Icon = keyof typeof ICONS;
const DESKTOP_ICONS: readonly Icon[] = ['folder', 'floppy', 'bin', 'page', 'computer', 'letter', 'globe', 'hourglass', 'note'];

interface Look {
  ink: string;
  paper: string;
  face: string;
  light: string;
  shade: string;
  pool: readonly string[];
}

function pick<T>(items: readonly T[], roll: number): T {
  return items[Math.min(items.length - 1, Math.floor(roll * items.length))];
}

const between = (from: number, to: number, roll: number) => Math.round(from + (to - from) * roll);

/** A tiny screen: everything is made of whole dots. */
class Screen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
  ) {}

  rect(x: number, y: number, w: number, h: number, color: string) {
    if (w <= 0 || h <= 0) return;
    this.ctx.fillStyle = color;
    this.ctx.fillRect(x, y, w, h);
  }

  /** Many blocks of one colour in one go: they join without a seam at any scale. */
  blocks(color: string, build: (add: (x: number, y: number, w: number, h: number) => void) => void) {
    this.ctx.beginPath();
    build((x, y, w, h) => {
      if (w > 0 && h > 0) this.ctx.rect(x, y, w, h);
    });
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }

  /** A raised or sunken panel with a thick edge. */
  panel(x: number, y: number, w: number, h: number, raised = true, face = this.look.face) {
    const { light, shade } = this.look;
    this.rect(x, y, w, h, raised ? shade : light);
    this.rect(x, y, w - 1, h - 1, raised ? light : shade);
    this.rect(x + 1, y + 1, w - 2, h - 2, face);
  }

  /** The same with an outline around it. */
  button(x: number, y: number, w: number, h: number, face = this.look.face) {
    this.rect(x, y, w, h, this.look.ink);
    this.panel(x + 1, y + 1, w - 2, h - 2, true, face);
  }

  icon(name: Icon, x: number, y: number, a: string, b = this.look.ink) {
    const { ink, paper } = this.look;
    const outlined = ICONS[name].some((line) => line.includes('#'));
    const tone = outlined && a === ink ? lerpColor(paper, ink, 0.45) : a;
    const layers = [[/[^.]/, outlined ? ink : a], [/a/, tone], [/b/, b], [/o/, paper]] as const;
    for (const [match, color] of layers) {
      this.blocks(color, (add) =>
        ICONS[name].forEach((line, row) => {
          for (let from = 0; from < line.length; from++) {
            let to = from;
            while (to < line.length && match.test(line[to])) to++;
            add(x + from, y + row, to - from, 1);
            from = Math.max(from, to - 1);
          }
        }),
      );
    }
  }

  disc(cx: number, cy: number, r: number, color: string) {
    this.blocks(color, (add) => {
      for (let y = Math.ceil(-r); y < r; y++) {
        const half = Math.round(Math.sqrt(Math.max(0, r * r - (y + 0.5) ** 2)));
        add(Math.round(cx) - half, Math.round(cy) + y, half * 2, 1);
      }
    });
  }

  /** A line of square brush marks. */
  stroke(points: readonly (readonly [number, number])[], size: number, color: string) {
    this.blocks(color, (add) => {
      for (let i = 0; i + 1 < points.length; i++) {
        const [[ax, ay], [bx, by]] = [points[i], points[i + 1]];
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay))));
        for (let j = 0; j <= steps; j++) {
          add(Math.round(ax + ((bx - ax) * j) / steps - size / 2), Math.round(ay + ((by - ay) * j) / steps - size / 2), size, size);
        }
      }
    });
  }

  /** Bars in place of words. */
  words(x: number, y: number, w: number, color: string, random: Rand, height = 2) {
    for (let at = 0; at < w; ) {
      const length = Math.min(w - at, between(4, 13, random()));
      if (length > 1) this.rect(x + at, y, length, height, color);
      at += length + 3;
    }
  }

  checker(x: number, y: number, w: number, h: number, size: number, color: string) {
    this.blocks(color, (add) => {
      for (let row = 0; row * size < h; row++) {
        for (let i = row % 2; i * size < w; i += 2) add(x + i * size, y + row * size, Math.min(size, w - i * size), Math.min(size, h - row * size));
      }
    });
  }

  scrollBar(x: number, y: number, length: number, upright: boolean, at: number) {
    const { ink, shade, face } = this.look;
    const bar = (from: number, size: number, draw: (x: number, y: number, w: number, h: number) => void) =>
      upright ? draw(x, y + from, 8, size) : draw(x + from, y, size, 8);
    bar(0, length, (bx, by, w, h) => {
      this.rect(bx, by, w, h, ink);
      this.rect(bx + 1, by + 1, w - 2, h - 2, face);
      this.checker(bx + 1, by + 1, w - 2, h - 2, 1, shade);
    });
    const thumb = Math.max(8, Math.round((length - 16) * 0.32));
    bar(7 + Math.round((length - 14 - thumb) * at), thumb, (bx, by, w, h) => this.button(bx, by, w, h));
    [0, length - 8].forEach((from, end) =>
      bar(from, 8, (bx, by, w, h) => {
        this.button(bx, by, w, h);
        for (let i = 0; i < 2; i++) {
          const wide = 2 + i * 2;
          const deep = end === 0 ? 3 + i : 4 - i;
          if (upright) this.rect(bx + 4 - wide / 2, by + deep, wide, 1, ink);
          else this.rect(bx + deep, by + 4 - wide / 2, 1, wide, ink);
        }
      }),
    );
  }

  clipped(x: number, y: number, w: number, h: number, draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    this.ctx.rect(x, y, w, h);
    this.ctx.clip();
    this.ctx.translate(x, y);
    draw();
    this.ctx.restore();
  }
}

type Content = (screen: Screen, w: number, h: number, random: Rand, accent: string) => void;

/** A view with a sun, hills and water in flat bands. */
const drawView: Content = (s, w, h, random, accent) => {
  const { pool, paper, ink } = s.look;
  const others = withoutColor(pool, accent);
  const [sky, sun, far, near] = [lerpColor(paper, accent, 0.45), pick(others, random()), pick(others, random()), pick(others, random())];
  s.rect(0, 0, w, h, sky);
  s.checker(0, Math.round(h * 0.3), w, 4, 2, paper);
  s.rect(0, Math.round(h * 0.3) + 4, w, h, lerpColor(paper, accent, 0.2));
  const r = Math.round(h * 0.19);
  const sunX = w * (0.25 + random() * 0.5);
  s.disc(sunX, h * 0.36, r + 1, paper);
  s.disc(sunX, h * 0.36, r, sun);
  const peaks = Array.from({ length: 3 }, (_, i) => ({ x: (i + 0.2 + random() * 0.6) * (w / 3), top: h * (0.3 + random() * 0.22), slope: 0.6 + random() * 0.35 }));
  const shore = Math.round(h * 0.7);
  const ridge = (x: number) => Math.round(Math.min(shore, ...peaks.map((p) => p.top + Math.abs(x - p.x) * p.slope)));
  s.blocks(lerpColor(paper, far, 0.72), (add) => {
    for (let x = 0; x < w; x += 2) add(x, ridge(x), 2, shore - ridge(x));
  });
  s.blocks(paper, (add) => {
    for (let x = 0; x < w; x += 2) add(x, ridge(x), 2, Math.round(h * 0.45) - ridge(x) - (x % 4));
  });
  s.rect(0, shore, w, h - shore, near);
  for (let i = 0; i < 9; i++) s.rect(Math.round(random() * w), shore + 2 + Math.round(random() * (h - shore)), between(5, 14, random()), 1, paper);
  // A palm in front.
  const palm = Math.round(w * (sunX > w / 2 ? 0.18 : 0.8));
  s.stroke([[palm, h], [palm + 2, h * 0.7], [palm + 6, h * 0.42]], 2, ink);
  for (const [dx, dy] of [[-12, 4], [-9, -4], [0, -8], [10, -3], [12, 6]]) {
    s.stroke([[palm + 6, h * 0.42], [palm + 6 + dx * 0.6, h * 0.42 + dy * 0.8 - 3], [palm + 6 + dx, h * 0.42 + dy + 2]], 2, ink);
  }
};

const drawSketch: Content = (s, w, h, random, accent) => {
  const { pool, paper, ink } = s.look;
  s.rect(0, 0, w, h, paper);
  const others = withoutColor(pool, accent);
  const [one, two] = [pick(others, random()), pick(others, random())];
  const kind = random();
  const line = contrastingColor(accent, [ink, paper], 2);
  const curve = (points: number, at: (t: number) => readonly [number, number]) => Array.from({ length: points + 1 }, (_, i) => at(i / points));
  if (kind < 0.36) {
    // A flower.
    const [cx, cy, r] = [w * 0.46, h * 0.36, h * 0.12];
    s.stroke(curve(8, (t) => [cx + Math.sin(t * 3) * 3, cy + (h - cy) * t]), 3, two);
    s.stroke(curve(6, (t) => [cx + 2 + t * w * 0.16, h * 0.78 - Math.sin(t * 3.1) * h * 0.14]), 3, two);
    for (let i = 0; i < 6; i++) s.disc(cx + Math.cos((i / 6) * Math.PI * 2) * r * 1.35, cy + Math.sin((i / 6) * Math.PI * 2) * r * 1.35, r * 0.82, accent);
    s.disc(cx, cy, r * 0.8, one);
    s.stroke(curve(30, (t) => [w * (0.68 + t * 0.26), h * 0.72 + Math.sin(t * 22) * h * 0.08]), 2, ink);
  } else if (kind < 0.68) {
    // A smiling face.
    const [cx, cy, r] = [w * 0.5, h * 0.5, h * 0.38];
    s.disc(cx, cy, r + 2, ink);
    s.disc(cx, cy, r, accent);
    s.disc(cx - r * 0.36, cy - r * 0.26, r * 0.13, line);
    s.disc(cx + r * 0.36, cy - r * 0.26, r * 0.13, line);
    s.stroke(curve(12, (t) => [cx + (t - 0.5) * r * 1.2, cy + r * 0.22 + Math.sin(t * Math.PI) * r * 0.36]), 2, line);
    s.stroke(curve(18, (t) => [w * (0.06 + 0.1 * Math.abs(Math.sin(t * 9))), h * (0.15 + t * 0.6)]), 2, one);
  } else {
    // A house and a sun.
    const [left, top, size] = [Math.round(w * 0.28), Math.round(h * 0.46), Math.round(h * 0.4)];
    s.disc(w * 0.82, h * 0.24, h * 0.13, one);
    s.rect(left, top, size, size, accent);
    s.rect(left + Math.round(size * 0.55), top + Math.round(size * 0.4), Math.round(size * 0.28), size - Math.round(size * 0.4), line);
    s.rect(left + Math.round(size * 0.14), top + Math.round(size * 0.25), Math.round(size * 0.26), Math.round(size * 0.26), paper);
    s.blocks(two, (add) => {
      for (let i = 0; i < size * 0.55; i++) add(left - 4 + i, top - i, size + 8 - i * 2, 1);
    });
    s.stroke(curve(40, (t) => [t * w, h * 0.9 + Math.sin(t * 30) * 2]), 3, two);
  }
};

function drawCard(s: Screen, x: number, y: number, suit: Icon | null, color: string) {
  const { ink, paper } = s.look;
  s.rect(x, y, 17, 23, ink);
  s.rect(x + 1, y + 1, 15, 21, paper);
  if (suit === null) {
    s.rect(x + 2, y + 2, 13, 19, color);
    s.checker(x + 3, y + 3, 11, 17, 2, paper);
    return;
  }
  s.icon(suit, x + 5, y + 10, color);
  s.rect(x + 3, y + 3, 3, 3, color);
}

const CONTENTS: Record<string, { size: readonly [number, number]; least?: readonly [number, number]; menu: boolean; draw: Content }> = {
  paint: {
    size: [94, 74],
    menu: true,
    draw(s, w, h, random, accent) {
      const { pool, ink, face } = s.look;
      s.rect(0, 0, w, h, face);
      const tools = Math.floor((h - 14) / 7);
      for (let i = 0; i < tools * 2; i++) {
        const [x, y] = [2 + (i % 2) * 7, 2 + Math.floor(i / 2) * 7];
        s.panel(x, y, 7, 7, i !== 3);
        s.rect(x + 2 + (i % 3 === 0 ? 1 : 0), y + 2, i % 3 === 0 ? 1 : 3, i % 3 === 1 ? 1 : 3, i % 4 === 2 ? accent : ink);
      }
      s.rect(18, 2, w - 20, h - 13, ink);
      s.clipped(19, 3, w - 22, h - 15, () => drawSketch(s, w - 22, h - 15, random, accent));
      for (let i = 0; i * 8 < w - 28; i++) s.panel(18 + i * 8, h - 9, 7, 7, false, pick(pool, ((i * 3 + 1) % pool.length) / pool.length + 0.001));
    },
  },
  cards: {
    size: [102, 72],
    menu: true,
    draw(s, w, h, random, accent) {
      const table = accent;
      const { ink, pool, paper } = s.look;
      s.rect(0, 0, w, h, table);
      const reds = withoutColor(pool, table);
      const red = contrastingColor(paper, [nearestHue(reds, 5), ...reds, ink], 1.8);
      const suits: readonly Icon[] = ['heart', 'spade', 'diamond', 'club'];
      const cols = Math.max(2, Math.floor((w - 3) / 20));
      const rows = Math.floor(random() * 4);
      for (let i = 0; i < cols; i++) {
        const x = 4 + i * 20;
        const deep = 1 + ((i * 3 + rows) % 4);
        for (let j = 0; j < deep; j++) drawCard(s, x, 31 + j * 5, null, contrastingColor(paper, [table, red], 1.4));
        const suit = Math.floor(random() * 4);
        drawCard(s, x, 31 + deep * 5, suits[suit], suit % 2 ? ink : red);
        if (i === 1) continue;
        if (i === 0) drawCard(s, x, 4, null, red);
        else if (random() < 0.7) {
          const top = Math.floor(random() * 4);
          drawCard(s, x, 4, suits[top], top % 2 ? ink : red);
        } else {
          s.rect(x, 4, 17, 23, ink);
          s.rect(x + 1, 5, 15, 21, table);
        }
      }
    },
  },
  folder: {
    size: [88, 64],
    menu: true,
    draw(s, w, h, random, accent) {
      const { paper, ink, pool } = s.look;
      s.rect(0, 0, w, h, paper);
      const second = pick(withoutColor(pool, accent), random());
      for (let row = 0; row * 24 < h - 14; row++) {
        for (let i = 0; i * 25 < w - 24; i++) {
          const [kind, long] = [random(), random()];
          s.icon(kind < 0.6 ? 'folder' : kind < 0.78 ? 'page' : 'letter', 7 + i * 25, 5 + row * 24, accent, second);
          s.rect(6 + i * 25, 19 + row * 24, between(9, 17, long), 2, ink);
        }
      }
      s.scrollBar(w - 8, 0, h - 7, true, random() * 0.7);
      s.scrollBar(0, h - 8, w - 7, false, random());
      s.button(w - 8, h - 8, 8, 8);
    },
  },
  document: {
    size: [68, 76],
    menu: true,
    draw(s, w, h, random, accent) {
      const { paper, ink } = s.look;
      s.rect(0, 0, w, h, paper);
      const page = w - 8;
      s.words(6, 6, page * 0.6, accent, random, 4);
      let y = 15;
      const picture = 15 + between(1, 2, random()) * 5;
      while (y < h) {
        if (y === picture) {
          const [pw, ph] = [Math.round(page * 0.46), 22];
          s.rect(6, y, pw, ph, ink);
          s.clipped(7, y + 1, pw - 2, ph - 2, () => drawView(s, pw - 2, ph - 2, random, accent));
          for (let i = 0; i < 4; i++) s.words(10 + pw, y + 1 + i * 5, page - pw - 16, ink, random);
          y += ph + 3;
          continue;
        }
        s.words(6, y, y === picture - 5 ? page * 0.5 : page - 12, ink, random);
        y += 5;
      }
      s.scrollBar(w - 8, 0, h, true, random());
    },
  },
  picture: {
    size: [84, 62],
    menu: false,
    draw: (s, w, h, random, accent) => drawView(s, w, h, random, accent),
  },
  terminal: {
    size: [84, 52],
    menu: false,
    draw(s, w, h, random, accent) {
      const { ink, paper } = s.look;
      s.rect(0, 0, w, h, ink);
      const text = contrastingColor(ink, [accent, paper], 2.4);
      let y = 4;
      for (; y < h - 7; y += 5) {
        const command = random() < 0.35;
        if (command) s.rect(4, y, 2, 2, paper);
        s.words(command ? 9 : 4, y, (w - 12) * (0.3 + random() * 0.65), command ? paper : text, random);
      }
      s.rect(4, y, 2, 2, paper);
      s.rect(9, y - 1, 4, 4, text);
    },
  },
  tiles: {
    size: [66, 74],
    menu: false,
    draw(s, w, h, random, accent) {
      const { pool, ink, face, light, shade } = s.look;
      s.rect(0, 0, w, h, face);
      s.panel(3, 3, w - 6, 13, false);
      for (const x of [6, w - 20]) {
        s.rect(x, 5, 14, 9, ink);
        for (let i = 0; i < 3; i++) s.rect(x + 2 + i * 4, 7, 2, 5, contrastingColor(ink, [accent, light], 2));
      }
      s.button(Math.round(w / 2) - 5, 4, 10, 10, accent);
      const [cols, rows] = [Math.floor((w - 8) / 7), Math.floor((h - 22) / 7)];
      const [left, top] = [Math.round((w - cols * 7) / 2), 19];
      s.panel(left - 1, top - 1, cols * 7 + 2, rows * 7 + 2, false);
      const [ox, oy, reach] = [random() * cols, random() * rows, 1.8 + random() * 1.4];
      for (let row = 0; row < rows; row++) {
        for (let i = 0; i < cols; i++) {
          const roll = random();
          const [x, y] = [left + i * 7, top + row * 7];
          const open = Math.hypot(i + 0.5 - ox, row + 0.5 - oy) < reach + roll * 0.6;
          if (open) {
            s.rect(x, y, 7, 7, shade);
            s.rect(x + 1, y + 1, 6, 6, face);
            if (roll < 0.45) s.rect(x + 2, y + 2, 3, 3, pick(pool, roll / 0.45));
          } else {
            s.panel(x, y, 7, 7);
            if (roll > 0.88) {
              s.rect(x + 2, y + 1, 1, 5, ink);
              s.rect(x + 3, y + 1, 2, 2, accent);
            }
          }
        }
      }
    },
  },
  snake: {
    size: [78, 60],
    menu: false,
    draw(s, w, h, random, accent) {
      const { ink, pool, paper } = s.look;
      const field = lerpColor(paper, accent, 0.24);
      s.rect(0, 0, w, h, field);
      const [cols, rows] = [Math.floor(w / 5), Math.floor(h / 5)];
      for (let row = 0; row < rows; row++) for (let i = row % 2; i < cols; i += 2) s.rect(i * 5, row * 5, 5, 5, lerpColor(paper, accent, 0.34));
      // The snake folds back and forth from the lower left.
      const lanes = [rows - 3, rows - 6, rows - 9].filter((lane) => lane > 1);
      const body: [number, number][] = [];
      let at = 2;
      lanes.forEach((lane, i) => {
        const end = i % 2 ? 3 + Math.floor(random() * 3) : cols - 4 - Math.floor(random() * 3);
        const step = end > at ? 1 : -1;
        for (; at !== end; at += step) body.push([at, lane]);
        if (i < lanes.length - 1) for (let y = lane; y > lanes[i + 1]; y--) body.push([at, y]);
      });
      body.forEach(([x, y], i) => {
        const head = i === body.length - 1;
        s.rect(x * 5, y * 5, 5, 5, head ? ink : i % 3 ? accent : lerpColor(accent, ink, 0.35));
        if (head) s.rect(x * 5 + 1, y * 5 + 1, 1, 1, paper);
      });
      const apple = contrastingColor(field, [...withoutColor(withoutColor(pool, accent), ink), ink], 2);
      s.disc((cols - 4) * 5, 12, 4, apple);
      s.rect((cols - 4) * 5, 5, 1, 4, ink);
      s.rect((cols - 4) * 5 + 1, 6, 3, 1, ink);
    },
  },
  calculator: {
    size: [46, 62],
    least: [40, 50],
    menu: false,
    draw(s, w, h, random, accent) {
      const { ink, face, paper } = s.look;
      s.rect(0, 0, w, h, face);
      s.panel(4, 4, w - 8, 12, false, paper);
      s.words(w - 8 - between(12, 24, random()), 8, 20, ink, random, 4);
      const [cols, rows] = [Math.max(3, Math.floor((w - 6) / 10)), Math.max(3, Math.floor((h - 21) / 9))];
      const gap = (w - 8 - cols * 8) / Math.max(1, cols - 1);
      for (let row = 0; row < rows; row++) {
        for (let i = 0; i < cols; i++) {
          const special = i === cols - 1 || row === 0;
          const [x, y] = [Math.round(4 + i * (8 + gap)), 20 + row * 9];
          s.button(x, y, 8, 8, special ? accent : face);
          s.rect(x + 3, y + 3, 2, 2, special ? contrastingColor(accent, [paper, ink], 1.6) : ink);
        }
      }
    },
  },
  player: {
    size: [78, 46],
    least: [60, 38],
    menu: false,
    draw(s, w, h, random, accent) {
      const { ink, face, paper, pool } = s.look;
      s.rect(0, 0, w, h, face);
      const deep = h - 22;
      s.rect(3, 3, w - 6, deep, ink);
      const second = contrastingColor(ink, [pick(withoutColor(pool, accent), random()), paper], 1.8);
      const main = contrastingColor(ink, [accent, paper], 1.8);
      for (let i = 0; 6 + i * 6 < w - 8; i++) {
        const level = 1 + Math.floor((0.25 + random() * 0.75) * (deep / 3 - 1));
        for (let j = 0; j < level; j++) s.rect(6 + i * 6, deep - j * 3, 5, 2, j > level - 3 ? second : main);
      }
      s.panel(4, h - 17, w - 8, 3, false);
      s.button(4 + Math.round((w - 16) * random()), h - 18, 6, 5, accent);
      for (let i = 0; i < 4; i++) {
        const x = 4 + i * 12;
        s.button(x, h - 12, 11, 10);
        if (i === 1) for (let j = 0; j < 3; j++) s.rect(x + 4 + j, h - 10 + j, 1, 6 - j * 2, ink);
        else if (i === 2) s.rect(x + 4, h - 9, 4, 4, ink);
        else for (const dx of [3, 6]) s.rect(x + dx, h - 9, 2, 4, ink);
      }
    },
  },
  clock: {
    size: [48, 48],
    least: [38, 38],
    menu: false,
    draw(s, w, h, random, accent) {
      const { ink, face, paper } = s.look;
      s.rect(0, 0, w, h, face);
      const [cx, cy] = [Math.round(w / 2), Math.round(h / 2)];
      const r = Math.min(cx, cy) - 3;
      s.disc(cx, cy, r, ink);
      s.disc(cx, cy, r - 1, paper);
      for (let i = 0; i < 12; i++) {
        const angle = (i / 12) * Math.PI * 2;
        const size = i % 3 ? 1 : 2;
        s.rect(Math.round(cx + Math.cos(angle) * (r - 4) - size / 2), Math.round(cy + Math.sin(angle) * (r - 4) - size / 2), size, size, ink);
      }
      const [hour, minute] = [random() * Math.PI * 2, random() * Math.PI * 2];
      s.stroke([[cx, cy], [cx + Math.cos(minute) * (r - 6), cy + Math.sin(minute) * (r - 6)]], 2, ink);
      s.stroke([[cx, cy], [cx + Math.cos(hour) * (r * 0.5), cy + Math.sin(hour) * (r * 0.5)]], 2, accent);
      s.rect(cx - 1, cy - 1, 3, 3, accent);
    },
  },
  chart: {
    size: [70, 54],
    menu: false,
    draw(s, w, h, random, accent) {
      const { ink, paper, pool } = s.look;
      s.rect(0, 0, w, h, paper);
      for (let y = 6; y < h - 10; y += 7) s.rect(8, y, w - 13, 1, lerpColor(paper, ink, 0.22));
      const count = Math.max(3, Math.floor((w - 16) / 11));
      const others = withoutColor(pool, accent);
      for (let i = 0; i < count; i++) {
        const tall = Math.round((h - 16) * (0.25 + random() * 0.72));
        const x = 12 + i * 11;
        s.rect(x, h - 7 - tall, 8, tall, ink);
        s.rect(x + 1, h - 6 - tall, 6, tall - 1, i % 2 ? accent : others[i % others.length]);
      }
      s.rect(8, 4, 1, h - 10, ink);
      s.rect(8, h - 7, w - 13, 1, ink);
    },
  },
  progress: {
    size: [84, 40],
    least: [74, 38],
    menu: false,
    draw(s, w, h, random, accent) {
      const { ink, face, pool } = s.look;
      s.rect(0, 0, w, h, face);
      s.icon(random() < 0.5 ? 'hourglass' : 'floppy', 5, 5, pick(withoutColor(pool, accent), random()), accent);
      s.words(23, 6, w - 34, ink, random);
      s.words(23, 11, (w - 34) * 0.6, ink, random);
      s.panel(23, 17, w - 28, 8, false);
      const full = Math.floor((w - 31) / 5);
      for (let i = 0; i < Math.round(full * (0.25 + random() * 0.65)); i++) s.rect(25 + i * 5, 19, 4, 4, accent);
      s.button(w - 28, h - 12, 23, 9);
      s.rect(w - 22, h - 8, 11, 2, ink);
    },
  },
  warning: {
    size: [78, 40],
    least: [72, 37],
    menu: false,
    draw(s, w, h, random, accent) {
      const { ink, face, paper } = s.look;
      s.rect(0, 0, w, h, face);
      s.icon('warning', 5, 6, contrastingColor(ink, [accent, paper], 1.6));
      for (let i = 0; i < 3; i++) s.words(26, 7 + i * 5, (w - 32) * (i === 2 ? 0.5 : 0.95), ink, random);
      const middle = Math.round(w / 2);
      for (const x of [middle - 27, middle + 3]) {
        s.button(x, h - 13, 24, 10, x < middle ? accent : face);
        s.rect(x + 6, h - 9, 12, 2, x < middle ? contrastingColor(accent, [paper, ink], 1.6) : ink);
      }
    },
  },
};

const HEROES = ['paint', 'cards', 'picture', 'folder', 'tiles', 'document', 'terminal', 'snake'];
const HELPERS = ['player', 'calculator', 'chart', 'clock', 'terminal', 'picture'];
const DIALOGS = ['progress', 'warning'];
const TRAILERS = ['warning', 'clock', 'progress', 'calculator', 'player'];

interface WindowPlan {
  kind: string;
  w: number;
  h: number;
  accent: string;
  /** Always the same numbers, so copies of a window are equal. */
  random: () => Rand;
}

function drawWindow(s: Screen, { kind, w, h, accent, random }: WindowPlan, shadow: string | null) {
  const { ink, paper, face } = s.look;
  const { menu, draw } = CONTENTS[kind];
  const own = random();
  const [style, title] = [own(), own()];
  if (shadow !== null) s.rect(4, 4, w, h, shadow);
  s.rect(0, 0, w, h, ink);
  s.panel(1, 1, w - 2, h - 2);
  // Title bar.
  const bar = contrastingColor(accent, [paper, ink], 1.6);
  s.rect(3, 3, w - 6, TITLE, accent);
  s.rect(5, 5, 5, 5, bar);
  s.rect(6, 6, 3, 3, accent);
  const words = Math.min(w - 48, between(14, 34, title));
  s.words(13, 6, words, bar, own, 3);
  if (style < 0.55) for (let i = 0; i < 3; i++) s.rect(16 + words, 5 + i * 2, w - 44 - words, 1, bar);
  for (let i = 0; i < 3; i++) {
    const x = w - 27 + i * 8;
    s.panel(x, 4, 7, 7);
    if (i === 0) s.rect(x + 2, 8, 3, 1, ink);
    else if (i === 1) {
      s.rect(x + 2, 6, 3, 3, ink);
      s.rect(x + 3, 7, 1, 1, face);
    } else for (const [dx, dy] of [[2, 2], [4, 2], [3, 3], [2, 4], [4, 4]]) s.rect(x + dx, 4 + dy, 1, 1, ink);
  }
  let top = TITLE + 4;
  if (menu) {
    for (let i = 0, x = 6; i < 4 && x < w - 16; i++) {
      const long = between(6, 11, own());
      s.rect(x, top + 2, long, 2, ink);
      x += long + 5;
    }
    top += 7;
  }
  s.rect(3, top, w - 6, h - top - 3, ink);
  s.clipped(4, top + 1, w - 8, h - top - 5, () => draw(s, w - 8, h - top - 5, own, accent));
}

// scheme-mode: semantic — bg as wallpaper, faces and edges mixed from bg and the strongest foreground, the others for title bars and contents
export const retroDesktopWindows: PatternGenerator = {
  name: 'retro-desktop-windows',
  displayName: 'Retro Desktop Windows',
  description:
    'Overlapping windows on an invented 1990s computer desktop: thick bevels, title bars, scroll bars, a paint canvas, a card game, progress bars, pixel folders and a window that leaves a trail. Vaporwave, retro.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const windowSize = getParam(options, paramDefs, 'windowSize');
    const stacking = getParam(options, paramDefs, 'stacking');
    const clutter = getParam(options, paramDefs, 'clutter');
    const granularity = getParam(options, paramDefs, 'granularity');

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const strongest = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const onDark = contrastRatio(bg, '#000000') < contrastRatio(strongest, '#000000');
    // Windows look alike on any wallpaper: dark outlines, light paper.
    const [ink, paper] = onDark ? [bg, strongest] : [strongest, bg];
    const titles = withoutColor(pool, strongest);
    const look: Look = {
      ink,
      paper,
      face: lerpColor(paper, ink, 0.2),
      light: lerpColor(paper, ink, 0.03),
      shade: lerpColor(paper, ink, 0.48),
      pool: titles,
    };
    const screen = new Screen(ctx, look);
    const shadow = withAlpha(onDark ? strongest : ink, onDark ? 0.16 : 0.22);
    const places = forkPlaces(rand);
    const start = places(0, 0, 9);
    const [heroStart, helperStart, trailStart] = [Math.floor(start() * 97), Math.floor(start() * 97), Math.floor(start() * 97)];
    const [trailX, trailY] = [(start() - 0.5) * 170, (start() - 0.5) * 110];

    const dot = Math.min(width, height) / granularity / DOTS;
    const [reachX, reachY] = [width / 2 / dot, height / 2 / dot];
    const cycle = <T,>(items: readonly T[], at: number) => items[((at % items.length) + items.length) % items.length];

    const plan = (kind: string, accentRoll: number, vary: number, random: () => Rand, scale = windowSize): WindowPlan => {
      const { size, least = [0, 0] } = CONTENTS[kind];
      const [w, h] = size.map((side, i) => Math.max(least[i], Math.round(side * scale * (0.94 + vary * 0.12))));
      return { kind, w: w + 8, h: h + TITLE + 9, accent: pick(titles, accentRoll), random };
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(dot, dot);

    // Wallpaper of loose dots.
    const speck = lerpColor(bg, strongest, 0.13);
    for (let y = Math.floor(-reachY / 8); y * 8 < reachY; y++) {
      for (let x = Math.floor(-reachX / 16) - 1; x * 16 < reachX; x++) screen.rect(x * 16 + (y % 2 ? 8 : 0), y * 8, 2, 2, speck);
    }

    const queue: { z: number; order: number; draw: () => void }[] = [];
    const put = (z: number, x: number, y: number, w: number, h: number, draw: () => void) => {
      if (x > reachX || y > reachY || x + w + 6 < -reachX || y + h + 6 < -reachY) return;
      queue.push({
        z,
        order: queue.length,
        draw: () => {
          ctx.save();
          ctx.translate(x, y);
          draw();
          ctx.restore();
        },
      });
    };
    const putWindow = (z: number, cx: number, cy: number, own: WindowPlan) =>
      put(z, Math.round(cx - own.w / 2), Math.round(cy - own.h / 2), own.w, own.h, () => drawWindow(screen, own, shadow));

    // Desktop icons fill the gaps between the windows.
    const [stepX, stepY] = [28, 30];
    for (let row = Math.floor(-reachY / stepY) - 1; row * stepY < reachY + stepY; row++) {
      for (let i = Math.floor(-reachX / stepX) - 1; i * stepX < reachX + stepX; i++) {
        const [show, kind, a, b, long] = Array.from({ length: 5 }, places(row, i, 1));
        if (show > 0.25 + clutter * 0.75) continue;
        const icon = pick(DESKTOP_ICONS, kind);
        const wide = ICONS[icon][0].length;
        const label = between(10, 20, long);
        put(0, i * stepX, row * stepY, stepX, stepY, () => {
          const outline = onDark ? { ...look, ink: strongest, paper: bg } : look;
          new Screen(ctx, outline).icon(icon, Math.round(14 - wide / 2), 4, pick(titles, a), pick(titles, b));
          screen.rect(Math.round(14 - label / 2), 20, label, 3, strongest);
        });
      }
    }

    const messy = 8 + stacking * 44;
    for (let row = Math.floor(-reachY / CELL_Y) - 2; row * CELL_Y < reachY + CELL_Y * 1.5; row++) {
      for (let i = Math.floor(-reachX / CELL_X) - 2; i * CELL_X < reachX + CELL_X * 1.5; i++) {
        const [jx, jy, tone, vary, z] = Array.from({ length: 5 }, places(row, i, 2));
        const [cx, cy] = [(i + (row % 2 ? 0.5 : 0)) * CELL_X, row * CELL_Y];
        putWindow(1 + z, cx + (jx - 0.5) * messy, cy + (jy - 0.5) * messy * 0.85, plan(cycle(HEROES, heroStart + i * 3 + row * 5), tone, vary, () => places(row, i, 3)));

        for (const part of [0, 1]) {
          const [show, side, hx, hy, tone2, vary2, z2] = Array.from({ length: 7 }, places(row, i, 20 + part));
          if (show >= stacking - part * 0.45) continue;
          const x = cx + (side < 0.5 ? -1 : 1) * CELL_X * (0.32 + hx * 0.2);
          const y = cy + (hy < 0.5 ? -1 : 1) * CELL_Y * (0.24 + hy * 0.18);
          putWindow(1.3 + z2, x, y, plan(cycle(HELPERS, helperStart + i * 5 + row * 7 + part * 2), tone2, vary2, () => places(row, i, 30 + part)));
        }
        const [show3, dx, dy, tone3, vary3, which] = Array.from({ length: 6 }, places(row, i, 6));
        if (show3 < clutter * 0.62) {
          putWindow(4, cx + (dx - 0.5) * CELL_X, cy + (dy - 0.5) * CELL_Y * 1.1, plan(pick(DIALOGS, which), tone3, vary3, () => places(row, i, 7), windowSize * 0.8));
        }
        const [show4, ax, ay] = Array.from({ length: 3 }, places(row, i, 8));
        if (show4 < 0.16 + clutter * 0.3) {
          put(5, Math.round(cx + (ax - 0.5) * CELL_X), Math.round(cy + (ay - 0.5) * CELL_Y), 11, 16, () => screen.icon('arrow', 0, 0, ink));
        }
      }
    }

    // A stuck window that leaves a copy of itself wherever it was dragged.
    for (let row = Math.floor(-reachY / TRAIL_Y) - 1; row * TRAIL_Y < reachY + TRAIL_Y; row++) {
      for (let i = Math.floor(-reachX / TRAIL_X) - 1; i * TRAIL_X < reachX + TRAIL_X; i++) {
        const [jx, jy, dir, bend, long, tone, vary] = Array.from({ length: 7 }, places(row, i, 10));
        const own = plan(cycle(TRAILERS, trailStart + i + row * 2), tone, vary, () => places(row, i, 11), windowSize * 0.72);
        const count = 15 + Math.floor(long * 8);
        const [cx, cy] = [(i + (row % 2 ? 0.5 : 0)) * TRAIL_X + trailX + (jx - 0.5) * 60, row * TRAIL_Y + trailY + (jy - 0.5) * 40];
        const side = dir < 0.5 ? -1 : 1;
        for (let k = 0; k < count; k++) {
          const t = k / (count - 1) - 0.5;
          const x = cx + side * t * count * 9;
          const y = cy + (bend < 0.5 ? Math.cos(t * Math.PI) * -46 + 22 : Math.sin(t * Math.PI * 1.5) * 34);
          put(3, Math.round(x - own.w / 2), Math.round(y - own.h / 2), own.w, own.h, () => drawWindow(screen, own, k === 0 ? shadow : null));
        }
      }
    }

    queue.sort((a, b) => a.z - b.z || a.order - b.order);
    for (const { draw } of queue) draw();
    ctx.restore();
  },
};
