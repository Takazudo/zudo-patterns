import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const APERTURE_OPTIONS = [
  { value: 0, label: 'Round drum' },
  { value: 1, label: 'Rounded diamond' },
  { value: 2, label: 'Cross slot' },
];

const paramDefs: ParamDef[] = [
  {
    type: 'select',
    key: 'apertureStyle',
    label: 'Aperture Style',
    options: APERTURE_OPTIONS,
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'blockScale',
    label: 'Block Scale',
    min: 0.7,
    max: 1.4,
    step: 0.05,
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'openingRatio',
    label: 'Opening Ratio',
    min: 0.3,
    max: 0.62,
    step: 0.02,
    defaultValue: 0.46,
  },
  {
    type: 'slider',
    key: 'wallDepth',
    label: 'Wall Depth',
    min: 0.06,
    max: 0.24,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    type: 'slider',
    key: 'lightAngle',
    label: 'Light Angle',
    min: 0,
    max: 355,
    step: 5,
    defaultValue: 225,
  },
  {
    type: 'slider',
    key: 'grout',
    label: 'Grout',
    min: 0.025,
    max: 0.14,
    step: 0.005,
    defaultValue: 0.07,
  },
  granularityParam(),
];

export interface BreezeAperturePoint {
  x: number;
  y: number;
}

/**
 * Returns the front aperture contour used by both the reveal walls and the
 * punched face. Keeping one shared contour makes the front/rear joins exact.
 */
export function buildBreezeAperture(
  style: number,
  cx: number,
  cy: number,
  radius: number,
): BreezeAperturePoint[] {
  const safeRadius = Math.max(0, radius);
  if (Math.round(style) === 2) {
    const shape = [
      [-0.22, -1], [0.22, -1], [0.22, -0.28], [1, -0.28],
      [1, 0.28], [0.22, 0.28], [0.22, 1], [-0.22, 1],
      [-0.22, 0.28], [-1, 0.28], [-1, -0.28], [-0.22, -0.28],
    ];
    return shape.map(([x, y]) => ({
      x: cx + x * safeRadius,
      y: cy + y * safeRadius * 0.92,
    }));
  }

  const points: BreezeAperturePoint[] = [];
  const roundedDiamond = Math.round(style) === 1;
  for (let i = 0; i < 24; i++) {
    const angle = (i / 24) * Math.PI * 2;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    // A 1.35-power superellipse keeps four architectural shoulders without
    // the sharp decorative points of a jali/star opening.
    const x = roundedDiamond
      ? Math.sign(cosine) * Math.pow(Math.abs(cosine), 1.35)
      : cosine;
    const y = roundedDiamond
      ? Math.sign(sine) * Math.pow(Math.abs(sine), 1.35)
      : sine;
    points.push({ x: cx + x * safeRadius, y: cy + y * safeRadius * 0.92 });
  }
  return points;
}

function tracePolygon(
  ctx: CanvasRenderingContext2D,
  points: readonly BreezeAperturePoint[],
  dx = 0,
  dy = 0,
): void {
  if (points.length === 0) return;
  ctx.moveTo(points[0].x + dx, points[0].y + dy);
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(points[i].x + dx, points[i].y + dy);
  }
  ctx.closePath();
}

const MAX_GRID_AXIS = 96;

/**
 * Breeze-Block Shadow Screen — a wall of separate thick concrete modules.
 * Every opening has a displaced rear contour, joined reveal walls, grout and
 * a single wall-wide light direction, so it reads as masonry rather than a
 * flat pierced lattice.
 */
