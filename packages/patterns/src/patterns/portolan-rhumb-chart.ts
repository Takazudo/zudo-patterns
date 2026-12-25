import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'coastComplexity',
    label: 'Coast Complexity',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'hubs',
    label: 'Compass Hubs',
    type: 'slider',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'bearings',
    label: 'Bearing Families',
    type: 'slider',
    min: 6,
    max: 14,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'islands',
    label: 'Islands',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'strokeWeight',
    label: 'Stroke Weight',
    type: 'slider',
    min: 0.6,
    max: 2.2,
    step: 0.1,
    defaultValue: 1.1,
  },
  granularityParam({ min: 0.5, max: 3, step: 0.1 }),
];

export interface PortolanPoint {
  x: number;
  y: number;
}

export interface PortolanSegment {
  a: PortolanPoint;
  b: PortolanPoint;
  hubIndex: number;
  bearingIndex: number;
}

export interface PortolanPort extends PortolanPoint {
  nx: number;
  ny: number;
}

export interface PortolanControls {
  coastComplexity: number;
  hubs: number;
  bearings: number;
  islands: number;
  strokeWeight: number;
  granularity: number;
}

export interface PortolanGeometry {
  chart: { x: number; y: number; width: number; height: number };
  coastline: PortolanPoint[];
  islands: PortolanPoint[][];
  ports: PortolanPort[];
  hubs: PortolanPoint[];
  bearingAngles: number[];
  rhumbSegments: PortolanSegment[];
}

export interface PortolanSceneMetrics {
  sceneWidth: number;
  sceneHeight: number;
  minDim: number;
  chart: PortolanGeometry['chart'];
}

const TAU = Math.PI * 2;
const MAX_COAST_SAMPLES = 96;
const MAX_COMPLEXITY = 12;
const MAX_ISLANDS = 8;
const MAX_ISLAND_VERTICES = 28;
const MAX_HUBS = 5;
const MAX_PORTS = 9;

const HUB_ANCHORS: ReadonlyArray<readonly [number, number]> = [
  [0.68, 0.22],
  [0.72, 0.74],
  [0.88, 0.47],
  [0.49, 0.57],
  [0.87, 0.84],
];

