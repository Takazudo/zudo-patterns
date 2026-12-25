import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  blobPoints,
  contrastingColor,
  forkPlaces,
  pictureTest,
  tossLayout,
  traceClosedPath,
  type Point,
  type Rand,
  type TossItem,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bubbleSize', label: 'Bubble Size', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'popped', label: 'Popped Bubbles', min: 0.05, max: 0.6, step: 0.05, defaultValue: 0.2 },
  { type: 'slider', key: 'shine', label: 'Shine', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Rgb = readonly [number, number, number];

const smooth = (from: number, to: number, value: number) => {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

// ── The picture below the sheet ─────────────────────────────────────────────

interface Inks {
  main: string;
  second: string;
  third: string;
  bg: string;
}

function petals(ctx: Ctx, count: number, inner: number, outer: number, width: number) {
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    ctx.save();
    ctx.rotate((i / count) * TAU);
    ctx.moveTo(0, -inner);
    ctx.bezierCurveTo(-width * 1.5, -(inner + outer) * 0.5, -width, -outer, 0, -outer);
    ctx.bezierCurveTo(width, -outer, width * 1.5, -(inner + outer) * 0.5, 0, -inner);
    ctx.restore();
  }
  ctx.fill();
}

function disc(ctx: Ctx, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

type Motif = (ctx: Ctx, inks: Inks) => void;

const daisy: Motif = (ctx, { main, second, bg }) => {
  ctx.fillStyle = main;
  petals(ctx, 9, 0.12, 1, 0.3);
  ctx.fillStyle = bg;
  disc(ctx, 0, 0, 0.4);
  ctx.fillStyle = second;
  disc(ctx, 0, 0, 0.32);
};

const citrus: Motif = (ctx, { main, second, bg }) => {
  ctx.fillStyle = main;
  disc(ctx, 0, 0, 0.98);
  ctx.fillStyle = bg;
  disc(ctx, 0, 0, 0.84);
  ctx.fillStyle = second === bg ? main : second;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * 0.1, Math.sin(a) * 0.1);
    ctx.arc(0, 0, 0.75, a - TAU / 16 + 0.07, a + TAU / 16 - 0.07);
    ctx.closePath();
    ctx.fill();
  }
};

const sun: Motif = (ctx, { main, second }) => {
  ctx.fillStyle = main;
  ctx.beginPath();
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * TAU;
    ctx.moveTo(Math.cos(a - 0.15) * 0.66, Math.sin(a - 0.15) * 0.66);
    ctx.lineTo(Math.cos(a) * 1.02, Math.sin(a) * 1.02);
    ctx.lineTo(Math.cos(a + 0.15) * 0.66, Math.sin(a + 0.15) * 0.66);
  }
  ctx.fill();
  ctx.fillStyle = second;
  disc(ctx, 0, 0, 0.55);
};

const heart: Motif = (ctx, { main, bg }) => {
  const shape = (s: number) => {
    ctx.beginPath();
    ctx.moveTo(0, 0.9 * s);
    ctx.bezierCurveTo(-1.5 * s, -0.1 * s, -0.85 * s, -1.15 * s, 0, -0.42 * s);
    ctx.bezierCurveTo(0.85 * s, -1.15 * s, 1.5 * s, -0.1 * s, 0, 0.9 * s);
  };
  ctx.fillStyle = main;
  shape(1);
  ctx.fill();
  ctx.strokeStyle = bg;
  ctx.lineWidth = 0.1;
  shape(0.66);
  ctx.stroke();
};

const fish: Motif = (ctx, { main, second, bg }) => {
  ctx.fillStyle = second;
  ctx.beginPath();
  ctx.moveTo(-0.45, 0);
  ctx.quadraticCurveTo(-0.8, -0.5, -1.05, -0.5);
  ctx.quadraticCurveTo(-0.86, 0, -1.05, 0.5);
  ctx.quadraticCurveTo(-0.8, 0.5, -0.45, 0);
  ctx.moveTo(-0.2, -0.5);
  ctx.quadraticCurveTo(0.05, -0.95, 0.42, -0.82);
  ctx.lineTo(0.45, -0.4);
  ctx.fill();
  ctx.fillStyle = main;
  ctx.beginPath();
  ctx.moveTo(1, 0);
  ctx.bezierCurveTo(0.7, -0.85, -0.25, -0.75, -0.65, 0);
  ctx.bezierCurveTo(-0.25, 0.75, 0.7, 0.85, 1, 0);
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.strokeStyle = bg;
  ctx.lineWidth = 0.13;
  for (const x of [-0.28, 0.02, 0.32]) {
    ctx.beginPath();
    ctx.arc(x - 0.62, 0, 0.72, -0.9, 0.9);
    ctx.stroke();
  }
  ctx.restore();
  ctx.fillStyle = bg;
  disc(ctx, 0.66, -0.14, 0.12);
};

