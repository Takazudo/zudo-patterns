import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'spineWidth', label: 'Spine Width', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'leaning', label: 'Leaning Books', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'keepsakes', label: 'Keepsakes', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
const BOARD = 0.032;
type Ctx = CanvasRenderingContext2D;

interface Colors {
  bg: string;
  ink: string;
  board: string;
  pool: string[];
}

interface Paint {
  base: string;
  accent: string;
  second: string;
}

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];

/** Colours for one thing on the shelf, never the same as its neighbour when the palette allows it. */
function paintFor(colors: Colors, random: Rand, previous: string): Paint {
  const [baseRoll, accentRoll, secondRoll, paleRoll] = [random(), random(), random(), random()];
  const options = colors.pool.length > 1 ? withoutColor(colors.pool, previous) : colors.pool;
  // Some covers are left in the wall's own colour and drawn with an outline.
  const pale = paleRoll < (colors.pool.length > 1 ? 0.07 : 0.4) && previous !== colors.bg;
  const base = pale ? colors.bg : pick(options, baseRoll);
  const rest = withoutColor([...colors.pool, colors.bg], base);
  const turned = (roll: number) => {
    const start = Math.floor(roll * rest.length);
    return [...rest.slice(start), ...rest.slice(0, start), colors.bg];
  };
  const accent = contrastingColor(base, turned(accentRoll), 1.7);
  return { base, accent, second: contrastingColor(base, turned(secondRoll).filter((color) => color !== accent).concat(accent), 1.5) };
}

function roundedRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
}

