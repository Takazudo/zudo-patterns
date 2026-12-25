import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'collarSize', label: 'Collar Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'beadSize', label: 'Bead Size', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fringe', label: 'Fringe', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

/** Distance between two large collars, as shares of the canvas's short side. */
const STEP_X = 0.7;
const STEP_Y = 0.62;
/** Smallest bead in pixels: below this a row turns into a plain line. */
const MIN_BEAD = 4.6;

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

interface Glass {
  base: string;
  dark: string;
  shine: string;
}

interface Look {
  beads: readonly Glass[];
  thread: string;
  gap: string;
  shadow: string;
  metal: Glass;
  shell: Glass;
  thin: number;
}

/** Tells the colour of a bead: `turn` runs from 0 to 1 within one repeat round the ring. */
type Row = (turn: number) => number;

/** Bands of rows from the neck to the rim. Every collar strings them in its own order. */
function stringRows(count: number, random: Rand, colors: number): Row[] {
  const rows: Row[] = [];
  let next = Math.floor(random() * colors);
  let last = -1;
  const color = () => wrapIndex(next++, colors);
  // The two last glass colours are the pale and the dark one
  const [pale, dark] = [colors, colors + 1];
  const plain = (index: number): Row => () => index;
  rows.push(plain(pale));
  for (let guard = 0; guard < 40 && rows.length < count; guard++) {
    const [kindRoll, tallRoll, flipRoll] = rolls(random, 3);
    const left = count - rows.length;
    let kind = Math.floor(kindRoll * 7);
    if (kind === last) kind = (kind + 1) % 7;
    last = kind;
    const tall = Math.min(left, 3 + Math.floor(tallRoll * 3));
    const [a, b, c] = [color(), color(), wrapIndex(next + 1, colors)];
    if (tall < 3 || kind === 6) {
      rows.push(plain(a));
      if (rows.length < count) rows.push((turn) => (Math.floor(turn * 8) % 2 ? pale : dark));
      continue;
    }
    for (let i = 0; i < tall; i++) {
      const up = flipRoll < 0.5 ? (i + 0.6) / tall : (tall - i - 0.4) / tall;
      if (kind === 0) rows.push((turn) => (Math.abs(turn - 0.5) * 2 < up ? a : pale));
      else if (kind === 1) rows.push((turn) => (Math.abs(turn - 0.5) * 2 < Math.ceil(up * 3) / 3.4 ? a : b));
      else if (kind === 2) {
        const reach = 1 - Math.abs((i + 0.5) / tall - 0.5) * 2;
        rows.push((turn) => {
          const d = Math.abs(turn - 0.5) * 2;
          return d < reach * 0.42 ? c : d < reach * 0.86 ? a : pale;
        });
      } else if (kind === 3) rows.push((turn) => (Math.floor((turn + i * 0.11) * 4) % 2 ? a : b));
      else if (kind === 4) rows.push((turn) => (Math.abs(turn - 0.5) < (i === tall >> 1 ? 0.2 : i === 0 || i === tall - 1 ? 0 : 0.09) ? pale : a));
      else rows.push((turn) => (turn < 0.5 ? a : i % 2 ? pale : b));
    }
    if (rows.length < count && flipRoll < 0.7) rows.push(plain(flipRoll < 0.35 ? dark : pale));
  }
  rows.length = Math.min(rows.length, count);
  rows[rows.length - 1] = plain(wrapIndex(next, colors));
  return rows;
}

/** A small barrel on a ring of radius r, as a path. The light falls from the upper left. */
function traceBarrel(ctx: Ctx, angle: number, r: number, half: number, tall: number, size: number, shift: number) {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const [x, y] = [cos * r - shift, sin * r - shift];
  const [w, h] = [half * size, tall * size];
  const at = (along: number, out: number): [number, number] => [x - sin * along * w + cos * out * h, y + cos * along * w + sin * out * h];
  ctx.moveTo(...at(-1, -0.7));
  ctx.quadraticCurveTo(...at(0, -1.24), ...at(1, -0.7));
  ctx.lineTo(...at(1, 0.7));
  ctx.quadraticCurveTo(...at(0, 1.24), ...at(-1, 0.7));
  ctx.closePath();
}

