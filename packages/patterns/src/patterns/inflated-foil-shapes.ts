import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, tossLayout, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'puff', label: 'Puff (flat to full)', min: 0.35, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'reflections', label: 'Reflections', min: 0.25, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

const smooth = (from: number, to: number, value: number) => {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

// ── Outlines, inside a circle of radius 1 ───────────────────────────────────

/** Cut the corners of a polygon with short curves. */
function rounded(corners: readonly Point[], radii: readonly number[]): Point[] {
  return corners.flatMap((corner, i) => {
    const before = corners[(i + corners.length - 1) % corners.length];
    const after = corners[(i + 1) % corners.length];
    const radius = radii[i % radii.length];
    const toward = (to: Point) => {
      const length = Math.hypot(to.x - corner.x, to.y - corner.y);
      const share = Math.min(0.5, radius / length);
      return { x: corner.x + (to.x - corner.x) * share, y: corner.y + (to.y - corner.y) * share };
    };
    const [a, b] = [toward(before), toward(after)];
    return Array.from({ length: 7 }, (_, k) => {
      const t = k / 6;
      const [p, q, r] = [(1 - t) * (1 - t), 2 * t * (1 - t), t * t];
      return { x: p * a.x + q * corner.x + r * b.x, y: p * a.y + q * corner.y + r * b.y };
    });
  });
}

const arc = (cx: number, cy: number, r: number, from: number, to: number, steps: number): Point[] =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const a = from + ((to - from) * i) / steps;
    return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
  });

const starOutline = () =>
  rounded(
    Array.from({ length: 10 }, (_, i) => {
      const r = i % 2 === 0 ? 1.06 : 0.55;
      return { x: Math.cos((i / 10) * TAU - TAU / 4) * r, y: Math.sin((i / 10) * TAU - TAU / 4) * r };
    }),
    [0.24, 0.1],
  );

const heartOutline = () => {
  const curve = (p: readonly number[][], steps: number) =>
    Array.from({ length: steps }, (_, i) => {
      const t = i / steps;
      const w = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
      return { x: w.reduce((sum, v, k) => sum + v * p[k][0], 0), y: w.reduce((sum, v, k) => sum + v * p[k][1], 0) };
    });
  return [
    ...curve([[0, -0.5], [0.2, -1.02], [1.02, -1.02], [1, -0.28]], 22),
    ...curve([[1, -0.28], [0.98, 0.24], [0.42, 0.56], [0.07, 0.91]], 20),
    ...curve([[0.07, 0.91], [0.03, 0.95], [-0.03, 0.95], [-0.07, 0.91]], 4),
    ...curve([[-0.07, 0.91], [-0.42, 0.56], [-0.98, 0.24], [-1, -0.28]], 20),
    ...curve([[-1, -0.28], [-1.02, -1.02], [-0.2, -1.02], [0, -0.5]], 22),
  ];
};

const moonOutline = () => {
  const outer = arc(0, 0, 0.98, 0.98, TAU - 0.98, 44);
  const inner = arc(0.52, 0, 0.81, TAU - 1.55, 1.55, 30);
  return [...outer, ...inner];
};

const boltOutline = () =>
  rounded(
    [
      { x: 0.02, y: -1.04 },
      { x: -0.76, y: 0.2 },
      { x: -0.16, y: 0.2 },
      { x: -0.44, y: 1.08 },
      { x: 0.8, y: -0.24 },
      { x: 0.2, y: -0.24 },
      { x: 0.68, y: -1.04 },
    ],
    [0.14, 0.14, 0.06, 0.16, 0.14, 0.06, 0.14],
  );

const flowerOutline = () =>
  Array.from({ length: 120 }, (_, i) => {
    const a = (i / 120) * TAU;
    const r = 0.6 + 0.38 * Math.abs(Math.cos(a * 2.5)) ** 0.7;
    return { x: Math.sin(a) * r, y: -Math.cos(a) * r };
  });

const SHAPES: readonly (() => Point[][])[] = [
  () => [starOutline()],
  () => [heartOutline()],
  () => [moonOutline()],
  () => [boltOutline()],
  () => [arc(0, 0, 0.98, 0, TAU, 72).slice(0, -1), arc(0, 0, 0.36, TAU, 0, 36).slice(0, -1)],
  () => [flowerOutline()],
];

// ── Inflated surfaces ───────────────────────────────────────────────────────

/** Nodes along one side of the square from -SPAN to SPAN. */
const GRID = 200;
const SPAN = 1.2;
/** Width of the flat welded rim. */
const RIM = 0.055;

interface Foil {
  /** Four numbers per node: distance to the outline (positive inside), then the unscaled normal. */
  field: Float32Array;
}