/** A small mark inside a circle of radius `r`: star, moon, leaf, heart, sun, diamond or drop. */
function emblem(ctx: Ctx, kind: number, x: number, y: number, r: number, color: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(r, r);
  ctx.fillStyle = color;
  ctx.beginPath();
  if (kind === 0) {
    for (let i = 0; i < 10; i++) {
      const reach = i % 2 ? 0.45 : 1;
      const angle = (i / 10) * TAU - Math.PI / 2;
      ctx.lineTo(Math.cos(angle) * reach, Math.sin(angle) * reach);
    }
  } else if (kind === 1) {
    ctx.arc(0, 0, 0.95, 0.9, TAU - 0.9);
    ctx.bezierCurveTo(-0.05, -0.55, -0.05, 0.55, Math.cos(0.9) * 0.95, Math.sin(0.9) * 0.95);
  } else if (kind === 2) {
    ctx.moveTo(0, -1.1);
    ctx.bezierCurveTo(0.95, -0.4, 0.75, 0.6, 0, 1.1);
    ctx.bezierCurveTo(-0.75, 0.6, -0.95, -0.4, 0, -1.1);
  } else if (kind === 3) {
    ctx.moveTo(0, 0.95);
    ctx.bezierCurveTo(-1.5, 0, -0.85, -1.05, 0, -0.4);
    ctx.bezierCurveTo(0.85, -1.05, 1.5, 0, 0, 0.95);
  } else if (kind === 4) {
    for (let i = 0; i < 16; i++) {
      const reach = i % 2 ? 0.62 : 1.05;
      const angle = (i / 16) * TAU;
      ctx.lineTo(Math.cos(angle) * reach, Math.sin(angle) * reach);
    }
  } else if (kind === 5) {
    ctx.moveTo(0, -1.1);
    ctx.lineTo(0.7, 0);
    ctx.lineTo(0, 1.1);
    ctx.lineTo(-0.7, 0);
  } else {
    ctx.moveTo(0, -1.1);
    ctx.bezierCurveTo(0.2, -0.5, 0.75, -0.1, 0.75, 0.4);
    ctx.arc(0, 0.4, 0.75, 0, Math.PI);
    ctx.bezierCurveTo(-0.75, -0.1, -0.2, -0.5, 0, -1.1);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

interface Book {
  w: number;
  h: number;
  paint: Paint;
  decor: number;
  mark: number;
  detail: number;
}

const DECORS = 11;

function makeBook(random: Rand, w: number, h: number, paint: Paint): Book {
  return { w, h, paint, decor: Math.floor(random() * DECORS), mark: Math.floor(random() * 7), detail: random() };
}

/** One spine standing on (0, 0), its left edge at x = 0. */
function drawSpine(ctx: Ctx, book: Book, colors: Colors, gap: number) {
  const { w, h, decor, mark, detail } = book;
  const { base, accent, second } = book.paint;
  const outlined = base === colors.bg || (accent === colors.bg && (decor === 5 || decor === 0));
  const body = () => roundedRect(ctx, gap / 2, -h, w - gap, h, 0.008);
  body();
  ctx.fillStyle = base;
  ctx.fill();
  ctx.save();
  ctx.clip();
  const inset = gap / 2 + w * 0.16;
  const inner = w - inset * 2;
  const cx = w / 2;
  const band = (y: number, thick: number, color = accent) => {
    ctx.fillStyle = color;
    ctx.fillRect(0, -h * y - thick / 2, w, thick);
  };
  const bar = (top: number, bottom: number, width: number, color = accent) => {
    ctx.fillStyle = color;
    roundedRect(ctx, cx - width / 2, -h * top, width, h * (top - bottom), width * 0.3);
    ctx.fill();
  };
  const thin = Math.min(0.0075, w * 0.12);
  if (decor === 0) {
    // Title plate between double bands.
    for (const y of [0.94, 0.9, 0.09, 0.05]) band(y, thin);
    ctx.fillStyle = accent;
    ctx.fillRect(0, -h * 0.8, w, h * 0.26);
    bar(0.77, 0.57, w * 0.22, contrastingColor(accent, [base, second, colors.bg]));
    emblem(ctx, mark, cx, -h * 0.25, inner * 0.42, second);
  } else if (decor === 1) {
    // Old binding with raised bands.
    const panels = 5;
    for (let i = 1; i < panels; i++) {
      band(i / panels, thin * 2.2, second);
      band(i / panels, thin * 0.9, base);
    }
    for (let i = 0; i < panels; i++) {
      const y = -h * ((i + 0.5) / panels);
      if (i === 3) {
        ctx.fillStyle = accent;
        ctx.fillRect(0, y - h * 0.065, w, h * 0.13);
      } else {
        emblem(ctx, i % 2 ? 5 : mark, cx, y, Math.min(inner * 0.34, h * 0.06), accent);
      }
    }
  } else if (decor === 2) {
    // A line frame all the way round.
    ctx.strokeStyle = accent;
    ctx.lineWidth = thin;
    roundedRect(ctx, inset * 0.9, -h * 0.95, w - inset * 1.8, h * 0.9, w * 0.2);
    ctx.stroke();
    bar(0.86, 0.5, w * 0.2);
    emblem(ctx, mark, cx, -h * 0.32, inner * 0.3, second);
    emblem(ctx, 5, cx, -h * 0.15, inner * 0.18, accent);
  } else if (decor === 3) {
    // A column of dots.
    const step = Math.max(w * 0.62, h * 0.09);
    const count = Math.max(3, Math.floor((h * 0.82) / step));
    for (let i = 0; i < count; i++) {
      ctx.fillStyle = i % 2 ? second : accent;
      ctx.beginPath();
      ctx.arc(cx, -h * 0.5 + (i - (count - 1) / 2) * step, inner * (i % 2 ? 0.2 : 0.36), 0, TAU);
      ctx.fill();
    }
  } else if (decor === 4) {
    // Slanted stripes in the lower half.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, -h * 0.48, w, h * 0.42);
    ctx.clip();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 0.014;
    ctx.beginPath();
    for (let y = -h * 0.5 - w; y < w; y += 0.033) {
      ctx.moveTo(-0.01, -y - h * 0.5);
      ctx.lineTo(w + 0.01, -y - h * 0.5 - w * 0.8);
    }
    ctx.stroke();
    ctx.restore();
    band(0.48, thin * 1.4);
    band(0.06, thin * 1.4);
    bar(0.9, 0.56, w * 0.26, second);
  } else if (decor === 5) {
    // Two colours with a disc on the seam.
    const seam = 0.32 + detail * 0.25;
    ctx.fillStyle = accent;
    ctx.fillRect(0, -h * seam, w, h);
    ctx.fillStyle = contrastingColor(accent, [second, colors.bg, base], 1.4);
    ctx.beginPath();
    ctx.arc(cx, -h * seam, inner * 0.52, 0, TAU);
    ctx.fill();
    bar(0.92, seam + 0.16, w * 0.2, second);
  } else if (decor === 6) {
    // Zigzags.
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.min(0.014, w * 0.16);
    ctx.lineJoin = 'miter';
    const rows = 4 + Math.floor(detail * 4);
    for (let i = 0; i < rows; i++) {
      const y = -h * 0.09 - i * w * 0.5;
      ctx.beginPath();
      ctx.moveTo(-w * 0.1, y);
      ctx.lineTo(cx, y - w * 0.42);
      ctx.lineTo(w * 1.1, y);
      ctx.stroke();
    }
    band(0.94, thin * 1.5, second);
    emblem(ctx, mark, cx, -h * 0.83, Math.min(inner * 0.4, h * 0.07), second);
  } else if (decor === 7) {
    // A moon over waves.
    ctx.fillStyle = second;
    ctx.beginPath();
    ctx.arc(cx, -h * 0.79, inner * 0.44, 0, TAU);
    ctx.fill();
    ctx.lineWidth = Math.min(0.011, w * 0.12);
    ctx.strokeStyle = accent;
    for (let i = 0; i < 5; i++) {
      const y = -h * (0.1 + i * 0.085);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(w * 0.25, y - w * 0.28, w * 0.25, y - w * 0.28, cx, y);
      ctx.bezierCurveTo(w * 0.75, y + w * 0.28, w * 0.75, y + w * 0.28, w, y);
      ctx.stroke();
    }
  } else if (decor === 8) {
    // Bold bar for the title, a thin one for the author, a publisher's mark.
    bar(0.92, 0.42, w * 0.36);
    bar(0.38, 0.24, w * 0.14, second);
    emblem(ctx, mark, cx, -h * 0.11, Math.min(inner * 0.4, h * 0.06), accent);
  } else if (decor === 9) {
    // A sprig along the whole spine.
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.min(0.007, w * 0.1);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx, -h * 0.07);
    ctx.lineTo(cx, -h * 0.88);
    ctx.stroke();
    ctx.fillStyle = accent;
    const pairs = Math.max(3, Math.round((h * 0.72) / (w * 0.55)));
    for (let i = 0; i < pairs; i++) {
      const y = -h * (0.16 + (0.7 * i) / pairs);
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.ellipse(cx + side * w * 0.17, y - w * 0.12, w * 0.19, w * 0.085, side * -0.75, 0, TAU);
        ctx.fill();
      }
    }
    ctx.beginPath();
    ctx.ellipse(cx, -h * 0.9, w * 0.09, w * 0.17, 0, 0, TAU);
    ctx.fill();
  } else {
    // Checks at both ends.
    const cell = w / 4;
    ctx.fillStyle = accent;
    for (const from of [0.05 * h, h * 0.95 - cell * 3]) {
      for (let row = 0; row < 3; row++) {
        for (let col = row % 2; col < 4; col += 2) ctx.fillRect(col * cell, -from - (row + 1) * cell, cell, cell);
      }
    }
    bar(0.72, 0.36, w * 0.24, second);
  }
  ctx.restore();
  if (outlined) {
    roundedRect(ctx, gap / 2 + 0.003, -h + 0.003, w - gap - 0.006, h - 0.006, 0.007);
    ctx.strokeStyle = base === colors.bg ? colors.ink : base;
    ctx.lineWidth = 0.006;
    ctx.stroke();
  }
}

