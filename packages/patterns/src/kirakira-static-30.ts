import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, lighten, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

export type KirakiraStaticKind =
  | 'kirakira-star-confetti'
  | 'long-ray-sparkle-field'
  | 'starlet-size-ladder'
  | 'constellation-glint-arcs'
  | 'sparkle-border-corners'
  | 'haloed-sparkle-medley'
  | 'ribbon-trail-sparkles'
  | 'edge-fall-twinkles'
  | 'micro-glitter-dust'
  | 'luxury-diamond-sparkles'
  | 'photo-safe-sparkle-veil'
  | 'soft-bokeh-sparkle-wash'
  | 'corner-light-kirakira'
  | 'diagonal-sheen-sparkles'
  | 'center-quiet-glitter-frame'
  | 'pastel-kirakira-wallpaper'
  | 'shojo-sparkle-screentone'
  | 'manga-kira-speed-glints'
  | 'kira-dot-tone-clouds'
  | 'panel-edge-spark-burst'
  | 'dreamy-shojo-star-curtain'
  | 'cosmic-kirakira-mist'
  | 'lens-flare-sparkle-array'
  | 'aurora-glitter-ribbon'
  | 'floating-glint-orbs'
  | 'crystal-facet-sparkles'
  | 'prism-chip-glitter'
  | 'cut-glass-star-scatter'
  | 'halftone-sparkle-screen'
  | 'risograph-glitter-speckle';

type KirakiraStaticConfig = {
  name: KirakiraStaticKind;
  displayName: string;
  description: string;
};

type KirakiraStaticPatternBody = Omit<PatternGenerator, 'name'>;

type DrawState = {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  rand: () => number;
  fgColors: string[];
  granularity: number;
  density: number;
  sparkleSize: number;
  intensity: number;
};

type Drawer = (state: DrawState) => void;

const TAU = Math.PI * 2;

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Sparkle Granularity' }),
  {
    type: 'slider',
    key: 'density',
    label: 'Sparkle Density',
    min: 0.35,
    max: 2.8,
    step: 0.05,
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'sparkleSize',
    label: 'Sparkle Size',
    min: 0.45,
    max: 2.5,
    step: 0.05,
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'intensity',
    label: 'Glow Intensity',
    min: 0.25,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.85,
  },
];

export function makeKirakiraStaticPattern(config: KirakiraStaticConfig): KirakiraStaticPatternBody {
  return {
    displayName: config.displayName,
    description: config.description,
    paramDefs,

    generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
      const { width, height, rand } = options;
      options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
      const { fgColors } = setupPatternRender(ctx, options);

      const state: DrawState = {
        ctx,
        width,
        height,
        rand,
        fgColors,
        granularity: getParam(options, paramDefs, 'granularity'),
        density: getParam(options, paramDefs, 'density'),
        sparkleSize: getParam(options, paramDefs, 'sparkleSize'),
        intensity: getParam(options, paramDefs, 'intensity'),
      };

      DRAWERS[config.name](state);
    },
  };
}

const DRAWERS: Record<KirakiraStaticKind, Drawer> = {
  'kirakira-star-confetti': drawKirakiraStarConfetti,
  'long-ray-sparkle-field': drawLongRaySparkleField,
  'starlet-size-ladder': drawStarletSizeLadder,
  'constellation-glint-arcs': drawConstellationGlintArcs,
  'sparkle-border-corners': drawSparkleBorderCorners,
  'haloed-sparkle-medley': drawHaloedSparkleMedley,
  'ribbon-trail-sparkles': drawRibbonTrailSparkles,
  'edge-fall-twinkles': drawEdgeFallTwinkles,
  'micro-glitter-dust': drawMicroGlitterDust,
  'luxury-diamond-sparkles': drawLuxuryDiamondSparkles,
  'photo-safe-sparkle-veil': drawPhotoSafeSparkleVeil,
  'soft-bokeh-sparkle-wash': drawSoftBokehSparkleWash,
  'corner-light-kirakira': drawCornerLightKirakira,
  'diagonal-sheen-sparkles': drawDiagonalSheenSparkles,
  'center-quiet-glitter-frame': drawCenterQuietGlitterFrame,
  'pastel-kirakira-wallpaper': drawPastelKirakiraWallpaper,
  'shojo-sparkle-screentone': drawShojoSparkleScreentone,
  'manga-kira-speed-glints': drawMangaKiraSpeedGlints,
  'kira-dot-tone-clouds': drawKiraDotToneClouds,
  'panel-edge-spark-burst': drawPanelEdgeSparkBurst,
  'dreamy-shojo-star-curtain': drawDreamyShojoStarCurtain,
  'cosmic-kirakira-mist': drawCosmicKirakiraMist,
  'lens-flare-sparkle-array': drawLensFlareSparkleArray,
  'aurora-glitter-ribbon': drawAuroraGlitterRibbon,
  'floating-glint-orbs': drawFloatingGlintOrbs,
  'crystal-facet-sparkles': drawCrystalFacetSparkles,
  'prism-chip-glitter': drawPrismChipGlitter,
  'cut-glass-star-scatter': drawCutGlassStarScatter,
  'halftone-sparkle-screen': drawHalftoneSparkleScreen,
  'risograph-glitter-speckle': drawRisographGlitterSpeckle,
};

