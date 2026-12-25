import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'motifSize', label: 'Motif Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crackle', label: 'Crackle', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'groundPattern', label: 'Ground Pattern', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

/** The repeat, as shares of the canvas's short side. Every second column drops by half a repeat. */
const REPEAT_X = 0.58;
const REPEAT_Y = 0.66;

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** One printing table: the outline block, and colour blocks that land a little beside it. */
interface Print {
  ctx: Ctx;
  ink: string;
  cloth: string;
  main: string;
  second: string;
  third: string;
  /** Outline and detail line widths in motif units. */
  bold: number;
  fine: number;
  /** Small details show only when a motif is large enough. */
  rich: boolean;
  dx: number;
  dy: number;
}

/** Print one part: bare cloth, the colour slightly off, then the outline. */
function part(p: Print, trace: () => void, color: string, weight = 1) {
  const { ctx } = p;
  ctx.beginPath();
  trace();
  ctx.fillStyle = p.cloth;
  ctx.fill();
  ctx.save();
  ctx.translate(p.dx, p.dy);
  ctx.beginPath();
  trace();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
  ctx.beginPath();
  trace();
  ctx.strokeStyle = p.ink;
  ctx.lineWidth = p.bold * weight;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
}

function marks(p: Print, trace: () => void, color = p.ink, width = p.fine) {
  const { ctx } = p;
  ctx.beginPath();
  trace();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
}

function dots(p: Print, places: readonly (readonly [number, number, number])[], color = p.ink) {
  const { ctx } = p;
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y, r] of places) {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}

/** A pointed leaf shape from one point to another. `wide` is its half width. */
function traceBlade(ctx: Ctx, x1: number, y1: number, x2: number, y2: number, wide: number, lean = 0) {
  const [dx, dy] = [x2 - x1, y2 - y1];
  const long = Math.hypot(dx, dy) || 1;
  const [nx, ny] = [(-dy / long) * wide, (dx / long) * wide];
  const [mx, my] = [x1 + dx * 0.55 + (-dy / long) * lean, y1 + dy * 0.55 + (dx / long) * lean];
  ctx.moveTo(x1, y1);
  ctx.bezierCurveTo(x1 + dx * 0.15 + nx, y1 + dy * 0.15 + ny, mx + nx * 1.5, my + ny * 1.5, x2, y2);
  ctx.bezierCurveTo(mx - nx * 1.5, my - ny * 1.5, x1 + dx * 0.15 - nx, y1 + dy * 0.15 - ny, x1, y1);
}

// ── Motifs: each one fills a circle of radius 1 ─────────────────────────────