/** A book lying flat with its pages towards us: `w` long, `t` thick, on (0, 0). */
function drawLyingPages(ctx: Ctx, w: number, t: number, paint: Paint, colors: Colors, gap: number, spineLeft: boolean) {
  const cover = paint.base === colors.bg ? colors.ink : paint.base;
  const thick = Math.min(t * 0.2, 0.013);
  ctx.save();
  if (!spineLeft) {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  const top = -t + gap;
  roundedRect(ctx, 0, top, w, t - gap, t * 0.45);
  ctx.fillStyle = cover;
  ctx.fill();
  ctx.fillRect(w * 0.5, top, w * 0.5, t - gap);
  ctx.fillStyle = colors.bg;
  roundedRect(ctx, t * 0.35, top + thick, w, t - gap - thick * 2, t * 0.2);
  ctx.fill();
  ctx.strokeStyle = lerpColor(colors.bg, cover, 0.55);
  ctx.lineWidth = Math.min(0.0035, t * 0.05);
  ctx.beginPath();
  for (let i = 1; i < 4; i++) {
    const y = top + thick + ((t - gap - thick * 2) * i) / 4;
    ctx.moveTo(t * 0.6, y);
    ctx.lineTo(w * 0.99, y);
  }
  ctx.stroke();
  ctx.restore();
}

// ── Keepsakes: each stands on (0, 0) and is one unit high ───────────────────

const KEEPSAKE_WIDTH = [0.66, 0.72, 0.7, 0.62, 0.78, 0.86, 0.5];

function drawCat(ctx: Ctx, paint: Paint, colors: Colors, tail: number) {
  const fur = paint.base === colors.bg ? colors.ink : paint.base;
  const line = contrastingColor(fur, [colors.bg, paint.accent], 2.2);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const tailPath = () => {
    ctx.beginPath();
    ctx.moveTo(0.14, -0.06);
    ctx.bezierCurveTo(0.4, -0.06, 0.38, 0.12, 0.34, 0.26);
    ctx.bezierCurveTo(0.3, 0.4 + tail * 0.1, 0.4, 0.48 + tail * 0.1, 0.48, 0.4 + tail * 0.1);
    ctx.stroke();
  };
  ctx.strokeStyle = colors.bg;
  ctx.lineWidth = 0.15;
  tailPath();
  ctx.strokeStyle = fur;
  ctx.lineWidth = 0.095;
  tailPath();
  ctx.fillStyle = fur;
  ctx.beginPath();
  ctx.moveTo(-0.27, 0);
  ctx.bezierCurveTo(-0.38, -0.22, -0.22, -0.42, -0.16, -0.62);
  ctx.lineTo(0.16, -0.62);
  ctx.bezierCurveTo(0.22, -0.42, 0.38, -0.22, 0.27, 0);
  ctx.closePath();
  ctx.fill();
  const head = () => {
    ctx.beginPath();
    ctx.moveTo(-0.23, -0.7);
    ctx.quadraticCurveTo(-0.25, -0.88, -0.215, -0.99);
    ctx.quadraticCurveTo(-0.13, -0.95, -0.085, -0.885);
    ctx.quadraticCurveTo(0, -0.905, 0.085, -0.885);
    ctx.quadraticCurveTo(0.13, -0.95, 0.215, -0.99);
    ctx.quadraticCurveTo(0.25, -0.88, 0.23, -0.7);
    ctx.bezierCurveTo(0.2, -0.56, 0.1, -0.53, 0, -0.53);
    ctx.bezierCurveTo(-0.1, -0.53, -0.2, -0.56, -0.23, -0.7);
    ctx.closePath();
  };
  head();
  ctx.strokeStyle = line;
  ctx.lineWidth = 0.035;
  ctx.stroke();
  ctx.fill();
  ctx.lineWidth = 0.022;
  ctx.beginPath();
  for (const s of [-1, 1]) {
    ctx.moveTo(s * 0.155, -0.735);
    ctx.quadraticCurveTo(s * 0.11, -0.685, s * 0.06, -0.73);
    ctx.moveTo(s * 0.075, -0.02);
    ctx.lineTo(s * 0.07, -0.2);
  }
  ctx.moveTo(-0.045, -0.635);
  ctx.quadraticCurveTo(-0.02, -0.61, 0, -0.65);
  ctx.quadraticCurveTo(0.02, -0.61, 0.045, -0.635);
  ctx.stroke();
  ctx.fillStyle = line;
  ctx.beginPath();
  ctx.moveTo(-0.028, -0.68);
  ctx.lineTo(0.028, -0.68);
  ctx.lineTo(0, -0.648);
  ctx.closePath();
  ctx.fill();
  // Bib.
  ctx.beginPath();
  ctx.moveTo(-0.085, -0.5);
  ctx.quadraticCurveTo(0, -0.26, 0.085, -0.5);
  ctx.quadraticCurveTo(0, -0.46, -0.085, -0.5);
  ctx.fill();
}

function drawGlobe(ctx: Ctx, paint: Paint, colors: Colors, turn: number) {
  const metal = contrastingColor(colors.bg, [colors.ink], 1);
  const sea = paint.base === colors.bg ? colors.ink : paint.base;
  const land = contrastingColor(sea, [paint.accent, paint.second, colors.bg], 1.6);
  ctx.fillStyle = metal;
  ctx.beginPath();
  ctx.moveTo(-0.2, 0);
  ctx.quadraticCurveTo(-0.17, -0.07, -0.045, -0.09);
  ctx.lineTo(-0.03, -0.2);
  ctx.lineTo(0.03, -0.2);
  ctx.lineTo(0.045, -0.09);
  ctx.quadraticCurveTo(0.17, -0.07, 0.2, 0);
  ctx.closePath();
  ctx.fill();
  ctx.save();
  ctx.translate(0, -0.58);
  ctx.rotate(0.38);
  ctx.strokeStyle = metal;
  ctx.lineWidth = 0.032;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, 0, 0.375, -Math.PI / 2 - 0.05, Math.PI / 2 + 0.05);
  ctx.moveTo(0, -0.42);
  ctx.lineTo(0, 0.42);
  ctx.stroke();
  ctx.fillStyle = sea;
  ctx.beginPath();
  ctx.arc(0, 0, 0.32, 0, TAU);
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = land;
  const shift = (turn - 0.5) * 0.2;
  ctx.beginPath();
  ctx.moveTo(-0.24 + shift, -0.24);
  ctx.bezierCurveTo(-0.08 + shift, -0.32, 0.08 + shift, -0.22, 0.02 + shift, -0.12);
  ctx.bezierCurveTo(-0.02 + shift, -0.05, -0.1 + shift, -0.08, -0.1 + shift, 0);
  ctx.bezierCurveTo(-0.02 + shift, 0.02, 0.04 + shift, 0.08, -0.01 + shift, 0.16);
  ctx.bezierCurveTo(-0.04 + shift, 0.24, -0.1 + shift, 0.28, -0.12 + shift, 0.2);
  ctx.bezierCurveTo(-0.14 + shift, 0.08, -0.24 + shift, 0.06, -0.22 + shift, -0.04);
  ctx.bezierCurveTo(-0.3 + shift, -0.08, -0.3 + shift, -0.18, -0.24 + shift, -0.24);
  ctx.ellipse(0.22 + shift, -0.08, 0.12, 0.09, 0.6, 0, TAU);
  ctx.ellipse(0.2 + shift, 0.16, 0.07, 0.05, -0.4, 0, TAU);
  ctx.fill();
  ctx.restore();
  ctx.restore();
}