function drawBeadRow(ctx: Ctx, r: number, tall: number, row: Row, repeats: number, turn: number, look: Look, seen: (x: number, y: number, r: number) => boolean) {
  const per = Math.max(1, Math.round((TAU * r) / (tall * 1.28) / repeats));
  const count = per * repeats;
  const half = (Math.PI * r) / count * 0.94;
  const groups = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const angle = turn + ((i + 0.5) / count) * TAU;
    if (!seen(Math.cos(angle) * r, Math.sin(angle) * r, tall)) continue;
    const color = row(((i % per) + 0.5) / per);
    const group = groups.get(color);
    if (group) group.push(angle);
    else groups.set(color, [angle]);
  }
  const small = tall < look.thin * 7;
  for (const [index, angles] of groups) {
    const { base, dark, shine } = look.beads[index];
    ctx.fillStyle = small ? base : dark;
    ctx.beginPath();
    for (const angle of angles) traceBarrel(ctx, angle, r, half, tall * 0.48, 1, 0);
    ctx.fill();
    if (small) {
      if (tall < look.thin * 5.2) continue;
      ctx.fillStyle = shine;
      const dot = tall * 0.13;
      ctx.beginPath();
      for (const angle of angles) ctx.rect(Math.cos(angle) * r - dot * 2, Math.sin(angle) * r - dot * 2, dot * 1.6, dot * 1.6);
      ctx.fill();
      continue;
    }
    ctx.fillStyle = base;
    ctx.beginPath();
    for (const angle of angles) traceBarrel(ctx, angle, r, half, tall * 0.48, 0.84, tall * 0.055);
    ctx.fill();
    ctx.fillStyle = shine;
    ctx.beginPath();
    for (const angle of angles) {
      const [x, y] = [Math.cos(angle) * r - tall * 0.17, Math.sin(angle) * r - tall * 0.17];
      ctx.moveTo(x + tall * 0.1, y);
      ctx.ellipse(x, y, tall * 0.14, tall * 0.09, angle + Math.PI / 2, 0, TAU);
    }
    ctx.fill();
  }
}