function drawSwallow(p: Print, own: readonly number[]) {
  const { ctx } = p;
  // Tail streamers
  for (const side of [-1, 1]) {
    part(p, () => {
      ctx.moveTo(side * 0.02, 0.2);
      ctx.bezierCurveTo(side * 0.18, 0.42, side * 0.4, 0.66, side * 0.46, 1.04);
      ctx.bezierCurveTo(side * 0.28, 0.82, side * 0.08, 0.76, 0, 0.52);
      ctx.closePath();
    }, p.main);
    if (p.rich) marks(p, () => {
      ctx.moveTo(side * 0.1, 0.46);
      ctx.quadraticCurveTo(side * 0.26, 0.64, side * 0.37, 0.86);
    }, p.cloth, p.fine * 1.1);
  }
  const reach = mix(0.92, 1.05, own[0]);
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.scale(side * (side < 0 ? reach : 1), 1);
    // Long feathers, then the shoulder over them
    const count = 6;
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      const [bx, by] = [mix(0.1, 0.62, t), mix(-0.16, -0.42, t)];
      const angle = mix(1.36, 0.5, t ** 0.85);
      const long = [0.5, 0.52, 0.55, 0.6, 0.64, 0.62][i];
      const [tx, ty] = [bx + Math.cos(angle) * long, by + Math.sin(angle) * long];
      part(p, () => traceBlade(ctx, bx, by, tx, ty, 0.112, -0.04), i % 2 ? p.second : p.main, 0.72);
      if (p.rich) marks(p, () => {
        ctx.moveTo(mix(bx, tx, 0.5), mix(by, ty, 0.5));
        ctx.lineTo(mix(bx, tx, 0.82), mix(by, ty, 0.82));
      }, p.cloth, p.fine * 1.1);
    }
    const shoulder = () => {
      ctx.moveTo(0.06, -0.38);
      ctx.bezierCurveTo(0.24, -0.72, 0.62, -0.8, 1.06, -0.42);
      ctx.bezierCurveTo(0.9, -0.4, 0.78, -0.34, 0.68, -0.26);
      ctx.bezierCurveTo(0.58, -0.28, 0.5, -0.2, 0.42, -0.12);
      ctx.bezierCurveTo(0.34, -0.16, 0.26, -0.08, 0.2, 0.0);
      ctx.bezierCurveTo(0.14, -0.04, 0.1, 0.0, 0.05, 0.06);
      ctx.closePath();
    };
    part(p, shoulder, p.third);
    if (p.rich) {
      marks(p, () => {
        ctx.moveTo(0.16, -0.38);
        ctx.bezierCurveTo(0.32, -0.6, 0.6, -0.64, 0.88, -0.44);
      }, p.cloth, p.fine * 1.5);
      dots(p, [[0.2, -0.24, 0.036], [0.32, -0.34, 0.038], [0.46, -0.4, 0.038], [0.6, -0.41, 0.034], [0.74, -0.41, 0.028], [0.2, -0.11, 0.026], [0.34, -0.2, 0.028], [0.5, -0.27, 0.026]], p.cloth);
    }
    ctx.restore();
  }
  const body = () => {
    ctx.moveTo(0, -0.9);
    ctx.lineTo(0.055, -0.74);
    ctx.bezierCurveTo(0.2, -0.7, 0.2, -0.46, 0.17, -0.32);
    ctx.bezierCurveTo(0.22, 0.02, 0.12, 0.3, 0, 0.52);
    ctx.bezierCurveTo(-0.12, 0.3, -0.22, 0.02, -0.17, -0.32);
    ctx.bezierCurveTo(-0.2, -0.46, -0.2, -0.7, -0.055, -0.74);
    ctx.closePath();
  };
  part(p, body, p.main);
  part(p, () => {
    ctx.moveTo(0, -0.9);
    ctx.lineTo(0.055, -0.74);
    ctx.bezierCurveTo(0.19, -0.7, 0.19, -0.52, 0.165, -0.42);
    ctx.quadraticCurveTo(0, -0.3, -0.165, -0.42);
    ctx.bezierCurveTo(-0.19, -0.52, -0.19, -0.7, -0.055, -0.74);
    ctx.closePath();
  }, p.second, 0.8);
  for (const side of [-1, 1]) {
    dots(p, [[side * 0.088, -0.6, 0.052]], p.cloth);
    dots(p, [[side * 0.088, -0.6, 0.026]]);
  }
  if (p.rich) {
    dots(p, [[0, -0.2, 0.034], [-0.07, -0.08, 0.03], [0.07, -0.08, 0.03], [0, 0.04, 0.032], [-0.05, 0.16, 0.024], [0.05, 0.16, 0.024], [0, 0.28, 0.022]], p.cloth);
  }
}

