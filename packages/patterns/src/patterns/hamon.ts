import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import {
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';

/**
 * Loop period in seconds — must equal animatable.defaultDurationMs / 1000.
 * Each ripple's lifetime is bounded by this period, and the schedule is
 * mirrored across the loop boundary (each ripple is also rendered at
 * startTime − DURATION_SEC) so the wave that's just leaving frame at t=0
 * is the same wave entering frame at t=DURATION_SEC — seamless loop.
 */
const DURATION_SEC = 6;

/**
 * Hard cap on the number of seeded parent ripples. Combined with the
 * pair-based child schedule, the worst case is N_PARENTS + C(N_PARENTS, 2)
 * total ripples per frame. At N_PARENTS=12 that's 12 + 66 = 78 ripples —
 * well within the per-frame budget for CPU-only stroke rendering.
 *
 * IMPORTANT determinism contract (read the issue description before
 * relaxing this): children do NOT recursively spawn grandchildren. That
 * constraint is what keeps the simulation tractable, deterministic, and
 * still visually rich. The "intersections beget intersections" rule is
 * genuinely chaotic and would drift across reloads if we let it recurse.
 */
const N_PARENTS_MAX = 12;

const paramDefs: ParamDef[] = [
  {
    // pgen#2190 flow-a: key contains 'count' → heuristic 'structural' (re-seeds the
    // parent-ripple field); no explicit profile needed.
    type: 'slider',
    key: 'parentCount',
    label: 'Parent Ripples',
    min: 4,
    max: N_PARENTS_MAX,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'speedScale',
    label: 'Expansion Speed',
    min: 0.4,
    max: 1.6,
    step: 0.05,
    defaultValue: 1.0,
  },
  {
    type: 'slider',
    key: 'lifetimeFrac',
    label: 'Ripple Lifetime',
    min: 0.4,
    max: 1.0,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'strokeWidth',
    label: 'Stroke Width',
    min: 0.5,
    max: 3.0,
    step: 0.1,
    defaultValue: 1.4,
  },
  // Motion-coordinate param (pgen#2065 unification). `ripplePhase` is the
  // animation playhead in SECONDS — it replaces the old `options.timeSec`
  // entry into the ripple-age math. At 0 the frame is the static t=0 look;
  // the default modulation preset (sawtooth, depth 3) sweeps it across one
  // full DURATION_SEC=6 loop to reproduce the legacy expanding-ripple motion.
  //
  // Range [-DURATION_SEC, DURATION_SEC] = [-6, 6] comfortably holds the
  // center-0 sawtooth swing of ±3 with headroom. modulatable; default 0.
  {
    type: 'slider',
    key: 'ripplePhase',
    label: 'Ripple Phase',
    min: -DURATION_SEC,
    max: DURATION_SEC,
    step: 0.05,
    defaultValue: 0,
  },
  granularityParam(),
  // Per-parent speed jitter amplitude — deviation span around 1.0x speed.
  // Default 0.5 gives the ±25% jitter (0.75 + rand()*0.5). seedRandomize:false.
  { type: 'slider', key: 'speedJitter', label: 'Speed Jitter', min: 0, max: 1, step: 0.05, defaultValue: 0.5, advanced: true },
  // Alpha envelope peak position as fraction of ripple lifetime. Default 0.3.
  { type: 'slider', key: 'alphaPeak', label: 'Alpha Peak', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.3, advanced: true },
  // Parent ripple max opacity. Default 0.85 = hardcoded value.
  { type: 'slider', key: 'parentOpacity', label: 'Parent Opacity', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85, advanced: true },
  // Child ripple max opacity. Default 0.55 = hardcoded value.
  { type: 'slider', key: 'childOpacity', label: 'Child Opacity', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55, advanced: true },
];

/**
 * Default modulation preset reproducing the legacy water-ripple expansion
 * (pgen#2065).
 *
 * The legacy motion was a LINEAR time ramp: a ripple's visible radius is
 * `speedPxPerSec · (timeSec − startTime)`, and `timeSec` advanced linearly
 * across the [0, DURATION_SEC] loop. A linear ramp over the loop is exactly a
 * SAWTOOTH LFO (a sine would be FM, not the legacy ramp) — so the carrier is a
 * sawtooth, rate 1 (one sweep per loop), phase 0.
 *
 * The §4.1 sawtooth is `2·frac(τ) − 1 ∈ [-1, 1]`, so to sweep the playhead
 * across a full DURATION_SEC=6 second loop the depth must give a peak-to-peak
 * of 6 ⇒ depth = DURATION_SEC / 2 = 3. (depth=6 would DOUBLE the playback
 * speed — a common mistake; verify peak-to-peak = 2·depth = 6.)
 *
 * Center 0 (Convention 2) makes `ripplePhase` swing [-3, 3] rather than the
 * legacy [0, 6]. That is a half-loop phase SHIFT vs the old timeSec sweep, but
 * the rendered frame is exactly periodic with period DURATION_SEC (every ripple
 * is drawn at both `startTime` and `startTime − DURATION_SEC`), so the loop is
 * visually identical — only the playback phase differs. Parity test (b)
 * compares preset-vs-manual-injection, never against the legacy frames.
 *
 * NOTE on the issue title ("modulatable speedScale"): modulating `speedScale`
 * does NOT reproduce the expansion. With `generate()` static at the time entry
 * the per-ripple `age` is fixed, so scaling speed only synchronously breathes
 * all radii — it never makes ripples appear, expand, and fade through their
 * lifecycle. Also speedScale's baseline is 1.0 (center-0 → blank canvas) and it
 * is seed-randomized (can't become a read-via-??0 motion param without breaking
 * Convention 1). The time-domain playhead (`ripplePhase`) is the correct
 * carrier; the issue grants this judgment call ("use your judgment… document
 * your choice").
 */
const PRESET_DEPTH = DURATION_SEC / 2; // = 3; sawtooth peak-to-peak 2·depth = 6 = one loop
const defaultModulations: Record<string, ParamModulation> = {
  ripplePhase: {
    paramKey: 'ripplePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PRESET_DEPTH],
  },
};

/**
 * Schedule entry for a single ripple (parent or child).
 *
 * Positions are in pixel space. `speedPxPerSec` is the radial expansion
 * speed. A ripple is visible while `timeSec ∈ [startTime, startTime + lifetime]`
 * and has radius `speedPxPerSec * (timeSec − startTime)` while visible.
 */
interface Ripple {
  cx: number;
  cy: number;
  startTime: number;
  speedPxPerSec: number;
  lifetime: number;
  colorIdx: number;
  isChild: boolean;
}

/**
 * Hamon — animated water-ripple line-art pattern (波紋).
 *
 * Each ripple is an expanding concentric circle stroke. The schedule is
 * built deterministically in two passes (no time-stepping):
 *
 *   1. Parent ripples (up to N_PARENTS_MAX) seeded directly from rand() —
 *      position, start time, speed, lifetime, color.
 *   2. Child ripples — for each unordered pair (Pi, Pj), the time at which
 *      their circle edges first meet is closed-form:
 *          s_i·(t − t_i) + s_j·(t − t_j) = D(Pi, Pj)
 *      ⇒   t = (D + s_i·t_i + s_j·t_j) / (s_i + s_j)
 *      If t falls inside [0, DURATION_SEC] AND both parents are alive at
 *      that instant, schedule one child centred at the midpoint with the
 *      meeting time as its start. Children DO NOT recursively spawn
 *      grandchildren — see N_PARENTS_MAX comment for the rationale.
 *
 * Loop seamlessness: each ripple is rendered at both `startTime` AND
 * `startTime − DURATION_SEC`. The doubled schedule means whatever tail
 * is fading out as t→DURATION_SEC also enters from the start of the next
 * loop at t=0 — no visible seam.
 *
 * Determinism: every rand() call lives inside generate() and is consumed
 * in a fixed order (parent loop then pair loop), so the same seed produces
 * a byte-identical animation across reloads. timeSec advances the visible
 * radius through closed-form arithmetic; rand is never advanced to create
 * motion.
 */
// scheme-mode: semantic — bg + per-ripple foreground palette index
export const hamon: PatternGenerator = {
  name: 'hamon',
  displayName: 'Hamon',
  description:
    'Spreading rings of water ripples, like raindrops landing on a still pond, with new ripples blooming where the circles meet',
  paramDefs,
  defaultModulations,
  animatable: {
    defaultDurationMs: DURATION_SEC * 1000,
    defaultFps: 30,
    loopable: true,
  },
  // perfScore is required for animated patterns (assertAnimatedPatternsHavePerfScore).
  // Start at tier='medium' — line-stroke ripples plus child schedule sit between
  // pure-grid CPU patterns (low) and noise-field CPU patterns (high). Refine
  // after the C2 audit re-runs over this pattern.
  perfScore: {
    reference: { isolated_p75_ms: 1.5, composite_4_p75_ms: 3.0 },
    tier: 'medium',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `ripplePhase` is excluded automatically (symmetric motion-offset slider,
    // default 0 — read straight from params, never seed-randomized).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    // Animation playhead in SECONDS. Replaces the old `options.timeSec` entry:
    // generate() is now static at the time-domain entry (ripplePhase=0 → t=0).
    // When modulation is active the host §8 pre-pass has resolved this to the
    // per-frame value; `options.timeSec` is intentionally ignored here.
    const timeSec = getParam(options, paramDefs, 'ripplePhase');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Foreground palette — palette[1..7] only, shuffled so the color
    // assignment varies per seed.

    const parentCount = Math.round(getParam(options, paramDefs, 'parentCount'));
    const speedScale = getParam(options, paramDefs, 'speedScale');
    const lifetimeFrac = getParam(options, paramDefs, 'lifetimeFrac');
    const strokeWidthParam = getParam(options, paramDefs, 'strokeWidth');
    // Granularity control replaces options.zoom (pgen#2101 B-tmp). At granularity=1
    // (default) this is byte-identical to the former zoom=1 path.
    const granularity = getParam(options, paramDefs, 'granularity');
    const speedJitterAmount = getParam(options, paramDefs, 'speedJitter');
    const alphaPeak = getParam(options, paramDefs, 'alphaPeak');
    const parentOpacity = getParam(options, paramDefs, 'parentOpacity');
    const childOpacity = getParam(options, paramDefs, 'childOpacity');

    // Reference size used for radius math — diagonal so ripples can sweep
    // the full canvas regardless of aspect ratio.
    const diagonal = Math.sqrt(width * width + height * height);

    // Granularity convention: higher granularity slows expansion (ripples look
    // larger on screen). Apply granularity to the spatial scale by dividing the
    // per-frame radius; speed in pixel space stays the same but the visible field
    // is effectively zoomed-in through a fewer-cycles-per-loop effect.
    //
    // Concretely: baseSpeed is set so a ripple at speedScale=1, granularity=1
    // crosses the diagonal in roughly one DURATION_SEC. Dividing by granularity
    // makes ripples expand slower at higher granularity, so each loop shows fewer
    // but larger arcs — the standard "noise scale × granularity" analogue for a
    // count-based stroke pattern.
    const baseSpeed = (diagonal / DURATION_SEC) * speedScale / granularity;

    // ── Pass 1: seed parent ripples ──────────────────────────────────────
    // Every rand() call here is unconditional and consumed in a fixed
    // order — slider params first (already consumed by randomizeDefaults),
    // then for each parent: x, y, startTime, speedJitter, colorPick.
    const ripples: Ripple[] = [];
    for (let i = 0; i < parentCount; i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      // Start times spread across [0, DURATION_SEC) — combined with the
      // mirror copy at startTime − DURATION_SEC during render, this gives
      // perfect loop equality at frame N because every visible ripple at
      // t=0 (via the mirror copy) appears with identical age at t=DURATION_SEC
      // (via the primary copy). Keeping T ≥ 0 is what guarantees that
      // bijection — see the render-pass comment for the proof.
      const startTime = rand() * DURATION_SEC;
      // Speed jitter: (1 - speedJitterAmount/2) + rand()*speedJitterAmount
      // At default 0.5: 0.75 + rand()*0.5 → ±25% jitter (original behaviour).
      const speedJitter = (1 - speedJitterAmount / 2) + rand() * speedJitterAmount;
      const colorIdx = Math.floor(rand() * fgColors.length);
      ripples.push({
        cx,
        cy,
        startTime,
        speedPxPerSec: baseSpeed * speedJitter,
        lifetime: DURATION_SEC * lifetimeFrac,
        colorIdx,
        isChild: false,
      });
    }

    // ── Pass 2: closed-form child schedule ────────────────────────────────
    // Iterate pairs in canonical order (i < j) so the child schedule is
    // stable. NO rand() calls inside this loop — children inherit a derived
    // color from their parents and use the average speed; the meeting time
    // and midpoint are fully determined by the parent pair.
    const parentSnapshot = ripples.slice();
    for (let i = 0; i < parentSnapshot.length; i++) {
      for (let j = i + 1; j < parentSnapshot.length; j++) {
        const pi = parentSnapshot[i]!;
        const pj = parentSnapshot[j]!;
        const dx = pj.cx - pi.cx;
        const dy = pj.cy - pi.cy;
        const D = Math.sqrt(dx * dx + dy * dy);
        const sumSpeed = pi.speedPxPerSec + pj.speedPxPerSec;
        if (sumSpeed <= 0) continue;
        // Solve r_i(t) + r_j(t) = D for t:
        //   s_i·(t − t_i) + s_j·(t − t_j) = D
        //   t = (D + s_i·t_i + s_j·t_j) / (s_i + s_j)
        const tMeet =
          (D + pi.speedPxPerSec * pi.startTime + pj.speedPxPerSec * pj.startTime) / sumSpeed;
        // Both parents must be alive (radius > 0 AND within lifetime) at
        // tMeet for the intersection to actually exist visually.
        const parentEndI = pi.startTime + pi.lifetime;
        const parentEndJ = pj.startTime + pj.lifetime;
        if (tMeet < pi.startTime || tMeet < pj.startTime) continue;
        if (tMeet > parentEndI || tMeet > parentEndJ) continue;
        // Schedule the child inside [0, DURATION_SEC] so it's visible during
        // the visible loop window. Children outside this range would be
        // covered by the −DURATION_SEC mirror copy added at render time, but
        // we still want a stable mid-loop schedule.
        if (tMeet < 0 || tMeet > DURATION_SEC) continue;
        ripples.push({
          cx: (pi.cx + pj.cx) / 2,
          cy: (pi.cy + pj.cy) / 2,
          startTime: tMeet,
          // Average parent speed — child inherits its parents' expansion rate.
          speedPxPerSec: (pi.speedPxPerSec + pj.speedPxPerSec) / 2,
          // Children fade out faster than parents (half lifetime) so they
          // read as secondary "echo" ripples rather than competing with
          // the parent field for visual dominance.
          lifetime: (DURATION_SEC * lifetimeFrac) / 2,
          // Inherit alternating parent color so children feel related.
          colorIdx: (pi.colorIdx + 1) % fgColors.length,
          isChild: true,
        });
      }
    }

    // ── Render pass ──────────────────────────────────────────────────────
    // Each ripple is rendered at TWO phase offsets: its scheduled startTime
    // (phase=0) AND startTime − DURATION_SEC (phase=−D). With every startTime
    // T ∈ [0, D] and lifetime ≤ D, this gives perfect loop equality:
    //
    //   At timeSec=0, a ripple is visible via phase=−D with age = D − T
    //     (requires T ≥ D − lifetime).
    //   At timeSec=D, the SAME ripple is visible via phase=0 with age = D − T
    //     (same requirement). Phase=−D contributes age = 2D − T which is
    //     ≥ D > lifetime → never visible at t=D.
    //
    // Ages match exactly at t=0 and t=D, so the loop boundary is seamless
    // and the loop-boundary MSE test passes.
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Stroke width scales with granularity so lines stay legible at high granularity.
    const strokeWidth = strokeWidthParam / granularity;
    ctx.lineWidth = strokeWidth;

    for (const ripple of ripples) {
      // Draw the ripple at both phase offsets for loop seamlessness.
      // PHASE_OFFSETS is two numbers — kept inline rather than a top-level
      // const to keep the pattern self-contained.
      for (const phaseOffset of [0, -DURATION_SEC]) {
        const effectiveStart = ripple.startTime + phaseOffset;
        const age = timeSec - effectiveStart;
        if (age < 0 || age > ripple.lifetime) continue;

        const radius = ripple.speedPxPerSec * age;
        // Cull ripples that have grown beyond the canvas extent — at that
        // point they're invisible (off-screen circle) and skipping them
        // saves an arc() call per frame on a CPU canvas.
        if (radius > diagonal * 1.2) continue;
        if (radius < 0.5) continue; // sub-pixel — skip degenerate arcs

        // Bounding-box cull: if the smallest distance from the center to
        // any canvas edge exceeds (radius + strokeWidth), the entire ring
        // is off-screen.
        const left = ripple.cx + radius;
        const right = ripple.cx - radius;
        const top = ripple.cy + radius;
        const bottom = ripple.cy - radius;
        if (right > width + strokeWidth) continue;
        if (left < -strokeWidth) continue;
        if (bottom > height + strokeWidth) continue;
        if (top < -strokeWidth) continue;

        // Alpha envelope — triangular fade-in / fade-out. The peak position
        // is controlled by alphaPeak (default 0.3 = 30% of lifetime).
        const lifeFrac = age / ripple.lifetime;
        const peakFrac = Math.max(0.01, Math.min(0.99, alphaPeak));
        let envelope: number;
        if (lifeFrac < peakFrac) {
          envelope = lifeFrac / peakFrac;
        } else {
          envelope = (1 - lifeFrac) / (1 - peakFrac);
        }
        // Child ripples are dimmer than parents so the parent field stays
        // visually dominant — children read as secondary echoes.
        const baseAlpha = ripple.isChild ? childOpacity : parentOpacity;
        const alpha = Math.max(0, Math.min(1, envelope * baseAlpha));
        if (alpha < 0.01) continue; // imperceptible — skip the arc() call.

        const color = fgColors[ripple.colorIdx % fgColors.length]!;
        ctx.strokeStyle = withAlpha(color, alpha);
        ctx.beginPath();
        ctx.arc(ripple.cx, ripple.cy, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
