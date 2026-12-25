import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'windowSize', label: 'Window Size', min: 10, max: 30, step: 1, defaultValue: 17 },
  { type: 'slider', key: 'litRatio', label: 'Lit Windows', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'detailMix', label: 'People, Plants & Lamps', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;

function placeRandom(seed: number, a: number, b: number, c: number): Rand {
  let hash = seed ^ Math.imul(a + 101, 0x9e3779b1) ^ Math.imul(b + 211, 0x85ebca6b) ^ Math.imul(c + 307, 0xc2b2ae35);
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
  return createRandom((hash ^ (hash >>> 13)) >>> 0);
}

interface Room {
  lit: boolean;
  /** Someone or something is in the room. */
  occupied: boolean;
  /** Colour of the glass. */
  glass: string;
  /** Silhouettes and furniture in front of the glass. */
  dark: string;
  accent: string;
  curtain: string;
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

function leaf(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, length: number) {
  const dx = Math.cos(angle) * length;
  const dy = Math.sin(angle) * length;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(x + dx * 0.5 - dy * 0.35, y + dy * 0.5 + dx * 0.35, x + dx, y + dy);
  ctx.quadraticCurveTo(x + dx * 0.5 + dy * 0.35, y + dy * 0.5 - dx * 0.35, x, y);
  ctx.fill();
}

function drawPlant(ctx: CanvasRenderingContext2D, x: number, floor: number, size: number, color: string, pot: string, rand: Rand) {
  ctx.fillStyle = color;
  const leaves = 5 + Math.floor(rand() * 3);
  for (let i = 0; i < leaves; i++) {
    const angle = -Math.PI / 2 + ((i / (leaves - 1)) * 2 - 1) * 1.15;
    leaf(ctx, x, floor - size * 0.32, angle, size * (0.5 + rand() * 0.25));
  }
  ctx.fillStyle = pot;
  ctx.beginPath();
  ctx.moveTo(x - size * 0.22, floor - size * 0.36);
  ctx.lineTo(x + size * 0.22, floor - size * 0.36);
  ctx.lineTo(x + size * 0.15, floor);
  ctx.lineTo(x - size * 0.15, floor);
  ctx.closePath();
  ctx.fill();
}

function drawPerson(ctx: CanvasRenderingContext2D, x: number, floor: number, size: number, body: string, head: string, rand: Rand) {
  const long = rand() < 0.5;
  const waving = rand() < 0.35;
  const side = rand() < 0.5 ? -1 : 1;
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.moveTo(x - size * 0.3, floor);
  ctx.quadraticCurveTo(x - size * 0.31, floor - size * 0.45, x - size * 0.08, floor - size * 0.48);
  ctx.lineTo(x + size * 0.08, floor - size * 0.48);
  ctx.quadraticCurveTo(x + size * 0.31, floor - size * 0.45, x + size * 0.3, floor);
  ctx.closePath();
  ctx.fill();
  if (waving) {
    ctx.strokeStyle = body;
    ctx.lineWidth = size * 0.13;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x + side * size * 0.2, floor - size * 0.34);
    ctx.lineTo(x + side * size * 0.42, floor - size * 0.5);
    ctx.lineTo(x + side * size * 0.38, floor - size * 0.8);
    ctx.stroke();
  }
  ctx.fillStyle = head;
  disc(ctx, x, floor - size * 0.68, size * 0.18);
  if (long) {
    ctx.fillRect(x - size * 0.18, floor - size * 0.68, size * 0.36, size * 0.25);
  } else {
    disc(ctx, x + side * size * 0.06, floor - size * 0.88, size * 0.09);
  }
}

function drawCat(ctx: CanvasRenderingContext2D, x: number, floor: number, size: number, color: string, rand: Rand) {
  const side = rand() < 0.5 ? -1 : 1;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x - size * 0.24, floor);
  ctx.bezierCurveTo(x - size * 0.26, floor - size * 0.4, x - size * 0.1, floor - size * 0.5, x, floor - size * 0.5);
  ctx.bezierCurveTo(x + size * 0.1, floor - size * 0.5, x + size * 0.26, floor - size * 0.4, x + size * 0.24, floor);
  ctx.closePath();
  ctx.fill();
  disc(ctx, x, floor - size * 0.58, size * 0.17);
  for (const ear of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(x + ear * size * 0.16, floor - size * 0.84);
    ctx.lineTo(x + ear * size * 0.17, floor - size * 0.58);
    ctx.lineTo(x + ear * size * 0.01, floor - size * 0.72);
    ctx.closePath();
    ctx.fill();
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = size * 0.09;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x + side * size * 0.18, floor - size * 0.06);
  ctx.quadraticCurveTo(x + side * size * 0.5, floor, x + side * size * 0.46, floor - size * 0.3);
  ctx.stroke();
}

