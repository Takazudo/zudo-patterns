import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkRand, paintBlend, tossLayout, withoutColor, type Rand, type TossItem } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'layers', label: 'Layers of Foil', min: 2, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'creases', label: 'Creases', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

// ── Shapes, cut to fit a circle of radius 1 ─────────────────────────────────

interface Shape {
  trace: (ctx: Ctx) => void;
  /** Distance from the middle at which a corner or side can be folded over, or 0 */
  fold: number;
  /** Area of the shape's own that a crease can start from */
  heart: number;
}

const polygon = (points: readonly (readonly [number, number])[]) => (ctx: Ctx) => {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
};

const disc: Shape = {
  fold: 0.56,
  heart: 0.5,
  trace: (ctx) => {
    ctx.moveTo(0.92, 0);
    ctx.arc(0, 0, 0.92, 0, TAU);
  },
};
const half: Shape = {
  fold: 0.6,
  heart: 0.3,
  trace: (ctx) => {
    ctx.moveTo(-1, -0.42);
    ctx.lineTo(1, -0.42);
    ctx.arc(0, -0.42, 1, 0, Math.PI);
    ctx.closePath();
  },
};
const quarter: Shape = {
  fold: 0.62,
  heart: 0.3,
  trace: (ctx) => {
    ctx.moveTo(-0.66, -0.66);
    ctx.lineTo(0.84, -0.66);
    ctx.arc(-0.66, -0.66, 1.5, 0, Math.PI / 2);
    ctx.closePath();
  },
};
const square: Shape = { fold: 0.72, heart: 0.45, trace: polygon([[-0.74, -0.74], [0.74, -0.74], [0.74, 0.74], [-0.74, 0.74]]) };
const triangle: Shape = { fold: 0.42, heart: 0.24, trace: polygon([[0, -1.02], [0.95, 0.64], [-0.95, 0.64]]) };
const strip: Shape = { fold: 0.7, heart: 0.24, trace: polygon([[-1.2, -0.3], [1.2, -0.3], [1.2, 0.3], [-1.2, 0.3]]) };
const ring: Shape = {
  fold: 0,
  heart: 0.72,
  trace: (ctx) => {
    ctx.moveTo(0.95, 0);
    ctx.arc(0, 0, 0.95, 0, TAU);
    ctx.moveTo(0.46, 0);
    ctx.arc(0, 0, 0.46, 0, TAU, true);
  },
};
const arch: Shape = {
  fold: 0,
  heart: 0.7,
  trace: (ctx) => {
    ctx.moveTo(-0.96, 0.72);
    ctx.lineTo(-0.96, 0);
    ctx.arc(0, 0, 0.96, Math.PI, TAU);
    ctx.lineTo(0.96, 0.72);
    ctx.lineTo(0.44, 0.72);
    ctx.lineTo(0.44, 0);
    ctx.arc(0, 0, 0.44, 0, Math.PI, true);
    ctx.lineTo(-0.44, 0.72);
    ctx.closePath();
  },
};
const petal: Shape = {
  fold: 0.66,
  heart: 0.24,
  trace: (ctx) => {
    ctx.moveTo(-1.08, 0);
    ctx.quadraticCurveTo(0, -1.08, 1.08, 0);
    ctx.quadraticCurveTo(0, 1.08, -1.08, 0);
    ctx.closePath();
  },
};
const wave: Shape = {
  fold: 0,
  heart: 0.3,
  trace: (ctx) => {
    ctx.moveTo(-1.16, -0.2);
    ctx.bezierCurveTo(-0.8, -0.72, -0.36, -0.72, 0, -0.32);
    ctx.bezierCurveTo(0.36, 0.08, 0.8, 0.08, 1.16, -0.44);
    ctx.lineTo(1.16, 0.2);
    ctx.bezierCurveTo(0.8, 0.72, 0.36, 0.72, 0, 0.32);
    ctx.bezierCurveTo(-0.36, -0.08, -0.8, -0.08, -1.16, 0.44);
    ctx.closePath();
  },
};

const BIG: Shape[] = [disc, half, square, quarter, disc, triangle, ring, arch];
const SMALL: Shape[] = [petal, strip, triangle, disc, wave, half, quarter, square];

// ── Foil ────────────────────────────────────────────────────────────────────

interface Foil extends TossItem {
  shape: Shape;
  color: string;
}

interface Table {
  ctx: Ctx;
  dark: boolean;
  blend: 'multiply' | 'screen';
  shine: string;
  shadow: string;
  creases: number;
  /** Foils up to this radius take fewer creases */
  small: number;
  /** Direction of the light on the table */
  sun: number;
}

