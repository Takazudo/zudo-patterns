import type { ParamDef, ParamModulation, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults, shuffleArray, createRandom } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

/**
 * Loop duration in seconds — must match `animatable.defaultDurationMs`.
 * Used by the cross-fade window calculation in `generate()`.
 */
const DURATION_SEC = 4;

/**
 * Fraction of the cycle reserved for the cross-fade tail. The last 10% of
 * each cycle fades the current sim state out and the cycle-start state in,
 * so the visible loop seam is invisible without requiring physics
 * periodicity. See the doc-block on `bouncyBalls` below for the rationale.
 */
const CROSS_FADE_FRACTION = 0.1;

/**
 * Fixed simulation timestep in seconds. The render time-step is decoupled
 * from the playback fps — at 30 fps the renderer steps the simulation in
 * sub-frame increments so collision resolution stays stable regardless of
 * the requested playback rate. Deterministic so long as `dt` is fixed.
 */
const SIM_DT = 1 / 120;

/**
 * Param Modulation unification (pgen#2066). bouncy-balls is a SINGLE pattern (no
 * static/drift twin pair): its "animation" is a deterministic physics
 * re-simulation from t=0. Following the Wave 4 recipe step 6 and the
 * already-unified hamon/noren (pgen#2065), unification makes `generate()`
 * STATIC at the time-domain entry by introducing a single time-playhead
 * param — `simPhase` (in seconds) — that REPLACES every read of
 * `options.timeSec`. With no modulation `simPhase` defaults to 0, so the sim
 * runs zero steps and the pattern is static-unless-modulated (it correctly
 * FAILS the animated-patterns "frames differ" suite, like hamon/noren).
 *
 * The physics sliders (`gravity` / `restitution` / `holeIntervalSec`) stay
 * STATIC — they are absolute physical quantities, not a motion carrier;
 * zeroing them (the B-5 migrator's Convention-2 motion zero) would be
 * incoherent, which is exactly why the carrier must be the time playhead.
 *
 * Byte-stable `simSeed`: `randomizeDefaults` draws exactly one `rand()` per
 * slider in `paramDefs`, in order, REGARDLESS of which keys land in the
 * result — the key list (`getStaticParamKeys(paramDefs)`, D1 canonical rule,
 * pgen#3592) only gates writes, never draws. So `simSeed = options.rand()`,
 * consumed right after `randomizeDefaults`, always lands on the same PRNG
 * cursor position no matter which keys are seed-randomized. `simPhase` is
 * excluded from the static set automatically (symmetric motion-offset
 * slider, default 0) — it is read straight from `options.params.simPhase ??
 * 0` (Convention 2: read via getParam, default/center 0).
 *
 * CONVENTION 2 — the playhead's modulation CENTER is 0. A migrated/fresh
 * composition sets `params.simPhase = 0` so the default-preset LFO sweep
 * starts from the origin.
 */
