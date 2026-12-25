/**
 * iso-tower-city.ts — isometric skyline of stacked towers with window lights
 * cycling brightness.
 *
 * Batch 32 (iso extruded fields) — sub pgen#2641 of epic pgen#2637.
 *
 * A 2:1 isometric grid of extruded towers at seeded (deterministic-from-index)
 * heights, drawn back-to-front (painter's order by row+col) with top rhombus
 * (lightest), left face (mid), right face (darkest) — three brightnesses of one
 * palette colour, as voxel-iso-blocks shades cubes. The left/right faces carry a
 * grid of WINDOWS whose lights cycle brightness on `cyclePhase`: each window's
 * lit level = sin(cyclePhase + windowHash), so the city twinkles.
 *
 * Motion (window-light brightness, NOT geometry) comes from the modulatable
 * `cyclePhase`; the shader contains NO time math — cyclePhase is host-resolved.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, getRole, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'iso-tower-city';

const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Structural sliders (seedRandomize:false ⇒ 0 PRNG draws, not modulatable) ──
  // Grid divisions across the canvas long edge at granularity=1. Default 11 ≡ old
  // BASE_DIVISIONS. Folded with granularity into u_divisions.
  {
    type: 'slider',
    key: 'gridDensity',
    label: 'Grid Density',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 11,
  },
  // Max tower height in cube units. Default 6 ≡ old MAX_TOWER. Integer (step:1)
  // so the hashed height floor(h * maxTower) stays an exact integer for parity.
  {
    type: 'slider',
    key: 'maxTower',
    label: 'Max Tower Height',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  // Window light intensity — how bright lit windows glow over the face shade.
  {
    type: 'slider',
    key: 'lightIntensity',
    label: 'Window Light',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  // ── Motion carrier ── default MUST be 0. Shader contains NO time math.
  {
    type: 'slider',
    key: 'cyclePhase',
    label: 'Cycle Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  cyclePhase: {
    paramKey: 'cyclePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full 2π twinkle cycle per 4s loop — seamless
  },
};

// scheme-mode: semantic — bg + per-tower colour (3 face shades) from fg pool
export const isoTowerCity: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Iso Tower City',
  description: 'An isometric skyline of towers whose window lights twinkle in a brightness cycle',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': bounded per-pixel neighbour scan (~6 cells) + window grid math.
  perfScore: {
    reference: { isolated_p75_ms: 7.0, composite_4_p75_ms: 14.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./iso-tower-city.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gridDensity = getParam(options, paramDefs, 'gridDensity');
      const maxTower = getParam(options, paramDefs, 'maxTower');
      const lightIntensity = getParam(options, paramDefs, 'lightIntensity');
      const cyclePhase = getParam(options, paramDefs, 'cyclePhase');
      return {
        u_divisions: gridDensity * granularity, // gridDensity + granularity folded here
        u_maxTower: maxTower,
        u_lightIntensity: lightIntensity,
        u_cyclePhase: cyclePhase,
      };
    },
  },

  // ── CPU generate() ── mirrors the shader STATIC branch (painter's order).
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDensity = getParam(options, paramDefs, 'gridDensity');
    const maxTower = getParam(options, paramDefs, 'maxTower');
    const lightIntensity = getParam(options, paramDefs, 'lightIntensity');
    const cyclePhase = getParam(options, paramDefs, 'cyclePhase');

    const divisions = gridDensity * granularity;

    const bg = getRole(colorScheme, 'bg');
    const fg = colorScheme.palette.slice(1);

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const tw = Math.max(width, height) / divisions;
    const halfW = tw;
    const halfH = tw / 2;
    const cubeH = tw;

    const cols = Math.ceil(width / halfW) + Math.ceil(divisions) + 6;
    const rows = Math.ceil((height + maxTower * cubeH) / halfH) + Math.ceil(divisions) + 6;

    const originX = width / 2 - halfW;
    const originY = -cubeH * maxTower;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const sx = originX + (c - r) * halfW;
        const baseY = originY + (c + r) * halfH;
        if (sx < -halfW * 2 || sx > width + halfW * 2) continue;
        if (baseY < -cubeH * maxTower - halfH * 2 || baseY > height + halfH * 2) continue;

        const tower = towerHeight(c, r, maxTower);
        const riseH = tower * cubeH;
        const topY = baseY - riseH;

        const idx = ((c * 7 + r * 13) % fg.length + fg.length) % fg.length;
        drawTower(ctx, c, r, sx, topY, halfW, halfH, riseH, cubeH, fg[idx], lightIntensity, cyclePhase);
      }
    }
  },
};

// Deterministic per-cell tower height in [1, maxTower] (mirrors GLSL hash).
// maxTower is threaded as an arg (promoted from the old MAX_TOWER const).
function towerHeight(c: number, r: number, maxTower: number): number {
  const h = hash2(c, r);
  return 1 + Math.floor(h * maxTower);
}

// Cheap integer hash → [0,1) (mirrors the GLSL hash2()).
function hash2(c: number, r: number): number {
  const s = Math.sin(c * 127.1 + r * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

// Lit level of a single window cell on a tower face (mirrors GLSL windowLit()).
// Returns 0..1; the phase cycles the twinkle.
function windowLit(c: number, r: number, wx: number, wy: number, cyclePhase: number): number {
  const wh = hash2(c * 13 + wx * 3.1, r * 7 + wy * 5.7) * TWO_PI;
  return 0.5 + 0.5 * Math.sin(cyclePhase + wh);
}

function drawTower(
  ctx: CanvasRenderingContext2D,
  c: number,
  r: number,
  cx: number,
  topY: number,
  halfW: number,
  halfH: number,
  riseH: number,
  cubeH: number,
  color: string,
  lightIntensity: number,
  cyclePhase: number,
): void {
  // Top rhombus (lightest).
  ctx.fillStyle = lighten(color, 0.28);
  ctx.beginPath();
  ctx.moveTo(cx, topY - halfH);
  ctx.lineTo(cx + halfW, topY);
  ctx.lineTo(cx, topY + halfH);
  ctx.lineTo(cx - halfW, topY);
  ctx.closePath();
  ctx.fill();

  // Left face (mid).
  const left = color;
  ctx.fillStyle = left;
  ctx.beginPath();
  ctx.moveTo(cx - halfW, topY);
  ctx.lineTo(cx, topY + halfH);
  ctx.lineTo(cx, topY + halfH + riseH);
  ctx.lineTo(cx - halfW, topY + riseH);
  ctx.closePath();
  ctx.fill();

  // Right face (darkest).
  const right = darken(color, 0.45);
  ctx.fillStyle = right;
  ctx.beginPath();
  ctx.moveTo(cx + halfW, topY);
  ctx.lineTo(cx, topY + halfH);
  ctx.lineTo(cx, topY + halfH + riseH);
  ctx.lineTo(cx + halfW, topY + riseH);
  ctx.closePath();
  ctx.fill();

  // Windows: one row of windows per cube-unit of height, 2 columns per face.
  // Lit windows are drawn as small lighter quads over the face shade. The CPU
  // path approximates the GLSL per-pixel window grid with small rects.
  const floors = Math.round(riseH / cubeH);
  const winCols = 2;
  const winW = halfW * 0.26;
  const winH = cubeH * 0.4;
  for (let f = 0; f < floors; f++) {
    const fy = topY + halfH + f * cubeH + cubeH * 0.28;
    for (let wc = 0; wc < winCols; wc++) {
      // Left face windows.
      const litL = windowLit(c, r, wc, f, cyclePhase);
      ctx.fillStyle = lighten(left, lightIntensity * litL);
      const lxFrac = wc === 0 ? 0.32 : 0.66;
      ctx.fillRect(cx - halfW + halfW * lxFrac - winW / 2, fy + (lxFrac - 0.5) * halfH, winW, winH);
      // Right face windows.
      const litR = windowLit(c, r, wc + 2, f, cyclePhase);
      ctx.fillStyle = lighten(right, lightIntensity * litR);
      const rxFrac = wc === 0 ? 0.34 : 0.68;
      ctx.fillRect(cx + halfW * rxFrac - winW / 2, fy + (0.5 - rxFrac) * halfH, winW, winH);
    }
  }
}