function drawPendant(ctx: CanvasRenderingContext2D, x: number, top: number, size: number, color: string, bulb: string) {
  ctx.strokeStyle = color;
  ctx.lineWidth = size * 0.05;
  ctx.beginPath();
  ctx.moveTo(x, top);
  ctx.lineTo(x, top + size * 0.35);
  ctx.stroke();
  ctx.fillStyle = bulb;
  disc(ctx, x, top + size * 0.56, size * 0.11);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x - size * 0.3, top + size * 0.58);
  ctx.quadraticCurveTo(x - size * 0.24, top + size * 0.3, x, top + size * 0.3);
  ctx.quadraticCurveTo(x + size * 0.24, top + size * 0.3, x + size * 0.3, top + size * 0.58);
  ctx.closePath();
  ctx.fill();
}

function drawShelf(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, size: number, color: string, accent: string, rand: Rand) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, width, size * 0.06);
  let at = x + size * 0.05;
  for (let i = 0; i < 9; i++) {
    const thick = size * (0.07 + rand() * 0.05);
    const tall = size * (0.2 + rand() * 0.14);
    if (at + thick > x + width - size * 0.04) break;
    ctx.fillStyle = i % 3 === 1 ? accent : color;
    ctx.fillRect(at, y - tall, thick, tall);
    at += thick + size * 0.025;
  }
}

/** The view through one window. The caller has already clipped to the glass, whose top left is the origin. */
function drawRoom(ctx: CanvasRenderingContext2D, w: number, h: number, room: Room, rand: Rand) {
  const [scene, mirror, dressing] = [rand(), rand() < 0.5, rand()];
  const contents = placeRandom(Math.floor(rand() * 4294967296), 0, 0, 0);
  ctx.fillStyle = room.glass;
  ctx.fillRect(0, 0, w, h);
  const size = Math.min(w, h * 0.8);
  const left = w * (mirror ? 0.64 : 0.36);
  const right = w - left;

  if (!room.lit) {
    // Closed curtains, a half-drawn blind or a moonlit reflection.
    ctx.strokeStyle = room.dark;
    ctx.fillStyle = room.dark;
    if (dressing < 0.4) {
      const folds = Math.max(4, Math.round((w / h) * 9));
      for (let i = 0; i < folds; i += 2) ctx.fillRect((i / folds) * w, 0, (w / folds) * 0.9, h);
    } else if (dressing < 0.7) {
      const drop = 3 + Math.floor(contents() * 5);
      for (let i = 0; i < drop; i++) ctx.fillRect(0, (i * h) / 10, w, h * 0.055);
    } else {
      ctx.lineWidth = size * 0.09;
      for (const shift of [0.25, 0.5]) {
        ctx.beginPath();
        ctx.moveTo(w * 0.1 + shift * size, h * 0.62);
        ctx.lineTo(w * 0.1 + (shift + 0.35) * size, h * 0.2);
        ctx.stroke();
      }
    }
    return;
  }

  if (room.occupied) {
    if (scene < 0.3) {
      drawPerson(ctx, left, h, size * 1.02, room.dark, room.accent, contents);
      if (w > h) drawPlant(ctx, right, h, size * 0.7, room.accent, room.dark, contents);
      else drawPendant(ctx, right, 0, size * 0.75, room.dark, room.accent);
    } else if (scene < 0.48) {
      drawCat(ctx, left, h, size * 0.85, room.dark, contents);
      drawPendant(ctx, right, 0, size * 0.85, room.accent, room.dark);
    } else if (scene < 0.72) {
      drawPlant(ctx, left, h, size * 0.88, room.dark, room.accent, contents);
      drawPendant(ctx, right, 0, size * 0.8, room.dark, room.accent);
    } else if (scene < 0.88) {
      drawShelf(ctx, w * 0.12, h * 0.5, w * 0.76, size, room.dark, room.accent, contents);
      drawPlant(ctx, left, h, size * 0.6, room.dark, room.accent, contents);
    } else {
      // Two people talking under a lamp.
      drawPendant(ctx, w / 2, 0, size * 0.7, room.accent, room.dark);
      drawPerson(ctx, w * 0.27, h, size * 0.85, room.dark, room.dark, contents);
      drawPerson(ctx, w * 0.74, h, size * 0.75, room.accent, room.dark, contents);
    }
  }

  ctx.fillStyle = room.curtain;
  if (dressing < 0.5) {
    // Curtains tied back at both sides.
    for (const side of [-1, 1]) {
      const edge = side < 0 ? 0 : w;
      ctx.beginPath();
      ctx.moveTo(edge, 0);
      ctx.lineTo(edge - side * w * 0.42, 0);
      ctx.quadraticCurveTo(edge - side * w * 0.3, h * 0.45, edge - side * w * 0.07, h * 0.62);
      ctx.quadraticCurveTo(edge - side * w * 0.17, h * 0.8, edge - side * w * 0.15, h);
      ctx.lineTo(edge, h);
      ctx.closePath();
      ctx.fill();
    }
  } else if (dressing < 0.7) {
    const drop = h * (0.16 + contents() * 0.2);
    ctx.fillRect(0, 0, w, drop);
    ctx.fillRect(w / 2 - size * 0.012, drop, size * 0.024, size * 0.14);
    disc(ctx, w / 2, drop + size * 0.16, size * 0.035);
  }
}