const paramDefs: ParamDef[] = [
  // ballCount controls how many balls are alive at any moment. Higher counts
  // produce a denser, more chaotic bounce field. Clamped to keep CPU work in
  // the medium tier; tier may bump to 'high' for the upper third of this
  // range.
  // pgen#2190 flow-a: modulatable. Key contains 'count' → pgen#2187 heuristic resolves
  // 'structural' (re-seeds the ball field); no explicit profile needed.
  { type: 'slider', key: 'ballCount', label: 'Ball Count', min: 6, max: 24, step: 1, defaultValue: 14 },
  // ballRadius is a fraction of min(width, height). 0.04 keeps the balls
  // small enough that 24 of them at the upper count don't overlap on spawn.
  { type: 'slider', key: 'ballRadius', label: 'Ball Radius', min: 0.025, max: 0.08, step: 0.005, defaultValue: 0.045 },
  // gravity expressed as a multiple of (min canvas dimension) per second^2.
  // The min-dimension scaling keeps the visual feel of falling consistent
  // across viewport aspect ratios — a ball traverses a fixed fraction of the
  // shorter side per second^2 regardless of size. STATIC (a physical
  // constant, not a motion carrier).
  { type: 'slider', key: 'gravity', label: 'Gravity', min: 0.5, max: 3.0, step: 0.1, defaultValue: 1.4 },
  // restitution is the energy preserved on a bounce. Values < 1 let the
  // bounce field decay over time (sleepy balls), values close to 1 stay
  // chaotic. Floor bounces use a slightly higher value so balls don't pile
  // up motionless at the bottom. STATIC.
  { type: 'slider', key: 'restitution', label: 'Restitution', min: 0.65, max: 0.95, step: 0.01, defaultValue: 0.85 },
  // holeIntervalSec is the average period between floor-hole open events.
  // A hole is open for `holeDurationSec` (fixed at ~0.45s, see HOLE_DURATION
  // constant inside generate()). STATIC.
  { type: 'slider', key: 'holeIntervalSec', label: 'Hole Interval (s)', min: 0.4, max: 1.6, step: 0.1, defaultValue: 0.8 },
  // Pattern Granularity Refactor (pgen#2103): replaces options.zoom. B-geo M1.
  // Scale > 1 → larger balls, stronger gravity; < 1 → smaller, weaker.
  // migrationFormula: identity (oldZoom → newValue); default 1 = zoom=1.
  // pgen#2190 flow-a: deliberately NOT modulatable — granularity modulation forces
  // full CPU regen per frame (no GPU fast-path); pattern does not opt in.
  granularityParam({ label: 'Scale' }),
  // simPhase is the animation playhead in SECONDS (pgen#2066 unification). It
  // replaces the old `options.timeSec` read: the simulation is stepped from
  // 0 to `cycleT = simPhase mod DURATION_SEC`, and the cross-fade seam math
  // uses the same `simPhase`. With no modulation it defaults to 0 → the sim
  // runs zero steps → a static frame (static-unless-modulated).
  //
  // Range [-DURATION_SEC, DURATION_SEC] = [-4, 4] comfortably holds the
  // center-0 sawtooth swing of ±2 (peak-to-peak 4 = one full loop) with
  // headroom. modulatable; default 0.
  { type: 'slider', key: 'simPhase', label: 'Sim Phase', min: -DURATION_SEC, max: DURATION_SEC, step: 0.001, defaultValue: 0 },
  {
    // Floor-hole width as a fraction of canvas width (midpoint of the 0.08..0.18 range).
    // hardcoded-const: range was fixed at 0.08..0.18; this param sets the midpoint.
    // seedRandomize:false is a legacy flag ignored by the randomizer (pgen#3468) —
    // this slider still draws a rand() and now seed-randomizes like any other
    // ordinary slider (pgen#3592: previously omitted by the local key-list, a bug).
    key: 'holeWidthFrac',
    label: 'Hole Width',
    type: 'slider',
    min: 0.05,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.13,
    advanced: true,
  },
  {
    // Horizontal velocity damping factor on floor contact. hardcoded-const: was 0.96.
    // seedRandomize:false is a legacy flag ignored by the randomizer (pgen#3468) —
    // this slider still draws a rand() and now seed-randomizes like any other
    // ordinary slider (pgen#3592: previously omitted by the local key-list, a bug).
    key: 'floorDamping',
    label: 'Floor Damping',
    type: 'slider',
    min: 0.8,
    max: 1.0,
    step: 0.01,
    defaultValue: 0.96,
    advanced: true,
  },
];

/**
 * Default modulation preset (pgen#2066). The legacy motion was the simulation
 * stepped by `timeSec` advancing linearly across the [0, DURATION_SEC] loop.
 * A linear ramp over one loop is exactly a sawtooth LFO, rate 1 (one sweep
 * per loop), phase 0, applied to the `simPhase` playhead.
 *
 * The §4.1 sawtooth is `2·frac(τ) − 1 ∈ [-1, 1]`, so to sweep the playhead
 * across a full DURATION_SEC=4 second loop the peak-to-peak must be 4 ⇒
 * depth = DURATION_SEC / 2 = 2. (depth=4 would DOUBLE the playback speed —
 * verify peak-to-peak = 2·depth = 4.)
 *
 * Center 0 (Convention 2) makes `simPhase` swing [-2, 2] rather than the
 * legacy [0, 4]. That is a half-loop phase SHIFT vs the old `timeSec` sweep,
 * but the cross-fade loop seam (`cycleT = simPhase mod DURATION_SEC`, which
 * wraps frame N back to cycleT=0) keeps the boundary seamless at every phase,
 * so the shift is invisible. The sim re-simulates deterministically from
 * `cycleT`, so the rendered output is exactly periodic with period
 * DURATION_SEC regardless of the phase offset.
 */