function drawFish(p: Print, own: readonly number[]) {
  const { ctx } = p;
  const fins: readonly (readonly [number, number, number, number, number, number])[] = [
    [0.18, -0.36, -0.08, -0.86, -0.44, -0.24],
    [0.1, 0.4, -0.12, 0.8, -0.34, 0.26],
  ];
  for (const [x1, y1, x2, y2, x3, y3] of fins) {
    part(p, () => {
      ctx.moveTo(x1, y1);
      ctx.bezierCurveTo(x1 - 0.02, mix(y1, y2, 0.7), x2 + 0.1, y2, x2 - 0.12, y2);
      ctx.quadraticCurveTo(x3 + 0.02, mix(y2, y3, 0.4), x3, y3);
      ctx.closePath();
    }, p.second);
    if (p.rich) marks(p, () => {
      for (const t of [0.25, 0.5, 0.75]) {
        ctx.moveTo(mix(x1, x3, t), mix(y1, y3, t));
        ctx.lineTo(mix(x1, x3, t) - 0.13, mix(mix(y1, y3, t), y2, 0.72));
      }
    });
  }
  // Tail in two lobes
  for (const side of [-1, 1]) {
    part(p, () => {
      ctx.moveTo(-0.5, 0.02);
      ctx.bezierCurveTo(-0.66, side * 0.2, -0.8, side * 0.52, -1.02, side * 0.56);
      ctx.bezierCurveTo(-0.96, side * 0.3, -0.88, side * 0.12, -0.72, 0.02);
      ctx.closePath();
    }, p.third);
    if (p.rich) marks(p, () => {
      ctx.moveTo(-0.64, side * 0.1);
      ctx.quadraticCurveTo(-0.78, side * 0.26, -0.92, side * 0.44);
    });
  }
  const body = () => {
    ctx.moveTo(0.98, 0.04);
    ctx.bezierCurveTo(0.74, -0.42, 0.2, -0.6, -0.2, -0.34);
    ctx.bezierCurveTo(-0.38, -0.22, -0.48, -0.08, -0.62, 0.0);
    ctx.bezierCurveTo(-0.48, 0.12, -0.38, 0.28, -0.18, 0.38);
    ctx.bezierCurveTo(0.24, 0.58, 0.74, 0.46, 0.98, 0.04);
    ctx.closePath();
  };
  part(p, body, p.main);
  ctx.save();
  ctx.beginPath();
  body();
  ctx.clip();
  if (p.rich) {
    // Rows of scales
    for (let row = 0; row < 8; row++) {
      const x = 0.34 - row * 0.12;
      for (let k = -3; k <= 3; k++) {
        const y = (k + (row % 2) * 0.5) * 0.17;
        marks(p, () => {
          ctx.moveTo(x, y - 0.085);
          ctx.quadraticCurveTo(x - 0.13, y, x, y + 0.085);
        });
        if (own[1] < 0.5) dots(p, [[x + 0.01, y, 0.022]], p.cloth);
      }
    }
  }
  ctx.restore();
  // Head with its gill
  part(p, () => {
    ctx.moveTo(0.98, 0.04);
    ctx.bezierCurveTo(0.86, -0.2, 0.7, -0.34, 0.5, -0.42);
    ctx.bezierCurveTo(0.32, -0.16, 0.32, 0.18, 0.5, 0.44);
    ctx.bezierCurveTo(0.7, 0.38, 0.86, 0.26, 0.98, 0.04);
    ctx.closePath();
  }, p.second);
  if (p.rich) marks(p, () => {
    ctx.moveTo(0.94, 0.1);
    ctx.quadraticCurveTo(0.84, 0.14, 0.78, 0.1);
    ctx.moveTo(0.5, -0.24);
    ctx.bezierCurveTo(0.42, -0.08, 0.42, 0.12, 0.5, 0.28);
  });
  dots(p, [[0.68, -0.1, 0.105]], p.cloth);
  marks(p, () => ctx.arc(0.68, -0.1, 0.105, 0, TAU), p.ink, p.fine * 1.2);
  dots(p, [[0.69, -0.1, 0.055]]);
}

