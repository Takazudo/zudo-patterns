import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const MAX_SCALES = 5;
const MAX_ISOPLETHS = 12;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'scaleCount',
    label: 'Scale Count',
    min: 3,
    max: MAX_SCALES,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'curvature',
    label: 'Axis Curvature',
    min: 0,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'tickDensity',
    label: 'Tick Density',
    min: 6,
    max: 18,
    step: 1,
    defaultValue: 11,
  },
  {
    type: 'slider',
    key: 'isopleths',
    label: 'Isopleths',
    min: 3,
    max: MAX_ISOPLETHS,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'lineWeight',
    label: 'Line Weight',
    min: 0.6,
    max: 2.8,
    step: 0.1,
    defaultValue: 1.2,
  },
  granularityParam({
    label: 'Calibration Granularity',
    min: 0.6,
    max: 3,
    step: 0.05,
  }),
];

interface Point {
  x: number;
  y: number;
}

interface AxisGeometry {
  baseX: number;
  centerY: number;
  height: number;
  bend: number;
}

export interface NomogramSceneMetrics {
  cx: number;
  cy: number;
  span: number;
  axisHeight: number;
  majorTickLength: number;
  subdivisions: number;
}

/** Center-rooted scene dimensions shared by rendering and parity probes. */
export function getNomogramSceneMetrics(
  width: number,
  height: number,
  granularity: number,
): NomogramSceneMetrics {
  const safeGranularity = Number.isFinite(granularity) && granularity > 0 ? granularity : 1;
  const sceneMinDim = Math.min(width, height) / safeGranularity;
  return {
    cx: width / 2,
    cy: height / 2,
    span: (width * 0.78) / safeGranularity,
    axisHeight: (height * 0.78) / safeGranularity,
    majorTickLength: Math.max(2, sceneMinDim * 0.025),
    // Preserve the former granularity=1 calibration hierarchy. Granularity
    // changes scene scale only; adding subdivisions would break crop parity.
    subdivisions: 3,
  };
}

function nonlinearPosition(value: number, exponent: number, reverseBias: boolean): number {
  if (reverseBias) return 1 - Math.pow(1 - value, exponent);
  return Math.pow(value, exponent);
}

function axisPoint(axis: AxisGeometry, t: number): Point {
  return {
    x: axis.baseX + axis.bend * 4 * t * (1 - t),
    y: axis.centerY + (t - 0.5) * axis.height,
  };
}

function axisNormal(axis: AxisGeometry, t: number): Point {
  const dx = axis.bend * 4 * (1 - 2 * t);
  const dy = axis.height;
  const length = Math.hypot(dx, dy) || 1;
  return { x: dy / length, y: -dx / length };
}

