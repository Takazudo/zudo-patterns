import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, pictureTest, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hedgeWidth', label: 'Hedge Width', min: 0.28, max: 0.6, step: 0.02, defaultValue: 0.42 },
  { type: 'slider', key: 'beds', label: 'Flower Beds', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'visitors', label: 'Visitors', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Distance from one path to the next, as a share of the canvas's short side. */
const PITCH = 0.084;
/** The garden is made of blocks of this many paths on a side. Each block is a maze of its own with gates to the next. */
const N = 13;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

interface Room {
  col: number;
  row: number;
  /** 3 or 5 paths wide */
  span: number;
  round: boolean;
  rolls: number[];
}

interface Block {
  rooms: Room[];
  /** Hedge to the right of a path cell, and below it */
  right: boolean[];
  down: boolean[];
  /** Cells of rooms */
  inRoom: boolean[];
}

/**
 * One block: every path cell and every garden room is reached from every other one, because the open edges hold a
 * spanning tree. Rooms are entered through the middle of their sides only.
 */
function growBlock(random: Rand, gates: { right: number[]; down: number[] }): Block {
  const rooms: Room[] = [];
  const big = Math.floor(random() * 4);
  for (let q = 0; q < 4; q++) {
    const [a, b, c, ...rolls] = Array.from({ length: 11 }, random);
    const [east, south] = [q % 2 === 1, q >= 2];
    if (q !== big && q === (big + 1) % 4 && c < 0.5) continue;
    const span = q === big ? 5 : 3;
    const place = (far: boolean, roll: number) => (span === 5 ? (far ? 7 : 1 + Math.floor(roll * 2)) : far ? 8 + Math.floor(roll * 2) : 1 + Math.floor(roll * 3));
    rooms.push({ col: place(east, a), row: place(south, b), span, round: rolls[0] < 0.5, rolls });
  }
  const at = (col: number, row: number) => row * N + col;
  const node = Array.from({ length: N * N }, (_, i) => i);
  const inRoom = new Array<boolean>(N * N).fill(false);
  for (const { col, row, span } of rooms) {
    for (let r = row; r < row + span; r++) {
      for (let c = col; c < col + span; c++) {
        node[at(c, r)] = at(col, row);
        inRoom[at(c, r)] = true;
      }
    }
  }
  const middles = new Set<string>();
  for (const { col, row, span } of rooms) {
    const m = (span - 1) / 2;
    middles.add(`r${at(col - 1, row + m)}`).add(`r${at(col + span - 1, row + m)}`);
    middles.add(`d${at(col + m, row - 1)}`).add(`d${at(col + m, row + span - 1)}`);
  }

  interface Edge {
    to: number;
    wall: string;
  }
  const edges = new Map<number, Edge[]>();
  const join = (a: number, b: number, wall: string) => {
    if (node[a] === node[b]) return;
    if ((inRoom[a] || inRoom[b]) && !middles.has(wall)) return;
    for (const [from, to] of [[node[a], node[b]], [node[b], node[a]]]) {
      const list = edges.get(from) ?? [];
      list.push({ to, wall });
      edges.set(from, list);
    }
  };
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (c < N - 1) join(at(c, r), at(c + 1, r), `r${at(c, r)}`);
      if (r < N - 1) join(at(c, r), at(c, r + 1), `d${at(c, r)}`);
    }
  }
  const open = new Set<string>(middles);
  const seen = new Set<number>([node[0]]);
  const stack = [node[0]];
  while (stack.length) {
    const here = stack[stack.length - 1];
    const choices = (edges.get(here) ?? []).filter(({ to }) => !seen.has(to));
    if (!choices.length) {
      stack.pop();
      continue;
    }
    const next = choices[Math.floor(random() * choices.length)];
    open.add(next.wall);
    seen.add(next.to);
    stack.push(next.to);
  }

  const right = node.map((id, i) => {
    const [c, r] = [i % N, Math.floor(i / N)];
    return c === N - 1 ? !gates.right.includes(r) : id !== node[i + 1] && !open.has(`r${i}`);
  });
  const down = node.map((id, i) => {
    const [c, r] = [i % N, Math.floor(i / N)];
    return r === N - 1 ? !gates.down.includes(c) : id !== node[i + N] && !open.has(`d${i}`);
  });
  return { rooms, right, down, inRoom };
}

