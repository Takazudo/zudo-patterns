import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lighten,
  randomizeDefaults,
  rgbToHex,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

export type StaticExpansionKind =
  | 'ternary-composition-plot'
  | 'smith-chart-impedance-grid'
  | 'spectrogram-waterfall-ridges'
  | 'phase-space-poincare-map'
  | 'polarimetric-stress-field'
  | 'isogonic-declination-lines'
  | 'nautical-current-rose'
  | 'seismic-fault-trace-map'
  | 'glacier-crevasse-map'
  | 'soil-survey-polygons'
  | 'thin-section-birefringence'
  | 'labradorite-schiller-flash'
  | 'travertine-pore-bands'
  | 'cracked-ice-floe'
  | 'mica-cleavage-flakes'
  | 'letterpress-debossed-type'
  | 'woodcut-gouge-field'
  | 'cyanotype-blueprint-wash'
  | 'drypoint-burr-lines'
  | 'screenprint-ink-trap'
  | 'breadboard-hole-matrix'
  | 'bga-solder-ball-array'
  | 'patch-panel-cable-loops'
  | 'fiber-optic-strand-bundle'
  | 'switch-matrix-crosspoints'
  | 'kanizsa-triangle-field'
  | 'bezold-effect-bars'
  | 'mach-band-steps'
  | 'impossible-fork-tiles'
  | 'schroeder-staircase-grid';

type StaticExpansionConfig = {
  name: StaticExpansionKind;
  displayName: string;
  description: string;
};

type StaticExpansionPatternBody = Omit<PatternGenerator, 'name'>;

type DrawState = {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  rand: () => number;
  bg: string;
  fgColors: string[];
  granularity: number;
  detail: number;
  lineWeight: number;
  intensity: number;
};

const TAU = Math.PI * 2;

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'detail',
    label: 'Detail',
    min: 0.5,
    max: 2.5,
    step: 0.05,
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'lineWeight',
    label: 'Line Weight',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 1.4,
  },
  {
    type: 'slider',
    key: 'intensity',
    label: 'Intensity',
    min: 0.35,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.9,
  },
];

export function makeStaticExpansionPattern(config: StaticExpansionConfig): StaticExpansionPatternBody {
  return {
    displayName: config.displayName,
    description: config.description,
    paramDefs,

    generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
      const { width, height, rand } = options;
      options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
      const { bg, fgColors } = setupPatternRender(ctx, options);

      const state: DrawState = {
        ctx,
        width,
        height,
        rand,
        bg,
        fgColors,
        granularity: getParam(options, paramDefs, 'granularity'),
        detail: getParam(options, paramDefs, 'detail'),
        lineWeight: getParam(options, paramDefs, 'lineWeight'),
        intensity: getParam(options, paramDefs, 'intensity'),
      };

      DRAWERS[config.name](state);
    },
  };
}

type Drawer = (state: DrawState) => void;

const DRAWERS: Record<StaticExpansionKind, Drawer> = {
  'ternary-composition-plot': drawTernaryCompositionPlot,
  'smith-chart-impedance-grid': drawSmithChartImpedanceGrid,
  'spectrogram-waterfall-ridges': drawSpectrogramWaterfallRidges,
  'phase-space-poincare-map': drawPhaseSpacePoincareMap,
  'polarimetric-stress-field': drawPolarimetricStressField,
  'isogonic-declination-lines': drawIsogonicDeclinationLines,
  'nautical-current-rose': drawNauticalCurrentRose,
  'seismic-fault-trace-map': drawSeismicFaultTraceMap,
  'glacier-crevasse-map': drawGlacierCrevasseMap,
  'soil-survey-polygons': drawSoilSurveyPolygons,
  'thin-section-birefringence': drawThinSectionBirefringence,
  'labradorite-schiller-flash': drawLabradoriteSchillerFlash,
  'travertine-pore-bands': drawTravertinePoreBands,
  'cracked-ice-floe': drawCrackedIceFloe,
  'mica-cleavage-flakes': drawMicaCleavageFlakes,
  'letterpress-debossed-type': drawLetterpressDebossedType,
  'woodcut-gouge-field': drawWoodcutGougeField,
  'cyanotype-blueprint-wash': drawCyanotypeBlueprintWash,
  'drypoint-burr-lines': drawDrypointBurrLines,
  'screenprint-ink-trap': drawScreenprintInkTrap,
  'breadboard-hole-matrix': drawBreadboardHoleMatrix,
  'bga-solder-ball-array': drawBgaSolderBallArray,
  'patch-panel-cable-loops': drawPatchPanelCableLoops,
  'fiber-optic-strand-bundle': drawFiberOpticStrandBundle,
  'switch-matrix-crosspoints': drawSwitchMatrixCrosspoints,
  'kanizsa-triangle-field': drawKanizsaTriangleField,
  'bezold-effect-bars': drawBezoldEffectBars,
  'mach-band-steps': drawMachBandSteps,
  'impossible-fork-tiles': drawImpossibleForkTiles,
  'schroeder-staircase-grid': drawSchroederStaircaseGrid,
};

function fg(state: DrawState, index: number, alpha = 1): string {
  const color = state.fgColors[((index % state.fgColors.length) + state.fgColors.length) % state.fgColors.length];
  return alpha >= 1 ? color : withAlpha(color, alpha);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mixHex(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  return rgbToHex(mix(ar, br, t), mix(ag, bg, t), mix(ab, bb, t));
}

function cellSize(state: DrawState, divisions = 8): number {
  return Math.max(16, Math.max(state.width, state.height) / divisions / state.granularity);
}

function fillCircle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.1, r), 0, TAU);
  ctx.fill();
}

function strokeCircle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.1, r), 0, TAU);
  ctx.stroke();
}

