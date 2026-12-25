import type { ParamDef, ParamModulation, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getRole, getStaticParamKeys, paletteAt, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

/**
 * Duration in seconds matching defaultDurationMs.
 *
 * The render fades circles in from alpha=0 at t=0, peaks at the midpoint, and
 * fades back to alpha=0 at t=DURATION_SEC. Since collision physics with
 * arbitrary radii and starting velocities is chaotic, exact periodicity is
 * unreachable — the fade makes frame 0 and frame N pixel-identical (both pure
 * background) so the loop boundary is seamless regardless of simulation drift.
 */
const DURATION_SEC = 6;

/**
 * Fixed simulation tick rate. The render re-simulates from step 0 every time,
 * stepping at this rate; the step count is `round(playhead * SIM_FPS)`, so the
 * simulation is a pure function of the `playhead` param (pgen#2067). SIM_FPS is
 * decoupled from the playback fps so that re-rendering the same playhead at a
 * different playback fps still produces the same pixels (F-7 frame-independence).
 */
const SIM_FPS = 60;
const SIM_DT = 1 / SIM_FPS;

/**
 * Hard cap on circle count. The re-simulate-from-zero strategy is O(N² · steps)
 * per frame. At N=20 and the worst step count (timeSec=DURATION_SEC=6 →
 * 360 steps), that is ≈144k pair-checks per frame, well within the CPU budget.
 */
const MAX_CIRCLE_COUNT = 20;

// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// Profiles via heuristic — count → structural ("count" needle + int step),
// minRadius/maxRadius/speed → stepped (int), granularity → granularity,
// playhead → smooth (float; the motion carrier).
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'count', label: 'Circle Count', min: 4, max: MAX_CIRCLE_COUNT, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'minRadius', label: 'Min Radius', min: 8, max: 40, step: 1, defaultValue: 16 },
  { type: 'slider', key: 'maxRadius', label: 'Max Radius', min: 20, max: 80, step: 1, defaultValue: 36 },
  { type: 'slider', key: 'speed', label: 'Speed', min: 20, max: 300, step: 10, defaultValue: 120 },
  // Pattern Granularity Refactor (pgen#2103): replaces options.zoom. B-tmp M1.
  // granularity > 1 → smaller radii, slower speed; < 1 → larger, faster.
  // migrationFormula: identity (oldZoom → newValue); default 1 = zoom=1.
  // Modulatable per pgen#2185 carve-out (profile 'granularity'): EXPENSIVE full-CPU regen per frame; use sparingly.
  granularityParam(),
  // Motion carrier (param-modulation unification, pgen#2067). `playhead` is the
  // simulation time in SECONDS. It replaces the internal `options.timeSec`
  // reads — at playhead=0 (its default) the sim has stepped 0 times and the
  // alpha envelope is 0, so the pattern renders a STILL frame (pure
  // background), identical to the pre-epic static output. Animation comes
  // ONLY from modulating this param (the default preset below), never from
  // raw `timeSec`. Range [−DURATION_SEC, DURATION_SEC] comfortably holds the
  // preset's ±DURATION_SEC/2 swing without the resolver clamp biting.
  {
    type: 'slider',
    key: 'playhead',
    label: 'Playhead',
    min: -DURATION_SEC,
    max: DURATION_SEC,
    step: 0.01,
    defaultValue: 0,
  },
];

/**
 * Default modulation preset (param-modulation unification, pgen#2067).
 *
 * Drives ONLY the `playhead`. Sawtooth, NOT sine: the legacy ping-pong motion
 * is the simulation advancing forward over time — a strictly one-directional
 * linear ramp of simulated seconds, never an oscillation. A sawtooth LFO
 * (rate 1, depth DURATION_SEC/2) reproduces exactly that linear advance:
 *
 *   playhead(τ) = (DURATION_SEC/2)·(2·frac(τ) − 1) = DURATION_SEC·frac(τ) − DURATION_SEC/2
 *
 * which sweeps monotonically and is value-seamless at the τ-wrap boundary
 * (source(0) === source(T)). A sine here would impose a back-and-forth time
 * scrub (FM-style) the legacy motion never had. The raw playhead sweeps
 * [−DURATION_SEC/2, +DURATION_SEC/2]; `generate()` WRAPS it modulo DURATION_SEC
 * (mirroring bouncy-balls.ts's `cycleT`) so the full sweep covers a complete
 * seamless [0, DURATION_SEC) loop. The single blank still (envelope 0) lands
 * where the wrapped playhead passes through 0 ≡ DURATION_SEC — the seamless
 * loop point, not an entire blank half (pgen#2067 fix).
 */
const PLAYHEAD_PRESET_DEPTH = DURATION_SEC / 2; // seconds; ±3s around playhead center 0

const defaultModulations: Record<string, ParamModulation> = {
  playhead: {
    paramKey: 'playhead',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PLAYHEAD_PRESET_DEPTH],
  },
};

