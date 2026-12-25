import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const MAX_DENTICLES = 2600;

const paramDefs: ParamDef[] = [
  {
    key: 'denticleScale',
    label: 'Denticle Scale',
    type: 'slider',
    min: 18,
    max: 62,
    step: 1,
    defaultValue: 34,
  },
  {
    key: 'ridgeDepth',
    label: 'Ridge Depth',
    type: 'slider',
    min: 0.12,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.55,
  },
  {
    key: 'stagger',
    label: 'Row Stagger',
    type: 'slider',
    min: 0.15,
    max: 0.85,
    step: 0.01,
    defaultValue: 0.52,
  },
  {
    key: 'directionBias',
    label: 'Direction Bias',
    type: 'slider',
    min: -38,
    max: 38,
    step: 1,
    defaultValue: 9,
  },
  {
    key: 'relief',
    label: 'Crown Relief',
    type: 'slider',
    min: 0.15,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.62,
  },
  granularityParam({ label: 'Denticle Granularity' }),
];

interface DenticleSeed {
  x: number;
  y: number;
  widthScale: number;
  colorIndex: number;
  visible: boolean;
}

function drawCrownPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  width: number,
  height: number,
): void {
  ctx.beginPath();
  ctx.moveTo(cx - width * 0.48, cy - height * 0.17);
  ctx.bezierCurveTo(
    cx - width * 0.56,
    cy - height * 0.04,
    cx - width * 0.54,
    cy + height * 0.2,
    cx - width * 0.34,
    cy + height * 0.3,
  );
  ctx.bezierCurveTo(
    cx - width * 0.12,
    cy + height * 0.42,
    cx + width * 0.06,
    cy + height * 0.38,
    cx + width * 0.18,
    cy + height * 0.3,
  );
  // Three rear-facing cusps, separated by two notches, give the denticle its
  // hydrodynamic crown silhouette rather than a fish-scale arc or diamond.
  ctx.lineTo(cx + width * 0.49, cy + height * 0.25);
  ctx.lineTo(cx + width * 0.31, cy + height * 0.08);
  ctx.lineTo(cx + width * 0.58, cy);
  ctx.lineTo(cx + width * 0.31, cy - height * 0.08);
  ctx.lineTo(cx + width * 0.49, cy - height * 0.25);
  ctx.lineTo(cx + width * 0.17, cy - height * 0.32);
  ctx.bezierCurveTo(
    cx - width * 0.05,
    cy - height * 0.4,
    cx - width * 0.36,
    cy - height * 0.36,
    cx - width * 0.48,
    cy - height * 0.17,
  );
  ctx.closePath();
}

