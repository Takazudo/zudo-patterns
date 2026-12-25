/**
 * rm-metaballs3d.ts — raymarched smin-blended orbiting spheres (animated)
 *
 * GLSL Animated Patterns epic pgen#2522, batch 39 (raymarch SDF showcase).
 *
 * TRUE single-pass sphere tracing: a per-pixel ray marches an SDF of 4 spheres
 * orbiting the origin, fused with smin (metaball blend, mirrored from
 * helpers2.glsl) and driven by the host-resolved orbitPhase. 6-tap normal;
 * shading = Lambert + specular + rim, palette-tinted. Background = palette[0].
 * The shader contains NO time math; the CPU generate() replicates the SAME
 * march for byte-parity at the static (orbitPhase=0) frame.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'rm-metaballs3d';

const TWO_PI = Math.PI * 2;

// Base orbit radius folded by granularity (granularity = scene scale).
const BASE_SCALE = 1.0;

const RM_STEPS = 48;
const RM_MAXDIST = 16.0;
const RM_SURF = 0.001;
const TAU = 6.28318530717958647692;

// CPU-path work bound: canvases above this many pixels are traced on a coarse
// lattice and smooth cells are interpolated (see generate()).
const TRACE_ALL_PIXELS = 500_000;
const CELL_TOLERANCE = 6;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Orbit phase (radians) driving the spheres around the origin. Default 0.
  {
    type: 'slider',
    key: 'orbitPhase',
    label: 'Orbit Phase',
    min: -6.28,
    max: 6.28,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // Promoted hardcoded SDF constants. seedRandomize:false (0 PRNG draws, not
  // varied per seed), not modulatable (structural geometry). These twins do not
  // call randomizeDefaults so the draw count is naturally zero.
  //
  // Number of orbiting spheres fused into the blob. Default 4 ≡ old loop count.
  // Capped at MB_MAX_COUNT (the GPU loop is a const-bounded for + i>=count break,
  // so the cap must match the .frag const). Integer step keeps the float32
  // uniform on exact integers for floor()/loop-count parity.
  {
    type: 'slider',
    key: 'ballCount',
    label: 'Ball Count',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  // Sphere radius (× scale). Default 0.32 ≡ old br factor.
  {
    type: 'slider',
    key: 'ballRadius',
    label: 'Ball Radius',
    min: 0.1,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.32,
  },
  // smin fusion width (× scale) — how strongly adjacent balls merge. Default
  // 0.35 ≡ old k factor.
  {
    type: 'slider',
    key: 'blendWidth',
    label: 'Blend Width',
    min: 0.05,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.35,
  },
  // ── B-type granularity (scene scale) ────────────────────────────────────
  granularityParam(),
];

// GPU loop is a const-bounded for over MB_MAX_COUNT with an `i >= ballCount`
// break; this MUST equal the `const int MB_MAX_COUNT` in rm-metaballs3d.frag.
const MB_MAX_COUNT = 8;

const defaultModulations: Record<string, ParamModulation> = {
  orbitPhase: {
    paramKey: 'orbitPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full orbit per loop (integer rate → seamless)
  },
};

// ─── Shared raymarch math (must match rm-metaballs3d.frag term-for-term) ──────

// Mirrors helpers2.glsl smin() exactly (IQ quadratic smooth-min).
function smin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (b - a)) / k));
  return b * (1 - h) + a * h - k * h * (1 - h);
}

// Ball centres depend only on the uniforms, so the CPU path resolves them once
// per frame instead of re-running cos/sin for every SDF tap (pgen#6623).
interface MetaballScene {
  count: number;
  cx: Float64Array;
  cy: Float64Array;
  cz: Float64Array;
  br: number;
  k: number;
  /** Radius around the origin outside which sceneSDF stays above RM_SURF. */
  boundRadius: number;
}

function buildScene(
  scale: number,
  phase: number,
  ballCount: number,
  ballRadius: number,
  blendWidth: number,
): MetaballScene {
  const orbit = 0.55 * scale;
  const br = ballRadius * scale;
  const k = blendWidth * scale;
  const cx = new Float64Array(ballCount);
  const cy = new Float64Array(ballCount);
  const cz = new Float64Array(ballCount);
  let maxCentre = 0;
  for (let i = 0; i < ballCount; i++) {
    const a = phase + i * (TAU / ballCount);
    cx[i] = orbit * Math.cos(a);
    cy[i] = orbit * Math.sin(a) * 0.6;
    cz[i] = orbit * Math.sin(a * 1.3) * 0.8;
    maxCentre = Math.max(maxCentre, Math.sqrt(cx[i] * cx[i] + cy[i] * cy[i] + cz[i] * cz[i]));
  }
  // Each smin lowers the running minimum by at most k/4, so the fused SDF is
  // never more than (count-1)·k/4 below the nearest sphere's distance.
  const boundRadius =
    maxCentre + br + (Math.max(0, ballCount - 1) * Math.max(0, k)) / 4 + RM_SURF + 1e-6;
  return { count: ballCount, cx, cy, cz, br, k, boundRadius };
}

