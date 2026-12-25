/**
 * iso-hex-prisms.ts — isometric field of hexagonal prisms with a height wave.
 *
 * Batch 32 (iso extruded fields) — sub pgen#2641 of epic pgen#2637.
 *
 * Hexagonal prisms laid on a 2:1 isometric lattice. Each prism shows a flat
 * hexagonal top (lightest) extruded down into a left side face (mid) and a right
 * side face (darkest) — three brightnesses of one palette colour, as
 * voxel-iso-blocks shades cubes. Per-prism height rides a travelling wave:
 * height = base + amp * sin(dot(cell,dir) + wavePhase).
 *
 * Motion comes from the modulatable `wavePhase`; the shader contains NO time
 * math — wavePhase is host-resolved per frame.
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

const PATTERN_NAME = 'iso-hex-prisms';

const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Structural sliders (seedRandomize:false ⇒ 0 PRNG draws, not modulatable) ──
  // Grid divisions across the canvas long edge at granularity=1. Default 9 ≡ old
  // BASE_DIVISIONS. Folded with granularity into u_divisions.
  {
    type: 'slider',
    key: 'gridDensity',
    label: 'Grid Density',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  // Travelling-wave spatial frequency (radians per diagonal cell). Default 0.6 ≡
  // old hardcoded sin() coefficient.
  {
    type: 'slider',
    key: 'waveFreq',
    label: 'Wave Frequency',
    min: 0.1,
    max: 2,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    type: 'slider',
    key: 'waveAmp',
    label: 'Wave Amplitude',
    min: 0,
    max: 3,
    step: 0.1,
    defaultValue: 1.4,
  },
  // ── Motion carrier ── default MUST be 0. Shader contains NO time math.
  {
    type: 'slider',
    key: 'wavePhase',
    label: 'Wave Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  wavePhase: {
    paramKey: 'wavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — bg + per-prism colour (3 face shades) from fg pool
export const isoHexPrisms: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Iso Hex Prisms',
  description: 'A field of isometric hexagonal prisms riding a travelling height wave',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': bounded per-pixel neighbour scan (~6 cells) + hex SDF tests.
  perfScore: {
    reference: { isolated_p75_ms: 7.0, composite_4_p75_ms: 14.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./iso-hex-prisms.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gridDensity = getParam(options, paramDefs, 'gridDensity');
      const waveFreq = getParam(options, paramDefs, 'waveFreq');
      const waveAmp = getParam(options, paramDefs, 'waveAmp');
      const wavePhase = getParam(options, paramDefs, 'wavePhase');
      return {
        u_divisions: gridDensity * granularity, // gridDensity + granularity folded here
        u_waveFreq: waveFreq,
        u_waveAmp: waveAmp,
        u_wavePhase: wavePhase,
      };
    },
  },

  // ── CPU generate() ── mirrors the shader STATIC branch (painter's order).
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDensity = getParam(options, paramDefs, 'gridDensity');
    const waveFreq = getParam(options, paramDefs, 'waveFreq');
    const waveAmp = getParam(options, paramDefs, 'waveAmp');
    const wavePhase = getParam(options, paramDefs, 'wavePhase');

    const divisions = gridDensity * granularity;

    const bg = getRole(colorScheme, 'bg');
    const fg = colorScheme.palette.slice(1);

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const tw = Math.max(width, height) / divisions;
    const halfW = tw;
    const halfH = tw / 2;
    const cubeH = tw;
    // Hex top radius (flat-top hexagon scaled into the iso footprint).
    const hexR = tw * 0.62;

    const maxH = 1 + waveAmp;
    const cols = Math.ceil(width / halfW) + Math.ceil(divisions) + 6;
    const rows = Math.ceil((height + maxH * cubeH) / halfH) + Math.ceil(divisions) + 6;

    const originX = width / 2 - halfW;
    const originY = -cubeH * maxH;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const sx = originX + (c - r) * halfW;
        const baseY = originY + (c + r) * halfH;
        if (sx < -halfW * 2 || sx > width + halfW * 2) continue;
        if (baseY < -cubeH * maxH - halfH * 2 || baseY > height + halfH * 2) continue;

        const wave = 0.5 + 0.5 * Math.sin((c + r) * waveFreq + wavePhase);
        const cellH = 1.0 + waveAmp * wave;
        const riseH = cellH * cubeH;
        const topY = baseY - riseH;

        const idx = ((c * 7 + r * 13) % fg.length + fg.length) % fg.length;
        drawHexPrism(ctx, sx, topY, hexR, halfH, riseH, fg[idx]);
      }
    }
  },
};

// Flat-top hexagon top (lightest) extruded down. The hex is squashed vertically
// to 0.5 (iso foreshortening). The two lower-front edges become the left/right
// side faces. Mirrors the GLSL hex SDF face logic.
function drawHexPrism(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  hexR: number,
  squashH: number,
  riseH: number,
  color: string,
): void {
  // Flat-top hex vertices (angle 0,60,...). Y squashed by squashH/hexR so the
  // footprint matches the iso 2:1 cell.
  const sy = (squashH * 2) / hexR; // vertical squash factor
  const v: [number, number][] = [];
  for (let k = 0; k < 6; k++) {
    const ang = (Math.PI / 3) * k;
    v.push([cx + hexR * Math.cos(ang), topY + hexR * sy * Math.sin(ang)]);
  }
  // v[0]=right, v[1]=lower-right, v[2]=lower-left, v[3]=left, v[4]=upper-left, v[5]=upper-right.

  // Right side face (darkest): right + lower-right extruded down.
  ctx.fillStyle = darken(color, 0.45);
  ctx.beginPath();
  ctx.moveTo(v[0][0], v[0][1]);
  ctx.lineTo(v[1][0], v[1][1]);
  ctx.lineTo(v[1][0], v[1][1] + riseH);
  ctx.lineTo(v[0][0], v[0][1] + riseH);
  ctx.closePath();
  ctx.fill();

  // Front face (also darkest-ish via mid): lower-right + lower-left.
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(v[1][0], v[1][1]);
  ctx.lineTo(v[2][0], v[2][1]);
  ctx.lineTo(v[2][0], v[2][1] + riseH);
  ctx.lineTo(v[1][0], v[1][1] + riseH);
  ctx.closePath();
  ctx.fill();

  // Left side face (mid): lower-left + left.
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(v[2][0], v[2][1]);
  ctx.lineTo(v[3][0], v[3][1]);
  ctx.lineTo(v[3][0], v[3][1] + riseH);
  ctx.lineTo(v[2][0], v[2][1] + riseH);
  ctx.closePath();
  ctx.fill();

  // Hex top (lightest).
  ctx.fillStyle = lighten(color, 0.28);
  ctx.beginPath();
  ctx.moveTo(v[0][0], v[0][1]);
  for (let k = 1; k < 6; k++) ctx.lineTo(v[k][0], v[k][1]);
  ctx.closePath();
  ctx.fill();
}