const dot = (ctx: Ctx, x: number, y: number, r: number) => {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};

interface Paints {
  hedge: string;
  lit: string;
  side: string;
  path: string;
  stone: string;
  water: string;
  ripple: string;
  lawn: string;
  dark: string;
  light: string;
  shadow: string;
  flowers: readonly string[];
}

/** Clipped ball tree: shadow, dark ball, lit side. */
function ballTree(ctx: Ctx, p: Paints, x: number, y: number, r: number) {
  const part = (color: string, trace: () => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    trace();
    ctx.fill();
  };
  part(p.shadow, () => ctx.ellipse(x + r * 0.55, y + r * 0.6, r * 1.1, r * 0.8, 0.5, 0, TAU));
  part(p.side, () => dot(ctx, x, y - r * 0.25, r));
  part(p.hedge, () => dot(ctx, x - r * 0.12, y - r * 0.38, r * 0.84));
  part(p.lit, () => dot(ctx, x - r * 0.3, y - r * 0.6, r * 0.42));
}

/** Clipped cone tree, tall enough to lean over the ground behind it. */
function coneTree(ctx: Ctx, p: Paints, x: number, y: number, r: number) {
  const tip = y - r * 2.5;
  ctx.fillStyle = p.shadow;
  ctx.beginPath();
  ctx.moveTo(x - r * 0.7, y + r * 0.3);
  ctx.lineTo(x + r * 2.3, y + r * 1.1);
  ctx.lineTo(x + r * 0.9, y - r * 0.3);
  ctx.fill();
  ctx.fillStyle = p.side;
  ctx.beginPath();
  ctx.moveTo(x, tip);
  ctx.lineTo(x + r, y);
  ctx.quadraticCurveTo(x, y + r * 0.8, x - r, y);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = p.hedge;
  ctx.beginPath();
  ctx.moveTo(x, tip);
  ctx.lineTo(x + r * 0.25, y + r * 0.36);
  ctx.quadraticCurveTo(x - r * 0.6, y + r * 0.4, x - r, y);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = p.lit;
  ctx.beginPath();
  ctx.moveTo(x, tip);
  ctx.lineTo(x - r * 0.42, y + r * 0.2);
  ctx.quadraticCurveTo(x - r * 0.8, y + r * 0.15, x - r * 0.95, y - r * 0.08);
  ctx.closePath();
  ctx.fill();
}

/** Round basin with rings on the water and jets. */
function fountain(ctx: Ctx, p: Paints, r: number, jets: number) {
  const disc = (color: string, x: number, y: number, radius: number) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    dot(ctx, x, y, radius);
    ctx.fill();
  };
  disc(p.shadow, r * 0.1, r * 0.13, r * 1.02);
  disc(lerpColor(p.stone, p.dark, 0.35), 0, r * 0.05, r);
  disc(p.stone, 0, -r * 0.03, r);
  disc(lerpColor(p.water, p.dark, 0.3), 0, -r * 0.03, r * 0.82);
  disc(p.water, r * 0.02, r * 0.02, r * 0.77);
  ctx.strokeStyle = p.ripple;
  ctx.lineWidth = r * 0.045;
  for (const ring of [0.6, 0.42]) {
    ctx.beginPath();
    ctx.arc(0, 0, r * ring, 0, TAU);
    ctx.stroke();
  }
  ctx.fillStyle = p.light;
  ctx.beginPath();
  for (let i = 0; i < jets; i++) {
    const a = (i / jets) * TAU;
    for (const [far, size] of [[0.3, 0.05], [0.41, 0.04], [0.51, 0.03]]) dot(ctx, Math.cos(a) * r * far, Math.sin(a) * r * far, r * size);
  }
  ctx.fill();
  disc(lerpColor(p.stone, p.dark, 0.35), 0, 0, r * 0.2);
  disc(p.stone, 0, -r * 0.04, r * 0.17);
  disc(p.light, 0, -r * 0.05, r * 0.08);
}