const tulip: Motif = (ctx, { main, second, third }) => {
  ctx.strokeStyle = third;
  ctx.lineWidth = 0.1;
  ctx.beginPath();
  ctx.moveTo(0, -0.1);
  ctx.lineTo(0, 1);
  ctx.stroke();
  ctx.fillStyle = third;
  ctx.beginPath();
  ctx.moveTo(0, 0.95);
  ctx.quadraticCurveTo(-0.15, 0.4, -0.62, 0.22);
  ctx.quadraticCurveTo(-0.62, 0.8, 0, 0.95);
  ctx.quadraticCurveTo(0.62, 0.8, 0.62, 0.22);
  ctx.quadraticCurveTo(0.15, 0.4, 0, 0.95);
  ctx.fill();
  ctx.fillStyle = main;
  ctx.beginPath();
  ctx.moveTo(-0.56, -0.92);
  ctx.quadraticCurveTo(-0.72, 0.12, 0, 0.12);
  ctx.quadraticCurveTo(0.72, 0.12, 0.56, -0.92);
  ctx.lineTo(0.27, -0.56);
  ctx.lineTo(0, -1);
  ctx.lineTo(-0.27, -0.56);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = second;
  ctx.beginPath();
  ctx.moveTo(0, -0.72);
  ctx.quadraticCurveTo(0.32, -0.2, 0, 0.02);
  ctx.quadraticCurveTo(-0.32, -0.2, 0, -0.72);
  ctx.fill();
};

const leaf: Motif = (ctx, { main, bg }) => {
  ctx.fillStyle = main;
  ctx.beginPath();
  ctx.moveTo(0, -1);
  ctx.bezierCurveTo(0.75, -0.45, 0.6, 0.5, 0, 0.8);
  ctx.bezierCurveTo(-0.6, 0.5, -0.75, -0.45, 0, -1);
  ctx.fill();
  ctx.strokeStyle = main;
  ctx.lineWidth = 0.12;
  ctx.beginPath();
  ctx.moveTo(0, 0.7);
  ctx.lineTo(0.05, 1.02);
  ctx.stroke();
  ctx.strokeStyle = bg;
  ctx.lineWidth = 0.08;
  ctx.beginPath();
  ctx.moveTo(0, -0.7);
  ctx.lineTo(0, 0.7);
  for (const y of [-0.3, 0.05, 0.4]) {
    ctx.moveTo(-0.32, y - 0.24);
    ctx.lineTo(0, y);
    ctx.lineTo(0.32, y - 0.24);
  }
  ctx.stroke();
};

const cherries: Motif = (ctx, { main, second, third, bg }) => {
  ctx.strokeStyle = third;
  ctx.lineWidth = 0.09;
  ctx.beginPath();
  ctx.moveTo(-0.46, 0.2);
  ctx.quadraticCurveTo(-0.3, -0.5, 0.2, -0.9);
  ctx.quadraticCurveTo(0.42, -0.4, 0.48, 0.1);
  ctx.stroke();
  ctx.fillStyle = third;
  ctx.beginPath();
  ctx.moveTo(0.18, -0.9);
  ctx.quadraticCurveTo(0.5, -1.15, 0.95, -0.72);
  ctx.quadraticCurveTo(0.5, -0.5, 0.18, -0.9);
  ctx.fill();
  ctx.fillStyle = main;
  disc(ctx, -0.48, 0.48, 0.46);
  ctx.fillStyle = second;
  disc(ctx, 0.5, 0.42, 0.42);
  ctx.strokeStyle = bg;
  ctx.lineWidth = 0.09;
  ctx.beginPath();
  ctx.arc(-0.48, 0.48, 0.27, 2.6, 4.2);
  ctx.moveTo(0.29, 0.29);
  ctx.arc(0.5, 0.42, 0.25, 3.7, 4.3);
  ctx.stroke();
};