/**
 * Blow up a flat shape. The height solves Poisson's equation inside the weld,
 * which is what thin film under even pressure does; its square root is a round
 * section. Pleats run inwards from the weld and fade out.
 */
function inflate(contours: readonly Point[][], seed: number): Foil {
  const random = createRandom(seed);
  const at = (i: number) => (i / (GRID - 1)) * 2 * SPAN - SPAN;
  const step = (2 * SPAN) / (GRID - 1);
  const segments: { ax: number; ay: number; dx: number; dy: number; inverse: number; length: number; start: number }[] = [];
  let total = 0;
  for (const contour of contours) {
    contour.forEach((a, i) => {
      const b = contour[(i + 1) % contour.length];
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const length = Math.hypot(dx, dy);
      if (length < 1e-6) return;
      segments.push({ ax: a.x, ay: a.y, dx, dy, inverse: 1 / (length * length), length, start: total });
      total += length;
    });
  }

  const distance = new Float32Array(GRID * GRID);
  const along = new Float32Array(GRID * GRID);
  const tangentX = new Float32Array(GRID * GRID);
  const tangentY = new Float32Array(GRID * GRID);
  for (let j = 0; j < GRID; j++) {
    const y = at(j);
    for (let i = 0; i < GRID; i++) {
      const x = at(i);
      let best = Infinity;
      let found = segments[0];
      let place = 0;
      let inside = false;
      for (const segment of segments) {
        const { ax, ay, dx, dy } = segment;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) * segment.inverse));
        const [ex, ey] = [ax + dx * t - x, ay + dy * t - y];
        const square = ex * ex + ey * ey;
        if (square < best) {
          best = square;
          found = segment;
          place = t;
        }
        if (ay > y !== ay + dy > y && x < (dx * (y - ay)) / dy + ax) inside = !inside;
      }
      const k = j * GRID + i;
      distance[k] = Math.sqrt(best) * (inside ? 1 : -1);
      along[k] = found.start + place * found.length;
      tangentX[k] = found.dx / found.length;
      tangentY[k] = found.dy / found.length;
    }
  }

  // Successive over-relaxation; the shape is small, so few rounds are enough.
  const height = new Float32Array(GRID * GRID);
  const source = step * step;
  const cells: number[][] = [[], []];
  for (let j = 1; j < GRID - 1; j++) {
    for (let i = 1; i < GRID - 1; i++) if (distance[j * GRID + i] > RIM) cells[(i + j) & 1].push(j * GRID + i);
  }
  for (let round = 0; round < 150; round++) {
    for (const half of cells) {
      for (const k of half) {
        const next = (height[k - 1] + height[k + 1] + height[k - GRID] + height[k + GRID] + source) * 0.25;
        height[k] += (next - height[k]) * 1.93;
      }
    }
  }

  // Slim shapes get short, shallow pleats; on them long ones would look like teeth.
  const girth = Math.min(1, Math.sqrt(2 * Math.max(...height)) / 0.5) ** 1.5;
  // Pleats have their own width, depth and length.
  const pleats = Math.max(12, Math.round(total / 0.13));
  const pleat = Array.from({ length: pleats }, () => ({ depth: (0.35 + random() * 0.65) * girth, reach: (0.06 + random() * random() * 0.3) * girth, lean: random() }));
  const field = new Float32Array(GRID * GRID * 4);
  for (let j = 1; j < GRID - 1; j++) {
    for (let i = 1; i < GRID - 1; i++) {
      const k = j * GRID + i;
      const d = distance[k];
      let nx = 0;
      let ny = 0;
      let nz = 1;
      if (d > RIM * 0.4) {
        nx = -(height[k + 1] - height[k - 1]) / (2 * step);
        ny = -(height[k + GRID] - height[k - GRID]) / (2 * step);
        nz = Math.sqrt(2 * height[k]);
      }
      const place = (along[k] / total) * pleats;
      const own = pleat[Math.floor(place) % pleats];
      const t = place - Math.floor(place) - 0.5;
      const inward = Math.max(0, d - RIM);
      const strength = d > RIM ? own.depth * Math.exp(-((inward / own.reach) ** 2)) * 0.17 : 0;
      const slope = Math.sin(t * TAU) * (1 - Math.abs(t) * (0.4 + own.lean)) * strength;
      // Slow dents keep the reflections from looking computed.
      const [x, y] = [at(i), at(j)];
      const dentX = 0.035 * Math.sin(x * 4.1 + y * 2.3 + seed);
      const dentY = 0.035 * Math.cos(y * 4.7 - x * 1.9 + seed * 2);
      field[k * 4] = d;
      field[k * 4 + 1] = nx + (tangentX[k] * slope + dentX) * (d > RIM ? 1 : 0);
      field[k * 4 + 2] = ny + (tangentY[k] * slope + dentY) * (d > RIM ? 1 : 0);
      field[k * 4 + 3] = nz;
    }
  }
  for (let k = 0; k < GRID * GRID; k++) if (field[k * 4 + 3] === 0) field[k * 4] = distance[k];
  return { field };
}