function fg(state: DrawState, index: number, alpha = 1): string {
  const color = state.fgColors[((index % state.fgColors.length) + state.fgColors.length) % state.fgColors.length];
  return alpha >= 1 ? color : withAlpha(color, alpha);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function baseUnit(state: DrawState, divisor = 38): number {
  return Math.max(2.5, (Math.min(state.width, state.height) / divisor) * state.sparkleSize);
}

function scaledCount(state: DrawState, base: number, min: number, max: number): number {
  const areaScale = Math.sqrt(state.width * state.height) / 260;
  const count = Math.round(base * state.density * state.granularity * state.granularity * areaScale);
  return Math.min(state.width * state.height, clamp(count, min, max));
}

function drawSparklePath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  waistRatio = 0.16,
  rotation = -Math.PI / 2,
): void {
  const waist = radius * waistRatio;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? radius : waist;
    const a = rotation + (i * Math.PI) / 4;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function fillSparkle(
  state: DrawState,
  x: number,
  y: number,
  radius: number,
  colorIndex: number,
  alpha = 1,
  rotation = -Math.PI / 2,
  waistRatio = 0.16,
): void {
  const { ctx } = state;
  ctx.fillStyle = fg(state, colorIndex, alpha);
  drawSparklePath(ctx, x, y, Math.max(0.5, radius), waistRatio, rotation);
  ctx.fill();
}

function strokeRaySparkle(
  state: DrawState,
  x: number,
  y: number,
  radius: number,
  colorIndex: number,
  alpha = 1,
  rotation = 0,
): void {
  const { ctx } = state;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.strokeStyle = fg(state, colorIndex, alpha);
  ctx.lineWidth = Math.max(0.6, radius * 0.055);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-radius, 0);
  ctx.lineTo(radius, 0);
  ctx.moveTo(0, -radius * 1.45);
  ctx.lineTo(0, radius * 1.45);
  ctx.stroke();
  ctx.lineWidth *= 0.55;
  ctx.beginPath();
  ctx.moveTo(-radius * 0.45, -radius * 0.45);
  ctx.lineTo(radius * 0.45, radius * 0.45);
  ctx.moveTo(radius * 0.45, -radius * 0.45);
  ctx.lineTo(-radius * 0.45, radius * 0.45);
  ctx.stroke();
  ctx.restore();
}

function fillCircle(state: DrawState, x: number, y: number, radius: number, colorIndex: number, alpha = 1): void {
  const { ctx } = state;
  ctx.fillStyle = fg(state, colorIndex, alpha);
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.3, radius), 0, TAU);
  ctx.fill();
}

function glowCircle(state: DrawState, x: number, y: number, radius: number, colorIndex: number, alpha = 0.35): void {
  const { ctx } = state;
  const color = fg(state, colorIndex);
  const grad = ctx.createRadialGradient(x, y, 0, x, y, Math.max(1, radius));
  grad.addColorStop(0, withAlpha(lighten(color, 0.45), alpha * state.intensity));
  grad.addColorStop(0.65, withAlpha(color, alpha * 0.45 * state.intensity));
  grad.addColorStop(1, withAlpha(color, 0));
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  ctx.fill();
}