const PRESET_DEPTH = DURATION_SEC / 2; // = 2; sawtooth peak-to-peak 2·depth = 4 = one loop
const defaultModulations: Record<string, ParamModulation> = {
  simPhase: {
    paramKey: 'simPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PRESET_DEPTH],
  },
};

/**
 * Bouncy Balls — CPU-only pattern. A set of `ballCount` palette-coloured
 * balls fall under gravity from above the canvas, bouncing on the floor,
 * side walls, and each other. At intervals a segment of the floor "opens" —
 * any ball whose centre overlaps the open region falls through (collision
 * with the floor is suppressed for that ball) and is replaced by a fresh
 * ball spawning above the canvas at a randomised x position.
 *
 * Static-unless-modulated (pgen#2066): `generate()` reads its time playhead from
 * the `simPhase` param (default 0), NOT from `options.timeSec`. At
 * `simPhase = 0` the sim runs zero steps — a static frame. The motion is
 * supplied entirely by the default modulation preset (a sawtooth sweep of
 * `simPhase` across one loop). `options.timeSec` is intentionally ignored.
 *
 * Determinism: the entire simulation is re-run from cycleT=0 each render. The
 * state machine is a deterministic function of (seed, simPhase, params), so
 * the same (seed, simPhase) pair always produces the same pixel output.
 *
 * Stable iteration order: ball–ball pair collisions and floor-hole overlaps
 * are processed in canonical sorted order (i < j over pair indices, ball
 * index ascending for floor checks) so simultaneous events resolve in a
 * permutation-stable way.
 *
 * Loopability (cross-fade design choice): a stateful gravity + spawn +
 * despawn simulation has no natural periodicity at `defaultDurationMs`.
 * Rather than warp physics to force a periodic state (which would visibly
 * distort the motion), we deliberately cross-fade the last
 * CROSS_FADE_FRACTION of each cycle: the current sim state alpha-fades out
 * while the cycle-start state alpha-fades in. `cycleT = simPhase mod
 * durationSec` wraps frame N back to cycleT = 0, so frame N renders
 * identically to frame 0 — passing the loop-boundary MSE test by
 * construction. Do not "fix" the cross-fade; periodic physics would
 * require either an exact-period spawner or a position-warping force,
 * both of which would be visually worse than this seam-smoothing trick.
 *
 * Performance tier: starts at 'medium' (~3–5 ms isolated_p75 at 800² for
 * 14 balls + ~7 sim steps/frame).
 */