function sceneSDF(px: number, py: number, pz: number, scene: MetaballScene): number {
  const { count, cx, cy, cz, br, k } = scene;
  let dx = px - cx[0];
  let dy = py - cy[0];
  let dz = pz - cz[0];
  let d = Math.sqrt(dx * dx + dy * dy + dz * dz) - br;
  for (let i = 1; i < count; i++) {
    dx = px - cx[i];
    dy = py - cy[i];
    dz = pz - cz[i];
    d = smin(d, Math.sqrt(dx * dx + dy * dy + dz * dz) - br, k);
  }
  return d;
}

function calcNormal(
  px: number,
  py: number,
  pz: number,
  scene: MetaballScene,
): [number, number, number] {
  const e = 0.0008;
  const nx = sceneSDF(px + e, py, pz, scene) - sceneSDF(px - e, py, pz, scene);
  const ny = sceneSDF(px, py + e, pz, scene) - sceneSDF(px, py - e, pz, scene);
  const nz = sceneSDF(px, py, pz + e, scene) - sceneSDF(px, py, pz - e, scene);
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  return [nx / len, ny / len, nz / len];
}

// scheme-mode: indexed — palette[0]=bg, palette[3/1/6] tint the surface
export const rmMetaballs3d: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'RM Metaballs 3D',
  description: 'Raymarched orbiting spheres fused with smin — 3D metaball blob',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'high': per-pixel sphere-trace (≤48 steps) × 4 sphere taps + smin.
  perfScore: {
    reference: { isolated_p75_ms: 16, composite_4_p75_ms: 32 },
    tier: 'high',
  },

  gpu: {
    loadFragSource: () => import('./rm-metaballs3d.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Granularity = scene scale (lint checks the key is referenced here).
      const granularity = getParam(options, paramDefs, 'granularity');
      const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
      // Integer ball count, clamped to the GPU loop cap (MB_MAX_COUNT).
      const ballCount = Math.max(
        1,
        Math.min(MB_MAX_COUNT, Math.round(getParam(options, paramDefs, 'ballCount'))),
      );
      const ballRadius = getParam(options, paramDefs, 'ballRadius');
      const blendWidth = getParam(options, paramDefs, 'blendWidth');
      return {
        u_scale: BASE_SCALE * granularity, // granularity folded here
        u_orbitPhase: orbitPhase,
        u_ballCount: ballCount,
        u_ballRadius: ballRadius,
        u_blendWidth: blendWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Granularity = scene scale (lint scans this body for the key).
    const granularity = getParam(options, paramDefs, 'granularity');
    const scale = BASE_SCALE * granularity;
    const orbitPhase = getParam(options, paramDefs, 'orbitPhase');

    // Structural sliders — same values the GPU buildUniforms threads. Ball count
    // is rounded + clamped identically (the GPU loop caps at MB_MAX_COUNT).
    const ballCount = Math.max(
      1,
      Math.min(MB_MAX_COUNT, Math.round(getParam(options, paramDefs, 'ballCount'))),
    );
    const ballRadius = getParam(options, paramDefs, 'ballRadius');
    const blendWidth = getParam(options, paramDefs, 'blendWidth');

    const bg = hexToRgb(paletteAt(colorScheme, 0));
    const baseCol = hexToRgb(paletteAt(colorScheme, 3));
    const specCol = hexToRgb(paletteAt(colorScheme, 1));
    const rimCol = hexToRgb(paletteAt(colorScheme, 6));

    const shortEdge = Math.min(width, height);
    const llen = Math.hypot(0.6, 0.8, 0.5);
    const ldx = 0.6 / llen;
    const ldy = 0.8 / llen;
    const ldz = 0.5 / llen;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const rox = 0;
    const roy = 0;
    const roz = 3.0;

    const scene = buildScene(scale, orbitPhase, ballCount, ballRadius, blendWidth);
    // Rays that never enter the scene's bounding sphere can only miss, so they
    // skip the march (same pixels as marching them to RM_MAXDIST).
    const boundC = roz * roz - scene.boundRadius * scene.boundRadius;

    // Traces one pixel into `data` (channels clamped to 0–255); returns 1 on a hit.
    const shadePixel = (x: number, y: number): number => {
      const ux = (x - width / 2) / shortEdge;
      const uy = (y - height / 2) / shortEdge;

      let rdx = ux;
      let rdy = uy;
      let rdz = -1.5;
      const rdlen = Math.sqrt(rdx * rdx + rdy * rdy + rdz * rdz) || 1;
      rdx /= rdlen;
      rdy /= rdlen;
      rdz /= rdlen;

      let t = 0;
      let hit = false;
      // Far root of the ray / bounding-sphere intersection: once the march is
      // past it the ray can no longer hit, exactly like running it out.
      const boundB = roz * rdz;
      const boundDisc = boundB * boundB - boundC;
      const boundExit = boundDisc < 0 ? -1 : -boundB + Math.sqrt(boundDisc);
      for (let i = 0; i < RM_STEPS && boundExit >= 0; i++) {
        const px = rox + rdx * t;
        const py = roy + rdy * t;
        const pz = roz + rdz * t;
        const d = sceneSDF(px, py, pz, scene);
        if (d < RM_SURF) {
          hit = true;
          break;
        }
        t += d;
        if (t > RM_MAXDIST || t > boundExit) break;
      }

      let r = bg[0];
      let g = bg[1];
      let b = bg[2];

      if (hit) {
        const px = rox + rdx * t;
        const py = roy + rdy * t;
        const pz = roz + rdz * t;
        const [nx, ny, nz] = calcNormal(px, py, pz, scene);
        const diff = Math.max(nx * ldx + ny * ldy + nz * ldz, 0);
        let vdx = rox - px;
        let vdy = roy - py;
        let vdz = roz - pz;
        const vlen = Math.sqrt(vdx * vdx + vdy * vdy + vdz * vdz) || 1;
        vdx /= vlen;
        vdy /= vlen;
        vdz /= vlen;
        let hx = ldx + vdx;
        let hy = ldy + vdy;
        let hz = ldz + vdz;
        const hlen = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
        hx /= hlen;
        hy /= hlen;
        hz /= hlen;
        const spec = Math.pow(Math.max(nx * hx + ny * hy + nz * hz, 0), 32);
        const rim = Math.pow(1 - Math.max(nx * vdx + ny * vdy + nz * vdz, 0), 3);

        const kk = 0.18 + 0.82 * diff;
        r = baseCol[0] * kk + specCol[0] * spec + rimCol[0] * rim * 0.6;
        g = baseCol[1] * kk + specCol[1] * spec + rimCol[1] * rim * 0.6;
        b = baseCol[2] * kk + specCol[2] * spec + rimCol[2] * rim * 0.6;
      }

      const idx = (y * width + x) * 4;
      data[idx] = Math.max(0, Math.min(255, r));
      data[idx + 1] = Math.max(0, Math.min(255, g));
      data[idx + 2] = Math.max(0, Math.min(255, b));
      data[idx + 3] = 255;
      return hit ? 1 : 0;
    };

    // Large CPU canvases trace a coarse lattice of pixels first and fill each
    // lattice cell by bilinear interpolation when its four corners agree
    // (all hit or all miss, colours within CELL_TOLERANCE); any other cell,
    // e.g. one on the silhouette, is traced pixel by pixel. Canvases up to
    // TRACE_ALL_PIXELS are traced exactly (pgen#6623).
    const stride = Math.max(1, Math.ceil(Math.sqrt((width * height) / TRACE_ALL_PIXELS)));
    if (stride === 1) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) shadePixel(x, y);
      }
    } else {
      const xs: number[] = [];
      for (let x = 0; x < width - 1; x += stride) xs.push(x);
      xs.push(width - 1);
      const ys: number[] = [];
      for (let y = 0; y < height - 1; y += stride) ys.push(y);
      ys.push(height - 1);
      const hits = new Uint8Array(xs.length * ys.length);
      for (let j = 0; j < ys.length; j++) {
        for (let i = 0; i < xs.length; i++) hits[j * xs.length + i] = shadePixel(xs[i], ys[j]);
      }
      for (let j = 0; j + 1 < ys.length; j++) {
        const y0 = ys[j];
        const y1 = ys[j + 1];
        for (let i = 0; i + 1 < xs.length; i++) {
          const x0 = xs[i];
          const x1 = xs[i + 1];
          const i00 = (y0 * width + x0) * 4;
          const i10 = (y0 * width + x1) * 4;
          const i01 = (y1 * width + x0) * 4;
          const i11 = (y1 * width + x1) * 4;
          const h = hits[j * xs.length + i];
          let smooth =
            h === hits[j * xs.length + i + 1] &&
            h === hits[(j + 1) * xs.length + i] &&
            h === hits[(j + 1) * xs.length + i + 1];
          for (let c = 0; c < 3 && smooth; c++) {
            const v = data[i00 + c];
            smooth =
              Math.abs(data[i10 + c] - v) <= CELL_TOLERANCE &&
              Math.abs(data[i01 + c] - v) <= CELL_TOLERANCE &&
              Math.abs(data[i11 + c] - v) <= CELL_TOLERANCE;
          }
          // Interior of the cell plus its right/bottom edges (the next cell's
          // corners are already traced); the last row/column of cells also
          // owns the canvas edge.
          const yEnd = j + 2 === ys.length ? y1 : y1 - 1;
          const xEnd = i + 2 === xs.length ? x1 : x1 - 1;
          for (let y = y0; y <= yEnd; y++) {
            const fy = (y - y0) / (y1 - y0);
            for (let x = x0; x <= xEnd; x++) {
              if ((x === x0 || x === x1) && (y === y0 || y === y1)) continue;
              if (!smooth) {
                shadePixel(x, y);
                continue;
              }
              const fx = (x - x0) / (x1 - x0);
              const idx = (y * width + x) * 4;
              for (let c = 0; c < 3; c++) {
                const top = data[i00 + c] + (data[i10 + c] - data[i00 + c]) * fx;
                const bottom = data[i01 + c] + (data[i11 + c] - data[i01 + c]) * fx;
                data[idx + c] = top + (bottom - top) * fy;
              }
              data[idx + 3] = 255;
            }
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