/** A garden room, drawn around its middle. `half` is the distance to the hedge. */
function drawRoom(ctx: Ctx, p: Paints, room: Room, half: number, beds: number) {
  const { span, round, rolls } = room;
  const flower = (i: number) => p.flowers[(Math.floor(rolls[1] * 8) + i) % p.flowers.length];
  const planted = rolls[2] < beds;
  const area = (color: string, trace: () => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    trace();
    ctx.fill();
  };
  const edge = (width: number, color: string, trace: () => void) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    trace();
    ctx.stroke();
  };
  /** Flowers in rows along a circle */
  const wreath = (r: number, count: number, size: number, first: number) => {
    for (const k of [0, 1]) {
      area(flower(first + k), () => {
        for (let i = k; i < count; i += 2) dot(ctx, Math.cos((i / count) * TAU) * r, Math.sin((i / count) * TAU) * r, size);
      });
    }
  };

  if (span === 5) {
    const style = Math.floor(rolls[3] * 3);
    const gap = 0.3;
    for (let q = 0; q < 4; q++) {
      ctx.save();
      ctx.rotate((q * Math.PI) / 2);
      // A bed in each corner, with its inner corner cut round for the fountain
      const bed = (inset: number) => {
        const [near, far] = [gap + inset, half - 0.34 - inset];
        const cut = 1.02 + inset;
        if (round) {
          const [a0, a1] = [Math.asin(near / far), Math.PI / 2 - Math.asin(near / far)];
          const [b0, b1] = [Math.asin(near / cut), Math.PI / 2 - Math.asin(near / cut)];
          ctx.moveTo(Math.cos(a0) * far, Math.sin(a0) * far);
          ctx.arc(0, 0, far, a0, a1);
          ctx.arc(0, 0, cut, b1, b0, true);
        } else {
          const b = Math.asin(near / cut);
          ctx.moveTo(far, near);
          ctx.lineTo(far, far);
          ctx.lineTo(near, far);
          ctx.arc(0, 0, cut, Math.PI / 2 - b, b, true);
        }
        ctx.closePath();
      };
      area(p.side, () => bed(-0.05));
      area(p.hedge, () => bed(0));
      area(planted ? lerpColor(p.path, flower(0), 0.32) : p.lawn, () => bed(0.12));
      if (planted) {
        ctx.save();
        ctx.beginPath();
        bed(0.12);
        ctx.clip();
        if (style === 0) {
          // Rows along the outside
          for (let k = 0; k < 6; k++) {
            area(flower(k), () => {
              const r = 1.24 + k * 0.23;
              const count = Math.round(r * 30);
              for (let i = 0; i < count; i++) dot(ctx, Math.cos((i / count) * TAU) * r, Math.sin((i / count) * TAU) * r, 0.082);
            });
          }
        } else if (style === 1) {
          // Chequer of flower cushions
          for (let i = 0; i < 12; i++) {
            for (let j = 0; j < 12; j++) {
              if ((i + j) % 2) continue;
              area(flower((i + j) / 2 + i), () => dot(ctx, 0.36 + i * 0.19, 0.36 + j * 0.19, 0.105));
            }
          }
        } else {
          // Scroll of low hedge between two colours
          area(flower(0), () => ctx.rect(0, 0, 4, 4));
          const m = (half - 0.34 + 0.9) * 0.45;
          area(flower(1), () => dot(ctx, m, m, 0.42));
          edge(0.09, p.hedge, () => ctx.arc(m, m, 0.42, 0, TAU));
          area(flower(2), () => dot(ctx, m, m, 0.2));
          for (const [x, y] of [[half - 0.62, 0.68], [0.68, half - 0.62]]) {
            area(flower(1), () => dot(ctx, x, y, 0.2));
            edge(0.07, p.hedge, () => ctx.arc(x, y, 0.2, 0, TAU));
          }
        }
        ctx.restore();
      }
      ctx.restore();
    }
    fountain(ctx, p, 0.72, 10);
    const t = round ? (half - 0.12) * Math.SQRT1_2 : half - 0.52;
    const trees = [[-t, -t], [t, -t], [-t, t], [t, t]];
    for (const [x, y] of trees) {
      if (rolls[4] < 0.5) coneTree(ctx, p, x, y, 0.27);
      else ballTree(ctx, p, x, y, 0.3);
    }
    return;
  }

  const kind = Math.floor(rolls[5] * 4);
  const r = half - 0.32;
  if (round) {
    if (planted) {
      area(p.side, () => dot(ctx, 0, 0, r * 0.86));
      area(p.hedge, () => dot(ctx, 0, 0, r * 0.81));
      area(lerpColor(p.path, flower(0), 0.32), () => dot(ctx, 0, 0, r * 0.72));
      wreath(r * 0.61, 18, 0.1, 0);
    } else area(p.lawn, () => dot(ctx, 0, 0, r * 0.84));
    if (kind < 2) fountain(ctx, p, r * 0.52, 8);
    else {
      if (planted) wreath(r * 0.38, 10, 0.1, 1);
      if (kind === 2) coneTree(ctx, p, 0, 0.1, 0.32);
      else ballTree(ctx, p, 0, 0.04, 0.36);
    }
    return;
  }
  // Square room: a turned square bed with a tree in each corner
  const s = r * 0.98;
  const diamond = (k: number) => {
    ctx.moveTo(0, -s * k);
    ctx.lineTo(s * k, 0);
    ctx.lineTo(0, s * k);
    ctx.lineTo(-s * k, 0);
    ctx.closePath();
  };
  if (planted) {
    area(p.side, () => diamond(1.0));
    area(p.hedge, () => diamond(0.93));
    area(flower(0), () => diamond(0.76));
    area(flower(1), () => diamond(0.54));
    area(flower(2), () => {
      for (let i = 0; i < 4; i++) {
        for (let k = 0; k < 4; k++) {
          const [a, b] = [(k + 0.5) / 4, 1 - (k + 0.5) / 4];
          const [sx, sy] = [[1, 1], [-1, 1], [-1, -1], [1, -1]][i];
          dot(ctx, sx * a * s * 0.65, sy * b * s * 0.65, 0.062);
        }
      }
    });
  } else area(p.lawn, () => diamond(0.95));
  if (kind < 2) fountain(ctx, p, r * 0.36, 6);
  else ballTree(ctx, p, 0, 0.04, 0.3);
  for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    if (kind % 2) coneTree(ctx, p, x * r * 0.76, y * r * 0.76 + 0.1, 0.19);
    else ballTree(ctx, p, x * r * 0.76, y * r * 0.76, 0.21);
  }
}