export const bouncyBalls: PatternGenerator = {
  name: 'bouncy-balls',
  displayName: 'Bouncy Balls',
  description: 'Gravity-bouncing balls with a periodic floor hole that drops a ball and spawns a new one above',
  paramDefs,
  defaultModulations,
  animatable: {
    defaultDurationMs: DURATION_SEC * 1000,
    defaultFps: 30,
    loopable: true,
  },
  perfScore: {
    // Placeholder until composite-perf-baseline.json is re-measured for this
    // pattern. Conservative medium-tier estimate; expect a follow-up bump
    // to 'high' if the audit shows isolated_p75 > 5 ms.
    reference: { isolated_p75_ms: 3.5, composite_4_p75_ms: 7.0 },
    tier: 'medium',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `simPhase` is excluded automatically (symmetric motion-offset slider,
    // default 0). `randomizeDefaults` always draws one rand() per slider
    // regardless of the key list, so `simSeed = options.rand()` below still
    // lands on the same PRNG cursor position as before this change.
    options = randomizeDefaults(options, paramDefs, options.rand, getStaticParamKeys(paramDefs));

    // Read params (clamped via getParam — never reach into options.params).
    const ballCount = Math.round(getParam(options, paramDefs, 'ballCount'));
    const ballRadiusFrac = getParam(options, paramDefs, 'ballRadius');
    const gravityMul = getParam(options, paramDefs, 'gravity');
    const restitution = getParam(options, paramDefs, 'restitution');
    const holeIntervalSec = getParam(options, paramDefs, 'holeIntervalSec');

    // Animation playhead in SECONDS. Replaces the old `options.timeSec` read:
    // generate() is now static at the time-domain entry (simPhase=0 → no
    // steps). When modulation is active the host §8 pre-pass has resolved
    // this to the per-frame value; `options.timeSec` is intentionally ignored.
    const simPhase = getParam(options, paramDefs, 'simPhase');

    // Background — REQUIRED first draw call. palette[0] is the bg role.
    ctx.fillStyle = colorScheme.palette[0];
    ctx.fillRect(0, 0, width, height);

    // Foreground colour pool — palette[1..7] shuffled deterministically.
    // Each ball gets a stable colour index assigned at sim-setup time.
    const fgColors = shuffleArray(colorScheme.palette.slice(1), options.rand);

    const minDim = Math.min(width, height);
    // Granularity (pgen#2103) replaces options.zoom. Scale > 1 → larger balls,
    // stronger gravity (camera-zoom feel); default 1 = identity (zoom=1).
    const scale = getParam(options, paramDefs, 'granularity');
    const ballR = Math.max(2, ballRadiusFrac * minDim * scale);
    // Gravity in pixels per second^2 — see paramDefs note above. Scaled by
    // granularity so falling speed in pixels-per-second matches the visual scale.
    const gravity = gravityMul * minDim * scale;
    // Floor hole geometry. HOLE_DURATION_SEC is the time a hole stays open.
    // holeWidthFrac param sets the midpoint of the per-event width range (±5% jitter).
    const HOLE_DURATION_SEC = 0.45;
    const holeWidthFrac = getParam(options, paramDefs, 'holeWidthFrac');
    const HOLE_MIN_WIDTH_FRAC = Math.max(0.01, holeWidthFrac - 0.05);
    const HOLE_MAX_WIDTH_FRAC = holeWidthFrac + 0.05;

    // Derive a stable numeric seed for the simulation PRNG from options.rand
    // so the simulation reproduces identically across (seed, simPhase) pairs
    // regardless of how many PRNG calls preceded it from upstream callers.
    const simSeed = Math.floor(options.rand() * 0x1_0000_0000);
    // Independent sim PRNG: never touch options.rand again past this point.
    const simRand = createRandom(simSeed);

    // ── Precompute initial ball states ───────────────────────────────────
    // Each ball gets a starting x/y above the canvas and a small horizontal
    // velocity. Vertical velocity starts at 0 (pure free-fall onset).
    interface Ball {
      x: number;
      y: number;
      vx: number;
      vy: number;
      colorIdx: number; // index into fgColors
      // Floor-hole pass-through state. When set, the ball ignores floor
      // collision and falls until below canvas, at which point it respawns.
      passingThrough: boolean;
    }

    const balls: Ball[] = [];
    for (let i = 0; i < ballCount; i++) {
      balls.push({
        // Start positions spread across the width with small jitter.
        x: ((i + 0.5) / ballCount) * width + (simRand() - 0.5) * (width / ballCount) * 0.6,
        // Start above the canvas, staggered so they don't all land at once.
        y: -ballR - simRand() * minDim * 0.5,
        vx: (simRand() - 0.5) * minDim * 0.3,
        vy: 0,
        colorIdx: i % fgColors.length,
        passingThrough: false,
      });
    }
    // Snapshot the initial state — used for the cross-fade "next-cycle"
    // overlay near the loop seam.
    const initialBalls: Ball[] = balls.map((b) => ({ ...b }));

    // ── Precompute floor-hole event schedule ─────────────────────────────
    // The schedule is a fixed-length array of (openTime, x, halfWidth) — a
    // deterministic function of the sim PRNG so simulating from t=0 to any
    // time always picks up the same events in the same order. We cover
    // slightly more than one cycle so cross-fade lookahead works smoothly.
    interface HoleEvent {
      tOpen: number;
      x: number;
      halfWidth: number;
    }
    const holes: HoleEvent[] = [];
    {
      let tCursor = holeIntervalSec * 0.4; // small offset before first hole
      const endT = DURATION_SEC * 1.2;
      while (tCursor < endT) {
        const widthFrac = HOLE_MIN_WIDTH_FRAC + simRand() * (HOLE_MAX_WIDTH_FRAC - HOLE_MIN_WIDTH_FRAC);
        const halfW = (widthFrac * width) / 2;
        const xCenter = halfW + simRand() * (width - 2 * halfW);
        holes.push({ tOpen: tCursor, x: xCenter, halfWidth: halfW });
        // Jitter the next interval by ±30% so the hole rhythm isn't strictly
        // periodic — keeps the seam less perceptible.
        const jitter = 1 + (simRand() - 0.5) * 0.6;
        tCursor += holeIntervalSec * jitter;
      }
    }

    /** Returns the currently-open hole at sim time t, or null. */
    function openHoleAt(t: number): HoleEvent | null {
      // Linear scan is fine — holes is small (≈ DURATION_SEC * 1.2 / interval).
      for (let i = 0; i < holes.length; i++) {
        const h = holes[i]!;
        if (t >= h.tOpen && t < h.tOpen + HOLE_DURATION_SEC) return h;
      }
      return null;
    }

    // ── Step the simulation from 0 to cycleT ────────────────────────────
    // Wrap to a single cycle. At simPhase = DURATION_SEC (one full loop),
    // cycleT = 0 — so the render matches frame 0 and the loop-boundary MSE
    // test passes by construction. The wrap also handles negative simPhase
    // (the center-0 sawtooth preset sweeps simPhase through [-2, 2]).
    const cycleT = wrapIndex(simPhase, DURATION_SEC);

    /**
     * Respawn a ball above the canvas with a fresh randomised x and a small
     * horizontal velocity. Used both for floor-hole drops and for balls
     * that fall below the canvas through the open region. Consumes simRand
     * unconditionally so the PRNG sequence is stable regardless of which
     * balls fall through.
     */
    function respawn(b: Ball) {
      b.x = ballR + simRand() * (width - 2 * ballR);
      b.y = -ballR - simRand() * minDim * 0.3;
      b.vx = (simRand() - 0.5) * minDim * 0.3;
      b.vy = 0;
      b.passingThrough = false;
    }

    // Adaptive step count — exact dt avoids drift from floating-point sums.
    const totalSteps = Math.floor(cycleT / SIM_DT);
    for (let step = 0; step < totalSteps; step++) {
      const t = step * SIM_DT;
      const hole = openHoleAt(t);

      // 1) Integrate gravity + position for each ball.
      for (let i = 0; i < balls.length; i++) {
        const b = balls[i]!;
        b.vy += gravity * SIM_DT;
        b.x += b.vx * SIM_DT;
        b.y += b.vy * SIM_DT;
      }

      // 2) Wall collisions (left/right) — always reflect. Process balls in
      //    index order for stable iteration.
      for (let i = 0; i < balls.length; i++) {
        const b = balls[i]!;
        if (b.x - ballR < 0) {
          b.x = ballR;
          b.vx = -b.vx * restitution;
        } else if (b.x + ballR > width) {
          b.x = width - ballR;
          b.vx = -b.vx * restitution;
        }
      }

      // 3) Floor collision — suppressed if the ball is over an open hole.
      //    Once a ball is `passingThrough`, the floor never bounces it
      //    again until it respawns. This avoids the edge case where a ball
      //    on the boundary of the hole would bounce on one frame and pass
      //    through on the next, producing a visible stutter.
      for (let i = 0; i < balls.length; i++) {
        const b = balls[i]!;
        if (!b.passingThrough && hole !== null) {
          const dx = Math.abs(b.x - hole.x);
          if (dx <= hole.halfWidth && b.y + ballR >= height) {
            b.passingThrough = true;
          }
        }
        if (b.y + ballR > height) {
          if (b.passingThrough) {
            // Let the ball continue past the floor — no bounce response.
          } else {
            b.y = height - ballR;
            b.vy = -Math.abs(b.vy) * restitution;
            // Horizontal damping on floor contact — controlled by floorDamping param.
            b.vx *= getParam(options, paramDefs, 'floorDamping');
          }
        }
      }

      // 4) Ball–ball collisions (elastic with restitution multiplier).
      //    Canonical pair order (i < j) so iteration order is stable.
      for (let i = 0; i < balls.length; i++) {
        for (let j = i + 1; j < balls.length; j++) {
          const a = balls[i]!;
          const c = balls[j]!;
          const dx = c.x - a.x;
          const dy = c.y - a.y;
          const distSq = dx * dx + dy * dy;
          const minDist = 2 * ballR;
          if (distSq < minDist * minDist && distSq > 1e-12) {
            const dist = Math.sqrt(distSq);
            const nx = dx / dist;
            const ny = dy / dist;
            // Positional correction — split overlap evenly.
            const overlap = minDist - dist;
            a.x -= nx * overlap * 0.5;
            a.y -= ny * overlap * 0.5;
            c.x += nx * overlap * 0.5;
            c.y += ny * overlap * 0.5;
            // Relative velocity along the normal.
            const dvx = c.vx - a.vx;
            const dvy = c.vy - a.vy;
            const vn = dvx * nx + dvy * ny;
            if (vn < 0) {
              // Equal mass elastic collision (mass cancels in 1D normal
              // exchange); apply restitution multiplier for energy loss.
              const impulse = -vn * restitution;
              a.vx -= impulse * nx;
              a.vy -= impulse * ny;
              c.vx += impulse * nx;
              c.vy += impulse * ny;
            }
          }
        }
      }

      // 5) Respawn any ball that has fallen below the canvas.
      for (let i = 0; i < balls.length; i++) {
        const b = balls[i]!;
        if (b.y - ballR > height) {
          respawn(b);
        }
      }
    }

    // ── Render the simulation state ──────────────────────────────────────

    /**
     * Draw the given ball list onto ctx at the supplied global alpha.
     * Canonical drawing order — ascending index — so cross-fade overlays
     * land deterministically.
     */
    function drawBalls(list: Ball[], alpha: number) {
      ctx.save();
      ctx.globalAlpha = alpha;
      for (let i = 0; i < list.length; i++) {
        const b = list[i]!;
        // Skip balls that are entirely off-screen to avoid wasted work
        // and to keep the cross-fade clean (off-screen balls shouldn't
        // contribute to the fade-in).
        if (b.x + ballR < 0 || b.x - ballR > width) continue;
        if (b.y + ballR < 0 || b.y - ballR > height) continue;
        ctx.fillStyle = fgColors[b.colorIdx % fgColors.length] ?? fgColors[0]!;
        ctx.beginPath();
        ctx.arc(b.x, b.y, ballR, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Cross-fade window — see doc-block on `bouncyBalls` for rationale.
    const fadeStart = DURATION_SEC * (1 - CROSS_FADE_FRACTION);
    if (cycleT > fadeStart) {
      const fadeT = (cycleT - fadeStart) / (DURATION_SEC * CROSS_FADE_FRACTION);
      // Previous-cycle (current sim) fades out; next-cycle (initial state)
      // fades in. At cycleT = DURATION_SEC the wrap forces cycleT = 0 (not
      // reached here, but documents intent). Approaching the seam the
      // initial state dominates, producing a visually smooth handoff.
      drawBalls(balls, 1 - fadeT);
      drawBalls(initialBalls, fadeT);
    } else {
      drawBalls(balls, 1);
    }
  },
};