const inflated: (Foil | undefined)[] = [];
/** Surfaces never depend on the seed or the size, so each is computed once. */
const foilOf = (shape: number): Foil => (inflated[shape] ??= inflate(SHAPES[shape](), 11 + shape));

// ── Painting ────────────────────────────────────────────────────────────────

interface Balloon {
  x: number;
  y: number;
  r: number;
  turn: number;
  flip: number;
  shape: number;
  color: string;
  near: string;
  far: string;
}

/** Lowest point of a shape, where its ribbon is tied. */
const TIE: readonly Point[] = [
  { x: 0, y: 0.5 },
  { x: 0, y: 0.92 },
  { x: -0.1, y: 0.97 },
  { x: -0.28, y: 0.98 },
  { x: 0, y: 0.97 },
  { x: 0, y: 0.6 },
];

function drawRibbon(ctx: Ctx, balloon: Balloon, color: string, rand: Rand, least: number) {
  const { x, y, r, turn, flip, shape } = balloon;
  const tie = TIE[shape];
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const startX = x + (tie.x * flip * cos - tie.y * sin) * r;
  const startY = y + (tie.x * flip * sin + tie.y * cos) * r;
  const length = r * (1.5 + rand() * 1.1);
  const swing = (0.07 + rand() * 0.09) * r * (rand() < 0.5 ? -1 : 1);
  const waves = 1.2 + rand() * 1.1;
  const drift = (rand() - 0.5) * 0.4 * r;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(least, r * 0.028);
  ctx.beginPath();
  ctx.moveTo(startX, startY);
  const steps = 48;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    // The last part winds up into a curl.
    const wind = smooth(0.8, 1, t);
    const sway = Math.sin(t * waves * TAU) * swing * (0.4 + t);
    const curl = r * 0.09 * wind;
    const spin = wind * 5;
    ctx.lineTo(
      startX + sway * (1 - wind) + drift * t + Math.sign(swing) * Math.sin(spin) * curl,
      startY + Math.min(t, 0.86) * length + (1 - Math.cos(spin)) * curl * 0.8,
    );
  }
  ctx.stroke();
}

function paintBalloons(
  image: ImageData,
  balloons: readonly Balloon[],
  { puff, reflections, light, dark, shade }: { puff: number; reflections: number; light: string; dark: string; shade: number },
) {
  const { data, width, height } = image;
  const shadow = hexToRgb(dark);
  const toGrid = (GRID - 1) / (2 * SPAN);
  for (const { x, y, r, turn, flip, shape, color, near, far } of balloons) {
    const { field } = foilOf(shape);
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    const sample = new Float32Array(4);
    const visit = (offsetX: number, offsetY: number, paint: (at: number, pixel: number) => void) => {
      const reach = r * 1.18;
      const [cx, cy] = [x + offsetX, y + offsetY];
      for (let py = Math.max(0, Math.floor(cy - reach)); py < Math.min(height, cy + reach); py++) {
        for (let px = Math.max(0, Math.floor(cx - reach)); px < Math.min(width, cx + reach); px++) {
          const dx = (px + 0.5 - cx) / r;
          const dy = (py + 0.5 - cy) / r;
          if (dx * dx + dy * dy > 1.32) continue;
          const u = ((dx * cos + dy * sin) * flip + SPAN) * toGrid;
          const v = (dy * cos - dx * sin + SPAN) * toGrid;
          if (u < 0 || v < 0 || u >= GRID - 1 || v >= GRID - 1) continue;
          const [iu, iv] = [u | 0, v | 0];
          const [tu, tv] = [u - iu, v - iv];
          const k = (iv * GRID + iu) * 4;
          const [a, b, c, d] = [(1 - tu) * (1 - tv), tu * (1 - tv), (1 - tu) * tv, tu * tv];
          for (let n = 0; n < 4; n++) {
            sample[n] = a * field[k + n] + b * field[k + 4 + n] + c * field[k + GRID * 4 + n] + d * field[k + GRID * 4 + 4 + n];
          }
          paint((py * width + px) * 4, r);
        }
      }
    };

    visit(r * 0.1, r * 0.14, (at) => {
      const amount = shade * smooth(-0.1, 0.12, sample[0]);
      if (amount <= 0) return;
      for (let c = 0; c < 3; c++) data[at + c] += (shadow[c] - data[at + c]) * amount;
    });

    const base = hexToRgb(color);
    const pale = hexToRgb(lerpColor(color, light, 0.82));
    const deep = hexToRgb(lerpColor(color, dark, 0.62));
    const nearRgb = hexToRgb(lerpColor(near, light, 0.25));
    const farRgb = hexToRgb(lerpColor(far, color, 0.25));
    const edge = 0.75 / r;
    const weld = Math.max(RIM * 0.16, 0.8 / r);
    const strength = 0.45 + 0.55 * reflections;
    visit(0, 0, (at) => {
      const d = sample[0];
      const cover = smooth(-edge, edge, d);
      if (cover <= 0) return;
      let nx = sample[1] * puff * 1.5;
      let ny = sample[2] * puff * 1.5;
      const nz = sample[3];
      const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= length;
      ny /= length;
      // Normals back to the picture's own axes; the light does not turn with the balloon.
      const wx = nx * flip * cos - ny * sin;
      const wy = nx * flip * sin + ny * cos;
      const up = -wy * 0.86 - wx * 0.5;
      const across = wx * 0.86 - wy * 0.5;
      const body = d > RIM ? 1 : 0;
      const shadeDown = smooth(0.12, -0.75, up);
      const lift = smooth(-0.05, 0.55, up) * 0.42;
      const sky = smooth(0.5, 0.58, up) * (1 - smooth(0.74, 0.84, up)) * (1 - smooth(0.55, 0.75, Math.abs(across + 0.05)));
      const horizon = smooth(-0.02, -0.12, up) * (1 - smooth(-0.18, -0.4, up));
      const bounce = smooth(-0.42, -0.5, up) * (1 - smooth(-0.66, -0.78, up));
      const back = smooth(0.62, 0.74, across) * (1 - smooth(0.82, 0.94, across));
      const weldLine = Math.max(1 - smooth(0, weld, Math.abs(d - RIM)), 0);
      const rimLight = body ? 0 : 0.28;
      for (let c = 0; c < 3; c++) {
        let value = base[c];
        value += (deep[c] - value) * (body * 0.75 * shadeDown + 0);
        value += (pale[c] - value) * (body * lift + rimLight);
        value += (deep[c] - value) * body * horizon * 0.55 * reflections;
        value += (nearRgb[c] - value) * body * bounce * 0.85 * reflections;
        value += (farRgb[c] - value) * body * back * 0.7 * reflections;
        value += (pale[c] + (255 - pale[c]) * 0.35 - value) * body * sky * strength;
        value += (deep[c] - value) * weldLine * 0.6;
        data[at + c] += (value - data[at + c]) * cover;
      }
    });
  }
}