function line(
  state: DrawState,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  colorIndex: number,
  alpha = 1,
  width = 1,
): void {
  const { ctx } = state;
  ctx.strokeStyle = fg(state, colorIndex, alpha);
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function polygon(ctx: CanvasRenderingContext2D, points: Array<[number, number]>): void {
  if (points.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
  ctx.closePath();
}

function drawDiamond(state: DrawState, x: number, y: number, radius: number, colorIndex: number, alpha = 1): void {
  const { ctx } = state;
  ctx.fillStyle = fg(state, colorIndex, alpha);
  ctx.beginPath();
  ctx.moveTo(x, y - radius);
  ctx.lineTo(x + radius * 0.68, y);
  ctx.lineTo(x, y + radius);
  ctx.lineTo(x - radius * 0.68, y);
  ctx.closePath();
  ctx.fill();
}

function cornerPoint(state: DrawState, corner: number, inset: number): [number, number] {
  const x = corner % 2 === 0 ? inset : state.width - inset;
  const y = corner < 2 ? inset : state.height - inset;
  return [x, y];
}

function drawKirakiraStarConfetti(state: DrawState): void {
  const { width, height, rand } = state;
  const unit = baseUnit(state, 34);
  const count = scaledCount(state, 36, 10, 170);
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const roll = rand();
    const r = unit * (0.45 + rand() * 1.15);
    const rot = rand() * TAU;
    const color = Math.floor(rand() * state.fgColors.length);
    if (roll < 0.55) fillSparkle(state, x, y, r, color, 0.85 * state.intensity, rot);
    else if (roll < 0.78) strokeRaySparkle(state, x, y, r * 0.9, color, 0.75 * state.intensity, rot);
    else fillCircle(state, x, y, r * 0.18, color, 0.7 * state.intensity);
  }
}

function drawLongRaySparkleField(state: DrawState): void {
  const { width, height, rand } = state;
  const count = scaledCount(state, 18, 7, 90);
  const unit = baseUnit(state, 25);
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const r = unit * (0.9 + rand() * 1.8);
    const color = Math.floor(rand() * state.fgColors.length);
    strokeRaySparkle(state, x, y, r, color, 0.7 * state.intensity, rand() * Math.PI);
    fillCircle(state, x, y, Math.max(0.6, r * 0.055), color + 2, 0.9);
  }
}

function drawStarletSizeLadder(state: DrawState): void {
  const { width, height, rand } = state;
  const cell = Math.max(18, Math.min(width, height) / (8 * state.granularity));
  const { ox, oy } = centeredGridOrigin(width, height, cell);
  const cols = Math.ceil(width / cell) + 4;
  const rows = Math.ceil(height / cell) + 4;
  for (let row = -2; row < rows; row++) {
    for (let col = -2; col < cols; col++) {
      const jitter = (rand() - 0.5) * cell * 0.2;
      const tier = (((row + col) % 3) + 3) % 3;
      const x = col * cell + ox + cell * (0.25 + tier * 0.21) + jitter;
      const y = row * cell + oy + cell * (0.28 + (2 - tier) * 0.16);
      if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
      const r = cell * [0.36, 0.23, 0.13][tier] * state.sparkleSize;
      fillSparkle(state, x, y, r, row + col, 0.75 * state.intensity, tier * 0.25);
    }
  }
}

function drawConstellationGlintArcs(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const arcs = Math.max(3, Math.round(5 * state.density));
  const unit = baseUnit(state, 34);
  ctx.save();
  ctx.lineCap = 'round';
  for (let a = 0; a < arcs; a++) {
    const cx = width * (0.18 + rand() * 0.64);
    const cy = height * (0.18 + rand() * 0.64);
    const rx = width * (0.12 + rand() * 0.34);
    const ry = height * (0.08 + rand() * 0.28);
    const start = rand() * TAU;
    const span = (0.35 + rand() * 0.5) * Math.PI;
    const rotation = rand() * Math.PI;
    ctx.strokeStyle = fg(state, a, 0.16 * state.intensity);
    ctx.lineWidth = Math.max(0.7, unit * 0.12);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, rotation, start, start + span);
    ctx.stroke();
    const nodes = 4 + Math.floor(rand() * 5);
    for (let n = 0; n < nodes; n++) {
      const t = n / Math.max(1, nodes - 1);
      const ang = start + span * t;
      const localX = Math.cos(ang) * rx;
      const localY = Math.sin(ang) * ry;
      const x = cx + localX * Math.cos(rotation) - localY * Math.sin(rotation);
      const y = cy + localX * Math.sin(rotation) + localY * Math.cos(rotation);
      fillSparkle(state, x, y, unit * (0.35 + rand() * 0.55), a + n, 0.8 * state.intensity, rand() * TAU);
    }
  }
  ctx.restore();
}