const star: Motif = (ctx, { main }) => {
  ctx.fillStyle = main;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 1 : 0.46;
    ctx.lineTo(Math.cos((i / 10) * TAU - TAU / 4) * r, Math.sin((i / 10) * TAU - TAU / 4) * r);
  }
  ctx.closePath();
  ctx.fill();
};

const dot: Motif = (ctx, { main }) => {
  ctx.fillStyle = main;
  disc(ctx, 0, 0, 0.8);
};

/** Large, medium and small motifs of one picture, and how far each may turn. */
const PICTURES: readonly { hero: Motif[]; support: Motif[]; filler: Motif[]; turn: number }[] = [
  { hero: [daisy, tulip, daisy], support: [leaf, daisy, tulip], filler: [dot, leaf], turn: 0.5 },
  { hero: [citrus, cherries, citrus], support: [leaf, cherries, citrus], filler: [dot, leaf], turn: 0.6 },
  { hero: [fish, sun, fish], support: [fish, star, sun], filler: [dot, star], turn: 0.35 },
  { hero: [heart, sun, star], support: [star, heart, daisy], filler: [dot, star], turn: 0.4 },
];

/** Broad bands of a second paper colour, so the bubbles always have something to bend. */
function drawBands(ctx: Ctx, color: string, places: ReturnType<typeof forkPlaces>, reach: number) {
  const random = places(0);
  const angle = (random() - 0.5) * 1.6;
  const phase = random();
  const pitch = 0.72;
  const sway = 0.06 + random() * 0.05;
  ctx.save();
  ctx.rotate(angle);
  ctx.fillStyle = color;
  const count = Math.ceil(reach / pitch) + 1;
  const steps = Math.ceil(reach / 0.14);
  for (let i = -count; i <= count; i++) {
    const y = (i + phase) * pitch;
    ctx.beginPath();
    for (let s = -steps; s <= steps; s++) ctx.lineTo(s * 0.14, y + Math.sin(s * 0.7 + i) * sway);
    for (let s = steps; s >= -steps; s--) ctx.lineTo(s * 0.14, y + pitch * 0.5 + Math.sin(s * 0.7 + i * 1.7 + 2) * sway);
    ctx.fill();
  }
  ctx.restore();
}

interface Picture {
  items: { item: TossItem; motif: Motif; inks: Inks; turn: number }[];
  band: string;
}

function paintPicture(ctx: Ctx, options: PatternOptions, picture: Picture, bg: string, unit: number, places: ReturnType<typeof forkPlaces>) {
  const { width, height } = options;
  ctx.fillStyle = bg;
  ctx.fillRect(-width, -height, width * 3, height * 3);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  drawBands(ctx, picture.band, places, Math.hypot(width, height) / 2 / unit + 0.3);
  ctx.restore();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const { item, motif, inks, turn } of picture.items) {
    ctx.save();
    ctx.translate(item.x, item.y);
    ctx.rotate(turn);
    ctx.scale(item.r, item.r);
    motif(ctx, inks);
    ctx.restore();
  }
}

// ── The sheet ───────────────────────────────────────────────────────────────

interface Bubble {
  x: number;
  y: number;
  r: number;
  popped: boolean;
  rand: Rand;
}