// scheme-mode: semantic — palette block faces, derived reveal shades, and palette ground
export const breezeBlockShadowScreen: PatternGenerator = {
  name: 'breeze-block-shadow-screen',
  displayName: 'Breeze-Block Shadow Screen',
  description:
    'Deep modular concrete blocks with architectural apertures, joined inner reveals, visible grout and one coherent directional shadow system',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const apertureStyle = Math.round(getParam(options, paramDefs, 'apertureStyle'));
    const blockScale = getParam(options, paramDefs, 'blockScale');
    const openingRatio = getParam(options, paramDefs, 'openingRatio');
    const wallDepth = getParam(options, paramDefs, 'wallDepth');
    const lightAngle = getParam(options, paramDefs, 'lightAngle');
    const grout = getParam(options, paramDefs, 'grout');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.max(1, Math.min(width, height));
    const requestedCell = (minDim / 6.4) * blockScale / granularity;
    const coverageFloor = Math.max(width, height) / (MAX_GRID_AXIS - 4);
    const cell = Math.max(4, coverageFloor, requestedCell);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.min(MAX_GRID_AXIS, Math.ceil(width / cell) + 6);
    const rows = Math.min(MAX_GRID_AXIS, Math.ceil(height / cell) + 6);

    const lightRadians = (lightAngle * Math.PI) / 180;
    const lightX = Math.cos(lightRadians);
    const lightY = Math.sin(lightRadians);
    // Rearward projection and cast shadows travel away from the light source.
    const rearX = -lightX;
    const rearY = -lightY;

    for (let row = -3; row < rows - 3; row++) {
      for (let col = -3; col < cols - 3; col++) {
        // Fixed draw pool per visited module, sampled before clipping decisions.
        const facePick = Math.floor(rand() * fgColors.length);
        const toneJitter = rand();

        const cellX = col * cell + ox;
        const cellY = row * cell + oy;
        if (
          cellX + cell < -cell || cellX > width + cell ||
          cellY + cell < -cell || cellY > height + cell
        ) continue;

        const gap = Math.max(0.7, cell * grout);
        const x = cellX + gap / 2;
        const y = cellY + gap / 2;
        const size = Math.max(1, cell - gap);
        const radius = Math.min(size * 0.12, gap + size * 0.035);
        const cx = x + size / 2;
        const cy = y + size / 2;
        const depth = Math.max(0.7, size * wallDepth);
        const dx = rearX * depth;
        const dy = rearY * depth;
        const apertureRadius = size * 0.5 * openingRatio;
        const aperture = buildBreezeAperture(apertureStyle, cx, cy, apertureRadius);

        const base = fgColors[facePick % fgColors.length];
        const concrete = toneJitter < 0.5
          ? lighten(base, 0.04 + toneJitter * 0.08)
          : darken(base, 0.96 - (toneJitter - 0.5) * 0.08);
        const occlusion = darken(concrete, 0.24);

        // Cast shadow and block body first. The shadow offset uses the same
        // light vector as every inner reveal below.
        ctx.fillStyle = withAlpha(darken(concrete, 0.28), 0.72);
        ctx.beginPath();
        ctx.roundRect(
          x + rearX * depth * 0.35,
          y + rearY * depth * 0.35,
          size,
          size,
          radius,
        );
        ctx.fill();

        ctx.fillStyle = darken(concrete, 0.55);
        ctx.beginPath();
        ctx.roundRect(x, y, size, size, radius);
        ctx.fill();

        // All rear planes and reveal faces stay clipped to the front opening.
        ctx.save();
        ctx.beginPath();
        tracePolygon(ctx, aperture);
        ctx.clip();
        ctx.fillStyle = bg;
        ctx.fillRect(x, y, size, size);

        ctx.fillStyle = withAlpha(occlusion, 0.58);
        ctx.beginPath();
        tracePolygon(ctx, aperture, dx * 1.55, dy * 1.55);
        ctx.fill();

        ctx.fillStyle = occlusion;
        ctx.beginPath();
        tracePolygon(ctx, aperture, dx, dy);
        ctx.fill();

        for (let i = 0; i < aperture.length; i++) {
          const a = aperture[i];
          const b = aperture[(i + 1) % aperture.length];
          const mx = (a.x + b.x) / 2 - cx;
          const my = (a.y + b.y) / 2 - cy;
          const magnitude = Math.max(0.001, Math.hypot(mx, my));
          const facing = (mx / magnitude) * lightX + (my / magnitude) * lightY;
          const reveal = facing > 0
            ? lighten(concrete, 0.08 + facing * 0.18)
            : darken(concrete, 0.56 + (facing + 1) * 0.18);
          ctx.fillStyle = reveal;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.lineTo(b.x + dx, b.y + dy);
          ctx.lineTo(a.x + dx, a.y + dy);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();

        // Front ring last. A face-wide gradient makes the masonry plane obey
        // the same light direction without replacing its palette identity.
        const gradient = ctx.createLinearGradient(
          cx + lightX * size * 0.55,
          cy + lightY * size * 0.55,
          cx - lightX * size * 0.55,
          cy - lightY * size * 0.55,
        );
        gradient.addColorStop(0, lighten(concrete, 0.2));
        gradient.addColorStop(0.55, concrete);
        gradient.addColorStop(1, darken(concrete, 0.72));
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.roundRect(x, y, size, size, radius);
        tracePolygon(ctx, aperture);
        ctx.fill('evenodd');

        ctx.strokeStyle = darken(concrete, 0.52);
        ctx.lineWidth = Math.max(0.45, size * 0.018);
        ctx.beginPath();
        tracePolygon(ctx, aperture);
        ctx.stroke();

        ctx.strokeStyle = withAlpha(lighten(concrete, 0.55), 0.62);
        ctx.lineWidth = Math.max(0.35, size * 0.012);
        ctx.beginPath();
        if (-lightY > 0) {
          ctx.moveTo(x + radius, y + size * 0.035);
          ctx.lineTo(x + size - radius, y + size * 0.035);
        }
        if (lightY > 0) {
          ctx.moveTo(x + radius, y + size - size * 0.035);
          ctx.lineTo(x + size - radius, y + size - size * 0.035);
        }
        if (-lightX > 0) {
          ctx.moveTo(x + size * 0.035, y + radius);
          ctx.lineTo(x + size * 0.035, y + size - radius);
        }
        if (lightX > 0) {
          ctx.moveTo(x + size - size * 0.035, y + radius);
          ctx.lineTo(x + size - size * 0.035, y + size - radius);
        }
        ctx.stroke();
      }
    }
  },
};