function drawClock(ctx: Ctx, paint: Paint, colors: Colors, hour: number) {
  const body = paint.base === colors.bg ? colors.ink : paint.base;
  const face = contrastingColor(body, [colors.bg, paint.accent], 1.8);
  const hands = contrastingColor(face, [colors.ink, body, colors.bg], 2.4);
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(0, -0.94, 0.045, 0, TAU);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-0.3, -0.06);
  ctx.lineTo(-0.3, -0.56);
  ctx.bezierCurveTo(-0.3, -0.98, 0.3, -0.98, 0.3, -0.56);
  ctx.lineTo(0.3, -0.06);
  ctx.closePath();
  ctx.fill();
  ctx.fillRect(-0.35, -0.13, 0.7, 0.085);
  ctx.fillRect(-0.31, -0.06, 0.11, 0.06);
  ctx.fillRect(0.2, -0.06, 0.11, 0.06);
  ctx.fillStyle = face;
  ctx.beginPath();
  ctx.arc(0, -0.54, 0.215, 0, TAU);
  ctx.fill();
  ctx.fillRect(-0.24, -0.215, 0.48, 0.022);
  ctx.strokeStyle = hands;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.022;
  ctx.beginPath();
  for (let i = 0; i < 12; i++) {
    const angle = (i / 12) * TAU;
    const from = i % 3 ? 0.17 : 0.15;
    ctx.moveTo(Math.cos(angle) * from, -0.54 + Math.sin(angle) * from);
    ctx.lineTo(Math.cos(angle) * 0.18, -0.54 + Math.sin(angle) * 0.18);
  }
  ctx.stroke();
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  const h = hour * TAU;
  ctx.moveTo(Math.cos(h) * 0.09, -0.54 + Math.sin(h) * 0.09);
  ctx.lineTo(0, -0.54);
  ctx.lineTo(Math.cos(h * 12) * 0.13, -0.54 + Math.sin(h * 12) * 0.13);
  ctx.stroke();
}