function drawDisc(ctx: Ctx, x: number, y: number, r: number, { base, dark, shine }: Glass, thin: number) {
  for (const [color, size, shift] of [[dark, 1, 0], [base, 0.84, 0.06], [dark, 0.52, 0.02], [base, 0.42, -0.02]] as const) {
    if (size < 0.6 && r < thin * 5) continue;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x - r * shift, y - r * shift, r * size, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = shine;
  ctx.beginPath();
  ctx.ellipse(x - r * 0.42, y - r * 0.44, r * 0.24, r * 0.12, -0.78, 0, TAU);
  ctx.fill();
}

/** A small sea shell with a toothed slit; its long axis follows `angle`. */
function drawShell(ctx: Ctx, x: number, y: number, r: number, angle: number, { base, dark, shine }: Glass, slit: string, thin: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(r, r);
  const body = (size: number) => {
    ctx.beginPath();
    ctx.moveTo(-0.96 * size, 0);
    ctx.bezierCurveTo(-0.96 * size, -0.72 * size, 0.2 * size, -1.02 * size, 0.8 * size, -0.5 * size);
    ctx.bezierCurveTo(1.1 * size, -0.2 * size, 1.1 * size, 0.2 * size, 0.8 * size, 0.5 * size);
    ctx.bezierCurveTo(0.2 * size, 1.02 * size, -0.96 * size, 0.72 * size, -0.96 * size, 0);
    ctx.closePath();
  };
  ctx.fillStyle = dark;
  body(1);
  ctx.fill();
  ctx.fillStyle = base;
  body(0.84);
  ctx.fill();
  ctx.strokeStyle = slit;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.13, thin / r);
  ctx.beginPath();
  ctx.moveTo(-0.62, 0);
  ctx.quadraticCurveTo(0, -0.1, 0.64, 0);
  ctx.stroke();
  if (r > thin * 8) {
    ctx.lineWidth = 0.07;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const at = -0.4 + i * 0.28;
      ctx.moveTo(at, -0.24);
      ctx.lineTo(at, 0.16);
    }
    ctx.stroke();
    ctx.fillStyle = shine;
    ctx.beginPath();
    ctx.ellipse(0, -0.52, 0.34, 0.09, -0.1, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

interface Collar {
  x: number;
  y: number;
  /** Rim and neck radius. */
  r: number;
  neck: number;
  turn: number;
  bead: number;
  /** 0 shells, 1 discs, 2 fringe. */
  rim: number;
  first: number;
  level: number;
  rand: Rand;
}

function drawCollar(ctx: Ctx, collar: Collar, look: Look, fringe: number, seen: (x: number, y: number, r: number) => boolean) {
  const { r, neck, turn, rim, rand } = collar;
  const { thin } = look;
  const own = rolls(rand, 6);
  const count = Math.max(4, Math.floor((r - neck) / collar.bead));
  const tall = (r - neck) / count;
  const repeats = pick([10, 12, 14, 16, 18], own[0]);
  const colors = look.beads.length - 2;
  const order = Array.from({ length: colors }, (_, i) => wrapIndex(i * (own[1] < 0.5 ? 1 : colors - 1) + collar.first, colors));
  const arranged: Look = { ...look, beads: [...order.map((index) => look.beads[index]), look.beads[colors], look.beads[colors + 1]] };
  const rows = stringRows(count, rand, colors);
  const ring = (outer: number, neckline: number) => {
    const inner = Math.max(0.001, neckline);
    ctx.beginPath();
    ctx.arc(0, 0, outer, 0, TAU);
    ctx.moveTo(inner, 0);
    ctx.arc(0, 0, inner, 0, TAU, true);
  };

  // What hangs from the rim
  const strands = repeats * (tall * 14 < r ? 3 : 2);
  const long = r * mix(0.12, 0.42, fringe) * (rim === 2 ? 1 : 0.5);
  const bead = tall * 0.8;
  const beadsDown = Math.max(1, Math.round(long / (bead * 1.12)));
  const tips = Array.from({ length: strands }, (_, i) => {
    const angle = turn + ((i + 0.5) / strands) * TAU;
    const sway = Math.sin(i * 1.7 + own[2] * 9) * 0.035;
    return { angle, end: angle + sway, i };
  });
  const place = (angle: number, reach: number): [number, number] => [Math.cos(angle) * reach, Math.sin(angle) * reach];
  const drop = tall * 0.35;
  if (rim === 2) {
    // Strands of a fringe: thread, beads, and a small disc at the end
    const endAt = r + beadsDown * bead * 1.12;
    for (const [color, dx, wide] of [[look.shadow, tall * 0.5, bead * 0.9], [look.thread, 0, Math.max(bead * 0.24, thin)]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = wide;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const { angle, end } of tips) {
        const [x1, y1] = place(angle, r - tall * 0.4);
        const [x2, y2] = place(end, endAt);
        ctx.moveTo(x1 + dx, y1 + dx);
        ctx.lineTo(x2 + dx, y2 + dx);
      }
      ctx.stroke();
    }
    for (let k = 0; k < beadsDown; k++) {
      const t = (k + 0.5) / beadsDown;
      const groups = new Map<number, [number, number][]>();
      for (const { angle, end, i } of tips) {
        const [x, y] = place(mix(angle, end, t), mix(r, endAt, t));
        if (!seen(x, y, bead)) continue;
        const color = k % 4 === 3 ? colors : wrapIndex((k >> 2) + Math.floor((i * 2) / (strands / repeats)), colors);
        const list = groups.get(color);
        if (list) list.push([x, y]);
        else groups.set(color, [[x, y]]);
      }
      for (const [index, places] of groups) {
        const { base, dark, shine } = arranged.beads[index];
        const layers = bead < thin * 6 ? ([[base, 0.5, 0]] as const) : ([[dark, 0.52, 0], [base, 0.43, 0.05], [shine, 0.13, 0.17]] as const);
        for (const [color, size, shift] of layers) {
          ctx.fillStyle = color;
          ctx.beginPath();
          for (const [x, y] of places) {
            ctx.moveTo(x - bead * shift + bead * size, y - bead * shift);
            ctx.arc(x - bead * shift, y - bead * shift, bead * size, 0, TAU);
          }
          ctx.fill();
        }
      }
    }
    for (const { end } of tips) {
      const [x, y] = place(end, endAt + bead * 0.62);
      if (seen(x, y, bead)) drawDisc(ctx, x, y, bead * 0.74, look.metal, thin);
    }
  } else {
    const size = Math.max(tall * mix(0.7, 1.25, fringe) * (rim === 0 ? 1.12 : 1), thin * 2);
    const n = Math.floor((TAU * (r + size * 0.7)) / (size * (rim === 0 ? 1.86 : 2.3)));
    for (let i = 0; i < n; i++) {
      const angle = turn + (i / n) * TAU;
      const [x, y] = place(angle, r + size * 0.75);
      if (!seen(x, y, size * 1.5)) continue;
      ctx.fillStyle = look.shadow;
      ctx.beginPath();
      ctx.arc(x + drop, y + drop, size, 0, TAU);
      ctx.fill();
      if (rim === 0) drawShell(ctx, x, y, size, angle, look.shell, look.thread, thin);
      else drawDisc(ctx, x, y, size, look.metal, thin);
    }
  }

  // The collar itself, with a soft shadow on whatever lies below
  for (const [spread, shift] of [[0.028, 0.026], [0.014, 0.018], [0.004, 0.011]]) {
    ctx.save();
    ctx.translate(shift * r * 2.2, shift * r * 2.8);
    ring(r + spread * r, neck - spread * r);
    ctx.fillStyle = look.shadow;
    ctx.fill();
    ctx.restore();
  }
  ring(r + Math.max(tall * 0.16, thin), neck - Math.max(tall * 0.24, thin));
  ctx.fillStyle = look.gap;
  ctx.fill();
  ring(r + tall * 0.04, neck - tall * 0.12);
  ctx.fillStyle = look.thread;
  ctx.fill();
  rows.forEach((row, i) => drawBeadRow(ctx, neck + (i + 0.5) * tall, tall, row, repeats, turn, arranged, seen));
  // Flat metal bars keep the rows in place
  if (own[3] < 0.45 && tall > thin * 5) {
    const bars = repeats / 2;
    for (const [color, wide, shift] of [[look.metal.dark, 0.62, 0], [look.metal.base, 0.42, 0.05], [look.metal.shine, 0.09, 0.14]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = tall * wide;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      for (let i = 0; i < bars; i++) {
        const angle = turn + (i / bars) * TAU;
        const [c, s] = [Math.cos(angle), Math.sin(angle)];
        ctx.moveTo(c * (neck - tall * 0.1) - shift * tall, s * (neck - tall * 0.1) - shift * tall);
        ctx.lineTo(c * r - shift * tall, s * r - shift * tall);
      }
      ctx.stroke();
    }
  }
}

// scheme-mode: semantic — every foreground is a bead colour, pale and dark beads in between, a tint of bg for the cloth
export const beadedCollarRings: PatternGenerator = {
  name: 'beaded-collar-rings',
  displayName: 'Beaded Collar Rings',
  description:
    'Wide round collars made of bead rows lie over one another, each with its own bands of triangles, steps, diamonds and dots, edged with small shells, metal discs or a beaded fringe. East African beadwork, jewelry, necklace.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const collarSize = getParam(options, paramDefs, 'collarSize');
    const beadSize = getParam(options, paramDefs, 'beadSize');
    const fringe = getParam(options, paramDefs, 'fringe');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const thin = 1 / unit;
    const seen = pictureTest(options, { unit });

    // ── Colours ──
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    const [pale, ink] = [tones[0], tones[tones.length - 1]];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const single = new Set(pool).size === 1;
    const strong = single ? [pool[0], lerpColor(pool[0], bg, 0.45), lerpColor(pool[0], bg, 0.25)] : withoutColor(withoutColor(pool, ink), pale);
    const deep = night ? lerpColor(bg, '#000000', 0.25) : ink;
    const glassOf = (color: string): Glass => ({
      base: color,
      dark: lerpColor(color, deep, 0.42),
      shine: lerpColor(color, contrastRatio(color, pale) > 1.25 ? pale : ink, contrastRatio(color, pale) > 1.25 ? 0.72 : 0.14),
    });
    const darkBead = night ? lerpColor(bg, pale, 0.16) : ink;
    const metal = single ? lerpColor(pale, ink, 0.28) : lerpColor(nearestHue(strong, 44), pale, 0.18);
    const look: Look = {
      beads: [...strong.map(glassOf), glassOf(pale), glassOf(darkBead)],
      thread: night ? deep : lerpColor(ink, bg, 0.08),
      gap: bg,
      shadow: withAlpha(deep, night ? 0.36 : 0.17),
      metal: glassOf(metal),
      shell: glassOf(lerpColor(pale, single ? ink : nearestHue(strong, 30), 0.1)),
      thin,
    };

    // ── Cloth with a quiet check ──
    const cloth = contrastingColor(bg, [nearestHue(strong, 12)], 1.2);
    const ground = lerpColor(bg, cloth, night ? 0.2 : 0.16);
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const check = 0.16;
    for (const [offset, wide, alpha] of [[0, 0.05, 0.16], [0.072, 0.008, 0.34], [0.09, 0.008, 0.34]]) {
      ctx.fillStyle = withAlpha(cloth, alpha);
      ctx.beginPath();
      for (let i = -Math.ceil(halfX / check) - 1; i <= halfX / check + 1; i++) ctx.rect(i * check + offset, -halfY, Math.max(wide, thin), halfY * 2);
      ctx.fill();
      ctx.beginPath();
      for (let i = -Math.ceil(halfY / check) - 1; i <= halfY / check + 1; i++) ctx.rect(-halfX, i * check + offset, halfX * 2, Math.max(wide, thin));
      ctx.fill();
    }

    // ── Collars: small ones below, large ones above, bracelets on top ──
    const [shiftX, shiftY, firstColor] = rolls(place(0), 3);
    const collars: Collar[] = [];
    const cols = Math.ceil(halfX / STEP_X) + 2;
    const rows = Math.ceil(halfY / STEP_Y) + 2;
    const beadTall = Math.max(0.0195 * beadSize, MIN_BEAD * thin * Math.sqrt(beadSize));
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        for (const tier of [0, 1, 2]) {
          const random = place(1 + tier, col, row);
          const own = rolls(random, 9);
          const r = [mix(0.17, 0.23, own[0]), mix(0.3, 0.385, own[0]), mix(0.085, 0.11, own[0])][tier] * collarSize;
          if (tier === 2 && own[7] > 0.62) continue;
          // Small collars and bracelets sit where the large ones leave room
          const [dx, dy] = [[0.5, 0.02], [0, 0], [own[8] < 0.5 ? 0.3 : -0.26, 0.42]][tier];
          const x = (col + dx + wrapIndex(row, 2) * 0.5 + shiftX - 0.5) * STEP_X + (own[1] - 0.5) * 0.12;
          const y = (row + dy + shiftY - 0.5) * STEP_Y + (own[2] - 0.5) * 0.12;
          if (!seen(x, y, r * 1.6)) continue;
          collars.push({
            x,
            y,
            r,
            neck: r * [0.42, mix(0.3, 0.4, own[3]), 0.56][tier],
            turn: own[4] * TAU,
            bead: tier === 2 ? Math.max(beadTall * 0.8, MIN_BEAD * thin) : tier === 0 ? Math.max(beadTall * 0.88, MIN_BEAD * thin) : beadTall,
            rim: tier === 1 ? wrapIndex(col + row * 2 + Math.floor(own[5] * 1.4), 3) : Math.floor(own[5] * 2.6),
            first: Math.floor(firstColor * 8) + col * 2 + row * 3 + tier,
            level: tier + own[6] * 0.9,
            rand: random,
          });
        }
      }
    }
    collars.sort((a, b) => a.level - b.level);
    for (const collar of collars) {
      ctx.save();
      ctx.translate(collar.x, collar.y);
      drawCollar(ctx, collar, look, fringe, (x, y, r) => seen(collar.x + x, collar.y + y, r));
      ctx.restore();
    }
    ctx.restore();
  },
};