function drawDenticle(
  ctx: CanvasRenderingContext2D,
  seed: DenticleSeed,
  baseWidth: number,
  ridgeDepth: number,
  relief: number,
  bodyColor: string,
  bg: string,
): void {
  const width = baseWidth * seed.widthScale;
  const height = width * 0.62;
  const cx = seed.x;
  const cy = seed.y;
  const shadowX = width * (0.025 + relief * 0.045);
  const shadowY = height * (0.05 + relief * 0.09);

  ctx.fillStyle = darken(bg, 0.64);
  drawCrownPath(ctx, cx + shadowX, cy + shadowY, width, height);
  ctx.fill();

  const bodyGradient = ctx.createLinearGradient(
    cx - width * 0.4,
    cy - height * 0.42,
    cx + width * 0.42,
    cy + height * 0.35,
  );
  bodyGradient.addColorStop(0, lighten(bodyColor, 0.28 + relief * 0.2));
  bodyGradient.addColorStop(0.48, lighten(bodyColor, 0.1));
  bodyGradient.addColorStop(1, darken(bodyColor, 0.48 + relief * 0.16));
  ctx.fillStyle = bodyGradient;
  drawCrownPath(ctx, cx, cy, width, height);
  ctx.fill();

  ctx.strokeStyle = darken(bodyColor, 0.38);
  ctx.lineWidth = Math.max(0.35, width * (0.014 + relief * 0.014));
  ctx.lineJoin = 'round';
  ctx.stroke();

  const ridgeShadow = darken(bodyColor, 0.34 + ridgeDepth * 0.16);
  const ridgeHighlight = lighten(bodyColor, 0.35 + relief * 0.35);
  const keelWidth = Math.max(0.55, width * (0.035 + ridgeDepth * 0.055));

  // Raised central keel: a heavy shadow ridge followed by a displaced narrow
  // highlight, terminating at the central rear cusp.
  ctx.lineCap = 'round';
  ctx.strokeStyle = ridgeShadow;
  ctx.lineWidth = keelWidth;
  ctx.beginPath();
  ctx.moveTo(cx - width * 0.34, cy + height * 0.015);
  ctx.bezierCurveTo(
    cx - width * 0.12,
    cy - height * relief * 0.05,
    cx + width * 0.2,
    cy - height * relief * 0.035,
    cx + width * 0.49,
    cy,
  );
  ctx.stroke();
  ctx.strokeStyle = ridgeHighlight;
  ctx.lineWidth = Math.max(0.35, keelWidth * 0.34);
  ctx.beginPath();
  ctx.moveTo(cx - width * 0.3, cy - height * 0.035);
  ctx.bezierCurveTo(
    cx - width * 0.08,
    cy - height * (0.055 + relief * 0.045),
    cx + width * 0.22,
    cy - height * (0.04 + relief * 0.035),
    cx + width * 0.46,
    cy - height * 0.015,
  );
  ctx.stroke();

  // Two subordinate longitudinal ridges diverge toward the outer cusps. Their
  // separation and weight are both genuinely driven by ridgeDepth.
  const ridgeSpread = height * (0.09 + ridgeDepth * 0.085);
  for (const sign of [-1, 1]) {
    ctx.strokeStyle = ridgeShadow;
    ctx.lineWidth = Math.max(0.35, keelWidth * (0.34 + ridgeDepth * 0.18));
    ctx.beginPath();
    ctx.moveTo(cx - width * 0.27, cy + sign * ridgeSpread * 0.42);
    ctx.bezierCurveTo(
      cx - width * 0.04,
      cy + sign * ridgeSpread,
      cx + width * 0.18,
      cy + sign * ridgeSpread * 1.18,
      cx + width * 0.43,
      cy + sign * height * 0.22,
    );
    ctx.stroke();
    ctx.strokeStyle = ridgeHighlight;
    ctx.lineWidth = Math.max(0.3, keelWidth * 0.18);
    ctx.beginPath();
    ctx.moveTo(cx - width * 0.24, cy + sign * ridgeSpread * 0.34 - height * 0.018);
    ctx.bezierCurveTo(
      cx,
      cy + sign * ridgeSpread * 0.88 - height * 0.018,
      cx + width * 0.22,
      cy + sign * ridgeSpread - height * 0.018,
      cx + width * 0.39,
      cy + sign * height * 0.2 - height * 0.018,
    );
    ctx.stroke();
  }

  // A small front socket anchors the three ridges into one crown/body.
  ctx.fillStyle = darken(bodyColor, 0.5);
  ctx.beginPath();
  ctx.ellipse(
    cx - width * 0.31,
    cy,
    Math.max(0.45, width * 0.045),
    Math.max(0.35, height * 0.09),
    0,
    0,
    Math.PI * 2,
  );
  ctx.fill();
  ctx.fillStyle = ridgeHighlight;
  ctx.beginPath();
  ctx.ellipse(
    cx - width * 0.325,
    cy - height * 0.025,
    Math.max(0.25, width * 0.018),
    Math.max(0.2, height * 0.035),
    0,
    0,
    Math.PI * 2,
  );
  ctx.fill();
}

