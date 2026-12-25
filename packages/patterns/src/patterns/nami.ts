import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, hexToRgb, randomizeDefaults, createNoise2D, fbm, withAlpha, hashString } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';
import { hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';
import { fbm2D, valueNoise2D } from '@takazudo/zudo-patterns-sdk/gpu-parity';
// GPU module. The .frag source is loaded lazily via `loadFragSource` (a
// per-pattern dynamic import) so it stays out of the eager bundle (pgen#3485).

/**
 * Colors resolved once in `generate()` and threaded into whichever style helper
 * runs. Hoisting the resolution out of the three helpers is what keeps the
 * single `setupPatternColors` call the GPU replay (`cyclic-gpu-palette.ts`)
 * assumes — three call sites would read as three shuffles to any source-level
 * guard, and only one of them ever executes.
 *
 * `fgCss` always holds exactly 7 entries: every nami.frag style buckets colors
 * with a hard-coded `FG_COUNT = 7` against the host-resolved 8-slot cyclic
 * palette uniform. The CPU cycles over those same padded slots so short
 * palettes preserve their resolved order without losing a color family.
 */
interface NamiPalette {
  bg: string;
  fgCss: readonly string[];
}

/**
 * Param Modulation unification (pgen#2054, batch 1).
 *
 * `paramDefs` carries the original 4 params (1 select + 3 sliders) PLUS one new
 * `modulatable` motion-coordinate slider, `scrollOffset`.
 * This offset drives horizontal scrolling — exactly where the old `nami-drift`
 * injected its `scrollOffset(timeSec, period)`. With scrollOffset=0 the
 * pattern is the original static nami.
 *
 * Range: the sawtooth LFO depth = one full scroll period. The exact period
 * depends on cellSize and style, so we choose a range large enough to hold
 * the full period of the largest cellSize (120 * 2 = 240 px). Range [-300, 300]
 * covers this, step 1, default 0.
 */
// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// Profiles via heuristic — cellSize → stepped (int; A-type granularity LABEL but
// no `granularity` flag, so NOT 'granularity'), density → structural ("density"
// needle + int step), lineWidth → smooth, scrollOffset → smooth (PINNED: it is the
// continuous scroll motion carrier driven by defaultModulations; its int step would
// auto-classify 'stepped' and quantize the default scroll to 1px jumps — pgen#2185).
// style (select) is not a slider → never modulatable.
const paramDefs: ParamDef[] = [
  {
    key: 'style',
    label: 'Style',
    type: 'select',
    options: [
      { value: 0, label: 'Seigaiha' },
      { value: 1, label: 'Nami-gashira' },
      { value: 2, label: 'Uneri' },
    ],
    defaultValue: 0,
  },
  // Pattern Granularity Refactor (pgen#2097, A-type): this existing seed-randomized
  // slider IS the granularity control now. Label updated; NO `granularity` flag
  // (it must stay seed-randomized for byte-identity). The former `/ zoom` factor
  // is dropped at the read sites — at the old zoom=1 default this is a no-op.
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 20,
    max: 120,
    step: 5,
    defaultValue: 50,
  },
  {
    key: 'density',
    label: 'Density',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.5,
    defaultValue: 1.5,
  },
  {
    key: 'scrollOffset',
    label: 'Scroll Offset',
    type: 'slider',
    min: -300,
    max: 300,
    step: 1,
    defaultValue: 0,
    // Continuous scroll motion carrier (driven by defaultModulations). Pinned
    // 'smooth' so the default scroll stays subpixel-smooth — the int step would
    // otherwise auto-classify 'stepped' (pgen#2187 heuristic) and quantize the
    // default animation to 1px jumps post-pgen#2191. pgen#2185 advisor check.
    modulationProfile: 'smooth',
  },
  // Exposed hidden constants (pgen#2459):
  // Nami-gashira / Uneri wave amplitude ratio relative to cellSize.
  // Default 0.4 = current Nami-gashira (nami.ts:214). GPU-wired via u_waveAmplitude.
  { key: 'waveAmplitude', label: 'Wave Amplitude', type: 'slider', min: 0.1, max: 1.0, step: 0.05, defaultValue: 0.4, advanced: true },
  // Nami-gashira wavelength ratio relative to cellSize (period = cellSize * ratio).
  // Default 2.0 = current Nami-gashira (nami.ts:215). GPU-wired via u_wavelengthRatio.
  { key: 'wavelengthRatio', label: 'Wavelength Ratio', type: 'slider', min: 1, max: 4, step: 0.1, defaultValue: 2.0, advanced: true },
];

