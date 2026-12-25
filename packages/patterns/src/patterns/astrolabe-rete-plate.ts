import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;
const MAX_POINTERS = 12;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'plateScale',
    label: 'Plate Scale',
    min: 0.72,
    max: 1.05,
    step: 0.01,
    defaultValue: 0.92,
  },
  {
    type: 'slider',
    key: 'latitude',
    label: 'Latitude',
    min: 20,
    max: 70,
    step: 1,
    defaultValue: 48,
  },
  {
    type: 'slider',
    key: 'arcDensity',
    label: 'Arc Density',
    min: 4,
    max: 10,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'pointerCount',
    label: 'Star Pointers',
    min: 5,
    max: MAX_POINTERS,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'lineWeight',
    label: 'Line Weight',
    min: 0.6,
    max: 2.4,
    step: 0.1,
    defaultValue: 1.15,
  },
  granularityParam({
    label: 'Instrument Granularity',
    min: 0.6,
    max: 3,
    step: 0.05,
  }),
];

interface Point {
  x: number;
  y: number;
}

export interface AstrolabeSceneMetrics {
  cx: number;
  cy: number;
  radius: number;
  curveSamples: number;
  tickCount: number;
}

/**
 * Resolve the center-rooted instrument scale used by the render path.
 *
 * The translate oversample path multiplies both the viewport and this
 * pattern's granularity by the same factor. Keeping every canvas-relative
 * length proportional to `viewport / granularity` therefore preserves the
 * direct-render feature size in the centered crop.
 */
export function getAstrolabeSceneMetrics(
  width: number,
  height: number,
  plateScale: number,
  granularity: number,
): AstrolabeSceneMetrics {
  // Oversample compensation deliberately supplies values above the UI max
  // (`base * scale`), so do not clamp a valid positive internal value.
  const safeGranularity = Number.isFinite(granularity) && granularity > 0 ? granularity : 1;
  return {
    cx: width / 2,
    cy: height / 2,
    radius: (Math.min(width, height) * 0.47 * plateScale) / safeGranularity,
    // Granularity is a scene-scale control, not a tessellation/detail control.
    // These retain the exact former granularity=1 resolution.
    curveSamples: 64,
    tickCount: 72,
  };
}

/**
 * Orthographically projects a horizontal-coordinate point onto the equatorial
 * plane of an astrolabe plate. Horizontal east/north/up coordinates are first
 * tilted by the observer latitude; dropping the polar component then leaves a
 * bounded point in the unit limb. Constant-altitude and constant-azimuth
 * samples therefore form the characteristic unequal astrolabe arc families.
 */
function projectHorizontal(altitude: number, azimuth: number, latitude: number): Point {
  const cosAltitude = Math.cos(altitude);
  const east = cosAltitude * Math.sin(azimuth);
  const north = cosAltitude * Math.cos(azimuth);
  const up = Math.sin(altitude);
  return {
    x: east,
    y: up * Math.cos(latitude) - north * Math.sin(latitude),
  };
}