function drawSparkleBorderCorners(state: DrawState): void {
  const { width, height, rand } = state;
  const count = scaledCount(state, 28, 16, 160);
  const unit = baseUnit(state, 31);
  for (let i = 0; i < count; i++) {
    const corner = i % 4;
    const [cx, cy] = cornerPoint(state, corner, unit * 1.8);
    const spreadX = width * (0.1 + rand() * 0.18);
    const spreadY = height * (0.1 + rand() * 0.18);
    const sx = (rand() * rand()) * spreadX;
    const sy = (rand() * rand()) * spreadY;
    const x = corner % 2 === 0 ? cx + sx : cx - sx;
    const y = corner < 2 ? cy + sy : cy - sy;
    const r = unit * (0.35 + rand() * 1.25);
    fillSparkle(state, x, y, r, corner + i, 0.75 * state.intensity, rand() * TAU);
  }
}

function drawHaloedSparkleMedley(state: DrawState): void {
  const { width, height, rand } = state;
  const count = scaledCount(state, 24, 10, 130);
  const unit = baseUnit(state, 29);
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const r = unit * (0.45 + rand() * 1.2);
    const color = Math.floor(rand() * state.fgColors.length);
    glowCircle(state, x, y, r * 2.2, color, 0.16);
    fillSparkle(state, x, y, r, color + 1, 0.82 * state.intensity, rand() * TAU);
    fillCircle(state, x + r * 0.9, y - r * 0.7, r * 0.12, color + 3, 0.8);
  }
}

function drawRibbonTrailSparkles(state: DrawState): void {
  const { width, height, rand } = state;
  const trails = Math.max(3, Math.round(4 * state.density));
  const unit = baseUnit(state, 36);
  for (let t = 0; t < trails; t++) {
    const phase = rand() * TAU;
    const slope = -0.45 + rand() * 0.9;
    const startY = rand() * height;
    const nodes = Math.max(8, Math.round(13 * state.granularity));
    for (let n = 0; n < nodes; n++) {
      const p = n / Math.max(1, nodes - 1);
      const x = mix(-unit * 4, width + unit * 4, p);
      const y = startY + slope * (x - width / 2) + Math.sin(p * TAU + phase) * height * 0.08;
      if (y < -unit * 4 || y > height + unit * 4) continue;
      const r = unit * (0.18 + rand() * 0.55) * (0.7 + 0.6 * Math.sin(p * Math.PI));
      fillSparkle(state, x, y, r, t + n, 0.58 * state.intensity, phase + p);
      if (rand() > 0.65) fillCircle(state, x + unit * 0.8, y + unit * 0.35, r * 0.18, t + n + 2, 0.48);
    }
  }
}

function drawEdgeFallTwinkles(state: DrawState): void {
  const { width, height, rand } = state;
  const count = scaledCount(state, 34, 16, 170);
  const unit = baseUnit(state, 34);
  for (let i = 0; i < count; i++) {
    const side = rand();
    const depth = Math.pow(rand(), 2.2);
    const x = side < 0.5 ? rand() * width : (side < 0.75 ? depth * width * 0.22 : width - depth * width * 0.22);
    const y = side < 0.5 ? depth * height * 0.38 : rand() * height;
    const r = unit * (0.25 + rand() * 1.0) * (1 - depth * 0.35);
    fillSparkle(state, x, y, r, i, 0.62 * state.intensity, rand() * TAU);
  }
}

function drawMicroGlitterDust(state: DrawState): void {
  const { width, height, rand } = state;
  const count = scaledCount(state, 220, 45, 900);
  const unit = baseUnit(state, 55);
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const color = Math.floor(rand() * state.fgColors.length);
    const r = unit * (0.06 + rand() * 0.22);
    if (rand() > 0.82) strokeRaySparkle(state, x, y, r * 3.2, color, 0.36 * state.intensity, rand() * TAU);
    else fillCircle(state, x, y, r, color, 0.42 * state.intensity);
  }
}