/** Where the foil is folded: a line at distance `at` from the middle, or none. */
const foldOf = (foil: Foil): { angle: number; at: number } | null => {
  const [there, turn, near] = rolls(forkRand(foil.rand), 3);
  if (foil.shape.fold === 0 || there > 0.5) return null;
  const quarterTurn = foil.shape === square ? Math.PI / 4 + Math.floor(turn * 4) * (Math.PI / 2) : foil.shape === strip ? (turn < 0.5 ? 0.35 : Math.PI + 0.35) : turn * TAU;
  return { angle: quarterTurn, at: foil.shape.fold * mix(0.92, 1.16, near) };
};

function halfPlane(ctx: Ctx, angle: number, at: number, side: 1 | -1) {
  ctx.save();
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.rect(side > 0 ? at : at - 4, -4, 4, 8);
  ctx.restore();
}

/** Runs `draw` once for the sheet and once for a corner that is folded back over it. */
function sheets(ctx: Ctx, fold: { angle: number; at: number } | null, draw: (flap: boolean) => void) {
  if (!fold) {
    draw(false);
    return;
  }
  ctx.save();
  halfPlane(ctx, fold.angle, fold.at, -1);
  ctx.clip();
  draw(false);
  ctx.restore();
  ctx.save();
  ctx.rotate(fold.angle);
  ctx.translate(fold.at * 2, 0);
  ctx.scale(-1, 1);
  ctx.rotate(-fold.angle);
  halfPlane(ctx, fold.angle, fold.at, 1);
  ctx.clip();
  draw(true);
  ctx.restore();
}

function place(ctx: Ctx, foil: Foil, dx: number, dy: number, draw: () => void) {
  ctx.save();
  ctx.translate(foil.x + dx, foil.y + dy);
  ctx.rotate(foil.rotation);
  ctx.scale(foil.r, foil.r);
  draw();
  ctx.restore();
}

/** Coloured light on the paper, with a sharper heart and a soft rim */
function castShadow({ ctx, blend, shadow, sun, dark }: Table, foil: Foil, lift: number) {
  const fold = foldOf(foil);
  const [dx, dy] = [Math.cos(sun) * lift, Math.sin(sun) * lift];
  ctx.save();
  ctx.globalCompositeOperation = blend;
  const tint = lerpColor(foil.color, shadow, dark ? 0.15 : 0.2);
  for (const [spread, strength] of [[1.5, 0.07], [1.1, 0.07], [0.7, 0.07], [0.35, 0.07], [0, 0.2]]) {
    place(ctx, foil, dx, dy, () => {
      ctx.beginPath();
      if (fold) {
        halfPlane(ctx, fold.angle, fold.at + (spread * lift) / foil.r / 2, -1);
        ctx.clip();
        ctx.beginPath();
      }
      foil.shape.trace(ctx);
      ctx.lineJoin = 'round';
      ctx.lineWidth = (lift * spread) / foil.r;
      ctx.strokeStyle = ctx.fillStyle = withAlpha(tint, strength * (dark ? 1.2 : 1.6));
      if (spread > 0) ctx.stroke();
      else ctx.fill();
    });
  }
  ctx.restore();
}

type Point = readonly [number, number];

interface Crease {
  from: Point;
  /** Pulls the line into a gentle curve */
  bow: Point;
  to: Point;
  /** Which side of the line tilts, and how far the tilt reaches */
  side: 1 | -1;
  width: number;
}

/** A fold line: a thin lens of light that follows the crease. */
function glint(ctx: Ctx, { from, bow, to }: Crease, [nx, ny]: Point, shift: number, width: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(from[0] + nx * shift, from[1] + ny * shift);
  ctx.quadraticCurveTo(bow[0] + nx * (shift + width), bow[1] + ny * (shift + width), to[0] + nx * shift, to[1] + ny * shift);
  ctx.quadraticCurveTo(bow[0] + nx * (shift - width), bow[1] + ny * (shift - width), from[0] + nx * shift, from[1] + ny * shift);
  ctx.fill();
}

/**
 * One old fold runs right across the sheet, and the rest fan out from a pinched
 * spot near the rim, as film gathers. Always draws the same number of rolls.
 */
