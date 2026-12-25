/**
 * iso-pyramid-field.ts — isometric field of pyramids pulsing in height.
 *
 * Batch 32 (iso extruded fields) — sub pgen#2641 of epic pgen#2637.
 *
 * A 2:1 isometric grid of square-base pyramids. Each pyramid has four triangular
 * faces; from the iso viewpoint the two front faces (left = mid shade, right =
 * darkest) are visible, capped by a small top highlight near the apex (lightest)
 * — three brightnesses of one palette colour, as voxel-iso-blocks shades cubes.
 * Heights pulse on a travelling wave: height = base + amp * sin(dot(cell,dir) +
 * wavePhase).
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
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'iso-pyramid-field';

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
    label: 'Pulse Amplitude',
    min: 0,
    max: 3,
    step: 0.1,
    defaultValue: 1.5,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Default MUST be 0 (neutral = static output). Shader contains NO time math.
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

// scheme-mode: semantic — bg + per-cell pyramid colour (3 face shades) from fg pool
export const isoPyramidField: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Iso Pyramid Field',
  description: 'A field of isometric pyramids pulsing in height on a travelling wave',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': bounded per-pixel neighbour scan (~6 cells) + triangle tests.
  perfScore: {
    reference: { isolated_p75_ms: 6.5, composite_4_p75_ms: 13.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./iso-pyramid-field.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gridDensity = getParam(options, paramDefs, 'gridDensity');
      const waveFreq = getParam(options, paramDefs, 'waveFreq');
      const waveAmp = getParam(options, paramDefs, 'waveAmp');
      const wavePhase = getParam(options, paramDefs, 'wavePhase');
      // u_baseDivisions = PRE-granularity divisions; anchors the granularity zoom
      // about the canvas center on the iso depth axis (identity-at-1 when
      // u_divisions == u_baseDivisions). See the "Granularity Root Point" block
      // in iso-pyramid-field.frag.
      return {
        u_divisions: gridDensity * granularity, // gridDensity + granularity folded here
        u_baseDivisions: gridDensity, // pre-granularity divisions, for center anchor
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

    const maxDim = Math.max(width, height);
    const tw = maxDim / divisions;
    const halfW = tw;
    const halfH = tw / 2;
    const cubeH = tw;

    const maxH = 1 + waveAmp;
    const cols = Math.ceil(width / halfW) + Math.ceil(divisions) + 6;
    const rows = Math.ceil((height + maxH * cubeH) / halfH) + Math.ceil(divisions) + 6;

    // ── Granularity Root Point — anchor the iso lattice about the canvas CENTER ──
    // The x origin is already center-anchored (width/2 − halfW). The DEPTH origin
    // is rooted at the off-screen top (−cubeH·maxH), so granularity would zoom
    // the field out of the top. Re-root the depth origin via centeredCoord so the
    // canvas-centre pixel maps to the SAME grid depth coordinate at every
    // granularity (depth baseScale = 2·gridDensity, normalised by maxDim). At the
    // centre (uv−c)=0, so the centered depth coord reduces to the anchor wyCenter;
    // grid depth b differs from it by the constant 2·maxH (off-screen top origin):
    //   originY = centerY − (wyCenter + 2·maxH) · halfH
    // At granularity=1 this collapses to −cubeH·maxH (identity-at-1, byte-matches
    // the .frag u_modActive==0.0 branch).
    const baseScaleDepth = 2 * gridDensity;
    const { wy: wyCenter } = centeredCoord(
      width / 2,
      height / 2,
      width,
      height,
      maxDim,
      baseScaleDepth,
      granularity,
    );
    const bCenter = wyCenter + 2 * maxH;
    const originX = width / 2 - halfW;
    const originY = height / 2 - bCenter * halfH;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const sx = originX + (c - r) * halfW;
        const baseY = originY + (c + r) * halfH;
        if (sx < -halfW * 2 || sx > width + halfW * 2) continue;
        if (baseY < -cubeH * maxH - halfH * 2 || baseY > height + halfH * 2) continue;

        const wave = 0.5 + 0.5 * Math.sin((c + r) * waveFreq + wavePhase);
        const cellH = 1.0 + waveAmp * wave;
        const apexY = baseY - cellH * cubeH;

        const idx = ((c * 7 + r * 13) % fg.length + fg.length) % fg.length;
        drawPyramid(ctx, sx, baseY, apexY, halfW, halfH, fg[idx]);
      }
    }
  },
};

// Two visible triangular faces (left = mid, right = darkest) meeting at the apex,
// with a small top highlight triangle near the apex (lightest). The base square's
// front corners are at (±halfW, baseY) and (0, baseY+halfH); the apex is at
// (0, apexY). Mirrors the GLSL barycentric face tests.
function drawPyramid(
  ctx: CanvasRenderingContext2D,
  cx: number,
  baseY: number,
  apexY: number,
  halfW: number,
  halfH: number,
  color: string,
): void {
  // Left front face: apex → left corner → front-bottom corner.
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, apexY);
  ctx.lineTo(cx - halfW, baseY);
  ctx.lineTo(cx, baseY + halfH);
  ctx.closePath();
  ctx.fill();

  // Right front face: apex → front-bottom corner → right corner.
  ctx.fillStyle = darken(color, 0.45);
  ctx.beginPath();
  ctx.moveTo(cx, apexY);
  ctx.lineTo(cx, baseY + halfH);
  ctx.lineTo(cx + halfW, baseY);
  ctx.closePath();
  ctx.fill();

  // Apex highlight — a small lightest triangle at the top quarter.
  const hy = apexY + (baseY + halfH - apexY) * 0.32;
  ctx.fillStyle = lighten(color, 0.28);
  ctx.beginPath();
  ctx.moveTo(cx, apexY);
  ctx.lineTo(cx - halfW * 0.32, hy);
  ctx.lineTo(cx + halfW * 0.32, hy);
  ctx.closePath();
  ctx.fill();
}