function drawFan(p: Print, own: readonly number[]) {
  const { ctx } = p;
  const [cx, cy, r] = [0, 0.66, 1.4];
  const half = mix(0.92, 1.08, own[0]);
  const at = (t: number, reach: number): [number, number] => {
    const a = -Math.PI / 2 + (t * 2 - 1) * half;
    return [cx + Math.cos(a) * reach, cy + Math.sin(a) * reach];
  };
  const pleats = 10;
  const sector = (t0: number, t1: number, inner: number, outer: number, bump = 0) => {
    const [a0, a1] = [-Math.PI / 2 + (t0 * 2 - 1) * half, -Math.PI / 2 + (t1 * 2 - 1) * half];
    ctx.moveTo(...at(t0, inner));
    ctx.lineTo(...at(t0, outer));
    if (bump) ctx.quadraticCurveTo(...at((t0 + t1) / 2, outer + bump), ...at(t1, outer));
    else ctx.arc(cx, cy, outer, a0, a1);
    ctx.lineTo(...at(t1, inner));
    ctx.arc(cx, cy, inner, a1, a0, true);
    ctx.closePath();
  };
  // Sticks
  for (let i = 0; i <= pleats; i += p.rich ? 1 : 2) {
    marks(p, () => {
      ctx.moveTo(cx, cy);
      ctx.lineTo(...at(i / pleats, r * 0.5));
    }, p.ink, p.bold * 1.25);
    marks(p, () => {
      ctx.moveTo(cx, cy);
      ctx.lineTo(...at(i / pleats, r * 0.5));
    }, p.cloth, p.bold * 0.45);
  }
  for (let i = 0; i < pleats; i++) part(p, () => sector(i / pleats, (i + 1) / pleats, r * 0.44, r * 0.97, 0.1), i % 2 ? p.main : p.second);
  part(p, () => sector(0, 1, r * 0.62, r * 0.78), p.third);
  if (p.rich) {
    marks(p, () => {
      for (let i = 0; i <= pleats * 2; i++) {
        const point = at(i / (pleats * 2), i % 2 ? r * 0.75 : r * 0.65);
        if (i === 0) ctx.moveTo(...point);
        else ctx.lineTo(...point);
      }
    }, p.cloth, p.fine * 1.6);
    dots(p, Array.from({ length: pleats }, (_, i) => [...at((i + 0.5) / pleats, r * 0.88), 0.04] as const), p.cloth);
    dots(p, Array.from({ length: pleats }, (_, i) => [...at((i + 0.5) / pleats, r * 0.53), 0.028] as const));
  }
  part(p, () => {
    ctx.moveTo(cx + 0.09, cy);
    ctx.arc(cx, cy, 0.09, 0, TAU);
  }, p.third);
  // Tassel
  part(p, () => traceBlade(ctx, cx, cy + 0.09, cx + (own[1] - 0.5) * 0.3, cy + 0.42, 0.075), p.second);
}

function drawEye(p: Print, own: readonly number[]) {
  const { ctx } = p;
  const lashes = 9;
  for (let i = 0; i < lashes; i++) {
    const t = i / (lashes - 1);
    const a = mix(-2.72, -0.42, t);
    const [x, y] = [Math.cos(a) * 0.66, -0.06 + Math.sin(a) * 0.4];
    const long = 0.36 + 0.14 * Math.sin(t * Math.PI);
    part(p, () => traceBlade(ctx, x, y, x + Math.cos(a) * long, y + Math.sin(a) * long, 0.075), i % 2 ? p.third : p.main);
  }
  // A string of beads under the eye
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    const x = mix(-0.66, 0.66, t);
    const y = 0.36 + 0.24 * Math.sin(t * Math.PI);
    const r = 0.075 + 0.03 * Math.sin(t * Math.PI);
    part(p, () => {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }, i % 2 ? p.main : p.second, 0.8);
  }
  const almond = (grow: number) => {
    ctx.moveTo(-0.98 * grow, 0.02);
    ctx.bezierCurveTo(-0.52 * grow, -0.66 * grow, 0.52 * grow, -0.66 * grow, 0.98 * grow, 0.02);
    ctx.bezierCurveTo(0.52 * grow, 0.6 * grow, -0.52 * grow, 0.6 * grow, -0.98 * grow, 0.02);
  };
  part(p, () => almond(1), p.second);
  if (p.rich) {
    const ring = 26;
    dots(p, Array.from({ length: ring }, (_, i) => {
      const a = (i / ring) * TAU;
      const flat = Math.abs(Math.cos(a)) ** 1.6;
      return [Math.cos(a) * 0.86, 0.02 + Math.sin(a) * mix(0.42, 0.2, flat), 0.022] as const;
    }));
  }
  part(p, () => almond(0.8), p.cloth, 0.8);
  const look = (own[1] - 0.5) * 0.16;
  part(p, () => {
    ctx.moveTo(look + 0.35, 0);
    ctx.arc(look, 0, 0.35, 0, TAU);
  }, p.main);
  if (p.rich) marks(p, () => {
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * TAU;
      ctx.moveTo(look + Math.cos(a) * 0.22, Math.sin(a) * 0.22);
      ctx.lineTo(look + Math.cos(a) * 0.3, Math.sin(a) * 0.3);
    }
  }, p.cloth, p.fine);
  dots(p, [[look, 0, 0.17]]);
  dots(p, [[look + 0.06, -0.07, 0.055]], p.cloth);
}