function creaseFan(rand: Rand, shape: Shape, first: number, away: number, count: number): Crease[] {
  const crease = (from: Point, heading: number, long: number, bend: number, side: 1 | -1, width: number): Crease => {
    const [ux, uy] = [Math.cos(heading), Math.sin(heading)];
    return {
      from,
      bow: [from[0] + ux * long * 0.45 - uy * bend, from[1] + uy * long * 0.45 + ux * bend],
      to: [from[0] + ux * long, from[1] + uy * long],
      side,
      width,
    };
  };
  const angle = first * TAU;
  const off = (away - 0.5) * shape.heart * 1.6;
  const creases = [crease([-Math.sin(angle) * off - Math.cos(angle) * 1.5, Math.cos(angle) * off - Math.sin(angle) * 1.5], angle, 3, 0, away < 0.5 ? 1 : -1, 0.55)];
  const [around, reach] = rolls(rand, 2);
  const pinchAt = angle + Math.PI / 2 + (around - 0.5) * 1.6 + (away < 0.5 ? 0 : Math.PI);
  const pinch: Point = [Math.cos(pinchAt) * shape.heart * mix(1.1, 1.5, reach), Math.sin(pinchAt) * shape.heart * mix(1.1, 1.5, reach)];
  for (let i = 0; i < 5; i++) {
    const [lean, bend, wide] = rolls(rand, 3);
    const spread = [0.1, -0.55, 0.72, -1.15, 1.3][i] + (lean - 0.5) * 0.34;
    creases.push(crease(pinch, pinchAt + Math.PI + spread, 2.4, (bend - 0.5) * 0.5, spread > 0 ? 1 : -1, mix(0.35, 0.6, wide)));
  }
  return creases.slice(0, count);
}

function drawFoil(table: Table, foil: Foil) {
  const { ctx, blend, shine, creases, sun, dark, small } = table;
  const { color, shape, r } = foil;
  const fold = foldOf(foil);
  const own = forkRand(foil.rand);
  const [sheen, first, away] = rolls(own, 3);
  const folds = creaseFan(own, shape, first, away, 1 + Math.round(creases * (r > small ? 4.6 : 3)));
  const deep = lerpColor(color, dark ? '#ffffff' : '#000000', dark ? 0.3 : 0.4);
  const hair = 1.1 / r;

  place(ctx, foil, 0, 0, () => {
    sheets(ctx, fold, (flap) => {
      ctx.save();
      ctx.globalCompositeOperation = blend;
      ctx.beginPath();
      shape.trace(ctx);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      shape.trace(ctx);
      ctx.clip();
      for (const [i, crease] of folds.entries()) {
        const { from, bow, to, side, width } = crease;
        const [ux, uy] = [to[0] - from[0], to[1] - from[1]];
        const long = Math.hypot(ux, uy);
        const normal: Point = [(-uy / long) * side, (ux / long) * side];
        const [nx, ny] = normal;
        const facing = Math.cos(Math.atan2(ny, nx) + foil.rotation - sun);
        const light = facing < 0.2;
        const tone = light ? shine : deep;
        const strength = (light ? 0.42 : 0.32) * mix(0.5, 1, creases) * mix(0.7, 1, Math.abs(facing)) * (flap ? 0.6 : 1);
        const gradient = ctx.createLinearGradient(bow[0], bow[1], bow[0] + nx * width, bow[1] + ny * width);
        gradient.addColorStop(0, withAlpha(tone, strength));
        gradient.addColorStop(1, withAlpha(tone, 0));
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.moveTo(from[0], from[1]);
        ctx.quadraticCurveTo(bow[0], bow[1], to[0], to[1]);
        ctx.lineTo(to[0] + nx * width * 1.3, to[1] + ny * width * 1.3);
        ctx.lineTo(from[0] + nx * width * (i ? 0 : 1.3), from[1] + ny * width * (i ? 0 : 1.3));
        ctx.fill();
        const edge = Math.max(0.014, hair);
        glint(ctx, crease, normal, -edge, edge, withAlpha(deep, i ? 0.2 : 0.32));
        glint(ctx, crease, normal, 0, edge * (light ? 1.6 : 0.9), withAlpha(shine, (light ? 0.85 : 0.5) * (i ? 0.62 : 1)));
      }
      // One broad reflection lies over the whole sheet, whatever its folds do.
      ctx.rotate(sun - foil.rotation + Math.PI * 0.5);
      const from = mix(-0.7, 0.3, sheen);
      const band = ctx.createLinearGradient(0, from, 0, from + 0.5);
      band.addColorStop(0, withAlpha(shine, 0.34));
      band.addColorStop(0.55, withAlpha(shine, 0.1));
      band.addColorStop(0.56, withAlpha(shine, 0));
      band.addColorStop(1, withAlpha(shine, 0));
      ctx.fillStyle = band;
      ctx.fillRect(-2, from, 4, 0.5);
      ctx.restore();

      // Cut edge
      ctx.beginPath();
      shape.trace(ctx);
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(0.012, hair);
      ctx.strokeStyle = withAlpha(deep, 0.6);
      ctx.stroke();
    });
    if (!fold) return;
    ctx.save();
    ctx.beginPath();
    shape.trace(ctx);
    ctx.clip();
    ctx.rotate(fold.angle);
    ctx.fillStyle = withAlpha(shine, 0.9);
    ctx.fillRect(fold.at - Math.max(0.022, hair * 1.6), -3, Math.max(0.022, hair * 1.6), 6);
    ctx.restore();
  });
}