/**
 * Ping-Pong — CPU-only animated pattern (param-modulation unified, pgen#2067).
 *
 * Static-unless-modulated: `generate()` no longer reads `options.timeSec`. The
 * simulation step count AND the per-circle alpha envelope both run off the
 * modulatable `playhead` param (seconds). At its 0 default the sim steps 0
 * times and the envelope is 0 → a single still frame, byte-identical to the
 * pre-epic static pattern. The legacy continuous motion is reproduced by the
 * `defaultModulations` sawtooth driving `playhead` linearly across the loop.
 *
 * A handful of circles drift in straight lines, reflecting off the canvas
 * edges and reversing direction on circle–circle contact. Each collision is a
 * 1D-style ping-pong reversal: the two circles swap their velocity vectors at
 * the moment of impact. The result is a low-key billiards-style loop with
 * unpredictable trajectories.
 *
 * Determinism strategy:
 *   - All initial state (positions, velocities, radii, colors) is sampled
 *     deterministically from `rand()` after `randomizeDefaults`.
 *   - The simulator runs from step 0 every render with a fixed timestep
 *     (SIM_DT). The number of steps is `round(playhead * SIM_FPS)`. Since the
 *     initial state and step rule are both deterministic, identical
 *     `playhead` inputs always produce identical post-collision state — no
 *     float drift across worker/browser/Node renderers.
 *   - When two collisions land on the same step, pairs are processed in a
 *     canonical (min(i,j), max(i,j)) order so iteration-order between
 *     engines cannot silently diverge.
 *
 * Loop strategy:
 *   - Collision physics is chaotic, so periodicity is not achievable.
 *     Instead, the playhead is first WRAPPED modulo DURATION_SEC (so the
 *     center-0 sawtooth's [−3, +3] sweep maps onto a full [0, 6) loop), and
 *     the per-circle alpha is `sin(π · wrapped / DURATION_SEC)`, which is 0 at
 *     wrapped=0 and wrapped=DURATION_SEC. The wrap point (6 ≡ 0) is the single
 *     blank still where frame N and frame 0 render pixel-identical — no seam,
 *     no blank half (pgen#2067 fix).
 */