function drawLuxuryDiamondSparkles(state: DrawState): void {
  const { width, height, rand } = state;
  const cell = Math.max(18, Math.max(width, height) / (10 * state.granularity));
  const { ox, oy } = centeredGridOrigin(width, height, cell);
  const cols = Math.ceil(width / cell) + 4;
  const rows = Math.ceil(height / cell) + 4;
  for (let row = -2; row < rows; row++) {
    for (let col = -2; col < cols; col++) {
      const x = col * cell + ox + cell / 2 + (rand() - 0.5) * cell * 0.18;
      const y = row * cell + oy + cell / 2 + (rand() - 0.5) * cell * 0.18;
      if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
      const r = cell * (0.16 + rand() * 0.14) * state.sparkleSize;
      drawDiamond(state, x, y, r, row + col, 0.38 * state.intensity);
      fillSparkle(state, x, y, r * 1.15, row + col + 1, 0.72 * state.intensity, Math.PI / 4);
    }
  }
}

function drawPhotoSafeSparkleVeil(state: DrawState): void {
  const { width, height, rand } = state;
  const count = scaledCount(state, 26, 12, 130);
  const unit = baseUnit(state, 35);
  const cx = width / 2;
  const cy = height / 2;
  const maxD = Math.hypot(cx, cy);
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const dist = Math.hypot(x - cx, y - cy) / maxD;
    const r = unit * (0.25 + rand() * 1.15) * (0.45 + dist);
    const alpha = (0.16 + dist * 0.5) * state.intensity;
    if (rand() > 0.35) fillSparkle(state, x, y, r, i, alpha, rand() * TAU);
    else glowCircle(state, x, y, r * 2.6, i, alpha * 0.22);
  }
}

function drawSoftBokehSparkleWash(state: DrawState): void {
  const { width, height, rand } = state;
  const count = scaledCount(state, 18, 7, 90);
  const unit = baseUnit(state, 18);
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const r = unit * (0.8 + rand() * 2.8);
    glowCircle(state, x, y, r, i, 0.17);
    if (rand() > 0.45) fillSparkle(state, x, y, Math.max(1, r * 0.12), i + 2, 0.45 * state.intensity, rand() * TAU);
  }
}

function drawCornerLightKirakira(state: DrawState): void {
  const { width, height, rand } = state;
  const corners = [0, 3];
  for (let i = 0; i < corners.length; i++) {
    const [x, y] = cornerPoint(state, corners[i], 0);
    glowCircle(state, x, y, Math.max(width, height) * 0.42, i, 0.22);
  }
  const unit = baseUnit(state, 32);
  const count = scaledCount(state, 25, 12, 140);
  for (let i = 0; i < count; i++) {
    const corner = corners[i % corners.length];
    const [cx, cy] = cornerPoint(state, corner, unit);
    const x = corner % 2 === 0 ? cx + rand() * width * 0.38 : cx - rand() * width * 0.38;
    const y = corner < 2 ? cy + rand() * height * 0.38 : cy - rand() * height * 0.38;
    fillSparkle(state, x, y, unit * (0.25 + rand() * 0.95), i, 0.58 * state.intensity, rand() * TAU);
  }
}

function drawDiagonalSheenSparkles(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate(-Math.PI / 7);
  const bandW = Math.max(width, height) * 0.24;
  for (let i = -2; i <= 2; i++) {
    const y = i * bandW * 0.9;
    const grad = ctx.createLinearGradient(0, y - bandW / 2, 0, y + bandW / 2);
    grad.addColorStop(0, fg(state, i, 0));
    grad.addColorStop(0.5, fg(state, i + 2, 0.17 * state.intensity));
    grad.addColorStop(1, fg(state, i, 0));
    ctx.fillStyle = grad;
    ctx.fillRect(-width, y - bandW / 2, width * 2, bandW);
  }
  ctx.restore();
  const count = scaledCount(state, 28, 12, 130);
  const unit = baseUnit(state, 34);
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const y = (height * 0.18 + x * 0.26 + (rand() - 0.5) * height * 0.34) % height;
    fillSparkle(state, x, y, unit * (0.25 + rand() * 0.8), i, 0.55 * state.intensity, -Math.PI / 7);
  }
}

function drawCenterQuietGlitterFrame(state: DrawState): void {
  const { width, height, rand } = state;
  const count = scaledCount(state, 42, 18, 210);
  const unit = baseUnit(state, 36);
  for (let i = 0; i < count; i++) {
    const edge = rand();
    const margin = Math.pow(rand(), 2.4);
    let x = rand() * width;
    let y = rand() * height;
    if (edge < 0.25) y = margin * height * 0.2;
    else if (edge < 0.5) y = height - margin * height * 0.2;
    else if (edge < 0.75) x = margin * width * 0.2;
    else x = width - margin * width * 0.2;
    fillSparkle(state, x, y, unit * (0.2 + rand() * 0.9), i, 0.55 * state.intensity, rand() * TAU);
  }
}