function traceProjectedCurve(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  samples: number,
  sample: (t: number) => Point,
): void {
  ctx.beginPath();
  for (let i = 0; i <= samples; i++) {
    const p = sample(i / samples);
    const x = cx + p.x * radius;
    const y = cy - p.y * radius;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function traceStarPointer(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  size: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = angle + (i * Math.PI) / 4;
    const r = i % 2 === 0 ? size : size * 0.28;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

/**
 * Astrolabe Rete Plate — an engraved astronomical coordinate plate under an
 * open metal rete. The plate carries a degree limb, projected almucantars and
 * azimuths, and an eccentric ecliptic. Curved rete arms leave a hub and oblique
 * ring to terminate in sharp stellar pointers above (and visibly across) that
 * coordinate field.
 */
// scheme-mode: semantic — bg plate field + engraved coordinates and openwork rete from fg pool
export const astrolabeRetePlate: PatternGenerator = {
  name: 'astrolabe-rete-plate',
  displayName: 'Astrolabe Rete Plate',
  description:
    'Engraved astrolabe coordinate plate crossed by an eccentric ecliptic and openwork rete with curved star-pointer arms',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const plateScale = getParam(options, paramDefs, 'plateScale');
    const latitude = (getParam(options, paramDefs, 'latitude') * Math.PI) / 180;
    const arcDensity = Math.round(getParam(options, paramDefs, 'arcDensity'));
    const pointerCount = Math.round(getParam(options, paramDefs, 'pointerCount'));
    const lineWeight = getParam(options, paramDefs, 'lineWeight');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Draw a fixed-size random pool before any parameter-dependent rendering.
    // Changing pointerCount cannot move the PRNG cursor seen by later work.
    const pointerAngleJitter: number[] = [];
    const pointerRadiusJitter: number[] = [];
    for (let i = 0; i < MAX_POINTERS; i++) {
      pointerAngleJitter.push(rand() - 0.5);
      pointerRadiusJitter.push(rand());
    }
    const reteRotation = rand() * TAU;
    const eclipticRotation = (rand() - 0.5) * 0.5;

    const { cx, cy, radius, curveSamples, tickCount } = getAstrolabeSceneMetrics(
      width,
      height,
      plateScale,
      granularity,
    );
    const plateColor = fgColors[0];
    const detailColor = fgColors[1 % fgColors.length];
    const reteColor = fgColors[2 % fgColors.length];

    // The engraved coordinate system is clipped exactly to the limb.
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.clip();

    ctx.strokeStyle = withAlpha(plateColor, 0.34);
    ctx.lineWidth = Math.max(0.45, lineWeight * 0.7);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Almucantars: complete constant-altitude curves, increasingly compact as
    // they converge on the zenith rather than nesting about the plate centre.
    for (let i = 0; i <= arcDensity; i++) {
      const altitude = ((i + 0.35) / (arcDensity + 1.1)) * (Math.PI / 2);
      traceProjectedCurve(ctx, cx, cy, radius, curveSamples, (t) =>
        projectHorizontal(altitude, t * TAU, latitude),
      );
    }

    // Azimuths begin around the horizon ellipse and converge at the projected
    // zenith. Drawing only antipodal pairs avoids a generic spoke-wheel read.
    const azimuthCount = arcDensity * 2 + 2;
    const azimuthSamples = Math.max(24, Math.floor(curveSamples / 2));
    for (let i = 0; i < azimuthCount; i++) {
      const azimuth = (i / azimuthCount) * TAU;
      traceProjectedCurve(ctx, cx, cy, radius, azimuthSamples, (t) =>
        projectHorizontal(t * (Math.PI / 2), azimuth, latitude),
      );
    }

    // Eccentric, oblique ecliptic with twelve calibration stations.
    ctx.save();
    ctx.translate(cx + radius * 0.075, cy - radius * 0.035);
    ctx.rotate(eclipticRotation - 0.2);
    ctx.strokeStyle = withAlpha(detailColor, 0.84);
    ctx.lineWidth = Math.max(0.75, lineWeight * 1.15);
    ctx.beginPath();
    ctx.ellipse(0, 0, radius * 0.76, radius * 0.55, 0, 0, TAU);
    ctx.stroke();
    ctx.lineWidth = Math.max(0.55, lineWeight * 0.75);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU;
      const x = Math.cos(a) * radius * 0.76;
      const y = Math.sin(a) * radius * 0.55;
      const nx = Math.cos(a);
      const ny = Math.sin(a);
      ctx.beginPath();
      ctx.moveTo(x - nx * radius * 0.022, y - ny * radius * 0.022);
      ctx.lineTo(x + nx * radius * 0.022, y + ny * radius * 0.022);
      ctx.stroke();
    }
    ctx.restore();
    ctx.restore();

    // Calibrated degree limb: a double rim plus hierarchical ticks. Tick
    // count is quantized to twelfths, so the hour/zodiac stations stay exact.
    const majorStride = tickCount / 12;
    ctx.strokeStyle = plateColor;
    ctx.lineWidth = Math.max(0.65, lineWeight);
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.moveTo(cx + radius * 0.925, cy);
    ctx.arc(cx, cy, radius * 0.925, 0, TAU);
    ctx.stroke();
    for (let i = 0; i < tickCount; i++) {
      const a = (i / tickCount) * TAU - Math.PI / 2;
      const major = i % majorStride === 0;
      const medium = i % Math.max(1, majorStride / 2) === 0;
      const tickLength = radius * (major ? 0.068 : medium ? 0.046 : 0.026);
      const outer = radius * 0.992;
      ctx.lineWidth = major ? Math.max(0.7, lineWeight * 1.15) : Math.max(0.45, lineWeight * 0.65);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (outer - tickLength), cy + Math.sin(a) * (outer - tickLength));
      ctx.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
      ctx.stroke();
    }

    // Openwork rete: an offset oblique ring and hub connected by strongly
    // curved arms. The arms cross the faint plate coordinates and terminate in
    // solid star pointers, keeping the rete visually above the engraving.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(reteRotation);
    ctx.strokeStyle = reteColor;
    ctx.fillStyle = reteColor;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1.15, lineWeight * 2.2);

    ctx.beginPath();
    ctx.ellipse(radius * 0.055, -radius * 0.03, radius * 0.59, radius * 0.48, 0.28, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.105, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.035, 0, TAU);
    ctx.fill();

    for (let i = 0; i < pointerCount; i++) {
      const baseAngle = (i / pointerCount) * TAU;
      const angle = baseAngle + pointerAngleJitter[i] * (TAU / pointerCount) * 0.48;
      const bend = (i % 2 === 0 ? 1 : -1) * (0.22 + pointerRadiusJitter[i] * 0.18);
      const outerRadius = radius * (0.79 + pointerRadiusJitter[i] * 0.11);
      const startAngle = angle + bend * 1.7;
      const controlAngle = angle + bend;
      const sx = Math.cos(startAngle) * radius * 0.1;
      const sy = Math.sin(startAngle) * radius * 0.1;
      const qx = Math.cos(controlAngle) * radius * (0.42 + pointerRadiusJitter[i] * 0.12);
      const qy = Math.sin(controlAngle) * radius * (0.42 + pointerRadiusJitter[i] * 0.12);
      const ex = Math.cos(angle) * outerRadius;
      const ey = Math.sin(angle) * outerRadius;

      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(qx, qy, ex, ey);
      ctx.stroke();

      const pointerSize = Math.max(1.7, radius * (0.035 + pointerRadiusJitter[i] * 0.012));
      traceStarPointer(ctx, ex, ey, angle, pointerSize);
    }
    ctx.restore();

    // Small background apertures make the hub unmistakably openwork even with
    // a one-foreground scheme, while using only setupPatternRender colours.
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1, radius * 0.036), 0, TAU);
    ctx.fill();
  },
};