// scheme-mode: semantic — bg + per-circle color from fg pool
export const pingPong: PatternGenerator = {
  name: 'ping-pong',
  displayName: 'Ping Pong',
  description: 'Circles bouncing off edges and reversing direction on contact — CPU-only animated loop',
  paramDefs,
  defaultModulations,
  animatable: {
    defaultDurationMs: DURATION_SEC * 1000,
    defaultFps: 30,
    loopable: true,
  },
  // Estimated cost — N≤20 with O(N² · 360) pair-checks per worst-case frame
  // is comfortably in the medium tier. Refreshed when C2 baseline re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 4.0, composite_4_p75_ms: 7.0 },
    tier: 'medium',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `playhead` is excluded automatically (symmetric motion-offset slider,
    // default 0; read via getParam below).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    // Motion playhead in seconds (the modulatable carrier). The resolver has
    // already applied any modulation, so this is the per-frame time value.
    // Deliberately NOT options.timeSec — the pattern is static unless this
    // param is modulated.
    const playhead = getParam(options, paramDefs, 'playhead');

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const count = Math.min(MAX_CIRCLE_COUNT, getParam(options, paramDefs, 'count'));
    const minRadiusParam = getParam(options, paramDefs, 'minRadius') / granularity;
    const maxRadiusParam = getParam(options, paramDefs, 'maxRadius') / granularity;
    // Guarantee min <= max even if the user inverts the sliders.
    const minRadius = Math.min(minRadiusParam, maxRadiusParam);
    const maxRadius = Math.max(minRadiusParam, maxRadiusParam);
    const speed = getParam(options, paramDefs, 'speed') / granularity;

    // --- Initial-state generation. rand() is consumed in a fixed order so
    // adding/removing sliders elsewhere never silently reshuffles starts. ---

    const xs = new Float64Array(count);
    const ys = new Float64Array(count);
    const vxs = new Float64Array(count);
    const vys = new Float64Array(count);
    const radii = new Float64Array(count);
    const colors: string[] = new Array(count);

    // Initial placement: place each circle with rejection — if it overlaps an
    // already-placed circle, retry a bounded number of times with new rand()
    // draws. The rand sequence is fully consumed regardless of acceptance, so
    // PRNG stability holds.
    const PLACE_ATTEMPTS = 16;
    for (let i = 0; i < count; i++) {
      const r = minRadius + rand() * (maxRadius - minRadius);
      radii[i] = r;

      let px = 0;
      let py = 0;
      for (let attempt = 0; attempt < PLACE_ATTEMPTS; attempt++) {
        // Always consume two rand()s per attempt so the sequence is stable.
        const u = rand();
        const v = rand();
        const candX = r + u * Math.max(1, width - 2 * r);
        const candY = r + v * Math.max(1, height - 2 * r);
        let ok = true;
        for (let j = 0; j < i; j++) {
          const dx = candX - xs[j];
          const dy = candY - ys[j];
          const minDist = r + radii[j];
          if (dx * dx + dy * dy < minDist * minDist) {
            ok = false;
            break;
          }
        }
        // On the last attempt, accept regardless — overlap is then resolved
        // by the first simulation step's collision response.
        if (ok || attempt === PLACE_ATTEMPTS - 1) {
          px = candX;
          py = candY;
          if (ok) {
            // Fast-forward remaining rand draws so the consumption count per
            // circle stays constant.
            for (let k = attempt + 1; k < PLACE_ATTEMPTS; k++) {
              rand();
              rand();
            }
            break;
          }
        }
      }
      xs[i] = px;
      ys[i] = py;

      // Velocity: random direction at fixed speed. Avoid zero magnitude by
      // taking the angle directly instead of sampling a 2D vector.
      const angle = rand() * Math.PI * 2;
      vxs[i] = Math.cos(angle) * speed;
      vys[i] = Math.sin(angle) * speed;

      colors[i] = fgColors.length > 0 ? paletteAt(colorScheme, (i % 7) + 1) : getRole(colorScheme, 'fg');
    }

    // --- Simulation: step from t=0 to the playhead at SIM_DT intervals. ---
    // WRAP the playhead modulo DURATION_SEC (mirroring bouncy-balls.ts's
    // `cycleT`). The center-0 sawtooth preset sweeps playhead through [−3, +3];
    // wrapping maps that whole sweep onto a full seamless [0, 6) loop. Without
    // the wrap the negative half floored to totalSteps=0 + envelope≤0, blanking
    // the entire first half of the loop (pgen#2067 bug).
    const wrapped = wrapIndex(playhead, DURATION_SEC);
    const totalSteps = Math.round(wrapped * SIM_FPS);

    // Scratch buffer for collision pairs detected this step. Sized to the
    // worst case so we can avoid allocations inside the hot loop.
    const pairBuffer = new Int32Array(count * count);

    for (let step = 0; step < totalSteps; step++) {
      // 1) Integrate positions.
      for (let i = 0; i < count; i++) {
        xs[i] += vxs[i] * SIM_DT;
        ys[i] += vys[i] * SIM_DT;
      }

      // 2) Wall reflection: reverse the perpendicular velocity component on
      // any edge crossing and clamp the position back inside.
      for (let i = 0; i < count; i++) {
        const r = radii[i];
        if (xs[i] < r) {
          xs[i] = r;
          if (vxs[i] < 0) vxs[i] = -vxs[i];
        } else if (xs[i] > width - r) {
          xs[i] = width - r;
          if (vxs[i] > 0) vxs[i] = -vxs[i];
        }
        if (ys[i] < r) {
          ys[i] = r;
          if (vys[i] < 0) vys[i] = -vys[i];
        } else if (ys[i] > height - r) {
          ys[i] = height - r;
          if (vys[i] > 0) vys[i] = -vys[i];
        }
      }

      // 3) Detect pairs that overlap this step. Indices appended in (i<j)
      // order — i increases in the outer loop and j>i in the inner, so the
      // pair list is already sorted by (i, then j). This is the canonical
      // order required for cross-engine determinism (see F-7 spec).
      let pairCount = 0;
      for (let i = 0; i < count; i++) {
        for (let j = i + 1; j < count; j++) {
          const dx = xs[j] - xs[i];
          const dy = ys[j] - ys[i];
          const sumR = radii[i] + radii[j];
          if (dx * dx + dy * dy < sumR * sumR) {
            pairBuffer[pairCount * 2] = i;
            pairBuffer[pairCount * 2 + 1] = j;
            pairCount++;
          }
        }
      }

      // 4) Resolve each pair by swapping velocity vectors (1D-style
      // ping-pong reversal), but only if they are still approaching — two
      // already-separating circles that are still inside the overlap
      // threshold would otherwise re-stick on every subsequent step.
      for (let p = 0; p < pairCount; p++) {
        const i = pairBuffer[p * 2];
        const j = pairBuffer[p * 2 + 1];
        const dx = xs[j] - xs[i];
        const dy = ys[j] - ys[i];
        const relVx = vxs[j] - vxs[i];
        const relVy = vys[j] - vys[i];
        // Dot product of separation and relative velocity. Negative ⇒ closing.
        if (dx * relVx + dy * relVy < 0) {
          const tmpVx = vxs[i];
          const tmpVy = vys[i];
          vxs[i] = vxs[j];
          vys[i] = vys[j];
          vxs[j] = tmpVx;
          vys[j] = tmpVy;
        }
      }
    }

    // --- Render with a sinusoidal alpha envelope keyed to the WRAPPED playhead
    // (NOT raw timeSec) so the step count and the envelope stay in lockstep on
    // the same [0, DURATION_SEC) loop — a desync here would re-introduce the
    // blank-half / seam bug. ---
    const envelope = Math.sin((Math.PI * wrapped) / DURATION_SEC);
    // Numeric noise around π · 1 can drive sin slightly negative; clamp.
    const alpha = envelope > 0 ? envelope : 0;

    if (alpha > 0) {
      ctx.globalAlpha = alpha;
      for (let i = 0; i < count; i++) {
        ctx.fillStyle = colors[i];
        ctx.beginPath();
        ctx.arc(xs[i], ys[i], radii[i], 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
  },
};