function drawPastelKirakiraWallpaper(state: DrawState): void {
  const { width, height, rand } = state;
  const cell = Math.max(16, Math.max(width, height) / (13 * state.granularity));
  const { ox, oy } = centeredGridOrigin(width, height, cell);
  const cols = Math.ceil(width / cell) + 4;
  const rows = Math.ceil(height / cell) + 4;
  for (let row = -2; row < rows; row++) {
    for (let col = -2; col < cols; col++) {
      const x = col * cell + ox + cell / 2 + (rand() - 0.5) * cell * 0.28;
      const y = row * cell + oy + cell / 2 + (rand() - 0.5) * cell * 0.28;
      if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
      const r = cell * (0.1 + rand() * 0.16) * state.sparkleSize;
      fillSparkle(state, x, y, r, row + col, 0.46 * state.intensity, rand() * TAU, 0.22);
    }
  }
}

function drawShojoSparkleScreentone(state: DrawState): void {
  const { width, height, rand } = state;
  const spacing = Math.max(7, 15 / state.granularity);
  const dotsX = Math.ceil(width / spacing) + 4;
  const dotsY = Math.ceil(height / spacing) + 4;
  for (let y = -2; y < dotsY; y++) {
    for (let x = -2; x < dotsX; x++) {
      const px = x * spacing + (y % 2) * spacing * 0.5;
      const py = y * spacing;
      const band = Math.sin((px + py) * 0.018 + 0.8);
      if (band + rand() * 0.8 > 0.45) fillCircle(state, px, py, spacing * 0.11, x + y, 0.22 * state.intensity);
    }
  }
  const count = scaledCount(state, 20, 8, 100);
  const unit = baseUnit(state, 30);
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const y = rand() * height;
    fillSparkle(state, x, y, unit * (0.35 + rand() * 1.5), i, 0.65 * state.intensity, Math.PI / 4);
  }
}

function drawMangaKiraSpeedGlints(state: DrawState): void {
  const { width, height, rand } = state;
  const originX = width * (rand() > 0.5 ? -0.18 : 1.18);
  const originY = height * (0.2 + rand() * 0.6);
  const rays = scaledCount(state, 32, 12, 160);
  for (let i = 0; i < rays; i++) {
    const y = rand() * height;
    const x2 = rand() * width;
    line(state, originX, originY, x2, y, i, 0.16 * state.intensity, 0.7 + rand() * 1.4);
  }
  const unit = baseUnit(state, 29);
  for (let i = 0; i < Math.max(6, rays / 4); i++) {
    const x = rand() * width;
    const y = rand() * height;
    strokeRaySparkle(state, x, y, unit * (0.6 + rand() * 1.5), i + 3, 0.62 * state.intensity, rand() * TAU);
  }
}

function drawKiraDotToneClouds(state: DrawState): void {
  const { width, height, rand } = state;
  const clusters = Math.max(4, Math.round(6 * state.density));
  const unit = baseUnit(state, 38);
  for (let c = 0; c < clusters; c++) {
    const cx = rand() * width;
    const cy = rand() * height;
    const spread = Math.min(width, height) * (0.08 + rand() * 0.18);
    const dots = Math.max(12, Math.round(22 * state.granularity));
    for (let d = 0; d < dots; d++) {
      const a = rand() * TAU;
      const r = Math.sqrt(rand()) * spread;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      fillCircle(state, x, y, unit * (0.08 + rand() * 0.1), c + d, 0.24 * state.intensity);
    }
    fillSparkle(state, cx, cy, unit * (0.6 + rand()), c, 0.62 * state.intensity, rand() * TAU);
  }
}

function drawPanelEdgeSparkBurst(state: DrawState): void {
  const { width, height, rand } = state;
  const unit = baseUnit(state, 30);
  const edgeCount = Math.max(4, Math.round(6 * state.density));
  for (let e = 0; e < edgeCount; e++) {
    const side = e % 4;
    const x = side === 1 ? width : side === 3 ? 0 : rand() * width;
    const y = side === 0 ? 0 : side === 2 ? height : rand() * height;
    const rays = 6 + Math.floor(rand() * 8);
    for (let r = 0; r < rays; r++) {
      const a = (r / rays) * TAU + rand() * 0.25;
      const len = unit * (3 + rand() * 5);
      line(state, x, y, x + Math.cos(a) * len, y + Math.sin(a) * len, e + r, 0.22 * state.intensity, 1);
    }
    fillSparkle(state, x, y, unit * (0.7 + rand() * 1.3), e, 0.7 * state.intensity, rand() * TAU);
  }
}