function line(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function polygon(ctx: CanvasRenderingContext2D, points: Array<[number, number]>, close = true): void {
  if (points.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
  if (close) ctx.closePath();
}

function regularPoints(cx: number, cy: number, r: number, count: number, phase = -Math.PI / 2): Array<[number, number]> {
  return Array.from({ length: count }, (_, i) => {
    const a = phase + (i / count) * TAU;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  });
}

function grid(state: DrawState, divisions: number): { cell: number; cols: number; rows: number; ox: number; oy: number } {
  const cell = cellSize(state, divisions);
  const { ox, oy } = centeredGridOrigin(state.width, state.height, cell);
  return {
    cell,
    cols: Math.ceil(state.width / cell) + 4,
    rows: Math.ceil(state.height / cell) + 4,
    ox,
    oy,
  };
}

function drawTernaryCompositionPlot(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const g = grid(state, 3.7 * state.detail);
  ctx.lineCap = 'round';
  for (let row = -2; row < g.rows; row++) {
    for (let col = -2; col < g.cols; col++) {
      const cx = col * g.cell + g.ox + g.cell / 2;
      const cy = row * g.cell + g.oy + g.cell / 2;
      if (cx < -g.cell || cx > width + g.cell || cy < -g.cell || cy > height + g.cell) continue;
      const r = g.cell * 0.42;
      const pts = regularPoints(cx, cy + r * 0.12, r, 3);
      ctx.strokeStyle = fg(state, col + row, 0.55);
      ctx.lineWidth = state.lineWeight;
      polygon(ctx, pts);
      ctx.stroke();
      for (let k = 1; k <= 4; k++) {
        const t = k / 5;
        for (let e = 0; e < 3; e++) {
          const a = pts[e];
          const b = pts[(e + 1) % 3];
          const c = pts[(e + 2) % 3];
          const p1: [number, number] = [mix(a[0], b[0], t), mix(a[1], b[1], t)];
          const p2: [number, number] = [mix(a[0], c[0], t), mix(a[1], c[1], t)];
          ctx.strokeStyle = fg(state, k + e, 0.14);
          line(ctx, p1[0], p1[1], p2[0], p2[1]);
        }
      }
      for (let p = 0; p < 8; p++) {
        const a = rand();
        const b = rand() * (1 - a);
        const c = 1 - a - b;
        const x = pts[0][0] * a + pts[1][0] * b + pts[2][0] * c;
        const y = pts[0][1] * a + pts[1][1] * b + pts[2][1] * c;
        ctx.fillStyle = fg(state, p + col, 0.85);
        fillCircle(ctx, x, y, Math.max(1.2, g.cell * 0.018));
      }
    }
  }
}

function drawSmithChartImpedanceGrid(state: DrawState): void {
  const { ctx, width, height } = state;
  const g = grid(state, 4.2 * state.detail);
  ctx.lineCap = 'round';
  for (let row = -2; row < g.rows; row++) {
    for (let col = -2; col < g.cols; col++) {
      const cx = col * g.cell + g.ox + g.cell / 2;
      const cy = row * g.cell + g.oy + g.cell / 2;
      if (cx < -g.cell || cx > width + g.cell || cy < -g.cell || cy > height + g.cell) continue;
      const r = g.cell * 0.38;
      ctx.strokeStyle = fg(state, row + col, 0.55);
      ctx.lineWidth = state.lineWeight;
      strokeCircle(ctx, cx, cy, r);
      ctx.lineWidth = Math.max(0.45, state.lineWeight * 0.65);
      for (let k = 1; k <= 4; k++) {
        const rr = r * k / 5;
        ctx.strokeStyle = fg(state, k, 0.16);
        ctx.beginPath();
        ctx.arc(cx + r - rr, cy, rr, Math.PI * 0.5, Math.PI * 1.5);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx - r + rr, cy, rr, -Math.PI * 0.5, Math.PI * 0.5);
        ctx.stroke();
      }
      for (let k = -3; k <= 3; k++) {
        if (k === 0) continue;
        const off = (k / 3) * r * 0.72;
        ctx.strokeStyle = fg(state, 4 + k, 0.2);
        ctx.beginPath();
        ctx.ellipse(cx, cy + off, r * 0.92, r * 0.24, 0, 0, TAU);
        ctx.stroke();
      }
      ctx.strokeStyle = fg(state, 6, 0.5);
      line(ctx, cx - r, cy, cx + r, cy);
      line(ctx, cx, cy - r, cx, cy + r);
    }
  }
}

function drawSpectrogramWaterfallRidges(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const rows = Math.max(14, Math.round(18 * state.detail * state.granularity));
  const cols = 72;
  const rowH = height / rows;
  ctx.lineCap = 'round';
  for (let row = 0; row < rows; row++) {
    const baseY = (row + 0.8) * rowH;
    const phase = rand() * TAU;
    const amp = rowH * (0.22 + rand() * 0.55) * state.intensity;
    const baseColor = fg(state, row);
    ctx.fillStyle = withAlpha(baseColor, 0.16);
    ctx.strokeStyle = withAlpha(baseColor, 0.32 + 0.42 * (row / rows));
    ctx.lineWidth = Math.max(0.5, state.lineWeight);
    ctx.beginPath();
    ctx.moveTo(0, baseY);
    for (let c = 0; c <= cols; c++) {
      const t = c / cols;
      const ridge =
        Math.sin(t * TAU * (2 + (row % 5)) + phase) * 0.42 +
        Math.sin(t * TAU * (7 + (row % 3)) - phase * 0.7) * 0.28 +
        Math.max(0, 1 - Math.abs(t - (0.25 + 0.5 * rand())) * 6) * 0.35;
      const x = t * width;
      const y = baseY - ridge * amp;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.lineTo(width, baseY + rowH * 0.4);
    ctx.lineTo(0, baseY + rowH * 0.4);
    ctx.closePath();
    ctx.fill();
  }
}

function drawPhaseSpacePoincareMap(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const spacing = cellSize(state, 13 * state.detail);
  const { ox, oy } = centeredGridOrigin(width, height, spacing);
  const cols = Math.ceil(width / spacing) + 4;
  const rows = Math.ceil(height / spacing) + 4;
  ctx.lineCap = 'round';
  for (let row = -2; row < rows; row++) {
    for (let col = -2; col < cols; col++) {
      const x = col * spacing + ox;
      const y = row * spacing + oy;
      const dx = x - width / 2;
      const dy = y - height / 2;
      const a = Math.atan2(dy, dx) + Math.PI / 2 + Math.sin((x + y) / spacing) * 0.7;
      const len = spacing * 0.32;
      ctx.strokeStyle = fg(state, row + col, 0.22);
      ctx.lineWidth = Math.max(0.35, state.lineWeight * 0.55);
      line(ctx, x - Math.cos(a) * len, y - Math.sin(a) * len, x + Math.cos(a) * len, y + Math.sin(a) * len);
    }
  }
  for (let orbit = 0; orbit < 7; orbit++) {
    const cx = width * (0.2 + rand() * 0.6);
    const cy = height * (0.2 + rand() * 0.6);
    const rx = width * (0.08 + rand() * 0.18);
    const ry = height * (0.04 + rand() * 0.14);
    const phase = rand() * TAU;
    ctx.strokeStyle = fg(state, orbit + 2, 0.6);
    ctx.lineWidth = Math.max(0.7, state.lineWeight);
    ctx.beginPath();
    for (let i = 0; i <= 120; i++) {
      const t = i / 120 * TAU * (1.2 + orbit * 0.2) + phase;
      const x = cx + Math.cos(t) * rx * (0.75 + 0.25 * Math.sin(t * 3));
      const y = cy + Math.sin(t * 1.7) * ry;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    for (let p = 0; p < 16; p++) {
      const t = p / 16 * TAU + phase;
      ctx.fillStyle = fg(state, orbit + p, 0.85);
      fillCircle(ctx, cx + Math.cos(t) * rx, cy + Math.sin(t * 1.7) * ry, Math.max(1.2, spacing * 0.045));
    }
  }
}

function drawPolarimetricStressField(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const centers = Math.max(5, Math.round(6 * state.detail * state.granularity));
  ctx.lineCap = 'round';
  for (let i = 0; i < centers; i++) {
    const cx = rand() * width;
    const cy = rand() * height;
    const baseR = Math.min(width, height) * (0.08 + rand() * 0.2);
    const rot = rand() * TAU;
    for (let band = 0; band < 9; band++) {
      ctx.strokeStyle = fg(state, i + band, 0.16 + band * 0.055);
      ctx.lineWidth = Math.max(0.8, state.lineWeight * (1 + band * 0.12));
      ctx.beginPath();
      ctx.ellipse(cx, cy, baseR * (band + 1) * 0.23, baseR * (band + 1) * 0.11, rot + band * 0.13, 0, TAU);
      ctx.stroke();
    }
  }
  const stripeH = Math.max(8, height / (20 * state.granularity));
  for (let y = -stripeH; y < height + stripeH; y += stripeH) {
    ctx.fillStyle = fg(state, Math.floor(y / stripeH), 0.045 * state.intensity);
    ctx.fillRect(0, y + Math.sin(y * 0.03) * stripeH, width, stripeH * 0.45);
  }
}

function drawIsogonicDeclinationLines(state: DrawState): void {
  const { ctx, width, height } = state;
  const lanes = Math.max(9, Math.round(12 * state.detail * state.granularity));
  ctx.lineCap = 'round';
  for (let i = -2; i <= lanes + 2; i++) {
    const x0 = (i / lanes) * width;
    ctx.strokeStyle = fg(state, i, 0.42);
    ctx.lineWidth = Math.max(0.6, state.lineWeight);
    ctx.beginPath();
    for (let s = 0; s <= 80; s++) {
      const t = s / 80;
      const y = t * height;
      const x = x0 + Math.sin(t * TAU * 1.5 + i * 0.6) * width * 0.08;
      if (s === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    for (let a = 0; a < 3; a++) {
      const t = (a + 0.25) / 3;
      const y = t * height;
      const x = x0 + Math.sin(t * TAU * 1.5 + i * 0.6) * width * 0.08;
      drawArrow(ctx, x, y, -Math.PI / 2 + Math.sin(i) * 0.3, Math.min(width, height) * 0.025, fg(state, i + a, 0.62));
    }
  }
}

function drawArrow(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, len: number, color: string): void {
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x - Math.cos(angle) * len * 0.55, y - Math.sin(angle) * len * 0.55);
  ctx.lineTo(x + Math.cos(angle) * len * 0.55, y + Math.sin(angle) * len * 0.55);
  ctx.stroke();
  const tipX = x + Math.cos(angle) * len * 0.55;
  const tipY = y + Math.sin(angle) * len * 0.55;
  polygon(ctx, [
    [tipX, tipY],
    [tipX - Math.cos(angle - 0.55) * len * 0.28, tipY - Math.sin(angle - 0.55) * len * 0.28],
    [tipX - Math.cos(angle + 0.55) * len * 0.28, tipY - Math.sin(angle + 0.55) * len * 0.28],
  ]);
  ctx.fill();
}

function drawNauticalCurrentRose(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const g = grid(state, 4 * state.detail);
  for (let row = -2; row < g.rows; row++) {
    for (let col = -2; col < g.cols; col++) {
      const cx = col * g.cell + g.ox + g.cell / 2;
      const cy = row * g.cell + g.oy + g.cell / 2;
      if (cx < -g.cell || cx > width + g.cell || cy < -g.cell || cy > height + g.cell) continue;
      const r = g.cell * 0.32;
      ctx.strokeStyle = fg(state, row + col, 0.24);
      ctx.lineWidth = Math.max(0.5, state.lineWeight * 0.65);
      strokeCircle(ctx, cx, cy, r);
      for (let k = 0; k < 16; k++) {
        const a = k / 16 * TAU;
        const long = k % 4 === 0 ? 1 : 0.72;
        line(ctx, cx, cy, cx + Math.cos(a) * r * long, cy + Math.sin(a) * r * long);
      }
      const flowA = rand() * TAU;
      ctx.lineWidth = Math.max(1, state.lineWeight * 1.5);
      drawArrow(ctx, cx, cy, flowA, r * 1.35, fg(state, col + 3, 0.82));
      for (let w = -2; w <= 2; w++) {
        ctx.strokeStyle = fg(state, w + row, 0.18);
        ctx.beginPath();
        for (let s = 0; s <= 24; s++) {
          const t = s / 24;
          const x = cx - r + t * r * 2;
          const y = cy + w * r * 0.18 + Math.sin(t * TAU * 2 + flowA) * r * 0.06;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  }
}

function drawSeismicFaultTraceMap(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const bands = Math.max(8, Math.round(9 * state.detail * state.granularity));
  const bandH = height / bands;
  for (let b = 0; b < bands; b++) {
    ctx.fillStyle = fg(state, b, 0.08 + (b % 2) * 0.06);
    ctx.fillRect(0, b * bandH, width, bandH + 1);
  }
  const faults = Math.max(5, Math.round(5 * state.detail));
  for (let f = 0; f < faults; f++) {
    const x0 = rand() * width;
    const tilt = (rand() - 0.5) * width * 0.45;
    ctx.strokeStyle = fg(state, f + 2, 0.75);
    ctx.lineWidth = Math.max(1, state.lineWeight * 1.5);
    ctx.setLineDash(f % 2 === 0 ? [] : [8, 6]);
    ctx.beginPath();
    for (let s = 0; s <= 50; s++) {
      const t = s / 50;
      const x = x0 + tilt * (t - 0.5) + Math.sin(t * TAU * 3 + f) * 16;
      const y = t * height;
      if (s === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    for (let p = 0; p < 14; p++) {
      const t = rand();
      const x = x0 + tilt * (t - 0.5) + Math.sin(t * TAU * 3 + f) * 16 + (rand() - 0.5) * 28;
      const y = t * height + (rand() - 0.5) * 28;
      ctx.fillStyle = fg(state, f + p, 0.55);
      fillCircle(ctx, x, y, Math.max(1.2, state.lineWeight * (1 + rand() * 1.8)));
    }
  }
}

function drawGlacierCrevasseMap(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const flowLines = Math.max(10, Math.round(12 * state.detail * state.granularity));
  ctx.lineCap = 'round';
  for (let i = 0; i < flowLines; i++) {
    const y0 = (i / flowLines) * height;
    ctx.strokeStyle = fg(state, i, 0.12);
    ctx.lineWidth = Math.max(0.4, state.lineWeight * 0.5);
    ctx.beginPath();
    for (let s = 0; s <= 60; s++) {
      const t = s / 60;
      const x = t * width;
      const y = y0 + Math.sin(t * TAU * 2 + i) * height * 0.025;
      if (s === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const cracks = Math.max(18, Math.round(20 * state.detail * state.granularity));
  for (let c = 0; c < cracks; c++) {
    const x = rand() * width;
    const y = rand() * height;
    const len = Math.min(width, height) * (0.05 + rand() * 0.16);
    const angle = -Math.PI / 3 + rand() * Math.PI * 0.7;
    ctx.strokeStyle = fg(state, c + 2, 0.58);
    ctx.lineWidth = Math.max(0.7, state.lineWeight * (0.7 + rand()));
    jaggedLine(ctx, x, y, len, angle, 5, rand);
    ctx.strokeStyle = fg(state, c + 5, 0.2);
    jaggedLine(ctx, x + 3, y + 3, len * 0.7, angle + 0.25, 4, rand);
  }
}

function jaggedLine(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  len: number,
  angle: number,
  segments: number,
  rand: () => number,
): void {
  ctx.beginPath();
  ctx.moveTo(x, y);
  for (let i = 1; i <= segments; i++) {
    const t = i / segments;
    const side = (rand() - 0.5) * len * 0.18;
    const px = x + Math.cos(angle) * len * t + Math.cos(angle + Math.PI / 2) * side;
    const py = y + Math.sin(angle) * len * t + Math.sin(angle + Math.PI / 2) * side;
    ctx.lineTo(px, py);
  }
  ctx.stroke();
}

function drawSoilSurveyPolygons(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const g = grid(state, 5.2 * state.detail);
  ctx.lineJoin = 'round';
  for (let row = -2; row < g.rows; row++) {
    for (let col = -2; col < g.cols; col++) {
      const x = col * g.cell + g.ox;
      const y = row * g.cell + g.oy;
      if (x < -g.cell || x > width + g.cell || y < -g.cell || y > height + g.cell) continue;
      const pad = g.cell * 0.12;
      const pts: Array<[number, number]> = [
        [x + pad + rand() * pad, y + pad + rand() * pad],
        [x + g.cell - pad + rand() * pad, y + pad + rand() * pad],
        [x + g.cell - pad + rand() * pad, y + g.cell - pad + rand() * pad],
        [x + pad + rand() * pad, y + g.cell - pad + rand() * pad],
      ];
      ctx.fillStyle = fg(state, row + col, 0.16 + 0.08 * ((row + col) & 1));
      polygon(ctx, pts);
      ctx.fill();
      ctx.strokeStyle = fg(state, row - col, 0.46);
      ctx.lineWidth = Math.max(0.5, state.lineWeight);
      ctx.stroke();
      ctx.fillStyle = fg(state, row + 4, 0.45);
      for (let p = 0; p < 6; p++) fillCircle(ctx, x + rand() * g.cell, y + rand() * g.cell, Math.max(0.7, g.cell * 0.008));
    }
  }
}

function drawThinSectionBirefringence(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const g = grid(state, 5 * state.detail);
  for (let row = -2; row < g.rows; row++) {
    for (let col = -2; col < g.cols; col++) {
      const cx = col * g.cell + g.ox + g.cell / 2;
      const cy = row * g.cell + g.oy + g.cell / 2;
      if (cx < -g.cell || cx > width + g.cell || cy < -g.cell || cy > height + g.cell) continue;
      const sides = 5 + Math.floor(rand() * 3);
      const rot = rand() * TAU;
      const pts = regularPoints(cx, cy, g.cell * (0.42 + rand() * 0.1), sides, rot);
      const c1 = fg(state, col + row);
      const c2 = fg(state, col - row + 3);
      ctx.fillStyle = withAlpha(mixHex(c1, c2, 0.45), 0.42);
      polygon(ctx, pts);
      ctx.fill();
      ctx.strokeStyle = fg(state, sides, 0.5);
      ctx.lineWidth = Math.max(0.55, state.lineWeight);
      ctx.stroke();
      ctx.strokeStyle = fg(state, sides + 2, 0.28);
      ctx.lineWidth = Math.max(0.35, state.lineWeight * 0.45);
      for (let k = -2; k <= 2; k++) {
        line(ctx, cx - g.cell * 0.35, cy + k * g.cell * 0.08, cx + g.cell * 0.35, cy - k * g.cell * 0.08);
      }
    }
  }
}

function drawLabradoriteSchillerFlash(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const bands = Math.max(12, Math.round(16 * state.detail * state.granularity));
  for (let b = 0; b < bands; b++) {
    const y = (b / bands) * height;
    const h = height / bands * (0.8 + rand() * 0.7);
    ctx.fillStyle = withAlpha(darken(fg(state, b), 0.35), 0.18);
    ctx.fillRect(0, y, width, h);
  }
  for (let i = 0; i < 18 * state.detail; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const len = Math.min(width, height) * (0.18 + rand() * 0.45);
    const w = Math.max(4, state.lineWeight * (4 + rand() * 10));
    const a = -0.55 + rand() * 0.4;
    const grad = ctx.createLinearGradient(x - Math.cos(a) * len, y - Math.sin(a) * len, x + Math.cos(a) * len, y + Math.sin(a) * len);
    grad.addColorStop(0, withAlpha(fg(state, i), 0));
    grad.addColorStop(0.5, withAlpha(lighten(fg(state, i + 2), 0.35), 0.45 * state.intensity));
    grad.addColorStop(1, withAlpha(fg(state, i + 4), 0));
    ctx.strokeStyle = grad;
    ctx.lineWidth = w;
    line(ctx, x - Math.cos(a) * len, y - Math.sin(a) * len, x + Math.cos(a) * len, y + Math.sin(a) * len);
  }
}

function drawTravertinePoreBands(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const bands = Math.max(9, Math.round(10 * state.detail * state.granularity));
  const bandH = height / bands;
  for (let b = 0; b < bands; b++) {
    ctx.fillStyle = fg(state, b, 0.14 + (b % 2) * 0.08);
    ctx.fillRect(0, b * bandH, width, bandH + 1);
    ctx.strokeStyle = fg(state, b + 2, 0.28);
    ctx.lineWidth = Math.max(0.5, state.lineWeight * 0.6);
    ctx.beginPath();
    for (let s = 0; s <= 80; s++) {
      const t = s / 80;
      const x = t * width;
      const y = b * bandH + Math.sin(t * TAU * 2 + b) * bandH * 0.12;
      if (s === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const pores = Math.round((width * height) / 2600 * state.detail * state.granularity);
  for (let p = 0; p < pores; p++) {
    const r = 1 + rand() * Math.min(width, height) * 0.011;
    ctx.fillStyle = withAlpha(darken(fg(state, p), 0.2), 0.34);
    fillCircle(ctx, rand() * width, rand() * height, r);
  }
}

function drawCrackedIceFloe(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const g = grid(state, 4.5 * state.detail);
  for (let row = -2; row < g.rows; row++) {
    for (let col = -2; col < g.cols; col++) {
      const cx = col * g.cell + g.ox + g.cell / 2;
      const cy = row * g.cell + g.oy + g.cell / 2;
      if (cx < -g.cell || cx > width + g.cell || cy < -g.cell || cy > height + g.cell) continue;
      const pts = regularPoints(cx, cy, g.cell * (0.34 + rand() * 0.1), 6 + Math.floor(rand() * 3), rand() * TAU)
        .map(([x, y]) => [x + (rand() - 0.5) * g.cell * 0.16, y + (rand() - 0.5) * g.cell * 0.16] as [number, number]);
      ctx.fillStyle = fg(state, row + col, 0.12);
      polygon(ctx, pts);
      ctx.fill();
      ctx.strokeStyle = fg(state, row - col, 0.55);
      ctx.lineWidth = Math.max(0.7, state.lineWeight);
      ctx.stroke();
    }
  }
  for (let c = 0; c < 22 * state.detail; c++) {
    ctx.strokeStyle = fg(state, c + 3, 0.3);
    ctx.lineWidth = Math.max(0.5, state.lineWeight * 0.65);
    jaggedLine(ctx, rand() * width, rand() * height, Math.min(width, height) * (0.08 + rand() * 0.22), rand() * TAU, 4, rand);
  }
}

function drawMicaCleavageFlakes(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const flakes = Math.max(28, Math.round(32 * state.detail * state.granularity));
  for (let i = 0; i < flakes; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const w = Math.min(width, height) * (0.04 + rand() * 0.12);
    const h = w * (0.18 + rand() * 0.25);
    const a = -0.6 + rand() * 1.2;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    const pts: Array<[number, number]> = [[-w / 2, -h / 2], [w * 0.42, -h / 2], [w / 2, h / 2], [-w * 0.42, h / 2]];
    ctx.fillStyle = fg(state, i, 0.18 + rand() * 0.18);
    polygon(ctx, pts);
    ctx.fill();
    ctx.strokeStyle = fg(state, i + 2, 0.46);
    ctx.lineWidth = Math.max(0.45, state.lineWeight * 0.55);
    ctx.stroke();
    ctx.strokeStyle = fg(state, i + 4, 0.18);
    line(ctx, -w * 0.35, 0, w * 0.35, 0);
    ctx.restore();
  }
}

function drawLetterpressDebossedType(state: DrawState): void {
  const { ctx, width, height } = state;
  const g = grid(state, 7 * state.detail);
  const glyphs = ['A', 'R', 'G', '7', '&', 'K', 'M'];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `${Math.max(12, g.cell * 0.52)}px Georgia, serif`;
  for (let row = -2; row < g.rows; row++) {
    for (let col = -2; col < g.cols; col++) {
      const x = col * g.cell + g.ox + g.cell / 2;
      const y = row * g.cell + g.oy + g.cell / 2;
      if (x < -g.cell || x > width + g.cell || y < -g.cell || y > height + g.cell) continue;
      const glyph = glyphs[((row + col) % glyphs.length + glyphs.length) % glyphs.length];
      ctx.fillStyle = fg(state, row + col + 2, 0.22);
      ctx.fillText(glyph, x + state.lineWeight, y + state.lineWeight);
      ctx.fillStyle = withAlpha(lighten(state.bg, 0.18), 0.18);
      ctx.fillText(glyph, x - state.lineWeight, y - state.lineWeight);
      ctx.fillStyle = fg(state, row - col, 0.54);
      ctx.fillText(glyph, x, y);
    }
  }
}

function drawWoodcutGougeField(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const strokes = Math.round((width + height) * 0.16 * state.detail * state.granularity);
  ctx.lineCap = 'round';
  for (let i = 0; i < strokes; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const len = Math.min(width, height) * (0.03 + rand() * 0.12);
    const a = rand() * TAU;
    ctx.strokeStyle = fg(state, i, 0.3 + rand() * 0.35);
    ctx.lineWidth = Math.max(0.6, state.lineWeight * (0.5 + rand() * 1.6));
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + Math.cos(a + 0.5) * len * 0.5, y + Math.sin(a + 0.5) * len * 0.5, x + Math.cos(a) * len, y + Math.sin(a) * len);
    ctx.stroke();
  }
}

function drawCyanotypeBlueprintWash(state: DrawState): void {
  const { ctx, width, height } = state;
  const spacing = cellSize(state, 15 * state.detail);
  ctx.strokeStyle = fg(state, 0, 0.15);
  ctx.lineWidth = Math.max(0.35, state.lineWeight * 0.45);
  for (let x = 0; x <= width; x += spacing) line(ctx, x, 0, x, height);
  for (let y = 0; y <= height; y += spacing) line(ctx, 0, y, width, y);
  ctx.setLineDash([spacing * 0.25, spacing * 0.18]);
  ctx.strokeStyle = fg(state, 2, 0.52);
  ctx.lineWidth = Math.max(0.7, state.lineWeight);
  const count = Math.max(6, Math.round(7 * state.detail * state.granularity));
  for (let i = 0; i < count; i++) {
    const cx = width * (0.15 + ((i * 0.37) % 0.7));
    const cy = height * (0.12 + ((i * 0.23) % 0.76));
    strokeCircle(ctx, cx, cy, spacing * (1.4 + (i % 3) * 0.55));
    line(ctx, cx - spacing * 2, cy, cx + spacing * 2, cy);
    line(ctx, cx, cy - spacing * 2, cx, cy + spacing * 2);
  }
  ctx.setLineDash([]);
}

function drawDrypointBurrLines(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const linesCount = Math.max(24, Math.round(30 * state.detail * state.granularity));
  ctx.lineCap = 'round';
  for (let i = 0; i < linesCount; i++) {
    const y = rand() * height;
    const x0 = rand() * width * 0.2;
    const len = width * (0.45 + rand() * 0.6);
    ctx.strokeStyle = fg(state, i, 0.52);
    ctx.lineWidth = Math.max(0.45, state.lineWeight * 0.65);
    ctx.beginPath();
    ctx.moveTo(x0, y);
    for (let s = 1; s <= 24; s++) {
      const t = s / 24;
      ctx.lineTo(x0 + len * t, y + Math.sin(t * TAU * (1 + rand() * 2)) * 10 * state.intensity + (rand() - 0.5) * 4);
    }
    ctx.stroke();
    ctx.strokeStyle = fg(state, i + 3, 0.12);
    ctx.lineWidth *= 4;
    ctx.stroke();
  }
}

function drawScreenprintInkTrap(state: DrawState): void {
  const { ctx, width, height } = state;
  const g = grid(state, 7 * state.detail);
  for (let row = -2; row < g.rows; row++) {
    for (let col = -2; col < g.cols; col++) {
      const x = col * g.cell + g.ox;
      const y = row * g.cell + g.oy;
      if (x < -g.cell || x > width + g.cell || y < -g.cell || y > height + g.cell) continue;
      const pad = g.cell * 0.12;
      ctx.fillStyle = fg(state, row + col, 0.48);
      ctx.fillRect(x + pad, y + pad, g.cell * 0.62, g.cell * 0.62);
      ctx.fillStyle = fg(state, row - col + 2, 0.38);
      ctx.fillRect(x + g.cell * 0.32, y + g.cell * 0.32, g.cell * 0.58, g.cell * 0.58);
      ctx.fillStyle = withAlpha(state.bg, 0.24);
      const trap = g.cell * 0.16;
      ctx.fillRect(x + g.cell * 0.32 - trap / 2, y + g.cell * 0.32 - trap / 2, trap, trap);
      ctx.fillRect(x + g.cell * 0.76, y + g.cell * 0.76, trap, trap);
    }
  }
}

function drawBreadboardHoleMatrix(state: DrawState): void {
  const { ctx, width, height } = state;
  const spacing = cellSize(state, 18 * state.detail);
  const { ox, oy } = centeredGridOrigin(width, height, spacing);
  const cols = Math.ceil(width / spacing) + 4;
  const rows = Math.ceil(height / spacing) + 4;
  ctx.strokeStyle = fg(state, 0, 0.18);
  ctx.lineWidth = Math.max(0.45, state.lineWeight * 0.5);
  for (let row = -2; row < rows; row++) {
    for (let col = -2; col < cols; col++) {
      const x = col * spacing + ox;
      const y = row * spacing + oy;
      if (x < -spacing || x > width + spacing || y < -spacing || y > height + spacing) continue;
      ctx.fillStyle = fg(state, col % 5 === 0 ? 2 : row, 0.38);
      fillCircle(ctx, x, y, spacing * 0.18);
      ctx.strokeStyle = withAlpha(darken(fg(state, col + row), 0.35), 0.4);
      strokeCircle(ctx, x, y, spacing * 0.2);
    }
  }
  for (let y = oy; y < height; y += spacing * 5) {
    ctx.strokeStyle = fg(state, Math.round(y / spacing), 0.42);
    ctx.lineWidth = Math.max(1, state.lineWeight * 1.2);
    line(ctx, 0, y, width, y);
  }
}

function drawBgaSolderBallArray(state: DrawState): void {
  const { ctx, width, height } = state;
  const spacing = cellSize(state, 15 * state.detail);
  const { ox, oy } = centeredGridOrigin(width, height, spacing);
  const cols = Math.ceil(width / spacing) + 4;
  const rows = Math.ceil(height / spacing) + 4;
  for (let row = -2; row < rows; row++) {
    for (let col = -2; col < cols; col++) {
      const x = col * spacing + ox;
      const y = row * spacing + oy;
      if (x < -spacing || x > width + spacing || y < -spacing || y > height + spacing) continue;
      const r = spacing * 0.27;
      const grad = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.05, x, y, r);
      grad.addColorStop(0, withAlpha(lighten(fg(state, row + col), 0.5), 0.85));
      grad.addColorStop(1, withAlpha(darken(fg(state, row + col + 2), 0.25), 0.58));
      ctx.fillStyle = grad;
      fillCircle(ctx, x, y, r);
      if ((row + col) % 4 === 0) {
        ctx.strokeStyle = fg(state, row, 0.28);
        ctx.lineWidth = Math.max(0.5, state.lineWeight * 0.45);
        line(ctx, x, y, x + spacing * 0.72, y + spacing * 0.72);
      }
    }
  }
}

function drawPatchPanelCableLoops(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const rows = Math.max(5, Math.round(6 * state.detail * state.granularity));
  const ports = Math.max(8, Math.round(10 * state.detail));
  const rowH = height / rows;
  ctx.lineCap = 'round';
  for (let row = 0; row < rows; row++) {
    const y = row * rowH + rowH * 0.5;
    for (let p = 0; p < ports; p++) {
      const x = (p + 0.5) * width / ports;
      ctx.fillStyle = fg(state, row + p, 0.42);
      ctx.fillRect(x - rowH * 0.12, y - rowH * 0.12, rowH * 0.24, rowH * 0.24);
    }
  }
  for (let c = 0; c < rows * 2; c++) {
    const x1 = rand() * width;
    const x2 = rand() * width;
    const y1 = (Math.floor(rand() * rows) + 0.5) * rowH;
    const y2 = (Math.floor(rand() * rows) + 0.5) * rowH;
    ctx.strokeStyle = fg(state, c, 0.52);
    ctx.lineWidth = Math.max(1, state.lineWeight * (1.2 + rand()));
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.bezierCurveTo(x1, (y1 + y2) / 2, x2, (y1 + y2) / 2, x2, y2);
    ctx.stroke();
  }
}

function drawFiberOpticStrandBundle(state: DrawState): void {
  const { ctx, width, height, rand } = state;
  const strands = Math.max(32, Math.round(36 * state.detail * state.granularity));
  ctx.lineCap = 'round';
  for (let s = 0; s < strands; s++) {
    const startX = width * (0.1 + rand() * 0.2);
    const endX = width * (0.7 + rand() * 0.25);
    const startY = rand() * height;
    const endY = rand() * height;
    ctx.strokeStyle = fg(state, s, 0.22);
    ctx.lineWidth = Math.max(0.5, state.lineWeight * 0.55);
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.bezierCurveTo(width * 0.35, startY + (rand() - 0.5) * height * 0.5, width * 0.6, endY + (rand() - 0.5) * height * 0.5, endX, endY);
    ctx.stroke();
    ctx.fillStyle = fg(state, s + 2, 0.78);
    fillCircle(ctx, endX, endY, Math.max(1.2, state.lineWeight * 1.5));
  }
}

function drawSwitchMatrixCrosspoints(state: DrawState): void {
  const { ctx, width, height } = state;
  const spacing = cellSize(state, 13 * state.detail);
  const { ox, oy } = centeredGridOrigin(width, height, spacing);
  ctx.strokeStyle = fg(state, 0, 0.2);
  ctx.lineWidth = Math.max(0.5, state.lineWeight * 0.55);
  for (let x = ox - spacing * 2; x < width + spacing * 2; x += spacing) line(ctx, x, 0, x, height);
  for (let y = oy - spacing * 2; y < height + spacing * 2; y += spacing) line(ctx, 0, y, width, y);
  let idx = 0;
  for (let y = oy - spacing; y < height + spacing; y += spacing) {
    for (let x = ox - spacing; x < width + spacing; x += spacing) {
      if (idx % 3 === 0) {
        ctx.strokeStyle = fg(state, idx, 0.62);
        ctx.lineWidth = Math.max(0.8, state.lineWeight);
        strokeCircle(ctx, x, y, spacing * 0.16);
        line(ctx, x - spacing * 0.22, y, x + spacing * 0.22, y);
      } else if (idx % 5 === 0) {
        ctx.fillStyle = fg(state, idx, 0.5);
        fillCircle(ctx, x, y, spacing * 0.13);
      }
      idx++;
    }
  }
}

function drawKanizsaTriangleField(state: DrawState): void {
  const { ctx, width, height } = state;
  const g = grid(state, 4.5 * state.detail);
  for (let row = -2; row < g.rows; row++) {
    for (let col = -2; col < g.cols; col++) {
      const cx = col * g.cell + g.ox + g.cell / 2;
      const cy = row * g.cell + g.oy + g.cell / 2;
      if (cx < -g.cell || cx > width + g.cell || cy < -g.cell || cy > height + g.cell) continue;
      const r = g.cell * 0.17;
      const tri = regularPoints(cx, cy, g.cell * 0.33, 3, -Math.PI / 2);
      ctx.fillStyle = fg(state, row + col, 0.72);
      for (const [x, y] of tri) {
        fillCircle(ctx, x, y, r);
        ctx.fillStyle = withAlpha(state.bg, 0.9);
        polygon(ctx, [[x, y], [mix(x, cx, 0.9), mix(y, cy, 0.9)], [x + (cy - y) * 0.6, y - (cx - x) * 0.6]]);
        ctx.fill();
        ctx.fillStyle = fg(state, row + col, 0.72);
      }
    }
  }
}

function drawBezoldEffectBars(state: DrawState): void {
  const { ctx, width, height } = state;
  const rows = Math.max(8, Math.round(9 * state.detail * state.granularity));
  const rowH = height / rows;
  const common = fg(state, 0);
  for (let row = 0; row < rows; row++) {
    ctx.fillStyle = fg(state, row % 2 === 0 ? 2 : 4, 0.42);
    ctx.fillRect(0, row * rowH, width, rowH + 1);
    ctx.fillStyle = common;
    const barW = width / 9;
    for (let b = 0; b < 9; b += 2) {
      ctx.fillRect(b * barW + barW * 0.2, row * rowH + rowH * 0.23, barW * 0.55, rowH * 0.54);
    }
    ctx.strokeStyle = fg(state, row, 0.28);
    ctx.lineWidth = Math.max(0.5, state.lineWeight);
    line(ctx, 0, row * rowH, width, row * rowH);
  }
}

function drawMachBandSteps(state: DrawState): void {
  const { ctx, width, height } = state;
  const steps = Math.max(8, Math.round(9 * state.detail * state.granularity));
  const stepW = width / steps;
  for (let s = 0; s < steps; s++) {
    const t = s / Math.max(1, steps - 1);
    ctx.fillStyle = withAlpha(mixHex(fg(state, 0), fg(state, 4), t), 0.52);
    ctx.fillRect(s * stepW, 0, stepW + 1, height);
    ctx.fillStyle = withAlpha(lighten(fg(state, 1), 0.35), 0.12);
    ctx.fillRect(s * stepW, 0, Math.max(1, stepW * 0.12), height);
    ctx.fillStyle = withAlpha(darken(fg(state, 2), 0.3), 0.12);
    ctx.fillRect((s + 1) * stepW - Math.max(1, stepW * 0.12), 0, Math.max(1, stepW * 0.12), height);
  }
}

function drawImpossibleForkTiles(state: DrawState): void {
  const { ctx, width, height } = state;
  const g = grid(state, 5.5 * state.detail);
  ctx.lineCap = 'round';
  for (let row = -2; row < g.rows; row++) {
    for (let col = -2; col < g.cols; col++) {
      const x = col * g.cell + g.ox;
      const y = row * g.cell + g.oy;
      if (x < -g.cell || x > width + g.cell || y < -g.cell || y > height + g.cell) continue;
      const w = g.cell * 0.62;
      const h = g.cell * 0.44;
      ctx.strokeStyle = fg(state, row + col, 0.72);
      ctx.lineWidth = Math.max(1.4, state.lineWeight * 1.8);
      line(ctx, x + g.cell * 0.18, y + g.cell * 0.32, x + g.cell * 0.72, y + g.cell * 0.32);
      line(ctx, x + g.cell * 0.18, y + g.cell * 0.5, x + g.cell * 0.72, y + g.cell * 0.5);
      line(ctx, x + g.cell * 0.18, y + g.cell * 0.68, x + g.cell * 0.72, y + g.cell * 0.68);
      ctx.strokeStyle = fg(state, row - col + 3, 0.52);
      line(ctx, x + g.cell * 0.72, y + g.cell * 0.32, x + g.cell * 0.9, y + g.cell * 0.5);
      line(ctx, x + g.cell * 0.72, y + g.cell * 0.68, x + g.cell * 0.9, y + g.cell * 0.5);
      ctx.strokeRect(x + g.cell * 0.12, y + g.cell * 0.24, w * 0.25, h);
    }
  }
}

function drawSchroederStaircaseGrid(state: DrawState): void {
  const { ctx, width, height } = state;
  const g = grid(state, 6 * state.detail);
  for (let row = -2; row < g.rows; row++) {
    for (let col = -2; col < g.cols; col++) {
      const x = col * g.cell + g.ox;
      const y = row * g.cell + g.oy;
      if (x < -g.cell || x > width + g.cell || y < -g.cell || y > height + g.cell) continue;
      const step = g.cell / 4;
      for (let s = 0; s < 4; s++) {
        const px = x + s * step;
        const py = y + g.cell * 0.72 - s * step * 0.42;
        const pts: Array<[number, number]> = [
          [px, py],
          [px + step, py - step * 0.36],
          [px + step, py + step * 0.24],
          [px, py + step * 0.6],
        ];
        ctx.fillStyle = fg(state, row + col + s, 0.2 + s * 0.08);
        polygon(ctx, pts);
        ctx.fill();
        ctx.strokeStyle = fg(state, row - col + s, 0.44);
        ctx.lineWidth = Math.max(0.45, state.lineWeight * 0.65);
        ctx.stroke();
      }
    }
  }
}