// scheme-mode: semantic — bg as paper, every foreground colour as clear foil
export const cellophaneShapeOverlaps: PatternGenerator = {
  name: 'cellophane-shape-overlaps',
  displayName: 'Cellophane Shape Overlaps',
  description:
    'Large simple shapes cut from clear coloured cellophane lie over one another. Discs, half moons, arches, triangles and strips mix into new colours, with sharp creases, folded corners, glossy light and tinted shadows on the paper.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const layers = getParam(options, paramDefs, 'layers');
    const creases = getParam(options, paramDefs, 'creases');
    const granularity = getParam(options, paramDefs, 'granularity');
    const [sunRoll, hueRoll] = rolls(forkRand(rand), 2);

    const dark = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const blend = dark ? 'screen' : 'multiply';
    // Very dark foil on light paper, or very pale foil on a dark table, would not mix with anything.
    // Greys and near-blacks make dull foil, so they only join when a palette has little else.
    const all = [...new Set(withoutColor(fgColors, bg))];
    const vivid = all.filter((color) => rgbToHsl(...hexToRgb(color)).s >= 22 && paintBlend(color, bg) === blend);
    const clear = (vivid.length > 2 ? vivid : all).map((color) => {
      const usable = paintBlend(color, bg) === blend ? color : lerpColor(color, dark ? '#ffffff' : '#000000', 0.3);
      const ratio = contrastRatio(usable, bg);
      return dark ? lerpColor(usable, '#000000', ratio > 9 ? 0.34 : 0.12) : lerpColor(usable, '#ffffff', ratio > 7 ? (all.length > 1 ? 0.4 : 0.18) : ratio > 4 ? 0.22 : 0.08);
    });
    const far = dark ? '#000000' : '#ffffff';
    const hueOf = (color: string) => rgbToHsl(...hexToRgb(color)).h;
    const colors = clear.length > 1 ? clear.sort((p, q) => hueOf(p) - hueOf(q)) : [clear[0], lerpColor(clear[0], far, 0.45), lerpColor(clear[0], far, 0.22)];
    const table: Table = {
      ctx,
      dark,
      blend,
      shine: '#ffffff',
      shadow: dark ? bg : lerpColor(bg, '#000000', 0.4),
      creases,
      small: (Math.min(width, height) / granularity) * shapeSize * 0.25,
      sun: mix(0.5, 1.1, sunRoll),
    };

    // Every layer is a loose scatter of its own, so shapes only overlap shapes of other layers.
    const unit = Math.min(width, height) / granularity;
    const zoom = granularity / shapeSize;
    const foils: Foil[] = [];
    for (let layer = 0; layer < 5; layer++) {
      const own = forkRand(rand);
      // Neighbouring layers take neighbouring thirds of the colour circle, so foil always mixes with another hue.
      const third = Math.max(1, Math.ceil(colors.length / 3));
      const start = Math.floor(hueRoll * colors.length) + Math.round(((layer % 3) * colors.length) / 3);
      const items = tossLayout(own, {
        width,
        height,
        granularity: zoom,
        gap: layer < 2 ? -0.02 : 0.05,
        tiers: layer === 0 ? [{ radius: 0.37, jitter: 0.1 }] : layer === 1 ? [{ radius: 0.3, jitter: 0.12 }] : [{ radius: 0.2, jitter: 0.3, fill: 0.9 }],
      });
      if (layer >= layers) continue;
      for (const item of items) {
        const [kind, tint, snap] = rolls(item.rand, 3);
        const list = layer < 2 ? BIG : SMALL;
        foils.push({
          ...item,
          rotation: snap < 0.6 ? Math.round(item.rotation / (Math.PI / 4)) * (Math.PI / 4) + (snap - 0.3) * 0.12 : item.rotation,
          shape: list[Math.floor(kind * list.length)],
          color: colors[(start + Math.floor(tint * third)) % colors.length],
        });
      }
    }
    for (const foil of foils) castShadow(table, foil, unit * shapeSize * mix(0.02, 0.036, foil.r / unit));
    for (const foil of foils) drawFoil(table, foil);
  },
};