/**
 * Default modulation preset reproducing the legacy `nami-drift` motion
 * (pgen#2054, spec §9 row 3). The old drift scrolled horizontally by
 * `INTEGER_CYCLES(=1) * period` over `DURATION_SEC(=4)`.
 *
 * Sawtooth LFO: one sawtooth cycle at rate 1 (1 cycle per loop period),
 * depth = one full period worth of pixels. The exact period depends on
 * cellSize/style — we use the Seigaiha default (cellSize=50, period=100 px).
 *
 * NOTE: the exact period varies by style and cellSize, so the depth here
 * reproduces the animation for the default cellSize=50 Seigaiha style.
 * For other combinations the modulation will scroll a proportional amount;
 * users can adjust the modulation depth.
 */
const DEFAULT_PERIOD = 100; // round(cellSize * 2) = round(50 * 2) for Seigaiha default
const defaultModulations: Record<string, ParamModulation> = {
  scrollOffset: {
    paramKey: 'scrollOffset',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [DEFAULT_PERIOD],
  },
};

/**
 * Seigaiha (青海波) — overlapping concentric semicircular arcs in a brick-offset grid.
 * Fish-scale / scallop wave pattern from traditional Japanese textile design.
 *
 * scrollOffset: horizontal translation in pixels. When 0, identical to the
 * old static nami.
 */