function leaf(ctx: Ctx, x: number, y: number, angle: number, length: number, width: number) {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const mx = x + dx * length * 0.45;
  const my = y + dy * length * 0.45;
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(mx - dy * width, my + dx * width, x + dx * length, y + dy * length);
  ctx.quadraticCurveTo(mx + dy * width, my - dx * width, x, y);
}

function drawVase(ctx: Ctx, paint: Paint, colors: Colors, random: Rand) {
  const glaze = paint.base === colors.bg ? colors.ink : paint.base;
  const stem = contrastingColor(colors.bg, [colors.ink], 1);
  const bloom = contrastingColor(colors.bg, [...withoutColor(colors.pool, glaze), glaze], 1.3);
  ctx.strokeStyle = stem;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.02;
  const stems = [-0.2, 0.02, 0.2].map((x) => ({ x: x + (random() - 0.5) * 0.06, y: -0.88 + Math.abs(x) * 0.5 - random() * 0.06 }));
  for (const { x, y } of stems) {
    ctx.beginPath();
    ctx.moveTo(x * 0.2, -0.4);
    ctx.quadraticCurveTo(x * 0.4, -0.62, x, y);
    ctx.stroke();
    ctx.fillStyle = stem;
    ctx.beginPath();
    leaf(ctx, x * 0.45, -0.62, -0.5, 0.15, 0.05);
    leaf(ctx, x * 0.45, -0.6, Math.PI + 0.5, 0.15, 0.05);
    ctx.fill();
  }
  for (const { x, y } of stems) {
    ctx.fillStyle = bloom;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const angle = (i / 6) * TAU;
      ctx.moveTo(x + Math.cos(angle) * 0.06 + 0.05, y + Math.sin(angle) * 0.06);
      ctx.arc(x + Math.cos(angle) * 0.06, y + Math.sin(angle) * 0.06, 0.05, 0, TAU);
    }
    ctx.fill();
    ctx.fillStyle = contrastingColor(bloom, [colors.bg, stem], 1.5);
    ctx.beginPath();
    ctx.arc(x, y, 0.036, 0, TAU);
    ctx.fill();
  }
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(-0.12, 0);
    ctx.bezierCurveTo(-0.34, -0.14, -0.26, -0.33, -0.09, -0.4);
    ctx.lineTo(-0.12, -0.48);
    ctx.lineTo(0.12, -0.48);
    ctx.lineTo(0.09, -0.4);
    ctx.bezierCurveTo(0.26, -0.33, 0.34, -0.14, 0.12, 0);
    ctx.closePath();
  };
  outline();
  ctx.fillStyle = glaze;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.strokeStyle = contrastingColor(glaze, [paint.accent, colors.bg], 1.7);
  ctx.lineWidth = 0.028;
  ctx.beginPath();
  ctx.moveTo(-0.4, -0.31);
  ctx.quadraticCurveTo(0, -0.27, 0.4, -0.31);
  for (let i = -4; i <= 4; i++) {
    ctx.moveTo(i * 0.09 - 0.045, -0.11);
    ctx.lineTo(i * 0.09, -0.22);
    ctx.lineTo(i * 0.09 + 0.045, -0.11);
  }
  ctx.moveTo(-0.4, -0.08);
  ctx.quadraticCurveTo(0, -0.04, 0.4, -0.08);
  ctx.stroke();
  ctx.restore();
}