function drawDreamyShojoStarCurtain(state: DrawState): void {
  const { width, height, rand } = state;
  const columns = Math.max(5, Math.round(8 * state.granularity));
  const unit = baseUnit(state, 35);
  for (let c = 0; c < columns; c++) {
    const x = ((c + 0.5) / columns) * width + (rand() - 0.5) * unit;
    const stars = Math.max(4, Math.round(8 * state.density));
    for (let s = 0; s < stars; s++) {
      const y = ((s + rand() * 0.7) / stars) * height;
      const centerFade = Math.abs(x - width / 2) / (width / 2);
      const alpha = (0.18 + centerFade * 0.45) * state.intensity;
      fillSparkle(state, x + Math.sin(y * 0.02 + c) * unit, y, unit * (0.22 + rand() * 0.8), c + s, alpha, rand() * TAU);
    }
  }
}

function drawCosmicKirakiraMist(state: DrawState): void {
  const { width, height, rand } = state;
  const clouds = Math.max(4, Math.round(5 * state.density));
  for (let c = 0; c < clouds; c++) {
    glowCircle(state, rand() * width, rand() * height, Math.min(width, height) * (0.12 + rand() * 0.24), c, 0.15);
  }
  drawMicroGlitterDust({ ...state, density: state.density * 0.9, intensity: state.intensity * 0.8 });
  const count = scaledCount(state, 20, 8, 100);
  const unit = baseUnit(state, 34);
  for (let i = 0; i < count; i++) {
    fillSparkle(state, rand() * width, rand() * height, unit * (0.25 + rand() * 1.2), i, 0.58 * state.intensity, rand() * TAU);
  }
}

function drawLensFlareSparkleArray(state: DrawState): void {
  const { width, height, rand } = state;
  const cell = Math.max(22, Math.max(width, height) / (9 * state.granularity));
  const { ox, oy } = centeredGridOrigin(width, height, cell);
  const cols = Math.ceil(width / cell) + 4;
  const rows = Math.ceil(height / cell) + 4;
  for (let row = -2; row < rows; row++) {
    for (let col = -2; col < cols; col++) {
      const x = col * cell + ox + cell / 2 + (rand() - 0.5) * cell * 0.3;
      const y = row * cell + oy + cell / 2 + (rand() - 0.5) * cell * 0.3;
      if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
      glowCircle(state, x, y, cell * 0.24, row + col, 0.09);
      strokeRaySparkle(state, x, y, cell * (0.18 + rand() * 0.18), row + col + 1, 0.48 * state.intensity, rand() * TAU);
    }
  }
}

function drawAuroraGlitterRibbon(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  ctx.save();
  ctx.lineCap = 'round';
  const ribbons = 3;
  for (let r = 0; r < ribbons; r++) {
    ctx.strokeStyle = fg(state, r, 0.18 * state.intensity);
    ctx.lineWidth = Math.max(8, height * (0.04 + r * 0.012));
    ctx.beginPath();
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const x = t * width;
      const y = height * (0.28 + r * 0.16) + Math.sin(t * TAU * (1.1 + r * 0.2) + r) * height * 0.1;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.restore();
  const count = scaledCount(state, 28, 10, 130);
  const unit = baseUnit(state, 35);
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const band = height * (0.44 + Math.sin((x / width) * TAU * 1.4) * 0.18);
    const y = band + (rand() - 0.5) * height * 0.26;
    fillSparkle(state, x, y, unit * (0.18 + rand() * 0.75), i, 0.55 * state.intensity, rand() * TAU);
  }
}

function drawFloatingGlintOrbs(state: DrawState): void {
  const { width, height, rand } = state;
  const count = scaledCount(state, 24, 9, 120);
  const unit = baseUnit(state, 23);
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const r = unit * (0.5 + rand() * 2.1);
    glowCircle(state, x, y, r, i, 0.18);
    fillSparkle(state, x + (rand() - 0.5) * r * 0.8, y + (rand() - 0.5) * r * 0.8, r * 0.16, i + 2, 0.5, rand() * TAU);
  }
}