function drawSpray(p: Print, own: readonly number[]) {
  const { ctx } = p;
  const bend = mix(-0.16, 0.16, own[0]);
  const stem = (t: number): [number, number] => [Math.sin(t * Math.PI) * bend + mix(-0.12, 0.08, t), mix(1.02, -0.36, t)];
  marks(p, () => {
    for (let i = 0; i <= 12; i++) ctx.lineTo(...stem(i / 12));
  }, p.ink, p.bold * 2);
  const leaflet = (x: number, y: number, angle: number, long: number, color: string) => {
    const [tx, ty] = [x + Math.cos(angle) * long, y + Math.sin(angle) * long];
    part(p, () => traceBlade(ctx, x, y, tx, ty, long * 0.23), color);
    marks(p, () => {
      ctx.moveTo(mix(x, tx, 0.08), mix(y, ty, 0.08));
      ctx.lineTo(mix(x, tx, 0.82), mix(y, ty, 0.82));
      if (!p.rich) return;
      for (const t of [0.3, 0.48, 0.66]) {
        for (const side of [-0.75, 0.75]) {
          const [vx, vy] = [mix(x, tx, t), mix(y, ty, t)];
          ctx.moveTo(vx, vy);
          ctx.lineTo(vx + Math.cos(angle + side) * long * 0.17, vy + Math.sin(angle + side) * long * 0.17);
        }
      }
    }, p.cloth, p.fine * 1.15);
  };
  const colors = [p.main, p.second, p.third, p.main];
  for (let i = 0; i < 4; i++) {
    const [x, y] = stem(0.18 + i * 0.22);
    const long = mix(0.72, 0.54, i / 3);
    for (const side of [-1, 1]) leaflet(x, y, -Math.PI / 2 + side * mix(1.24, 0.72, i / 3), long, colors[i]);
  }
  const [x, y] = stem(1);
  leaflet(x, y + 0.06, -Math.PI / 2 + bend, 0.66, p.second);
  part(p, () => {
    const [bx, by] = stem(0.02);
    ctx.moveTo(bx + 0.1, by);
    ctx.arc(bx, by, 0.1, 0, TAU);
  }, p.third);
}

/** A round of petals for the gaps between the large motifs. */
function drawRosette(p: Print, kind: number) {
  const { ctx } = p;
  const petals = kind % 2 ? 8 : 12;
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * TAU;
    part(p, () => traceBlade(ctx, Math.cos(a) * 0.4, Math.sin(a) * 0.4, Math.cos(a), Math.sin(a), petals === 8 ? 0.17 : 0.11), i % 2 ? p.second : p.main);
  }
  part(p, () => {
    ctx.moveTo(0.52, 0);
    ctx.arc(0, 0, 0.52, 0, TAU);
  }, p.third);
  part(p, () => {
    ctx.moveTo(0.3, 0);
    ctx.arc(0, 0, 0.3, 0, TAU);
  }, p.cloth, 0.8);
  dots(p, [[0, 0, 0.13]]);
}

const MOTIFS = [drawSwallow, drawFish, drawFan, drawEye, drawSpray];