/** Someone under a parasol, seen from high up. */
function visitor(ctx: Ctx, p: Paints, x: number, y: number, r: number, rolls: readonly number[]) {
  const color = p.flowers[Math.floor(rolls[0] * p.flowers.length)];
  const dress = p.flowers[Math.floor(rolls[1] * p.flowers.length)];
  ctx.fillStyle = p.shadow;
  ctx.beginPath();
  ctx.ellipse(x + r * 0.7, y + r * 0.85, r * 1.05, r * 0.72, 0.3, 0, TAU);
  ctx.fill();
  ctx.fillStyle = dress;
  ctx.beginPath();
  ctx.moveTo(x - r * 0.3, y);
  ctx.lineTo(x + r * 0.3, y);
  ctx.lineTo(x + r * 0.55, y + r * 1.25);
  ctx.quadraticCurveTo(x, y + r * 1.5, x - r * 0.55, y + r * 1.25);
  ctx.closePath();
  ctx.fill();
  const [cx, cy] = [x, y - r * 0.15];
  ctx.fillStyle = p.light;
  ctx.beginPath();
  dot(ctx, cx, cy, r);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const a = (i / 4 + rolls[2] / 4) * TAU;
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, a, a + TAU / 8);
  }
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = r * 0.16;
  ctx.beginPath();
  dot(ctx, cx, cy, r * 0.94);
  ctx.stroke();
}