/**
 * Shark Denticle Microtexture — staggered, imbricated rows of small dermal
 * crowns, each with three trailing cusps, a raised keel, and lesser ridges.
 */
// scheme-mode: semantic — bg skin field with palette-derived crown, highlight, ridge, and shadow relief
export const sharkDenticleMicrotexture: PatternGenerator = {
  name: 'shark-denticle-microtexture',
  displayName: 'Shark Denticle Microtexture',
  description:
    'Directionally staggered dermal crowns with rear cusps, raised central keels, subordinate ridges, and imbricated relief',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const denticleScale = getParam(options, paramDefs, 'denticleScale');
    const ridgeDepth = getParam(options, paramDefs, 'ridgeDepth');
    const stagger = getParam(options, paramDefs, 'stagger');
    const directionBias = getParam(options, paramDefs, 'directionBias') * Math.PI / 180;
    const relief = getParam(options, paramDefs, 'relief');
    const granularity = getParam(options, paramDefs, 'granularity');

    const diagonal = Math.hypot(width, height);
    let crownWidth = Math.max(5, denticleScale * Math.max(0.2, granularity));
    let colStep = crownWidth * 0.72;
    let rowStep = crownWidth * (0.31 + relief * 0.055);
    let cols = Math.ceil((diagonal + crownWidth * 3) / colStep) + 1;
    let rows = Math.ceil((diagonal + crownWidth * 3) / rowStep) + 1;
    const estimated = cols * rows;
    if (estimated > MAX_DENTICLES) {
      crownWidth *= Math.sqrt(estimated / MAX_DENTICLES) * 1.03;
      colStep = crownWidth * 0.72;
      rowStep = crownWidth * (0.31 + relief * 0.055);
      cols = Math.ceil((diagonal + crownWidth * 3) / colStep) + 1;
      rows = Math.ceil((diagonal + crownWidth * 3) / rowStep) + 1;
    }
    cols = Math.max(1, Math.min(MAX_DENTICLES, cols));
    rows = Math.max(1, Math.min(rows, Math.floor(MAX_DENTICLES / cols)));

    const fieldWidth = (cols - 1) * colStep;
    const fieldHeight = (rows - 1) * rowStep;
    const startX = width / 2 - fieldWidth / 2;
    const startY = height / 2 - fieldHeight / 2;
    const seeds: DenticleSeed[] = [];

    // Consume every unit's random draws before clipping or painting. Changing
    // viewport clipping can therefore never perturb the draw order or palette.
    for (let row = 0; row < rows; row++) {
      const rowShift = (row & 1) === 1 ? colStep * stagger : 0;
      for (let col = 0; col < cols; col++) {
        const widthScale = 0.9 + rand() * 0.18;
        const positionJitter = (rand() * 2 - 1) * crownWidth * 0.025;
        const colorIndex = Math.floor(rand() * fgColors.length);
        const x = startX + col * colStep + rowShift + positionJitter;
        const y = startY + row * rowStep;
        seeds.push({
          x,
          y,
          widthScale,
          colorIndex,
          visible:
            x > width / 2 - diagonal * 0.62 &&
            x < width / 2 + diagonal * 0.62 &&
            y > height / 2 - diagonal * 0.62 &&
            y < height / 2 + diagonal * 0.62,
        });
      }
    }

    const paletteColor = (index: number): string => {
      const wrapped = ((index % fgColors.length) + fgColors.length) % fgColors.length;
      return fgColors[wrapped];
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(directionBias);
    ctx.translate(-width / 2, -height / 2);

    // Rows were generated top-to-bottom and are painted in the same order, so
    // each following row laps over the trailing edge of the row behind it.
    for (const seed of seeds) {
      if (!seed.visible) continue;
      drawDenticle(
        ctx,
        seed,
        crownWidth,
        ridgeDepth,
        relief,
        paletteColor(seed.colorIndex),
        bg,
      );
    }
    ctx.restore();
  },
};