/** A popped bubble: slack film with one long fold across it, branches off that fold, and an uneven rim. */
function drawWrinkles(ctx: Ctx, bubble: Bubble, dark: string, light: string, shine: number, least: number) {
  const { x, y, r, rand } = bubble;
  const outline = blobPoints(rand, { x: 0, y: 0, rx: r * 0.92, points: 11, irregularity: 0.09 });
  ctx.save();
  ctx.translate(x, y);
  ctx.save();
  ctx.beginPath();
  traceClosedPath(ctx, outline);
  ctx.clip();

  const fold = (from: Point, to: Point, bend: number, thickness: number) => {
    const [dx, dy] = [to.x - from.x, to.y - from.y];
    const middle = { x: (from.x + to.x) / 2 - dy * bend, y: (from.y + to.y) / 2 + dx * bend };
    const length = Math.hypot(dx, dy) || 1;
    // The lit flank always faces the light, up and to the left.
    const [nx, ny] = [-dy / length, dx / length];
    const side = nx * 0.64 + ny * 0.77 < 0 ? 1 : -1;
    for (const [sign, color, alpha] of [[side, light, 0.3 + shine * 0.5], [-side, dark, 0.45]] as const) {
      ctx.fillStyle = withAlpha(color, alpha);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.quadraticCurveTo(middle.x, middle.y, to.x, to.y);
      ctx.quadraticCurveTo(middle.x + nx * sign * thickness * 2, middle.y + ny * sign * thickness * 2, from.x, from.y);
      ctx.fill();
    }
    return middle;
  };
  const rim = (a: number) => ({ x: Math.cos(a) * r, y: Math.sin(a) * r });
  const thickness = Math.max(least, r * 0.085);
  const start = rand() * TAU;
  const main = [rim(start), rim(start + Math.PI + (rand() - 0.5) * 1.1)];
  const bend = (rand() - 0.5) * 0.4;
  const middle = fold(main[0], main[1], bend, thickness);
  const branches = 3 + Math.floor(rand() * 2);
  for (let i = 0; i < branches; i++) {
    const t = (i + 0.5 + (rand() - 0.5) * 0.4) / branches;
    const at = (from: number, control: number, to: number) => (1 - t) * (1 - t) * from + 2 * t * (1 - t) * control + t * t * to;
    const root = { x: at(main[0].x, middle.x, main[1].x), y: at(main[0].y, middle.y, main[1].y) };
    const a = start + (i % 2 === 0 ? 1 : -1) * (0.9 + t * 1.5) + (rand() - 0.5) * 0.4;
    const tip = rim(a);
    const share = 0.6 + rand() * 0.35;
    fold(root, { x: root.x + (tip.x - root.x) * share, y: root.y + (tip.y - root.y) * share }, (rand() - 0.5) * 0.7, thickness * 0.8);
  }
  // Slack that slid down against the rim.
  for (let i = 0; i < 3; i++) {
    const a = start + 0.5 + i * 2.1 + rand() * 0.9;
    const span = 0.35 + rand() * 0.35;
    const inset = 0.78 + rand() * 0.08;
    const at = (angle: number) => ({ x: Math.cos(angle) * r * inset, y: Math.sin(angle) * r * inset });
    fold(at(a - span), at(a + span), -0.12 - rand() * 0.12, thickness * 0.7);
  }
  ctx.restore();

  ctx.lineJoin = 'round';
  for (const [offset, color, alpha] of [[0.5, dark, 0.4], [-0.5, light, 0.35 + shine * 0.5]] as const) {
    const shift = offset * Math.max(least, r * 0.05);
    ctx.lineWidth = Math.max(least, r * 0.05);
    ctx.strokeStyle = withAlpha(color, alpha);
    ctx.beginPath();
    traceClosedPath(ctx, outline.map((point) => ({ x: point.x + shift, y: point.y + shift })));
    ctx.stroke();
  }
  ctx.restore();
}