function drawSeigaiha(
  ctx: CanvasRenderingContext2D,
  options: PatternOptions,
  palette: NamiPalette,
  cellSize: number,
  density: number,
  lineWidth: number,
  scrollOffset: number,
): void {
  const { width, height } = options;
  const { fgCss } = palette;

  // Seigaiha grid: rows stagger by half a cell width (brick-like offset)
  // Row spacing is cellSize, col spacing is cellSize * 2 (diameter)
  const diameter = cellSize * 2;
  const rowHeight = cellSize; // vertical distance between arc centers

  // Anchor the Seigaiha arc grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
  const { ox, oy } = centeredGridOrigin(width, height, rowHeight);

  const cols = Math.ceil(width / diameter) + 2;
  const rows = Math.ceil(height / rowHeight) + 2;

  ctx.save();
  // Apply scroll offset (same convention as nami-drift: translate then draw extra cols)
  if (scrollOffset !== 0) {
    ctx.translate(-scrollOffset, 0);
    // Extend cols to cover extra area from scrolling
  }
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.setLineDash([]);

  for (let row = -1; row <= rows; row++) {
    // Alternate rows offset by half diameter (cellSize)
    const xOff = row % 2 === 0 ? ox : ox + cellSize;

    for (let col = -1; col <= cols; col++) {
      const cx = col * diameter + xOff;
      const cy = row * rowHeight + oy;

      // Draw `density` concentric arcs, from innermost to outermost
      // Colors rotate through foreground palette
      for (let i = 0; i < density; i++) {
        const r = cellSize * ((i + 1) / density);
        const colorIndex = wrapIndex((row * cols + col + i), fgCss.length);
        ctx.strokeStyle = fgCss[colorIndex];
        ctx.beginPath();
        ctx.arc(cx, cy, r, Math.PI, 2 * Math.PI);
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}

/**
 * Nami-gashira (波頭) — cresting wave style.
 * Multiple horizontal wave layers stacked back-to-front.
 *
 * scrollOffset: horizontal translation in pixels. When 0, identical to the
 * old static nami.
 */
function drawNamiGashira(
  ctx: CanvasRenderingContext2D,
  options: PatternOptions,
  palette: NamiPalette,
  cellSize: number,
  density: number,
  lineWidth: number,
  scrollOffset: number,
  waveAmplitudeRatio = 0.4,
  wavelengthRatio = 2.0,
): void {
  const { width, height, rand } = options;
  const { bg, fgCss } = palette;

  ctx.save();

  const noise2D = createNoise2D(rand);

  // Wave shape parameters derived from cellSize and exposed params (pgen#2459).
  const amplitude = cellSize * waveAmplitudeRatio;
  const wavelength = cellSize * wavelengthRatio;
  const baseFreq = (2 * Math.PI) / wavelength;
  const noiseScale = 1 / (cellSize * 6);
  const layerCount = Math.max(2, Math.round(density));

  // Pre-generate per-layer random parameters before any rendering
  const phases: number[] = [];
  const noiseOffsetsX: number[] = [];
  const noiseOffsetsY: number[] = [];
  for (let i = 0; i < layerCount; i++) {
    phases.push(rand() * Math.PI * 2);
    noiseOffsetsX.push(rand() * 500);
    noiseOffsetsY.push(rand() * 500);
  }

  const xStep = 3;
  // Minimum sample gap between detected peaks to prevent overlapping foam clusters
  const minPeakGap = Math.max(2, Math.round(wavelength / 2 / xStep));

  ctx.lineCap = 'round';
  ctx.setLineDash([]);

  if (scrollOffset !== 0) {
    ctx.translate(-scrollOffset, 0);
  }

  // Render layers back-to-front (layer 0 = back/top-of-canvas, last layer = front/bottom-of-canvas)
  for (let layerIndex = 0; layerIndex < layerCount; layerIndex++) {
    // Distribute baseY evenly from near top to near bottom of canvas
    const t = (layerIndex + 0.5) / layerCount;
    const baseY = height * (0.05 + t * 0.85);

    const phase = phases[layerIndex];
    const noiseOffX = noiseOffsetsX[layerIndex];
    const noiseOffY = noiseOffsetsY[layerIndex];
    const color = fgCss[layerIndex % fgCss.length];

    // Build wave path points (extended range to cover scroll)
    const xStart = -Math.abs(scrollOffset) - xStep;
    const xEnd = width + Math.abs(scrollOffset) + xStep;
    const waveXs: number[] = [];
    const waveYs: number[] = [];
    for (let x = xStart; x <= xEnd; x += xStep) {
      const noiseVal = fbm(noise2D, (x + noiseOffX) * noiseScale, noiseOffY * noiseScale, 3);
      const y = baseY + amplitude * (1 + noiseVal * 0.25) * Math.sin(x * baseFreq + phase);
      waveXs.push(x);
      waveYs.push(y);
    }

    // Fill wave body — crest curve extending down to canvas bottom
    ctx.beginPath();
    ctx.moveTo(waveXs[0], waveYs[0]);
    for (let i = 1; i < waveXs.length; i++) {
      ctx.lineTo(waveXs[i], waveYs[i]);
    }
    ctx.lineTo(xEnd, height);
    ctx.lineTo(xStart, height);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();

    // Crest outline stroke
    ctx.beginPath();
    ctx.moveTo(waveXs[0], waveYs[0]);
    for (let i = 1; i < waveXs.length; i++) {
      ctx.lineTo(waveXs[i], waveYs[i]);
    }
    ctx.strokeStyle = withAlpha(bg, 0.35);
    ctx.lineWidth = lineWidth;
    ctx.stroke();

    // Detect crest peaks: local minima in Y (smaller Y = higher on canvas = wave crest)
    const peakThreshold = amplitude * 0.4;
    let lastPeakI = -minPeakGap;
    for (let i = 2; i < waveYs.length - 2; i++) {
      const yCurr = waveYs[i];
      if (
        i - lastPeakI >= minPeakGap &&
        yCurr < waveYs[i - 1] &&
        yCurr < waveYs[i + 1] &&
        yCurr < waveYs[i - 2] &&
        yCurr < waveYs[i + 2] &&
        baseY - yCurr > peakThreshold
      ) {
        lastPeakI = i;
        const px = waveXs[i];
        const py = yCurr;
        const curlW = cellSize * 0.4;
        const curlH = amplitude * 0.5;

        ctx.save();

        ctx.beginPath();
        ctx.moveTo(px - curlW * 0.4, py + curlH * 0.1);
        ctx.bezierCurveTo(
          px,              py - curlH * 0.5,
          px + curlW * 0.7, py - curlH * 0.2,
          px + curlW * 0.4, py + curlH * 0.4,
        );
        ctx.strokeStyle = withAlpha(bg, 0.5);
        ctx.lineWidth = lineWidth * 1.2;
        ctx.stroke();

        // Foam dots scattered near the crest peak
        const foamCount = 3 + Math.floor(rand() * 5);
        const foamSpread = cellSize * 0.45;
        for (let f = 0; f < foamCount; f++) {
          const angle = rand() * Math.PI * 2;
          const dist = rand() * foamSpread;
          const fx = px + Math.cos(angle) * dist;
          const fy = py + Math.sin(angle) * dist * 0.5;
          const distFrac = dist / foamSpread;
          const dotRadius = Math.max(0.5, cellSize * 0.04 * (1 - distFrac * 0.6));
          const alpha = 0.7 - distFrac * 0.4;
          ctx.beginPath();
          ctx.arc(fx, fy, dotRadius, 0, Math.PI * 2);
          ctx.fillStyle = withAlpha(bg, alpha);
          ctx.fill();
        }

        ctx.restore();
      }
    }
  }

  ctx.restore();
}

const f = Math.fround;
const UNERI_STEP = 2;

/**
 * Both lanes receive resolved params, but only Canvas receives a seeded PRNG.
 * As in topographic, key the shared field from a structural count. Smooth
 * controls and scrolling must not re-seed the field as they are modulated.
 */
export function resolveUneriNoiseOffset(options: PatternOptions): [number, number] {
  const density = getParam(options, paramDefs, 'density');
  const paritySeed = f(hashString(`nami:uneri:${density}`) / 0x1_0000_0000);
  const [x, y] = hash22(paritySeed, 41);
  return [f(x * 64), f(y * 64)];
}

interface UneriLine {
  readonly baseY: number;
  readonly amplitude: number;
  readonly frequency: number;
  readonly phase: number;
}

/** Float32 twin of the per-line coefficients in nami.frag. */
export function resolveUneriLine(
  index: number,
  baseY: number,
  cellSize: number,
  waveAmplitude: number,
  offset: readonly [number, number],
): UneriLine {
  const amplitudeNoise = f(fbm2D(f(f(index * f(0.17)) + offset[0]), offset[1], 4) / f(0.9375));
  const frequencyNoise = f(f(valueNoise2D(f(f(index * f(0.11)) + offset[0]), f(1 + offset[1])) * 2) - 1);
  const phaseNoise = f(f(valueNoise2D(offset[0], f(f(index * f(0.13)) + offset[1])) * 2) - 1);
  return {
    baseY: f(baseY),
    amplitude: f(f(f(cellSize) * f(waveAmplitude)) * f(f(0.65) + f(f(0.35) * amplitudeNoise))),
    frequency: f(f(2 / f(cellSize)) * f(f(0.85) + f(f(0.15) * frequencyNoise))),
    phase: f(phaseNoise * f(2 * Math.PI)),
  };
}

/** Sample the same Cartesian perturbation and sine field as uneriY(). */
export function sampleUneriLine(line: UneriLine, x: number, offset: readonly [number, number]): number {
  const noise = valueNoise2D(
    f(f(f(x) * f(0.0025)) + offset[0]),
    f(f(line.baseY * f(0.005)) + offset[1]),
  );
  const perturbation = f(f(f(noise * 2) - 1) * f(1.8));
  const angle = f(f(f(f(x) * line.frequency) + line.phase) + perturbation);
  return f(line.baseY + f(line.amplitude * f(Math.sin(angle))));
}

/**
 * Uneri (うねり) — flowing undulation.
 * Dense horizontal sine waves with noise-modulated amplitude and phase.
 *
 * scrollOffset: horizontal translation in pixels. The shared field replaces
 * the former seeded simplex field in both render lanes (pgen#6418).
 */
function drawUneri(
  ctx: CanvasRenderingContext2D,
  options: PatternOptions,
  palette: NamiPalette,
  cellSize: number,
  density: number,
  lineWidth: number,
  scrollOffset: number,
  waveAmplitudeRatio = 0.45,
): void {
  const { width, height } = options;
  const { fgCss } = palette;

  const noiseOffset = resolveUneriNoiseOffset(options);
  const lineSpacing = f(f(cellSize) / f(density));
  const numLines = Math.ceil(f(height / lineSpacing)) + 2;
  const cy = f(height * 0.5);
  const oy = f(cy - f(Math.round(f(cy / lineSpacing)) * lineSpacing));

  ctx.save();
  if (scrollOffset !== 0) {
    ctx.translate(-scrollOffset, 0);
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash([]);

  // Group adjacent lines into color bands cycling through foreground palette
  const bandSize = Math.max(1, Math.round(numLines / (fgCss.length * 2)));

  // Keep the world-space sample lattice fixed for fractional/negative scroll.
  const xStart = Math.floor((scrollOffset - 2 * UNERI_STEP) / UNERI_STEP) * UNERI_STEP;
  const xEnd = Math.ceil((width + scrollOffset + 2 * UNERI_STEP) / UNERI_STEP) * UNERI_STEP;

  for (let i = 0; i < numLines; i++) {
    const baseY = f(f(f(i * lineSpacing) - lineSpacing) + oy);

    const colorIndex = Math.floor(i / bandSize) % fgCss.length;
    ctx.strokeStyle = fgCss[colorIndex];

    const depthT = Math.max(0, Math.min(1, baseY / height));
    ctx.globalAlpha = 0.55 + 0.45 * depthT;
    ctx.lineWidth = lineWidth * (0.6 + 0.4 * depthT);

    const line = resolveUneriLine(i, baseY, cellSize, waveAmplitudeRatio, noiseOffset);

    ctx.beginPath();
    let firstPoint = true;
    for (let x = xStart; x <= xEnd; x += UNERI_STEP) {
      const y = sampleUneriLine(line, x, noiseOffset);

      if (firstPoint) {
        ctx.moveTo(x, y);
        firstPoint = false;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Nami pattern — Japanese wave motifs.
 *
 * Unified from the former static `nami` + animated `nami-drift`
 * (pgen#2054, batch 1). The static look is unchanged when scrollOffset=0;
 * the drift motion now lives in the modulatable `scrollOffset` slider
 * driven by `defaultModulations`.
 */
// scheme-mode: cyclic — wave-band colors from fg pool
export const nami: PatternGenerator = {
  name: 'nami',
  schemeMode: 'cyclic',
  displayName: 'Nami',
  description: 'Japanese wave motifs: Seigaiha fish-scale arcs, Nami-gashira crests, and Uneri ripples',
  paramDefs,
  defaultModulations,
  // Kept as a legacy hint so chooseRenderPath still routes the unified pattern
  // to GPU during the transition (spec §9 AnimatableMeta note).
  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },
  // perf score inherited from the former nami-drift twin (C2 audit).
  perfScore: {
    reference: { isolated_p75_ms: 0.2, composite_4_p75_ms: 0.4 },
    tier: 'low',
  },

  /**
   * GPU acceleration module. When the dispatcher reports
   * `webgl2 + highp + !forceCpu`, the runtime renders this fragment shader.
   *
   * The `u_scrollOffset` uniform is the already-modulated per-frame value.
   * The shader contains NO time math.
   */
  gpu: {
    loadFragSource: () => import('./nami.frag?raw').then((m) => m.default),
    programName: 'nami',
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // We deliberately do NOT call `randomizeDefaults` here — the dispatcher
      // supplies `rand: () => 0`. See DELTA #5 in nami.frag.
      const style = getParam(options, paramDefs, 'style');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const density = getParam(options, paramDefs, 'density');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      // Already-modulated scroll offset (resolveModulatedParams ran host-side).
      const scrollOffset = getParam(options, paramDefs, 'scrollOffset');

      const waveAmplitude = getParam(options, paramDefs, 'waveAmplitude');
      const wavelengthRatio = getParam(options, paramDefs, 'wavelengthRatio');

      return {
        u_uneriNoiseOffset: resolveUneriNoiseOffset(options),
        u_style: style,
        u_cellSize: cellSize,
        u_density: density,
        u_lineWidth: lineWidth,
        u_scrollOffset: scrollOffset,
        u_waveAmplitude: waveAmplitude,
        u_wavelengthRatio: wavelengthRatio,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `scrollOffset` is excluded automatically (symmetric motion-offset
    // slider, default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    // The bg fill is inlined rather than taken from `setupPatternRender` so the
    // shuffle sits in the prologue shape the GPU lane replays
    // (`cyclic-gpu-palette.ts`). `setupPatternRender` is exactly this pair
    // (`_setup.ts`); each style helper used to call it as its own first act, and
    // nothing touches `ctx` or draws from `rand` between there and here, so both
    // the PRNG position and the painted bg are unchanged.
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);
    const palette: NamiPalette = {
      bg,
      fgCss: fg.map(([r, g, b]) => `rgb(${r},${g},${b})`),
    };

    const styleIndex = getParam(options, paramDefs, 'style');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const density = getParam(options, paramDefs, 'density');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    // Scroll offset: read from params (default 0). When modulation is active
    // the host pre-pass has resolved this to the per-frame value.
    const scrollOffset = getParam(options, paramDefs, 'scrollOffset');
    const waveAmplitude = getParam(options, paramDefs, 'waveAmplitude');
    const wavelengthRatio = getParam(options, paramDefs, 'wavelengthRatio');

    switch (styleIndex) {
      case 0:
        drawSeigaiha(ctx, options, palette, cellSize, density, lineWidth, scrollOffset);
        break;
      case 1:
        drawNamiGashira(ctx, options, palette, cellSize, density, lineWidth, scrollOffset, waveAmplitude, wavelengthRatio);
        break;
      case 2:
        drawUneri(ctx, options, palette, cellSize, density, lineWidth, scrollOffset, waveAmplitude);
        break;
      default:
        drawSeigaiha(ctx, options, palette, cellSize, density, lineWidth, scrollOffset);
    }
  },
};
