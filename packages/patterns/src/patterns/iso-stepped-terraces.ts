/**
 * iso-stepped-terraces.ts — isometric field of quantized (stepped) heights that
 * march outward like contour rings.
 *
 * Batch 32 (iso extruded fields) — sub pgen#2641 of epic pgen#2637.
 *
 * A 2:1 isometric grid where each cell's height is a QUANTIZED radial field:
 * height = floor((radialField - stepPhase) * steps) — integer terraces. As
 * stepPhase scrolls, the step boundaries march outward like marching contour
 * rings. Each terrace cube is drawn back-to-front (painter's order by row+col)
 * with top rhombus (lightest), left face (mid), right face (darkest) — three
 * brightnesses of one palette colour, as voxel-iso-blocks shades cubes.
 *
 * Motion comes from the modulatable `stepPhase`; the shader contains NO time
 * math — stepPhase is host-resolved per frame.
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

const PATTERN_NAME = 'iso-stepped-terraces';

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
  // Number of terrace steps per unit of the radial field. Higher = more rings.
  // Default 5 ≡ old STEPS. step:1 keeps the float32 uniform an exact integer
  // (preserves floor() parity in the quantizer).
  {
    type: 'slider',
    key: 'terraceSteps',
    label: 'Terrace Steps',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  // Max terrace height in cube units (clamps the silhouette). Default 4 ≡ old
  // MAX_TERRACE. Integer (step:1) so the triangle-fold period 2*maxTerrace stays
  // exact for floor()/mod() parity.
  {
    type: 'slider',
    key: 'maxTerrace',
    label: 'Max Terrace Height',
    min: 1,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  // Terrace scale — how tightly the contour rings pack (radial frequency).
  {
    type: 'slider',
    key: 'ringScale',
    label: 'Ring Scale',
    min: 0.3,
    max: 3,
    step: 0.1,
    defaultValue: 1.0,
  },
  // ── Motion carrier ── default MUST be 0. Shader contains NO time math.
  {
    type: 'slider',
    key: 'stepPhase',
    label: 'Step Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  // Sawtooth ramp marches the terraces steadily outward (one ring period per
  // 4s loop). Integer rate=1 ⇒ seamless seam.
  stepPhase: {
    paramKey: 'stepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1.0], // one full terrace period per loop
  },
};

// scheme-mode: semantic — bg + per-terrace colour (3 face shades) from fg pool
export const isoSteppedTerraces: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Iso Stepped Terraces',
  description: 'Isometric quantized terraces marching outward like contour rings',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': bounded per-pixel neighbour scan (~6 cells) + radial quantize.
  perfScore: {
    reference: { isolated_p75_ms: 6.0, composite_4_p75_ms: 12.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./iso-stepped-terraces.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gridDensity = getParam(options, paramDefs, 'gridDensity');
      const terraceSteps = getParam(options, paramDefs, 'terraceSteps');
      const maxTerrace = getParam(options, paramDefs, 'maxTerrace');
      const ringScale = getParam(options, paramDefs, 'ringScale');
      const stepPhase = getParam(options, paramDefs, 'stepPhase');
      // u_baseDivisions = PRE-granularity divisions; anchors the granularity zoom
      // about the canvas center on the iso depth axis (identity-at-1 when
      // u_divisions == u_baseDivisions). See "Granularity Root Point" in the .frag.
      return {
        u_divisions: gridDensity * granularity, // gridDensity + granularity folded here
        u_baseDivisions: gridDensity, // pre-granularity divisions, for center anchor
        u_terraceSteps: terraceSteps,
        u_maxTerrace: maxTerrace,
        u_ringScale: ringScale,
        u_stepPhase: stepPhase,
      };
    },
  },

  // ── CPU generate() ── mirrors the shader STATIC branch (painter's order).
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDensity = getParam(options, paramDefs, 'gridDensity');
    const terraceSteps = getParam(options, paramDefs, 'terraceSteps');
    const maxTerrace = getParam(options, paramDefs, 'maxTerrace');
    const ringScale = getParam(options, paramDefs, 'ringScale');
    const stepPhase = getParam(options, paramDefs, 'stepPhase');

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

    const cols = Math.ceil(width / halfW) + Math.ceil(divisions) + 6;
    const rows = Math.ceil((height + maxTerrace * cubeH) / halfH) + Math.ceil(divisions) + 6;

    // ── Granularity Root Point — anchor the iso lattice about the canvas CENTER ──
    // The x origin is already center-anchored (width/2 − halfW). The DEPTH origin
    // is rooted at the off-screen top (−cubeH·maxTerrace), so granularity would
    // zoom the field out of the top. Re-root the depth origin via centeredCoord
    // so the canvas-centre pixel maps to the SAME grid depth coordinate at every
    // granularity (depth baseScale = 2·gridDensity, normalised by maxDim). At the
    // centre (uv−c)=0, so the centered depth coord reduces to the anchor wyCenter;
    // grid depth b differs from it by the constant 2·maxTerrace (off-screen top):
    //   originY = centerY − (wyCenter + 2·maxTerrace) · halfH
    // At granularity=1 this collapses to −cubeH·maxTerrace (identity-at-1). The
    // ring centre gc below is re-derived from this origin, so the contour rings
    // stay anchored at the canvas centre and become granularity-invariant too.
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
    const bCenter = wyCenter + 2 * maxTerrace;
    const originX = width / 2 - halfW;
    const originY = height / 2 - bCenter * halfH;

    // Terrace field centre in GRID space, derived from the canvas centre via the
    // ground inverse iso transform (so rings emanate from the canvas mid and the
    // shader can mirror it exactly). a = (sx-originX)/halfW = c-r; b = c+r.
    const ca = (width / 2 - originX) / halfW;
    const cb = (height / 2 - originY) / halfH;
    const gcx = (ca + cb) / 2;
    const gcy = (cb - ca) / 2;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const sx = originX + (c - r) * halfW;
        const baseY = originY + (c + r) * halfH;
        if (sx < -halfW * 2 || sx > width + halfW * 2) continue;
        if (baseY < -cubeH * maxTerrace - halfH * 2 || baseY > height + halfH * 2) continue;

        const terrace = terraceHeight(c, r, gcx, gcy, ringScale, stepPhase, terraceSteps, maxTerrace);
        const riseH = terrace * cubeH;
        const topY = baseY - riseH;

        const idx = (terrace % fg.length + fg.length) % fg.length;
        if (terrace > 0) drawCube(ctx, sx, topY, halfW, halfH, riseH, fg[idx]);
        else drawTopOnly(ctx, sx, baseY, halfW, halfH, fg[idx]);
      }
    }
  },
};

// Quantized radial terrace height (mirrors the GLSL terraceHeight()). steps and
// maxTerrace are threaded as args (promoted from the old STEPS/MAX_TERRACE consts).
function terraceHeight(
  c: number,
  r: number,
  gcx: number,
  gcy: number,
  ringScale: number,
  stepPhase: number,
  steps: number,
  maxTerrace: number,
): number {
  const dc = c - gcx;
  const dr = r - gcy;
  const dist = Math.sqrt(dc * dc + dr * dr);
  const field = dist * 0.12 * ringScale;
  const stepped = Math.floor((field - stepPhase) * steps);
  // Triangle-fold the stepped value into [0, maxTerrace] so rings rise & fall.
  const folded = Math.abs(((stepped % (2 * maxTerrace)) + 2 * maxTerrace) % (2 * maxTerrace) - maxTerrace);
  return Math.max(0, Math.min(maxTerrace, maxTerrace - folded));
}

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

// Flat (height-0) terrace: draw only the top rhombus so the ground plane still
// reads as tiled terrain rather than empty background.
function drawTopOnly(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  halfW: number,
  halfH: number,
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
}
