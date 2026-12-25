/**
 * iso-cube-wave.ts — isometric cube grid with a travelling sine height wave.
 *
 * Batch 32 (iso extruded fields) — sub pgen#2641 of epic pgen#2637.
 *
 * A 2:1 isometric grid of extruded cubes. Each cell's height rides a travelling
 * wave: height = base + amp * sin(dot(cellIndex, dir) + wavePhase). Every cube
 * is drawn back-to-front (painter's order by row+col) as a top rhombus
 * (lightest), left face (mid) and right face (darkest) — three brightnesses of
 * one palette colour, exactly as voxel-iso-blocks shades its stacks.
 *
 * Motion comes from the modulatable `wavePhase` param; the shader contains NO
 * time math — wavePhase is host-resolved per frame.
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

const PATTERN_NAME = 'iso-cube-wave';

const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Structural sliders ──────────────────────────────────────────────────────
  // Promoted hardcoded constants. seedRandomize:false ⇒ 0 PRNG draws (these twins
  // never call randomizeDefaults, so the draw count stays zero and getEffectiveParams
  // returns the neutral default). NOT modulatable — pure geometry.
  //
  // Grid divisions across the canvas long edge at granularity=1. Default 9 ≡ old
  // BASE_DIVISIONS. Folded with granularity into u_divisions (more = smaller cubes).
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
  // Wave amplitude — how tall the crests rise (in cube-height units).
  {
    type: 'slider',
    key: 'waveAmp',
    label: 'Wave Amplitude',
    min: 0,
    max: 3,
    step: 0.1,
    defaultValue: 1.4,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Phase added to the travelling height wave. Host pre-resolves modulation into
  // this value before buildUniforms / generate(). Default MUST be 0 (neutral =
  // static output). The shader contains NO time math.
  {
    type: 'slider',
    key: 'wavePhase',
    label: 'Wave Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  // Grid divisions knob (Pattern Granularity Refactor pgen#2095). Default 1 ⇒
  // byte-identical to base output. Folded into grid divisions: more divisions =
  // smaller cubes.
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  wavePhase: {
    paramKey: 'wavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full 2π cycle per 4s loop — seamless (integer rate)
  },
};

// scheme-mode: semantic — bg + per-cell cube colour (3 face shades) from fg pool
export const isoCubeWave: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Iso Cube Wave',
  description: 'An isometric grid of extruded cubes rolling on a travelling sine height wave',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': bounded per-pixel neighbour scan (~6 cells) + iso math.
  perfScore: {
    reference: { isolated_p75_ms: 6.0, composite_4_p75_ms: 12.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./iso-cube-wave.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gridDensity = getParam(options, paramDefs, 'gridDensity');
      const waveFreq = getParam(options, paramDefs, 'waveFreq');
      const waveAmp = getParam(options, paramDefs, 'waveAmp');
      const wavePhase = getParam(options, paramDefs, 'wavePhase');

      // Uniform list — same order as 'uniform float …' in iso-cube-wave.frag.
      // u_baseDivisions is the PRE-granularity division count; the shader needs
      // it to anchor the granularity zoom about the canvas center (the iso depth
      // axis is rooted at the off-screen top origin otherwise). At granularity=1
      // u_divisions == u_baseDivisions and the recenter term vanishes
      // (identity-at-1, byte-matches CPU generate()).
      return {
        u_divisions: gridDensity * granularity, // gridDensity + granularity folded here
        u_baseDivisions: gridDensity, // pre-granularity divisions, for center anchor
        u_waveFreq: waveFreq,
        u_waveAmp: waveAmp,
        u_wavePhase: wavePhase,
      };
    },
  },

  // ── CPU generate() ──────────────────────────────────────────────────────────
  // Mirrors the shader STATIC branch: same per-cell height wave, same painter's
  // order (back-to-front by row+col). At wavePhase=0 (neutral) this corresponds
  // to the GPU u_modActive==0.0 branch.
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDensity = getParam(options, paramDefs, 'gridDensity');
    const waveFreq = getParam(options, paramDefs, 'waveFreq');
    const waveAmp = getParam(options, paramDefs, 'waveAmp');
    const wavePhase = getParam(options, paramDefs, 'wavePhase');

    // Grid divisions folded by granularity (more divisions = smaller cubes).
    const divisions = gridDensity * granularity;

    const bg = getRole(colorScheme, 'bg');
    const fg = colorScheme.palette.slice(1);

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // 2:1 iso tile half-dimensions.
    const maxDim = Math.max(width, height);
    const tw = maxDim / divisions;
    const halfW = tw;
    const halfH = tw / 2;
    const cubeH = tw; // vertical rise of one height unit

    const maxH = 1 + waveAmp;

    // Grid large enough to fill the canvas after iso projection.
    const cols = Math.ceil(width / halfW) + Math.ceil(divisions) + 6;
    const rows = Math.ceil((height + maxH * cubeH) / halfH) + Math.ceil(divisions) + 6;

    // ── Granularity Root Point — anchor the iso lattice about the canvas CENTER ──
    // granularity folds into `divisions`, shrinking the tile. The x origin is
    // already center-anchored (originX = width/2 − halfW keeps the centre column
    // fixed), but the DEPTH axis is rooted at the off-screen top origin
    // (−cubeH·maxH), so growing granularity zooms the field out of the top. We
    // re-root the depth origin so the canvas-centre pixel maps to the SAME grid
    // depth coordinate at every granularity.
    //
    // centeredCoord() gives the center-rooted depth coordinate of the canvas
    // centre, evaluated in the SAME (uv−c)*scale + c*baseScale float order the
    // .frag uses (baseScale = 2·gridDensity so wy is in halfH units; minDim →
    // maxDim, the axis the iso grid normalises by). The depth grid coord b and
    // wy differ only by the constant 2·maxH (the off-screen top origin), so:
    //   originY = centerY − (wy_center + 2·maxH) · halfH.
    // At granularity=1, halfH == baseHalfH and originY collapses to −cubeH·maxH
    // exactly (identity-at-1).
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

    // Painter's order: back cells (low row+col) before front (high row+col).
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const sx = originX + (c - r) * halfW;
        const baseY = originY + (c + r) * halfH;
        if (sx < -halfW * 2 || sx > width + halfW * 2) continue;
        if (baseY < -cubeH * maxH - halfH * 2 || baseY > height + halfH * 2) continue;

        // Travelling sine height wave, dir = (1,1) diagonal.
        const wave = 0.5 + 0.5 * Math.sin((c + r) * waveFreq + wavePhase);
        const cellH = 1.0 + waveAmp * wave;
        const riseH = cellH * cubeH;
        const topY = baseY - riseH;

        const idx = ((c * 7 + r * 13) % fg.length + fg.length) % fg.length;
        drawCube(ctx, sx, topY, halfW, halfH, riseH, fg[idx]);
      }
    }
  },
};

// Top rhombus (lightest), left face (mid / base), right face (darkest) — three
// brightnesses of one palette colour (matches voxel-iso-blocks shading).
function drawCube(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  halfW: number,
  halfH: number,
  riseH: number,
  color: string,
): void {
  ctx.fillStyle = lighten(color, 0.28);
  ctx.beginPath();
  ctx.moveTo(cx, topY - halfH);
  ctx.lineTo(cx + halfW, topY);
  ctx.lineTo(cx, topY + halfH);
  ctx.lineTo(cx - halfW, topY);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx - halfW, topY);
  ctx.lineTo(cx, topY + halfH);
  ctx.lineTo(cx, topY + halfH + riseH);
  ctx.lineTo(cx - halfW, topY + riseH);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = darken(color, 0.45);
  ctx.beginPath();
  ctx.moveTo(cx + halfW, topY);
  ctx.lineTo(cx, topY + halfH);
  ctx.lineTo(cx, topY + halfH + riseH);
  ctx.lineTo(cx + halfW, topY + riseH);
  ctx.closePath();
  ctx.fill();
}