// scheme-mode: semantic — one strong foreground for the ground, two or three more for the prints, bg or pale tone as cloth
export const waxPrintBirdCloth: PatternGenerator = {
  name: 'wax-print-bird-cloth',
  displayName: 'Wax Print Bird Cloth',
  description:
    'Bold wax print fabric: large swallows, fish, fans, eyes and leaves in thick outlines over a busy ground of rings and rays, with crackle veins, bubbles and colours printed slightly off. African wax cotton, textile, ankara.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const motifSize = getParam(options, paramDefs, 'motifSize');
    const crackle = getParam(options, paramDefs, 'crackle');
    const groundPattern = getParam(options, paramDefs, 'groundPattern');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const unit = Math.min(width, height) / granularity;
    const thin = 1 / unit;
    const seen = pictureTest(options, { unit });

    // ── Colours: ground, outline, cloth and three printed colours ──
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    const pale = tones[0];
    const ink = night ? bg : tones[tones.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const single = new Set(pool).size === 1;
    const colors = withoutColor(withoutColor(pool, ink), pale);
    const strong = colors.filter((color) => contrastRatio(color, pale) >= 2.2);
    const grounds = strong.length > 0 ? strong : colors;
    const groundBase = single ? pool[0] : grounds[0];
    const ground = night ? lerpColor(groundBase, bg, single ? 0.72 : 0.5) : groundBase;
    const rest = single ? [] : withoutColor(colors, groundBase).filter((color) => contrastRatio(color, ground) >= 1.25);
    const tint = (t: number) => lerpColor(pale, single ? ground : groundBase, t);
    const printed = [rest[0] ?? tint(0.08), rest[1] ?? tint(0.45), rest[2] ?? rest[0] ?? tint(0.7)];
    // The ground is printed over itself: a deeper and a lighter tone
    const groundDark = lerpColor(ground, ink, night ? 0.45 : single ? 0 : 0.42);
    const groundLight = lerpColor(ground, contrastingColor(ground, [pale], 1.2), night ? 0.32 : 0.34);

    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // ── Places in half drop order ──
    const [startX, startY, startKind, stride] = rolls(place(0), 4);
    const order = Math.floor(startKind * 5);
    const step = stride < 0.5 ? 2 : 3;
    const cols = Math.ceil(width / 2 / unit / REPEAT_X) + 2;
    const rows = Math.ceil(height / 2 / unit / REPEAT_Y) + 2;
    interface Spot { col: number; row: number; x: number; y: number; own: number[]; kind: number }
    const spots: Spot[] = [];
    for (let col = -cols; col <= cols; col++) {
      for (let row = -rows; row <= rows; row++) {
        const x = (col + startX - 0.5) * REPEAT_X;
        const y = (row + startY - 0.5 + (wrapIndex(col, 2) ? 0.5 : 0)) * REPEAT_Y;
        if (!seen(x, y, 0.48)) continue;
        spots.push({ col, row, x, y, own: rolls(place(1, col, row), 6), kind: wrapIndex(order + col * step + row, 5) });
      }
    }

    // ── Ground: rings and rays spread from every motif to the border of its place ──
    const edgeX = (REPEAT_X ** 2 - REPEAT_Y ** 2 / 4) / (2 * REPEAT_X);
    const pointX = (REPEAT_X ** 2 + REPEAT_Y ** 2 / 4) / (2 * REPEAT_X);
    const ringStep = Math.max(mix(0.06, 0.03, groundPattern), thin * 6);
    const weight = Math.max(ringStep * mix(0.2, 0.34, groundPattern), thin * 1.1);
    for (const { x, y, kind, own } of spots) {
      ctx.save();
      ctx.translate(x, y);
      ctx.beginPath();
      for (const [px, py] of [[edgeX, -0.5], [pointX, 0], [edgeX, 0.5], [-edgeX, 0.5], [-pointX, 0], [-edgeX, -0.5]]) ctx.lineTo(px, py * REPEAT_Y);
      ctx.closePath();
      ctx.save();
      ctx.clip();
      if (kind % 2) {
        ctx.fillStyle = groundDark;
        ctx.fillRect(-pointX, -REPEAT_Y / 2, pointX * 2, REPEAT_Y);
      }
      const tone = kind % 2 ? lerpColor(ground, groundLight, 0.55) : groundLight;
      const count = Math.ceil(0.46 / ringStep);
      if (kind === 1 || kind === 4) {
        // Ripples
        ctx.strokeStyle = tone;
        ctx.lineWidth = weight;
        for (let i = 2; i < count; i++) {
          ctx.beginPath();
          ctx.arc(0, 0, i * ringStep, 0, TAU);
          ctx.stroke();
        }
      } else if (kind === 0 || kind === 3) {
        // Rays, broken by a ring of dots
        const rays = Math.max(24, Math.round(1.7 / ringStep / 6) * 6);
        ctx.fillStyle = tone;
        ctx.beginPath();
        for (let i = 0; i < rays; i++) {
          const a = ((i + own[0]) / rays) * TAU;
          const spread = (Math.PI / rays) * mix(0.42, 0.62, groundPattern);
          for (const [from, to] of [[0.12, 0.27], [0.33, 0.6]]) {
            ctx.moveTo(Math.cos(a - spread * 0.6) * from, Math.sin(a - spread * 0.6) * from);
            ctx.lineTo(Math.cos(a - spread) * to, Math.sin(a - spread) * to);
            ctx.lineTo(Math.cos(a + spread) * to, Math.sin(a + spread) * to);
            ctx.lineTo(Math.cos(a + spread * 0.6) * from, Math.sin(a + spread * 0.6) * from);
          }
          const r = Math.max(weight * 0.8, thin);
          const [dx, dy] = [Math.cos(a) * 0.3, Math.sin(a) * 0.3];
          ctx.moveTo(dx + r, dy);
          ctx.arc(dx, dy, r, 0, TAU);
        }
        ctx.fill();
      } else {
        // Rings of dots
        ctx.fillStyle = tone;
        ctx.beginPath();
        for (let i = 2; i < count; i++) {
          const reach = i * ringStep;
          const n = Math.round((reach * TAU) / (ringStep * 1.05));
          for (let k = 0; k < n; k++) {
            const a = ((k + (i % 2) * 0.5) / n) * TAU;
            const [dx, dy] = [Math.cos(a) * reach, Math.sin(a) * reach];
            ctx.moveTo(dx + weight * 0.95, dy);
            ctx.arc(dx, dy, weight * 0.95, 0, TAU);
          }
        }
        ctx.fill();
      }
      ctx.restore();
      ctx.restore();
    }
    // Garlands run along the borders of the places
    ctx.lineJoin = 'round';
    for (const [color, wide] of [[ink, 0.028], [printed[1], 0.0135]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(wide, thin * (wide > 0.02 ? 2.6 : 1.2));
      ctx.beginPath();
      for (const { x, y } of spots) {
        const corners = [[x - edgeX, y - REPEAT_Y / 2], [x + edgeX, y - REPEAT_Y / 2], [x + pointX, y], [x + edgeX, y + REPEAT_Y / 2]];
        for (let i = 0; i < 3; i++) {
          const [[x1, y1], [x2, y2]] = [corners[i], corners[i + 1]];
          const long = Math.hypot(x2 - x1, y2 - y1);
          for (let k = 0; k <= 24; k++) {
            const t = k / 24;
            const sway = Math.sin(t * TAU * 1.5) * 0.02;
            const [px, py] = [mix(x1, x2, t) - ((y2 - y1) / long) * sway, mix(y1, y2, t) + ((x2 - x1) / long) * sway];
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
        }
      }
      ctx.stroke();
    }

    const printAt = (scale: number, turn: number, first: number): Print => {
      const list = [printed[wrapIndex(first, 3)], printed[wrapIndex(first + 1, 3)], printed[wrapIndex(first + 2, 3)]];
      // The colour block slips the same way everywhere, whatever the motif's turn
      const slip = Math.max(0.0085, thin * 1.2) / scale;
      const [sx, sy] = [slip, slip * 0.75];
      return {
        ctx,
        ink,
        cloth: pale,
        main: list[0],
        second: list[1],
        third: list[2],
        bold: Math.max(0.058, (thin * 1.8) / scale),
        fine: Math.max(0.03, (thin * 0.9) / scale),
        rich: scale > thin * 34,
        dx: sx * Math.cos(turn) + sy * Math.sin(turn),
        dy: -sx * Math.sin(turn) + sy * Math.cos(turn),
      };
    };

    // ── Rosettes where three places meet ──
    for (const { col, row, x, y } of spots) {
      const own = rolls(place(2, col, row), 2);
      for (const [side, dx] of [[0, edgeX], [1, -edgeX]] as const) {
        const [px, py] = [x + dx, y + REPEAT_Y / 2];
        if (!seen(px, py, 0.08)) continue;
        const scale = 0.066 * mix(0.85, 1.1, own[side]);
        ctx.save();
        ctx.translate(px, py);
        ctx.scale(scale, scale);
        const p = printAt(scale, 0, col + row);
        drawRosette({ ...p, bold: Math.max(0.12, (thin * 1.4) / scale) }, col + row + side);
        ctx.restore();
      }
    }

    // ── Large motifs ──
    for (const { col, row, x, y, kind, own } of spots) {
      const scale = 0.268 * motifSize * mix(0.96, 1.05, own[1]);
      if (!seen(x, y, scale * 1.25)) continue;
      const side = wrapIndex(col, 2) ? 1 : -1;
      const base = [side * 0.72, side * 0.14, side * 0.2, side * 0.08, side * 0.3][kind];
      const turn = base + (own[2] - 0.5) * 0.36 + (kind === 0 && own[3] < 0.3 ? Math.PI * 0.62 * side : 0);
      const flip = kind === 1 && side < 0 ? -1 : 1;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(flip, 1);
      ctx.rotate(turn * flip);
      ctx.scale(scale, scale);
      const print = printAt(scale, turn * flip, kind + col);
      MOTIFS[kind](flip < 0 ? { ...print, dx: -print.dx } : print, [own[4], own[5]]);
      ctx.restore();
    }
    ctx.restore();

    // ── Bubbles left by the resin ──
    const bubbles = tossLayout(rand, {
      width,
      height,
      granularity: Math.min(width, height) / Math.max(unit, 200),
      gap: 0.012,
      tiers: [{ radius: 0.011, jitter: 0.4, fill: 0.16 }, { radius: 0.0052, jitter: 0.4, fill: 0.2 }],
    });
    ctx.strokeStyle = withAlpha(pale, 0.85);
    ctx.fillStyle = withAlpha(pale, 0.85);
    ctx.lineWidth = Math.max(1, unit * 0.0024);
    ctx.beginPath();
    for (const { x, y, r, tier } of bubbles) {
      if (tier !== 0) continue;
      ctx.moveTo(x + r * 0.8, y);
      ctx.arc(x, y, r * 0.8, 0, TAU);
    }
    ctx.stroke();
    ctx.beginPath();
    for (const { x, y, r, tier } of bubbles) {
      if (tier !== 1) continue;
      ctx.moveTo(x + r * 0.7, y);
      ctx.arc(x, y, r * 0.7, 0, TAU);
    }
    ctx.fill();

    // ── Crackle: broken wax lets dye into the light parts and keeps it out of the dark ones ──
    const vein = Math.max(0.15 * unit, 58);
    const veinCols = Math.ceil(width / 2 / vein) + 2;
    const veinRows = Math.ceil(height / 2 / vein) + 2;
    const crack = place(3)();
    for (const [layer, color, alpha] of [[4, pale, 0.8], [5, ink, 0.7]] as const) {
      for (const heavy of [0, 1]) {
        ctx.strokeStyle = withAlpha(color, alpha);
        ctx.lineWidth = Math.max(0.7, vein * (heavy ? 0.024 : 0.012) * mix(0.75, 1.2, crackle));
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (let row = -veinRows; row <= veinRows; row++) {
          for (let col = -veinCols; col <= veinCols; col++) {
            const own = rolls(place(layer, col, row), 22);
            if (own[0] > crackle * 0.95 || (own[1] < 0.24 ? 1 : 0) !== heavy) continue;
            let x = width / 2 + (col + own[2]) * vein;
            let y = height / 2 + (row + own[3]) * vein;
            let angle = (own[4] < 0.62 ? -0.7 : 0.9) + crack + (own[5] - 0.5) * 1.1;
            ctx.moveTo(x, y);
            for (let i = 0; i < 7; i++) {
              angle += (own[6 + i] - 0.5) * 1.5;
              const long = vein * mix(0.1, 0.26, own[13 + i]);
              x += Math.cos(angle) * long;
              y += Math.sin(angle) * long;
              ctx.lineTo(x, y);
              if (i === 2 || i === 4) {
                const fork = angle + (own[20 + (i >> 2)] < 0.5 ? 1 : -1) * 0.9;
                ctx.lineTo(x + Math.cos(fork) * long * 1.3, y + Math.sin(fork) * long * 1.3);
                ctx.lineTo(x + Math.cos(fork - 0.4) * long * 2.1, y + Math.sin(fork - 0.4) * long * 2.1);
                ctx.moveTo(x, y);
              }
            }
          }
        }
        ctx.stroke();
      }
    }
  },
};