function traceAxis(ctx: CanvasRenderingContext2D, axis: AxisGeometry, samples: number): void {
  ctx.beginPath();
  for (let i = 0; i <= samples; i++) {
    const p = axisPoint(axis, i / samples);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
}

/**
 * Nomogram Calibrated Scales — a field of separated, curved calibration axes.
 * Each axis maps common values through a different monotone power law, making
 * its major/minor tick spacing visibly nonlinear. Lines through matching
 * values form the isopleth family; hierarchy comes entirely from geometry and
 * stroke weight, without text or simulated numeric glyphs.
 */
// scheme-mode: semantic — bg sheet + calibrated axes and cross-scale isopleths from fg pool
export const nomogramCalibratedScales: PatternGenerator = {
  name: 'nomogram-calibrated-scales',
  displayName: 'Nomogram Calibrated Scales',
  description:
    'Separated nonlinear calibrated scales crossed by sampled common-value isopleths, with tick hierarchy replacing numeric labels',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const scaleCount = Math.round(getParam(options, paramDefs, 'scaleCount'));
    const curvature = getParam(options, paramDefs, 'curvature');
    const tickDensity = Math.round(getParam(options, paramDefs, 'tickDensity'));
    const isoplethCount = Math.round(getParam(options, paramDefs, 'isopleths'));
    const lineWeight = getParam(options, paramDefs, 'lineWeight');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Fixed random pools keep every draw unconditional across control branches.
    const exponents: number[] = [];
    const bendSigns: number[] = [];
    for (let i = 0; i < MAX_SCALES; i++) {
      exponents.push(0.62 + rand() * 1.5);
      bendSigns.push(rand() < 0.5 ? -1 : 1);
    }
    const isoplethJitter: number[] = [];
    for (let i = 0; i < MAX_ISOPLETHS; i++) isoplethJitter.push(rand() - 0.5);

    const {
      cx,
      cy,
      span,
      axisHeight,
      majorTickLength,
      subdivisions,
    } = getNomogramSceneMetrics(width, height, granularity);
    const left = cx - span / 2;
    const axes: AxisGeometry[] = [];

    for (let i = 0; i < scaleCount; i++) {
      const baseX = left + (i / (scaleCount - 1)) * span;
      // Edge axes always bow inward so the most curved, lowest-granularity
      // configuration cannot clip outside the viewport. Interior axes retain
      // seeded alternating bends and stay separated from their neighbours.
      const direction =
        i === 0
          ? 1
          : i === scaleCount - 1
            ? -1
            : bendSigns[i] * (i % 2 === 0 ? 1 : -1);
      const maxBend = (span / Math.max(2, scaleCount - 1)) * 0.25;
      axes.push({
        baseX,
        centerY: cy,
        height: axisHeight,
        bend: direction * curvature * maxBend,
      });
    }

    const axisColor = fgColors[0];
    const isoplethColor = fgColors[1 % fgColors.length];
    const stationColor = fgColors[2 % fgColors.length];

    // Isopleths sit behind the calibration ticks. A common normalized value is
    // transformed independently by every axis, so each polyline visibly bends
    // through geometrically associated scale stations.
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = withAlpha(isoplethColor, 0.62);
    ctx.fillStyle = stationColor;
    ctx.lineWidth = Math.max(0.5, lineWeight * 0.82);
    for (let iso = 0; iso < isoplethCount; iso++) {
      const baseValue = (iso + 1) / (isoplethCount + 1);
      const spacing = 1 / (isoplethCount + 1);
      const value = Math.max(0.035, Math.min(0.965, baseValue + isoplethJitter[iso] * spacing * 0.34));
      ctx.beginPath();
      for (let axisIndex = 0; axisIndex < axes.length; axisIndex++) {
        const t = nonlinearPosition(value, exponents[axisIndex], axisIndex % 2 === 1);
        const p = axisPoint(axes[axisIndex], t);
        if (axisIndex === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();

      // Station dots bind the line to each scale and remain distinguishable in
      // a one-foreground palette by their solid-vs-alpha hierarchy.
      for (let axisIndex = 0; axisIndex < axes.length; axisIndex++) {
        const t = nonlinearPosition(value, exponents[axisIndex], axisIndex % 2 === 1);
        const p = axisPoint(axes[axisIndex], t);
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.75, lineWeight * 0.95), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Axis spines and nonlinear hierarchical calibration ticks.
    const totalTicks = tickDensity * subdivisions;
    const majorLength = majorTickLength;
    ctx.strokeStyle = axisColor;
    for (let axisIndex = 0; axisIndex < axes.length; axisIndex++) {
      const axis = axes[axisIndex];
      ctx.lineWidth = Math.max(0.65, lineWeight * 1.25);
      traceAxis(ctx, axis, 72);

      for (let tick = 0; tick <= totalTicks; tick++) {
        const value = tick / totalTicks;
        const t = nonlinearPosition(value, exponents[axisIndex], axisIndex % 2 === 1);
        const p = axisPoint(axis, t);
        const normal = axisNormal(axis, t);
        const major = tick % subdivisions === 0;
        const medium = subdivisions % 2 === 0 && tick % (subdivisions / 2) === 0;
        const length = major ? majorLength : medium ? majorLength * 0.62 : majorLength * 0.38;
        const side = axisIndex % 2 === 0 ? 1 : -1;
        ctx.lineWidth = major ? Math.max(0.65, lineWeight) : Math.max(0.4, lineWeight * 0.55);
        ctx.beginPath();
        ctx.moveTo(p.x - normal.x * length * 0.22 * side, p.y - normal.y * length * 0.22 * side);
        ctx.lineTo(p.x + normal.x * length * side, p.y + normal.y * length * side);
        ctx.stroke();
      }

      // Triple end bars provide unmistakable scale caps without fake labels.
      for (const t of [0, 1]) {
        const p = axisPoint(axis, t);
        const normal = axisNormal(axis, t);
        for (let offset = -1; offset <= 1; offset++) {
          const yOffset = offset * Math.max(1, lineWeight * 1.5) * (t === 0 ? 1 : -1);
          ctx.lineWidth = Math.max(0.55, lineWeight * 0.8);
          ctx.beginPath();
          ctx.moveTo(p.x - normal.x * majorLength * 0.55, p.y - normal.y * majorLength * 0.55 + yOffset);
          ctx.lineTo(p.x + normal.x * majorLength * 0.55, p.y + normal.y * majorLength * 0.55 + yOffset);
          ctx.stroke();
        }
      }
    }

    // Background apertures at the central station keep overlapping isopleths
    // legible under the two-colour fallback while using only the scheme colours.
    if (axes.length % 2 === 1) {
      const midAxis = axes[Math.floor(axes.length / 2)];
      const p = axisPoint(midAxis, 0.5);
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.6, lineWeight * 0.65), 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