// scheme-mode: semantic — bg and all foregrounds form the picture, light and dark tints of them the plastic
export const bubbleWrapSheet: PatternGenerator = {
  name: 'bubble-wrap-sheet',
  displayName: 'Bubble Wrap Sheet',
  description:
    'A sheet of bubble wrap over a bold picture: rows of shiny air bubbles that magnify and bend the flowers, fruit or fish below, with a few popped, wrinkled ones. Plastic, packaging, lens, glossy.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bubbleSize = getParam(options, paramDefs, 'bubbleSize');
    const popped = getParam(options, paramDefs, 'popped');
    const shine = getParam(options, paramDefs, 'shine');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const places = forkPlaces(rand);
    const sheet = places(1);
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const light = lighten(byLight[0], 0.75);
    const dark = byLight[byLight.length - 1];

    const theme = PICTURES[Math.floor(sheet() * PICTURES.length)];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = visible.length > 0 ? visible : fgColors;
    const items = tossLayout(rand, {
      width: width + unit * 0.4,
      height: height + unit * 0.4,
      granularity: granularity * ((Math.min(width, height) + unit * 0.4) / Math.min(width, height)),
      gap: 0.03,
      tiers: [
        { radius: 0.3, jitter: 0.12 },
        { radius: 0.15, jitter: 0.2 },
        { radius: 0.045, jitter: 0.3, fill: 0.7 },
      ],
    }).map((item) => {
      const motifs = [theme.hero, theme.support, theme.filler][item.tier];
      const random = item.rand;
      const motif = motifs[Math.floor(random() * motifs.length)];
      const first = Math.floor(random() * pool.length);
      const main = pool[first];
      const second = contrastingColor(main, [pool[(first + 1) % pool.length], pool[(first + 2) % pool.length], bg], 1.35);
      return {
        item: { ...item, x: item.x - unit * 0.2, y: item.y - unit * 0.2 },
        motif,
        inks: { main, second, third: pool[(first + 3) % pool.length], bg },
        turn: (random() - 0.5) * 2 * theme.turn + (item.tier === 2 ? item.rotation : 0),
      };
    });
    const picture: Picture = { items, band: lerpColor(bg, pool[Math.floor(sheet() * pool.length)], 0.3) };

    // Bubbles: staggered rows on a slightly turned sheet.
    const pitch = 0.205 * bubbleSize;
    const angle = (0.08 + sheet() * 0.22) * (sheet() < 0.5 ? -1 : 1);
    const shiftX = sheet();
    const shiftY = sheet();
    const inPicture = pictureTest({ width, height }, { unit, angle });
    const reach = Math.hypot(width, height) / 2 / unit + pitch;
    const rowPitch = pitch * 0.9;
    const rows = Math.ceil(reach / rowPitch);
    const cols = Math.ceil(reach / pitch) + 1;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const bubbles: Bubble[] = [];
    for (let row = -rows; row <= rows; row++) {
      const y = (row + shiftY) * rowPitch;
      for (let col = -cols; col <= cols; col++) {
        const x = (col + shiftX + (row & 1) * 0.5) * pitch;
        if (!inPicture(x, y, pitch * 0.7)) continue;
        const random = places(2, col, row);
        bubbles.push({
          x: width / 2 + (x * cos - y * sin) * unit,
          y: height / 2 + (x * sin + y * cos) * unit,
          r: pitch * unit * (0.455 + random() * 0.012),
          popped: random() < popped,
          rand: random,
        });
      }
    }

    // Lenses near the border look at places outside the canvas, so the picture is drawn four times,
    // each time moved towards one corner, to fill a source that is larger by `margin` on every side.
    const margin = Math.min(Math.ceil(pitch * unit * 0.6) + 2, Math.floor(Math.min(width, height) / 2));
    const sourceWidth = width + margin * 2;
    const sourceHeight = height + margin * 2;
    const source = new Uint32Array(sourceWidth * sourceHeight);
    for (const [cornerX, cornerY] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      ctx.save();
      ctx.translate(cornerX * margin, cornerY * margin);
      paintPicture(ctx, options, picture, bg, unit, places);
      ctx.restore();
      const part = new Uint32Array(ctx.getImageData(0, 0, width, height).data.buffer);
      const left = margin - cornerX * margin;
      const top = margin - cornerY * margin;
      for (let y = 0; y < height; y++) {
        source.set(part.subarray(y * width, (y + 1) * width), (top + y) * sourceWidth + left);
      }
    }
    const from = new Uint8Array(source.buffer);
    const image = ctx.getImageData(0, 0, width, height);
    const { data } = image;
    const lightRgb: Rgb = hexToRgb(light);
    const darkRgb: Rgb = hexToRgb(dark);

    // The flat film dulls the picture a little.
    const haze = 0.09;
    for (let y = 0; y < height; y++) {
      let s = ((y + margin) * sourceWidth + margin) * 4;
      let d = y * width * 4;
      for (let x = 0; x < width; x++, s += 4, d += 4) {
        for (let c = 0; c < 3; c++) data[d + c] = from[s + c] + (lightRgb[c] - from[s + c]) * haze;
        data[d + 3] = 255;
      }
    }

    const forDisc = (x: number, y: number, r: number, paint: (at: number, dx: number, dy: number, distance: number) => void) => {
      for (let py = Math.max(0, Math.floor(y - r)); py < Math.min(height, y + r + 1); py++) {
        const dy = py + 0.5 - y;
        const half = Math.sqrt(Math.max(0, r * r - dy * dy));
        for (let px = Math.max(0, Math.floor(x - half)); px < Math.min(width, x + half + 1); px++) {
          const dx = px + 0.5 - x;
          paint((py * width + px) * 4, dx, dy, Math.sqrt(dx * dx + dy * dy));
        }
      }
    };

    for (const { x, y, r, popped: flat } of bubbles) {
      const spread = flat ? 1.06 : 1.24;
      const depth = flat ? 0.14 : 0.34;
      forDisc(x + r * 0.13, y + r * 0.16, r * spread, (at, _dx, _dy, distance) => {
        const amount = depth * (1 - smooth(0.78 * r, spread * r, distance));
        for (let c = 0; c < 3; c++) data[at + c] += (darkRgb[c] - data[at + c]) * amount;
      });
    }

    const [lx, ly] = [-0.64, -0.77];
    for (const { x, y, r, popped: flat } of bubbles) {
      const edge = Math.min(0.5, 0.9 / r);
      forDisc(x, y, r + 1, (at, dx, dy, distance) => {
        const n = distance / r;
        const cover = 1 - smooth(1 - edge, 1 + edge, n);
        if (cover <= 0) return;
        const pull = flat ? 0.94 + 0.06 * n : 0.52 + 0.48 * n * n * n;
        const sx = Math.max(0, Math.min(sourceWidth - 1.001, x + dx * pull + margin - 0.5));
        const sy = Math.max(0, Math.min(sourceHeight - 1.001, y + dy * pull + margin - 0.5));
        const [ix, iy] = [sx | 0, sy | 0];
        const [tx, ty] = [sx - ix, sy - iy];
        const s = (iy * sourceWidth + ix) * 4;
        const [nx, ny] = [dx / r, dy / r];
        const facing = nx * lx + ny * ly;
        const across = nx * ly - ny * lx;
        let gloom = 0;
        let glow = 0;
        if (flat) {
          glow = 0.12;
        } else {
          gloom = 0.3 * smooth(0.1, 1, -facing) * smooth(0.45, 1, n) + 0.55 * smooth(0.88, 0.985, n) * (0.55 - 0.45 * facing);
          // Light that gathers on the far side, inside the rim.
          glow = 0.5 * smooth(0.45, 0.8, -facing) * smooth(0.6, 0.78, n) * (1 - smooth(0.8, 0.9, n));
          glow += 0.07 + 0.16 * smooth(0.2, 0.9, facing);
          // The window: a bent bright patch, with a small one beside it.
          const bend = facing - 0.18 * across * across;
          const pane = smooth(0.42, 0.47, bend) * (1 - smooth(0.68, 0.73, bend)) * (1 - smooth(0.34, 0.4, Math.abs(across + 0.06)));
          const spark = 1 - smooth(0.05, 0.085, Math.hypot(facing - 0.42, across - 0.56));
          glow = Math.max(glow, Math.max(pane, spark) * (0.35 + 0.65 * shine));
          glow = Math.max(glow, 0.75 * shine * smooth(0.9, 0.94, n) * (1 - smooth(0.96, 1, n)) * smooth(0.25, 0.75, facing));
        }
        for (let c = 0; c < 3; c++) {
          const upper = from[s + c] + (from[s + 4 + c] - from[s + c]) * tx;
          const lower = from[s + sourceWidth * 4 + c] + (from[s + sourceWidth * 4 + 4 + c] - from[s + sourceWidth * 4 + c]) * tx;
          let value = upper + (lower - upper) * ty;
          value += (darkRgb[c] - value) * gloom;
          value += (lightRgb[c] - value) * glow;
          data[at + c] += (value - data[at + c]) * cover;
        }
      });
    }
    ctx.putImageData(image, 0, 0);

    for (const bubble of bubbles) {
      if (bubble.popped) drawWrinkles(ctx, bubble, dark, light, shine, 0.8);
    }
  },
};