// scheme-mode: semantic — the darkest colours become walls, the lightest become lit rooms
export const nightWindowFacade: PatternGenerator = {
  name: 'night-window-facade',
  displayName: 'Night Window Facade',
  description:
    'Apartment building fronts at night: glowing and dark windows with curtains, blinds, plants, cats, lamps and neighbours, plus balconies and flower boxes. A cosy city illustration.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const windowSize = getParam(options, paramDefs, 'windowSize') / 100;
    const litRatio = getParam(options, paramDefs, 'litRatio');
    const detailMix = getParam(options, paramDefs, 'detailMix');
    const granularity = getParam(options, paramDefs, 'granularity');
    const seed = Math.floor(rand() * 4294967296);

    // From dark to light: contrast with white falls as a colour gets lighter.
    const ranked = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#ffffff') - contrastRatio(a, '#ffffff'));
    const lightest = ranked[ranked.length - 1];
    const walls = ranked.filter((color, i) => i === 0 || (i < 3 && contrastRatio(color, lightest) >= 6));
    const lights = ranked.slice(walls.length).filter((color) => contrastRatio(color, walls[walls.length - 1]) >= 3.2).slice(-3);
    if (lights.length === 0) lights.push(lightest);

    const size = (windowSize * Math.min(width, height)) / granularity;
    const pitch = size * 1.42;
    const floorHeight = size * 1.62;
    const halfFloors = Math.ceil(height / 2 / floorHeight) + 2;

    const drawWindow = (x: number, base: number, w: number, wall: string, trim: string, random: Rand) => {
      const [litRoll, glassRoll, curtainRoll, accentRoll, shapeRoll, extraRoll, roomRoll] = Array.from({ length: 7 }, random);
      const balcony = extraRoll < 0.2;
      const h = balcony ? size * 1.26 : size * 1.05;
      const top = base - h;
      const lit = litRoll < litRatio;
      const glass = lit ? lights[Math.floor(glassRoll * lights.length)] : lerpColor(wall, lightest, 0.13);
      const dark = lit ? wall : lerpColor(wall, lightest, 0.24);
      const extras = [...fgColors, bg].filter((color) => color !== glass && color !== wall && contrastRatio(color, glass) >= 1.5);
      const pick = (roll: number) => (extras.length > 0 ? extras[Math.floor(roll * extras.length)] : wall);
      const occupied = lit && roomRoll < detailMix;
      // Quiet curtains keep the people in front of them readable.
      const curtain = occupied || extras.length === 0 ? lerpColor(glass, wall, 0.3) : pick(curtainRoll);
      const room: Room = { lit, occupied, glass, dark, accent: pick(accentRoll), curtain };
      const arched = shapeRoll < 0.22 && w < size * 1.5;
      const bar = size * 0.055;

      const outline = (grow: number) => {
        ctx.beginPath();
        if (arched) {
          ctx.moveTo(x - grow, base + grow);
          ctx.lineTo(x - grow, top + w / 2);
          ctx.arc(x + w / 2, top + w / 2, w / 2 + grow, Math.PI, 0);
          ctx.lineTo(x + w + grow, base + grow);
          ctx.closePath();
        } else {
          ctx.rect(x - grow, top - grow, w + grow * 2, h + grow * 2);
        }
      };
      ctx.fillStyle = trim;
      outline(size * 0.07);
      ctx.fill();
      ctx.save();
      outline(0);
      ctx.clip();
      ctx.translate(x, top);
      drawRoom(ctx, w, h, room, random);
      ctx.restore();

      ctx.fillStyle = trim;
      const panes = w > size * 1.5 ? (occupied ? 2 : 3) : shapeRoll > 0.55 && !occupied ? 2 : 1;
      for (let i = 1; i < panes; i++) ctx.fillRect(x + (w * i) / panes - bar / 2, top, bar, h);
      if (!occupied && (panes < 3 || shapeRoll > 0.7)) ctx.fillRect(x, top + h * 0.3, w, bar);

      if (balcony) {
        const rail = size * 0.46;
        const wide = w + size * 0.3;
        const from = x - size * 0.15;
        ctx.fillRect(from, base - rail, wide, size * 0.07);
        ctx.fillRect(from - size * 0.03, base, wide + size * 0.06, size * 0.12);
        const posts = Math.round(wide / (size * 0.17));
        for (let i = 0; i <= posts; i++) ctx.fillRect(from + ((wide - bar * 0.8) * i) / posts, base - rail, bar * 0.8, rail);
      } else {
        ctx.fillRect(x - size * 0.13, base + size * 0.03, w + size * 0.26, size * 0.1);
        if (extraRoll < 0.2 + detailMix * 0.35) {
          const bloom = contrastingColor(wall, [pick(accentRoll), lightest], 2.2);
          const boxTop = base - size * 0.1;
          ctx.fillStyle = bloom;
          const blooms = Math.round(w / (size * 0.19));
          for (let i = 0; i < blooms; i++) {
            disc(ctx, x + ((i + 0.5) / blooms) * w, boxTop - (i % 2) * size * 0.07, size * 0.095);
          }
          ctx.fillStyle = trim;
          ctx.fillRect(x - size * 0.03, boxTop, w + size * 0.06, size * 0.16);
        }
      }
    };

    const drawBuilding = (index: number, x: number, bays: number) => {
      const w = bays * pitch;
      if (x > width || x + w < 0) return;
      const random = placeRandom(seed, index, 0, 1);
      const wall = walls[((index % walls.length) + walls.length) % walls.length];
      const trims = [...fgColors, bg].filter((color) => !walls.includes(color) && !lights.includes(color) && contrastRatio(color, wall) >= 1.7);
      const trim = trims.length > 0 ? trims[Math.floor(random() * trims.length)] : lerpColor(wall, lightest, 0.42);
      const phase = (random() - 0.5) * floorHeight;
      const brick = lerpColor(wall, lightest, 0.12);
      ctx.fillStyle = wall;
      ctx.fillRect(x, 0, w + 1, height);

      for (let floor = -halfFloors; floor <= halfFloors; floor++) {
        const base = height / 2 + phase + floor * floorHeight;
        const onFloor = placeRandom(seed, index, floor, 2);
        ctx.fillStyle = brick;
        for (let i = 0; i < bays * 3; i++) {
          const bx = x + size * 0.12 + onFloor() * (w - size * 0.4);
          const by = base - Math.floor(onFloor() * 14) * floorHeight / 14;
          ctx.fillRect(bx, by, size * 0.16, size * 0.055);
          ctx.fillRect(bx + size * 0.1, by + size * 0.085, size * 0.16, size * 0.055);
        }
        ctx.fillRect(x, base + size * 0.24, w, size * 0.045);
        for (let bay = 0; bay < bays; ) {
          const wide = onFloor() < 0.3 && bay + 1 < bays;
          const span = wide ? 2 : 1;
          const w = pitch * span - (pitch - size);
          drawWindow(x + bay * pitch + (pitch - size) / 2, base, w, wall, trim, placeRandom(seed, index, floor, 10 + bay));
          bay += span;
        }
      }
      // A drainpipe hides the joint between two fronts.
      ctx.fillStyle = lerpColor(wall, lightest, 0.26);
      ctx.fillRect(x - size * 0.045, 0, size * 0.09, height);
      for (let floor = -halfFloors; floor <= halfFloors; floor++) {
        ctx.fillRect(x - size * 0.085, height / 2 + phase + (floor - 0.35) * floorHeight, size * 0.17, size * 0.07);
      }
    };

    const baysOf = (index: number) => 3 + Math.floor(placeRandom(seed, index, 0, 0)() * 3);
    const start = width / 2 - baysOf(0) * pitch * (0.3 + 0.4 * placeRandom(seed, 0, 1, 0)());
    for (let index = 0, x = start; x < width; index++) {
      drawBuilding(index, x, baysOf(index));
      x += baysOf(index) * pitch;
    }
    for (let index = -1, x = start; x > 0; index--) {
      x -= baysOf(index) * pitch;
      drawBuilding(index, x, baysOf(index));
    }
  },
};