// scheme-mode: semantic — bg for the gravel, the greenest foreground for the hedges, the bluest for water, the rest for flowers and parasols
export const hedgeMazeGardens: PatternGenerator = {
  name: 'hedge-maze-gardens',
  displayName: 'Hedge Maze Gardens',
  description:
    'A formal garden from above: a true hedge maze in which every path can be reached, with round and square garden rooms, fountains, cone and ball topiary, patterned flower beds and tiny visitors under parasols. Labyrinth, parterre.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hedgeWidth = getParam(options, paramDefs, 'hedgeWidth');
    const beds = getParam(options, paramDefs, 'beds');
    const visitors = getParam(options, paramDefs, 'visitors');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [light, dark] = night ? [strongest, bg] : [bg, strongest];
    const path = bg;
    const colours = [...new Set(fgColors)].filter((color) => contrastRatio(color, path) >= 1.3);
    /** How close a colour is to a hue, 0 to 1. Greys are close to none. */
    const near = (color: string, hue: number, reach: number) => {
      const { h, s, l } = rgbToHsl(...hexToRgb(color));
      const away = Math.abs(((h - hue + 540) % 360) - 180);
      return away > reach ? 0 : (1 - away / reach) * Math.min(1, (s / 100) * 2) * (l > 8 && l < 92 ? 1 : 0.2);
    };
    const best = (list: readonly string[], score: (color: string) => number) => list.reduce<string | undefined>((top, color) => (top === undefined || score(color) > score(top) ? color : top), undefined);
    const green = best(colours, (color) => near(color, 125, 60));
    const hedge = green && near(green, 125, 60) > 0.12 ? green : (best(colours, (color) => -Math.abs(Math.log(contrastRatio(color, path) / 4.2))) ?? lerpColor(path, strongest, 0.6));
    const rest = colours.filter((color) => color !== hedge);
    const blue = best(rest, (color) => near(color, 205, 60));
    const water = blue && near(blue, 205, 60) > 0.12 ? blue : (rest[0] ?? lerpColor(path, hedge, 0.4));
    const free = rest.filter((color) => color !== water && contrastRatio(color, hedge) >= 1.25);
    const flowers = free.length > 1 ? free : [...free, light, lerpColor(hedge, light, 0.55), water];
    const paints: Paints = {
      hedge,
      lit: lerpColor(hedge, light, night ? 0.32 : 0.34),
      side: lerpColor(hedge, night ? '#000000' : dark, 0.5),
      path,
      stone: lerpColor(light, dark, 0.06),
      water,
      ripple: lerpColor(water, light, 0.6),
      lawn: lerpColor(path, hedge, 0.42),
      dark,
      light,
      shadow: withAlpha(night ? '#000000' : dark, night ? 0.5 : 0.26),
      flowers,
    };

    const unit = Math.min(width, height) / granularity;
    // Paths get narrow more slowly once they are small, so the hedges stay readable.
    const size = PITCH * Math.hypot(unit, 150);
    const thick = hedgeWidth;
    const tall = 0.2 + thick * 0.18;
    const [slideX, slideY] = [whole() * N, whole() * N];

    ctx.fillStyle = path;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(size, size);
    const visible = pictureTest(options, { unit: size });
    const [halfCols, halfRows] = [width / size / 2 + 2, height / size / 2 + 2];

    const gatesOf = (by: number, bx: number) => {
      const random = placeOf(1, by, bx);
      const pick = () => [Math.floor(random() * 6), 7 + Math.floor(random() * 6)];
      return { right: pick(), down: pick() };
    };
    interface Rect {
      x: number;
      y: number;
      w: number;
      h: number;
      id: [number, number, number];
    }
    const hedges: Rect[] = [];
    const rooms: { room: Room; x: number; y: number; half: number }[] = [];
    const cells: { x: number; y: number; id: [number, number] }[] = [];
    for (let by = Math.floor((slideY - halfRows) / N); by * N < slideY + halfRows; by++) {
      for (let bx = Math.floor((slideX - halfCols) / N); bx * N < slideX + halfCols; bx++) {
        const block = growBlock(placeOf(2, by, bx), gatesOf(by, bx));
        const [ox, oy] = [bx * N - slideX, by * N - slideY];
        for (let i = 0; i < N * N; i++) {
          const [x, y] = [ox + (i % N), oy + Math.floor(i / N)];
          if (!visible(x + 0.5, y + 0.5, 1.4)) continue;
          const id: [number, number] = [by * N + Math.floor(i / N), bx * N + (i % N)];
          if (block.right[i]) hedges.push({ x: x + 1 - thick / 2, y: y - thick / 2, w: thick, h: 1 + thick, id: [...id, 0] });
          if (block.down[i]) hedges.push({ x: x - thick / 2, y: y + 1 - thick / 2, w: 1 + thick, h: thick, id: [...id, 1] });
          if (!block.inRoom[i]) cells.push({ x, y, id });
        }
        for (const room of block.rooms) {
          const [x, y] = [ox + room.col + room.span / 2, oy + room.row + room.span / 2];
          if (visible(x, y, room.span)) rooms.push({ room, x, y, half: room.span / 2 - thick / 2 });
        }
      }
    }

    // Gravel
    if (size > 9) {
      ctx.fillStyle = lerpColor(path, night ? light : dark, 0.16);
      ctx.beginPath();
      for (const { x, y, id } of cells) {
        const rolls = Array.from({ length: 10 }, placeOf(3, ...id));
        for (let k = 0; k < 5; k++) ctx.rect(x + rolls[k * 2], y + rolls[k * 2 + 1], 0.035, 0.035);
      }
      ctx.fill();
    }

    /** Every hedge as one shape, so that shadows and tops join without seams. */
    const traceHedges = (dx: number, dy: number, stretch: number, inset: number) => {
      ctx.beginPath();
      for (const { x, y, w, h } of hedges) ctx.roundRect(x + dx + inset, y + dy + inset, w - inset, h + stretch - inset, thick * 0.28);
      for (const { room, x, y, half } of rooms) {
        if (!room.round) continue;
        // Solid corners round a circle
        const reach = room.span / 2;
        for (let q = 0; q < 4; q++) {
          const [sx, sy] = [q === 0 || q === 3 ? 1 : -1, q < 2 ? 1 : -1];
          const gate = Math.asin((0.5 - thick / 2) / half);
          const [a0, a1] = [q * (Math.PI / 2) + gate, (q + 1) * (Math.PI / 2) - gate];
          const [cx, cy] = [x + dx + inset / 2, y + dy + inset / 2];
          const steps = 12;
          const arc = Array.from({ length: steps + 1 }, (_, k): [number, number] => {
            const a = mix(a0, a1, k / steps);
            return [cx + Math.cos(a) * half, cy + Math.sin(a) * half + (Math.sin(a) < 0 ? stretch : 0)];
          });
          const [first, last] = [arc[0], arc[steps]];
          const [ex, ey] = [cx + sx * reach, cy + sy * reach];
          const outline = q % 2 === 0 ? [[ex, ey], [last[0], ey], ...arc.reverse(), [ex, first[1]]] : [[ex, ey], [ex, last[1]], ...arc.reverse(), [first[0], ey]];
          outline.forEach(([px, py], k) => (k === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
          ctx.closePath();
        }
      }
    };
    ctx.fillStyle = paints.shadow;
    traceHedges(tall * 0.55, tall * 0.5, 0, 0);
    ctx.fill();
    for (const { room, x, y, half } of rooms) {
      ctx.save();
      ctx.translate(x, y - tall * 0.35);
      drawRoom(ctx, paints, room, half - tall * 0.35, beds);
      ctx.restore();
    }
    ctx.fillStyle = paints.side;
    traceHedges(0, -tall, tall, 0);
    ctx.fill();
    ctx.fillStyle = paints.lit;
    traceHedges(0, -tall, 0, 0);
    ctx.fill();
    ctx.fillStyle = hedge;
    traceHedges(0, -tall, 0, Math.min(0.07, thick * 0.17));
    ctx.fill();
    // Leaves on the tops
    if (size > 9) {
      for (const [k, color] of [paints.lit, paints.side].entries()) {
        ctx.fillStyle = withAlpha(color, 0.5);
        ctx.beginPath();
        for (const { x, y, w, h, id } of hedges) {
          const rolls = Array.from({ length: 10 }, placeOf(4 + k, ...id));
          for (let i = 0; i < 5; i++) dot(ctx, x + mix(0.09, w - 0.06, rolls[i * 2]), y - tall + mix(0.09, h - 0.06, rolls[i * 2 + 1]), 0.032);
        }
        ctx.fill();
      }
    }

    // Ball trees on the solid corners of the round rooms
    for (const { room, x, y } of rooms) {
      if (!room.round) continue;
      const reach = room.span * 0.415;
      for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) ballTree(ctx, paints, x + sx * reach, y - tall + sy * reach, room.span === 5 ? 0.34 : 0.2);
    }

    // Visitors stand in the part of a path that the hedges do not hide
    const clear = 1 - thick;
    for (const { x, y, id } of cells) {
      const rolls = Array.from({ length: 6 }, placeOf(6, ...id));
      if (rolls[5] >= visitors * 0.17) continue;
      visitor(ctx, paints, x + 0.5 + (rolls[3] - 0.5) * 0.16, y + 0.5 - tall * 0.5 + (rolls[4] - 0.5) * 0.1, Math.min(0.25, clear * 0.36), rolls);
    }
    ctx.restore();
  },
};