function drawCrystalFacetSparkles(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const cell = Math.max(24, Math.max(width, height) / (7 * state.granularity));
  const { ox, oy } = centeredGridOrigin(width, height, cell);
  const cols = Math.ceil(width / cell) + 4;
  const rows = Math.ceil(height / cell) + 4;
  ctx.save();
  for (let row = -2; row < rows; row++) {
    for (let col = -2; col < cols; col++) {
      const cx = col * cell + ox + cell / 2;
      const cy = row * cell + oy + cell / 2;
      if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
      const points: Array<[number, number]> = [];
      const sides = 5 + Math.floor(rand() * 3);
      for (let p = 0; p < sides; p++) {
        const a = (p / sides) * TAU + rand() * 0.12;
        const r = cell * (0.26 + rand() * 0.2);
        points.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
      polygon(ctx, points);
      ctx.fillStyle = fg(state, row + col, 0.08 * state.intensity);
      ctx.strokeStyle = fg(state, row + col + 1, 0.34 * state.intensity);
      ctx.lineWidth = 1;
      ctx.fill();
      ctx.stroke();
      const v = points[Math.floor(rand() * points.length)];
      fillSparkle(state, v[0], v[1], cell * 0.12 * state.sparkleSize, row + col + 2, 0.62 * state.intensity, rand() * TAU);
    }
  }
  ctx.restore();
}

function drawPrismChipGlitter(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const count = scaledCount(state, 38, 14, 190);
  const unit = baseUnit(state, 30);
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const r = unit * (0.3 + rand() * 1.3);
    const rot = rand() * TAU;
    const pts: Array<[number, number]> = [];
    for (let p = 0; p < 3 + Math.floor(rand() * 3); p++) {
      const a = rot + (p / 4) * TAU + rand() * 0.25;
      pts.push([x + Math.cos(a) * r * (0.4 + rand() * 0.8), y + Math.sin(a) * r * (0.4 + rand() * 0.8)]);
    }
    polygon(ctx, pts);
    ctx.fillStyle = fg(state, i, 0.11 * state.intensity);
    ctx.fill();
    if (rand() > 0.55) strokeRaySparkle(state, x, y, r * 0.7, i + 1, 0.42 * state.intensity, rot);
  }
}

function drawCutGlassStarScatter(state: DrawState): void {
  const { width, height, rand } = state;
  const count = scaledCount(state, 30, 10, 150);
  const unit = baseUnit(state, 28);
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const r = unit * (0.35 + rand() * 1.4);
    drawDiamond(state, x, y, r, i, 0.16 * state.intensity);
    line(state, x - r, y, x + r, y, i + 1, 0.28 * state.intensity, 0.8);
    line(state, x, y - r, x, y + r, i + 2, 0.28 * state.intensity, 0.8);
    fillSparkle(state, x, y, r * 0.5, i + 3, 0.6 * state.intensity, rand() * TAU);
  }
}

function drawHalftoneSparkleScreen(state: DrawState): void {
  const { width, height, rand } = state;
  const spacing = Math.max(6, 13 / state.granularity);
  const cols = Math.ceil(width / spacing) + 4;
  const rows = Math.ceil(height / spacing) + 4;
  for (let row = -2; row < rows; row++) {
    for (let col = -2; col < cols; col++) {
      const x = col * spacing + (row % 2) * spacing * 0.5;
      const y = row * spacing;
      const wave = 0.5 + 0.5 * Math.sin((x + y) * 0.025);
      fillCircle(state, x, y, spacing * (0.06 + wave * 0.08), row + col, 0.24 * state.intensity);
      if ((row + col) % 17 === 0 && rand() > 0.25) {
        fillSparkle(state, x, y, spacing * 0.7 * state.sparkleSize, row + col + 2, 0.45 * state.intensity, Math.PI / 4);
      }
    }
  }
}

function drawRisographGlitterSpeckle(state: DrawState): void {
  const { width, height, rand } = state;
  const count = scaledCount(state, 260, 60, 1100);
  const unit = baseUnit(state, 58);
  for (let i = 0; i < count; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const drift = Math.sin((x + i) * 0.03) * unit * 0.5;
    const alpha = 0.16 + rand() * 0.24;
    if (rand() > 0.9) fillSparkle(state, x + drift, y, unit * (0.28 + rand() * 0.55), i, alpha * state.intensity, rand() * TAU);
    else fillCircle(state, x + drift, y, unit * (0.06 + rand() * 0.13), i, alpha * state.intensity);
  }
}