// scheme-mode: semantic — each balloon takes one foreground colour and reflects two others
export const inflatedFoilShapes: PatternGenerator = {
  name: 'inflated-foil-shapes',
  displayName: 'Inflated Foil Shapes',
  description:
    'Puffy foil balloons float over the page: stars, hearts, moons, lightning bolts, rings and flowers with welded seams, small pleats and long shiny reflections, some on curly ribbons. Mylar, party, 3D, glossy.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const puff = getParam(options, paramDefs, 'puff');
    const reflections = getParam(options, paramDefs, 'reflections');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const light = lighten(byLight[0], 0.7);
    const dark = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.35);
    const pool = visible.length > 0 ? visible : fgColors;

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.24 * shapeSize, jitter: 0.12 },
        { radius: 0.13 * shapeSize, jitter: 0.18 },
        { radius: 0.055 * shapeSize, jitter: 0.25, fill: 0.8 },
        { radius: 0.013, jitter: 0.4, fill: 0.16 },
      ],
    });
    const balloons: Balloon[] = [];
    const ribbons: (() => void)[] = [];
    for (const { x, y, r, rotation, tier, rand: random } of items) {
      const first = Math.floor(random() * pool.length);
      const color = pool[first];
      if (tier === 3) {
        if (r < 1.1) continue;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fill();
        continue;
      }
      const others = withoutColor(pool, color);
      const shape = Math.floor(random() * SHAPES.length);
      const balloon: Balloon = {
        x,
        y,
        r: r * 1.02,
        shape,
        color,
        turn: tier === 2 ? rotation : (random() - 0.5) * 0.9,
        flip: random() < 0.5 ? -1 : 1,
        near: others[Math.floor(random() * others.length)],
        far: others[Math.floor(random() * others.length)],
      };
      balloons.push(balloon);
      if (tier < 2 && random() < 0.6) {
        const ribbon = contrastingColor(bg, [balloon.near, color, ...pool], 1.6);
        ribbons.push(() => drawRibbon(ctx, balloon, ribbon, random, 1));
      }
    }
    for (const draw of ribbons) draw();

    const image = ctx.getImageData(0, 0, width, height);
    const shade = contrastRatio(bg, '#000000') > 4 ? 0.2 : 0.55;
    balloons.reverse();
    paintBalloons(image, balloons, { puff, reflections, light, dark, shade });
    ctx.putImageData(image, 0, 0);
  },
};