function drawPlant(ctx: Ctx, paint: Paint, colors: Colors, random: Rand) {
  const pot = paint.base === colors.bg ? colors.ink : paint.base;
  const green = contrastingColor(colors.bg, [...withoutColor(colors.pool, pot), pot], 1.4);
  const drops = [-0.3, -0.16, 0.2, 0.33].map((x) => ({ x, reach: 0.12 + random() * 0.4, sway: (random() - 0.5) * 0.1 }));
  ctx.strokeStyle = green;
  ctx.fillStyle = green;
  ctx.lineWidth = 0.02;
  ctx.lineCap = 'round';
  // A crown of leaves over the rim.
  ctx.beginPath();
  for (let i = 0; i < 9; i++) {
    const angle = -Math.PI * (0.08 + (0.84 * i) / 8);
    leaf(ctx, Math.cos(angle) * 0.05, -0.42, angle, 0.34 + 0.12 * Math.sin(-angle), 0.075);
  }
  ctx.fill();
  ctx.fillStyle = pot;
  ctx.beginPath();
  ctx.moveTo(-0.17, 0);
  ctx.lineTo(-0.22, -0.34);
  ctx.lineTo(0.22, -0.34);
  ctx.lineTo(0.17, 0);
  ctx.closePath();
  ctx.fill();
  ctx.fillRect(-0.25, -0.42, 0.5, 0.1);
  ctx.fillStyle = contrastingColor(pot, [paint.accent, colors.bg], 1.7);
  ctx.fillRect(-0.21, -0.2, 0.42, 0.045);
  // Vines over the shelf's edge.
  for (const { x, reach, sway } of drops) {
    const point = (t: number) => {
      const u = 1 - t;
      return {
        x: u * u * x * 0.4 + 2 * u * t * x * 1.35 + t * t * (x * 1.05 + sway),
        y: u * u * -0.42 + 2 * u * t * -0.5 + t * t * reach,
      };
    };
    const stroke = (color: string, width: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (let i = 0; i <= 12; i++) {
        const p = point(i / 12);
        if (i) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
      }
      ctx.stroke();
    };
    stroke(colors.bg, 0.05);
    stroke(green, 0.02);
    for (let i = 1; i <= 7; i++) {
      const p = point(0.22 + (i / 7) * 0.78);
      ctx.beginPath();
      leaf(ctx, p.x, p.y, i % 2 ? 0.55 : Math.PI - 0.55, 0.13, 0.06);
      ctx.strokeStyle = colors.bg;
      ctx.lineWidth = 0.02;
      ctx.stroke();
      ctx.fillStyle = green;
      ctx.fill();
    }
  }
}