const ISLAND_ANCHORS: ReadonlyArray<readonly [number, number]> = [
  [0.57, 0.17],
  [0.82, 0.28],
  [0.60, 0.46],
  [0.83, 0.64],
  [0.61, 0.82],
  [0.91, 0.46],
  [0.76, 0.88],
  [0.48, 0.32],
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Resolve the center-rooted chart frame for translated-render parity. */
export function getPortolanSceneMetrics(
  width: number,
  height: number,
  granularity: number,
): PortolanSceneMetrics {
  // Compensated oversample values can exceed the public slider maximum.
  const safeGranularity = Number.isFinite(granularity) && granularity > 0 ? granularity : 1;
  const sceneWidth = width / safeGranularity;
  const sceneHeight = height / safeGranularity;
  const minDim = Math.min(sceneWidth, sceneHeight);
  const margin = Math.max(3, minDim * 0.045);
  return {
    sceneWidth,
    sceneHeight,
    minDim,
    chart: {
      x: width / 2 - sceneWidth / 2 + margin,
      y: height / 2 - sceneHeight / 2 + margin,
      width: Math.max(1, sceneWidth - margin * 2),
      height: Math.max(1, sceneHeight - margin * 2),
    },
  };
}

/** Clip an infinite fixed-bearing line through `p` to an axis-aligned chart. */
function clipBearingToChart(
  p: PortolanPoint,
  angle: number,
  chart: PortolanGeometry['chart'],
): { a: PortolanPoint; b: PortolanPoint } {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let t0 = -Number.MAX_VALUE;
  let t1 = Number.MAX_VALUE;

  const clipAxis = (origin: number, direction: number, lo: number, hi: number): void => {
    if (Math.abs(direction) < 1e-9) return;
    const ta = (lo - origin) / direction;
    const tb = (hi - origin) / direction;
    t0 = Math.max(t0, Math.min(ta, tb));
    t1 = Math.min(t1, Math.max(ta, tb));
  };

  clipAxis(p.x, dx, chart.x, chart.x + chart.width);
  clipAxis(p.y, dy, chart.y, chart.y + chart.height);
  return {
    a: { x: p.x + dx * t0, y: p.y + dy * t0 },
    b: { x: p.x + dx * t1, y: p.y + dy * t1 },
  };
}

/**
 * Build the chart's semantic geometry. The random pools are all filled to fixed
 * maxima before any control-dependent slicing, so sliders never shift later
 * random draws. Exported for the focused smoke assertions.
 */
export function buildPortolanGeometry(
  width: number,
  height: number,
  rand: () => number,
  controls: PortolanControls,
): PortolanGeometry {
  const { minDim, chart } = getPortolanSceneMetrics(width, height, controls.granularity);

  // Fixed-size draw pools. Their order and size do not depend on parameters.
  const baseBearingRotation = rand() * Math.PI;
  const harmonicPhase: number[] = [];
  const harmonicAmplitude: number[] = [];
  for (let i = 0; i < MAX_COMPLEXITY; i++) {
    harmonicPhase.push(rand() * TAU);
    harmonicAmplitude.push(0.55 + rand() * 0.9);
  }
  const coastJitter = Array.from({ length: MAX_COAST_SAMPLES }, () => rand());
  const portJitter = Array.from({ length: MAX_PORTS }, () => rand());
  const hubJitter = Array.from({ length: MAX_HUBS }, () => ({
    x: rand(),
    y: rand(),
  }));
  const islandPool = Array.from({ length: MAX_ISLANDS }, () => ({
    x: rand(),
    y: rand(),
    scale: rand(),
    rotation: rand() * TAU,
    radii: Array.from({ length: MAX_ISLAND_VERTICES }, () => rand()),
  }));

  const complexity = clamp(Math.round(controls.coastComplexity), 3, MAX_COMPLEXITY);
  const coastSampleCount = clamp(
    Math.round(16 + complexity * 3.2),
    20,
    MAX_COAST_SAMPLES,
  );

  const coastXAt = (t: number, jitter = 0.5): number => {
    let wave = Math.sin(t * Math.PI * 1.35 - 0.4) * 0.035;
    for (let h = 0; h < complexity; h++) {
      const frequency = (h + 1) * 0.96;
      const amplitude = (0.042 * harmonicAmplitude[h]) / Math.pow(h + 1, 0.92);
      wave += Math.sin(t * Math.PI * frequency + harmonicPhase[h]) * amplitude;
    }
    wave += (jitter - 0.5) * 0.025;
    return chart.x + chart.width * clamp(0.285 + wave, 0.12, 0.47);
  };

  const coastline: PortolanPoint[] = [];
  for (let i = 0; i < coastSampleCount; i++) {
    const t = i / (coastSampleCount - 1);
    coastline.push({
      x: coastXAt(t, coastJitter[i]),
      y: chart.y - 1 + t * (chart.height + 2),
    });
  }

  const portCount = clamp(3 + Math.floor(complexity / 2), 4, MAX_PORTS);
  const ports: PortolanPort[] = [];
  for (let i = 0; i < portCount; i++) {
    const t = clamp((i + 1) / (portCount + 1) + (portJitter[i] - 0.5) * 0.035, 0.06, 0.94);
    const samplePosition = t * (coastline.length - 1);
    const sampleIndex = Math.min(coastline.length - 2, Math.floor(samplePosition));
    const sampleT = samplePosition - sampleIndex;
    const before = coastline[sampleIndex];
    const after = coastline[sampleIndex + 1];
    const x = before.x + (after.x - before.x) * sampleT;
    const y = before.y + (after.y - before.y) * sampleT;
    const tangentX = after.x - before.x;
    const tangentY = after.y - before.y;
    const length = Math.hypot(tangentX, tangentY) || 1;
    // The main land mass is to the left, so orient the normal toward open water.
    const nx = tangentY / length;
    const ny = -tangentX / length;
    ports.push({ x: x + nx * 1.5, y: y + ny * 1.5, nx, ny });
  }

  const islandCount = clamp(Math.round(controls.islands), 2, MAX_ISLANDS);
  const islandVertexCount = clamp(
    Math.round(10 + complexity * 0.65),
    12,
    MAX_ISLAND_VERTICES,
  );
  const islands: PortolanPoint[][] = [];
  for (let i = 0; i < islandCount; i++) {
    const sample = islandPool[i];
    const anchor = ISLAND_ANCHORS[i];
    const cx = chart.x + chart.width * clamp(anchor[0] + (sample.x - 0.5) * 0.045, 0.45, 0.94);
    const cy = chart.y + chart.height * clamp(anchor[1] + (sample.y - 0.5) * 0.05, 0.08, 0.92);
    const radius = minDim * (0.021 + sample.scale * 0.018);
    const polygon: PortolanPoint[] = [];
    for (let v = 0; v < islandVertexCount; v++) {
      const angle = sample.rotation + (v / islandVertexCount) * TAU;
      const next = sample.radii[(v + 1) % MAX_ISLAND_VERTICES];
      const radial = radius * (0.72 + sample.radii[v] * 0.43 + next * 0.1);
      polygon.push({
        x: cx + Math.cos(angle) * radial * (1.15 + (i % 3) * 0.12),
        y: cy + Math.sin(angle) * radial * (0.72 + (i % 2) * 0.16),
      });
    }
    islands.push(polygon);
  }

  const hubCount = clamp(Math.round(controls.hubs), 2, MAX_HUBS);
  const hubs: PortolanPoint[] = [];
  for (let i = 0; i < hubCount; i++) {
    const anchor = HUB_ANCHORS[i];
    const jitter = hubJitter[i];
    hubs.push({
      x: chart.x + chart.width * (anchor[0] + (jitter.x - 0.5) * 0.025),
      y: chart.y + chart.height * (anchor[1] + (jitter.y - 0.5) * 0.025),
    });
  }

  const baseBearingCount = clamp(Math.round(controls.bearings), 6, 14);
  const bearingCount = baseBearingCount;
  const bearingAngles = Array.from(
    { length: bearingCount },
    (_, i) => baseBearingRotation + (i / bearingCount) * Math.PI,
  );
  const rhumbSegments: PortolanSegment[] = [];
  for (let h = 0; h < hubs.length; h++) {
    for (let b = 0; b < bearingAngles.length; b++) {
      const clipped = clipBearingToChart(hubs[h], bearingAngles[b], chart);
      rhumbSegments.push({ ...clipped, hubIndex: h, bearingIndex: b });
    }
  }

  return { chart, coastline, islands, ports, hubs, bearingAngles, rhumbSegments };
}

function tracePolygon(ctx: CanvasRenderingContext2D, points: PortolanPoint[]): void {
  if (points.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.closePath();
}

/**
 * A portolan-style sea chart: an open-water web of repeated straight bearings
 * spans several separated compass hubs, while an irregular sampled coast,
 * distinct islands, and haloed port marks remain crisp above the line work.
 */
// scheme-mode: semantic — bg chart/land with rhumb web and coast/port inks from the fg pool
export const portolanRhumbChart: PatternGenerator = {
  name: 'portolan-rhumb-chart',
  displayName: 'Portolan Rhumb Chart',
  description:
    'An irregular port-marked coast and island chain crossed by repeated straight bearing families from several separated compass hubs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const controls: PortolanControls = {
      coastComplexity: getParam(options, paramDefs, 'coastComplexity'),
      hubs: getParam(options, paramDefs, 'hubs'),
      bearings: getParam(options, paramDefs, 'bearings'),
      islands: getParam(options, paramDefs, 'islands'),
      strokeWeight: getParam(options, paramDefs, 'strokeWeight'),
      granularity: getParam(options, paramDefs, 'granularity'),
    };
    const geometry = buildPortolanGeometry(width, height, rand, controls);
    const { minDim } = getPortolanSceneMetrics(width, height, controls.granularity);
    const webInk = fgColors[0];
    const coastInk = fgColors[1 % fgColors.length];
    const fineWidth = Math.max(0.55, (minDim / 760) * controls.strokeWeight);
    const coastWidth = Math.max(1.05, (minDim / 360) * controls.strokeWeight);

    ctx.save();
    ctx.beginPath();
    ctx.rect(geometry.chart.x, geometry.chart.y, geometry.chart.width, geometry.chart.height);
    ctx.clip();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // The defining rhumb web is laid down first. Repeated angle indices use the
    // same bearing at every hub; stronger quarter families keep hierarchy even
    // when the palette has only one foreground color.
    for (const segment of geometry.rhumbSegments) {
      const major = segment.bearingIndex % Math.max(1, Math.round(geometry.bearingAngles.length / 4)) === 0;
      ctx.strokeStyle = withAlpha(webInk, major ? 0.48 : 0.25);
      ctx.lineWidth = fineWidth * (major ? 1.25 : 0.82);
      ctx.beginPath();
      ctx.moveTo(segment.a.x, segment.a.y);
      ctx.lineTo(segment.b.x, segment.b.y);
      ctx.stroke();
    }

    // Paint land back to the scheme background so its interior stays sparse,
    // then redraw only the sampled shoreline above the web.
    ctx.beginPath();
    ctx.moveTo(geometry.chart.x - 2, geometry.chart.y - 2);
    ctx.lineTo(geometry.coastline[0].x, geometry.coastline[0].y);
    for (let i = 1; i < geometry.coastline.length; i++) {
      ctx.lineTo(geometry.coastline[i].x, geometry.coastline[i].y);
    }
    ctx.lineTo(geometry.chart.x - 2, geometry.chart.y + geometry.chart.height + 2);
    ctx.closePath();
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = coastInk;
    ctx.lineWidth = coastWidth;
    ctx.stroke();

    for (const island of geometry.islands) {
      tracePolygon(ctx, island);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.strokeStyle = coastInk;
      ctx.lineWidth = coastWidth * 0.9;
      ctx.stroke();
    }

    // Short inward shoreline hachures make land/water orientation clear without
    // filling the land or turning it into a contour map.
    ctx.strokeStyle = withAlpha(coastInk, 0.5);
    ctx.lineWidth = fineWidth;
    const hatchStep = 7;
    for (let i = 2; i < geometry.coastline.length - 2; i += hatchStep) {
      const p = geometry.coastline[i];
      const prev = geometry.coastline[i - 1];
      const next = geometry.coastline[i + 1];
      const tx = next.x - prev.x;
      const ty = next.y - prev.y;
      const len = Math.hypot(tx, ty) || 1;
      const inwardX = -Math.abs(ty / len);
      const inwardY = tx / len;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + inwardX * minDim * 0.012, p.y + inwardY * minDim * 0.012);
      ctx.stroke();
    }

    // Hub marks are deliberately small; the several-hub bearing web, rather
    // than one oversized compass rose, remains the dominant read.
    const hubRadius = Math.max(2.3, minDim * 0.013 * controls.strokeWeight);
    for (const hub of geometry.hubs) {
      ctx.beginPath();
      ctx.arc(hub.x, hub.y, hubRadius * 1.55, 0, TAU);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(hub.x, hub.y, hubRadius, 0, TAU);
      ctx.strokeStyle = webInk;
      ctx.lineWidth = coastWidth * 0.8;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hub.x, hub.y, Math.max(1.6, hubRadius * 0.3), 0, TAU);
      ctx.fillStyle = webInk;
      ctx.fill();
    }

    // Halo and draw ports last so the web can never obscure their coast-adjacent
    // rings and seaward ticks.
    const portRadius = Math.max(1.8, minDim * 0.008 * controls.strokeWeight);
    for (const port of geometry.ports) {
      ctx.beginPath();
      ctx.arc(port.x, port.y, portRadius * 1.75, 0, TAU);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(port.x, port.y, portRadius, 0, TAU);
      ctx.fillStyle = coastInk;
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(port.x + port.nx * portRadius, port.y + port.ny * portRadius);
      ctx.lineTo(port.x + port.nx * portRadius * 3, port.y + port.ny * portRadius * 3);
      ctx.strokeStyle = coastInk;
      ctx.lineWidth = coastWidth;
      ctx.stroke();
    }

    ctx.restore();

    // Neatline outside the clip keeps every bearing visibly chart-bounded.
    ctx.strokeStyle = withAlpha(webInk, 0.7);
    ctx.lineWidth = fineWidth;
    ctx.strokeRect(geometry.chart.x, geometry.chart.y, geometry.chart.width, geometry.chart.height);
  },
};