function drawPicture(ctx: Ctx, paint: Paint, colors: Colors, random: Rand) {
  const frame = paint.base === colors.bg ? colors.ink : paint.base;
  const sky = contrastingColor(frame, [colors.bg, paint.accent], 1.6);
  const hill = contrastingColor(sky, [...withoutColor(colors.pool, frame), frame], 1.6);
  const peak = -0.12 + random() * 0.2;
  ctx.fillStyle = frame;
  ctx.fillRect(-0.4, -0.72, 0.8, 0.72);
  ctx.fillStyle = sky;
  ctx.fillRect(-0.31, -0.63, 0.62, 0.54);
  ctx.save();
  ctx.beginPath();
  ctx.rect(-0.31, -0.63, 0.62, 0.54);
  ctx.clip();
  ctx.fillStyle = contrastingColor(sky, [paint.second, frame], 1.4);
  ctx.beginPath();
  ctx.arc(peak > 0 ? -0.15 : 0.15, -0.48, 0.075, 0, TAU);
  ctx.fill();
  ctx.fillStyle = hill;
  ctx.beginPath();
  ctx.moveTo(-0.4, -0.05);
  ctx.lineTo(peak, -0.46);
  ctx.lineTo(0.2, -0.24);
  ctx.lineTo(0.27, -0.3);
  ctx.lineTo(0.5, -0.05);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = sky;
  ctx.beginPath();
  ctx.moveTo(peak, -0.46);
  ctx.lineTo(peak + 0.075, -0.37);
  ctx.lineTo(peak + 0.02, -0.34);
  ctx.lineTo(peak - 0.02, -0.37);
  ctx.lineTo(peak - 0.07, -0.34);
  ctx.lineTo(peak - 0.085, -0.367);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawHourglass(ctx: Ctx, paint: Paint, colors: Colors, sand: number) {
  const wood = contrastingColor(colors.bg, [colors.ink], 1);
  const fill = paint.base === colors.bg ? paint.accent : paint.base;
  const grains = contrastingColor(colors.bg, [fill, colors.ink], 1.3);
  const glass = () => {
    ctx.beginPath();
    ctx.moveTo(-0.16, -0.78);
    ctx.bezierCurveTo(-0.17, -0.55, -0.025, -0.5, -0.025, -0.42);
    ctx.bezierCurveTo(-0.025, -0.34, -0.17, -0.29, -0.16, -0.06);
    ctx.lineTo(0.16, -0.06);
    ctx.bezierCurveTo(0.17, -0.29, 0.025, -0.34, 0.025, -0.42);
    ctx.bezierCurveTo(0.025, -0.5, 0.17, -0.55, 0.16, -0.78);
    ctx.closePath();
  };
  ctx.save();
  glass();
  ctx.clip();
  ctx.fillStyle = grains;
  ctx.fillRect(-0.2, -0.7 + sand * 0.14, 0.4, 0.3 - sand * 0.14);
  ctx.beginPath();
  ctx.moveTo(-0.2, -0.04);
  ctx.lineTo(-0.2, -0.14);
  ctx.quadraticCurveTo(0, -0.24 - sand * 0.1, 0.2, -0.14);
  ctx.lineTo(0.2, -0.04);
  ctx.closePath();
  ctx.rect(-0.008, -0.44, 0.016, 0.35);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = wood;
  ctx.lineWidth = 0.028;
  glass();
  ctx.stroke();
  ctx.fillStyle = wood;
  ctx.fillRect(-0.235, -0.065, 0.47, 0.065);
  ctx.fillRect(-0.235, -0.84, 0.47, 0.065);
  ctx.fillRect(-0.215, -0.8, 0.032, 0.76);
  ctx.fillRect(0.183, -0.8, 0.032, 0.76);
}

function drawKeepsake(ctx: Ctx, kind: number, paint: Paint, colors: Colors, random: Rand) {
  if (kind === 0) drawCat(ctx, paint, colors, random());
  else if (kind === 1) drawGlobe(ctx, paint, colors, random());
  else if (kind === 2) drawClock(ctx, paint, colors, random());
  else if (kind === 3) drawVase(ctx, paint, colors, random);
  else if (kind === 4) drawPlant(ctx, paint, colors, random);
  else if (kind === 5) drawPicture(ctx, paint, colors, random);
  else drawHourglass(ctx, paint, colors, random());
}

/** One item in a shelf's row: how wide it is, and how to draw it with its left edge at x = 0. */
interface Block {
  width: number;
  last: string;
  /** Ends in an object or a pile, so books have to follow. */
  open: boolean;
  draw: () => void;
}

// scheme-mode: semantic — bg wall and gaps, one foreground colour for the boards, all of them for books and objects
export const bookshelfSpines: PatternGenerator = {
  name: 'bookshelf-spines',
  displayName: 'Bookshelf Spines',
  description:
    'Shelves packed with book spines: tall, fat, slim, banded and dotted, some leaning and some stacked flat, with a cat, globe, clock and plants in between. Library, reading, bookcase.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const spineWidth = getParam(options, paramDefs, 'spineWidth');
    const leaning = getParam(options, paramDefs, 'leaning');
    const keepsakes = getParam(options, paramDefs, 'keepsakes');
    const granularity = getParam(options, paramDefs, 'granularity');

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const colors: Colors = { bg, ink, board: ink, pool };
    const places = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const gap = 0.007;

    const upright = (random: Rand, shelf: number, previous: string) => {
      const [thick, tall] = [random(), random()];
      const w = (thick < 0.14 ? 0.125 : 0.052 + thick * 0.045) * spineWidth;
      return makeBook(random, w, shelf * (0.6 + tall * 0.32), paintFor(colors, random, previous));
    };

    const makeBlock = (random: Rand, shelf: number, previous: string, booksOnly: boolean): Block => {
      const [kindRoll, countRoll, sideRoll, tiltRoll] = [random(), random(), random(), random()];
      const keepsakeShare = booksOnly ? 0 : keepsakes * 0.5;
      const leanShare = leaning * 0.45;
      if (kindRoll < keepsakeShare) {
        const kind = Math.floor(countRoll * 7);
        const size = shelf * (0.62 + tiltRoll * 0.18) * (kind === 5 ? 0.95 : 1);
        const paint = paintFor(colors, random, previous);
        const w = KEEPSAKE_WIDTH[kind] * size + 0.035;
        return {
          width: w,
          last: '',
          open: true,
          draw: () => {
            ctx.translate(w / 2, 0);
            ctx.scale(size, size);
            drawKeepsake(ctx, kind, paint, colors, random);
          },
        };
      }
      if (kindRoll < keepsakeShare + leanShare) {
        // Books that slid over and rest on an upright one.
        const support = upright(random, shelf, previous);
        support.h = Math.max(support.h, shelf * 0.72);
        const angle = 0.13 + tiltRoll * 0.2;
        const leaners: { book: Book; at: number }[] = [];
        let color = support.paint.base;
        const first = upright(random, shelf, color);
        const height0 = first.h * Math.cos(angle);
        let at = support.w + (support.h >= height0 ? first.h * Math.sin(angle) : support.h * Math.tan(angle));
        const count = 1 + Math.floor(countRoll * 2.6);
        for (let i = 0; i < count; i++) {
          const book = i === 0 ? first : upright(random, shelf, color);
          // A follower may not reach over the one it rests on.
          if (i > 0) book.h = Math.min(book.h, leaners[i - 1].book.h);
          color = book.paint.base;
          leaners.push({ book, at });
          at += book.w / Math.cos(angle);
        }
        const w = at;
        const mirrored = sideRoll < 0.5;
        return {
          width: w,
          last: mirrored ? support.paint.base : color,
          open: false,
          draw: () => {
            if (mirrored) {
              ctx.translate(w, 0);
              ctx.scale(-1, 1);
            }
            drawSpine(ctx, support, colors, gap);
            for (const { book, at: x } of leaners) {
              ctx.save();
              ctx.translate(x, 0);
              ctx.rotate(-angle);
              drawSpine(ctx, book, colors, gap);
              ctx.restore();
            }
          },
        };
      }
      const rest = (kindRoll - keepsakeShare - leanShare) / (1 - keepsakeShare - leanShare);
      if (rest < 0.2 && !booksOnly) {
        // A flat pile, sometimes with something on top.
        const count = 2 + Math.floor(countRoll * 3);
        const books: { length: number; t: number; shift: number; book: Book; pages: boolean; left: boolean }[] = [];
        let color = previous;
        const base = shelf * (0.62 + tiltRoll * 0.2);
        let total = 0;
        for (let i = 0; i < count; i++) {
          const book = upright(random, shelf, color);
          const t = Math.min(0.085, book.w * 0.85);
          const length = base * (1 - i * 0.08 - random() * 0.08);
          if (total + t > shelf * 0.8) break;
          color = book.paint.base;
          total += t;
          books.push({ length, t, shift: (base - length) * random(), book: { ...book, w: t, h: length }, pages: random() < 0.4, left: random() < 0.5 });
        }
        const crown = shelf - total;
        const topped = sideRoll < keepsakes * 1.2 && crown > shelf * 0.34;
        const kind = pick([0, 2, 3, 4, 6, 1], random());
        const crownPaint = paintFor(colors, random, color);
        return {
          width: base + 0.012,
          last: '',
          open: true,
          draw: () => {
            let y = 0;
            for (const { length, t, shift, book, pages, left } of books) {
              ctx.save();
              ctx.translate(shift + 0.006, -y);
              if (pages) drawLyingPages(ctx, length, t, book.paint, colors, gap, left);
              else {
                ctx.rotate(Math.PI / 2);
                ctx.translate(-t, 0);
                drawSpine(ctx, book, colors, gap);
              }
              ctx.restore();
              y += t;
            }
            if (topped) {
              const size = Math.min(crown * 0.88, shelf * 0.5);
              ctx.translate(base * 0.5, -total);
              ctx.scale(size, size);
              drawKeepsake(ctx, kind, crownPaint, colors, random);
            }
          },
        };
      }
      const books: Book[] = [];
      let color = previous;
      if (rest < 0.45) {
        // Volumes of one set.
        const first = upright(random, shelf, previous);
        first.w = Math.min(first.w, 0.09 * spineWidth);
        const count = 3 + Math.floor(countRoll * 3);
        const swap = random() < 0.4 && pool.length > 1;
        const other = paintFor(colors, random, first.paint.base);
        for (let i = 0; i < count; i++) books.push({ ...first, paint: swap && i % 2 ? other : first.paint });
        color = books[count - 1].paint.base;
      } else {
        const count = 2 + Math.floor(countRoll * 4);
        for (let i = 0; i < count; i++) {
          const book = upright(random, shelf, color);
          books.push(book);
          color = book.paint.base;
        }
      }
      return {
        width: books.reduce((sum, book) => sum + book.w, 0),
        last: color,
        open: false,
        draw: () => {
          for (const book of books) {
            drawSpine(ctx, book, colors, gap);
            ctx.translate(book.w, 0);
          }
        },
      };
    };

    const drawShelf = (row: number, floor: number, shelf: number) => {
      const shade = lerpColor(bg, ink, 0.13);
      ctx.fillStyle = shade;
      ctx.fillRect(-reachX, floor + BOARD, reachX * 2, 0.022);
      ctx.fillStyle = colors.board;
      ctx.fillRect(-reachX, floor, reachX * 2, BOARD);
      const start = (places(row, 0)() - 0.5) * 0.3;
      for (const side of [-1, 1]) {
        let x = start;
        let previous = '';
        let booksOnly = false;
        for (let i = 1; i < 4000 && Math.abs(x) < reachX + 0.3; i++) {
          const block = makeBlock(places(row, side * i), shelf, previous, booksOnly);
          previous = block.last;
          booksOnly = block.open;
          if (side < 0) x -= block.width;
          ctx.save();
          ctx.translate(x, floor);
          block.draw();
          ctx.restore();
          if (side > 0) x += block.width;
        }
      }
    };

    // Shelves of different height, stacked away from the middle one.
    const clear = (row: number) => pick([0.44, 0.36, 0.3, 0.4], places(row, 0, 1)());
    const shelves: { row: number; floor: number; shelf: number }[] = [];
    const middle = clear(0);
    const floor0 = middle / 2 + (places(0, 0, 2)() - 0.5) * 0.2;
    for (let row = 0, floor = floor0; floor - clear(row) < reachY + 0.2 && row < 400; row++) {
      shelves.push({ row, floor, shelf: clear(row) });
      floor += BOARD + clear(row + 1);
    }
    for (let row = -1, floor = floor0 - middle - BOARD; floor > -reachY - 0.3 && row > -400; row--) {
      shelves.push({ row, floor, shelf: clear(row) });
      floor -= BOARD + clear(row);
    }
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    // Lower shelves first: tails and vines hang down in front of them.
    shelves.sort((a, b) => b.floor - a.floor);
    for (const { row, floor, shelf } of shelves) drawShelf(row, floor, shelf);
    ctx.restore();
  },
};
