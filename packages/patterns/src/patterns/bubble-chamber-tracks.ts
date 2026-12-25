import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  randomizeDefaults,
  getStaticParamKeys,
  withAlpha,
  darken,
  lighten,
  hexToRgb,
} from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const luma = (hex: string): number => {
  const [r, g, b] = hexToRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
};

/**
 * Guarantee a track reads on ANY background: if its palette colour sits too
 * close to the bg in luminance (e.g. a near-white fg on a white scheme), push
 * it away from the bg so the trace never washes out. Leaves already-contrasting
 * colours untouched, so crisp schemes and the 2-colour test are unchanged.
 */
function contrastFloor(color: string, bg: string): string {
  if (Math.abs(luma(color) - luma(bg)) >= 70) return color;
  return luma(bg) > 128 ? darken(color, 0.4) : lighten(color, 0.55);
}

const paramDefs: ParamDef[] = [
  // Number of interaction vertices the tracks fan out from (a few sparse events).
  {
    type: 'slider',
    key: 'vertexCount',
    label: 'Vertices',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  // Primary charged tracks emitted from each vertex.
  {
    type: 'slider',
    key: 'tracksPerVertex',
    label: 'Tracks / Vertex',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  // Base gyro-radius (as a fraction of min(W,H)) at full momentum — the initial
  // curvature before the track bleeds off momentum and coils tighter.
  {
    type: 'slider',
    key: 'trackRadius',
    label: 'Track Radius',
    min: 0.08,
    max: 0.34,
    step: 0.01,
    defaultValue: 0.18,
  },
  // Spread of initial momenta: low = tracks are uniform, high = a mix of tight
  // coilers and stiff escapers.
  {
    type: 'slider',
    key: 'momentumSpread',
    label: 'Momentum Spread',
    min: 0.1,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  // Fraction of tracks that are neutral V0 decays: an invisible gap then a
  // splayed opposite-charge daughter pair (the signature vee).
  {
    type: 'slider',
    key: 'v0Fraction',
    label: 'V0 Decays',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.22,
  },
  // Rate of knocked-out delta-ray electrons — tiny detached tea-cup coils along
  // the charged tracks.
  {
    type: 'slider',
    key: 'deltaRayRate',
    label: 'Delta Rays',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
  },
  // Bubble-chain spacing along each trace (the dashed-bubble read).
  {
    type: 'slider',
    key: 'bubbleSpacing',
    label: 'Bubble Spacing',
    min: 0.6,
    max: 2.6,
    step: 0.1,
    defaultValue: 1.3,
  },
  // Narrower than the canonical 0.2–5 zoom range: outside this band the tracks
  // either shrink to tiny local coils (empty chamber) or balloon past the frame.
  granularityParam({ min: 0.5, max: 2 }),
];

interface TrackStyle {
  R0: number;
  ds: number;
  lossPerLen: number;
  pmin: number;
  stepsMax: number;
  marginW: number;
  marginH: number;
}

/**
 * Integrate one ballistic track: curvature grows as momentum decays, so the
 * radius shrinks monotonically into a terminal coil. Pure — no rand() draws —
 * so the caller owns all randomness for PRNG stability.
 */
function integrateTrack(
  x0: number,
  y0: number,
  theta0: number,
  p0: number,
  q: number,
  st: TrackStyle,
): number[] {
  const pts: number[] = [x0, y0];
  let x = x0;
  let y = y0;
  let theta = theta0;
  let p = p0;
  for (let i = 0; i < st.stepsMax; i++) {
    // Gyro-radius scales with momentum; curvature = q / r grows as p bleeds off.
    const r = Math.max(1.2, st.R0 * p);
    theta += (q * st.ds) / r;
    p -= st.lossPerLen * st.ds;
    x += Math.cos(theta) * st.ds;
    y += Math.sin(theta) * st.ds;
    pts.push(x, y);
    if (p <= st.pmin) break;
    if (x < -st.marginW || x > st.marginW * 2 || y < -st.marginH || y > st.marginH * 2) break;
  }
  return pts;
}

/** Stroke a collected polyline as a dashed chain of bubbles. */
function strokeTrack(
  ctx: CanvasRenderingContext2D,
  pts: number[],
  color: string,
  lineWidth: number,
): void {
  if (pts.length < 4) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
  ctx.stroke();
}

/**
 * Bubble Chamber Tracks (static) — a liquid-hydrogen bubble-chamber photograph.
 *
 * Charged particles fan out from a few sparse interaction vertices and spiral
 * into ever-tightening coils as they bleed off momentum in the magnet (each
 * track an INDEPENDENT ballistic integration — curvature driven by its own
 * decaying momentum, not by any sampled field). Neutral V0s leave a gap then a
 * splayed opposite-charge daughter pair; knocked-out delta rays wind into tiny
 * detached curls. Faint fiducial crosses and a soft vignette complete the plate.
 * Structure reads on any palette — species and charge are shown by geometry
 * (coil direction, vee, detached curl), never by colour.
 */
// scheme-mode: semantic — track colors from fg pool over a dark chamber
export const bubbleChamberTracks: PatternGenerator = {
  name: 'bubble-chamber-tracks',
  displayName: 'Bubble Chamber Tracks',
  description:
    'Charged-particle tracks spiralling from sparse vertices into tightening coils, with neutral vee decays and detached delta-ray curls',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const vertexCount = Math.round(getParam(options, paramDefs, 'vertexCount'));
    const tracksPerVertex = Math.round(getParam(options, paramDefs, 'tracksPerVertex'));
    const trackRadius = getParam(options, paramDefs, 'trackRadius');
    const momentumSpread = getParam(options, paramDefs, 'momentumSpread');
    const v0Fraction = getParam(options, paramDefs, 'v0Fraction');
    const deltaRayRate = getParam(options, paramDefs, 'deltaRayRate');
    const bubbleSpacing = getParam(options, paramDefs, 'bubbleSpacing');
    const granularity = getParam(options, paramDefs, 'granularity');

    const S = Math.min(width, height);
    const st: TrackStyle = {
      R0: (S * trackRadius) / granularity,
      ds: Math.max(1.2, (S * 0.006) / granularity),
      pmin: 0.05,
      stepsMax: 320,
      lossPerLen: 0,
      marginW: width,
      marginH: height,
    };
    // Bleed momentum so a bounded-in track spends its whole life (reaches pmin
    // and coils up) within stepsMax; stiffer tracks exit the frame first.
    st.lossPerLen = (1.0 - st.pmin) / (st.ds * st.stepsMax * 0.7);

    const lineWidth = Math.max(1.3, (bubbleSpacing * S) / 520);
    const dashOn = Math.max(0.8, (bubbleSpacing * S) / 620);
    const dashOff = dashOn * 1.6;

    const TRACK_BUDGET = 200;
    let drawn = 0;

    // ── Charged tracks + neutral V0 decays + delta rays ──────────────────────
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([dashOn, dashOff]);

    let colorTick = 0;
    for (let v = 0; v < vertexCount; v++) {
      // Spread vertices across the frame (jittered golden-angle spiral) so a few
      // events never clump into one corner and leave the chamber empty.
      const ga = v * 2.399963;
      const rr = 0.6 * Math.sqrt((v + 0.5) / vertexCount);
      const jx = (rand() - 0.5) * 0.16;
      const jy = (rand() - 0.5) * 0.16;
      const vx = Math.min(0.94, Math.max(0.06, 0.5 + rr * Math.cos(ga) + jx)) * width;
      const vy = Math.min(0.94, Math.max(0.06, 0.5 + rr * Math.sin(ga) + jy)) * height;

      for (let t = 0; t < tracksPerVertex; t++) {
        // Draw the full random bundle for this track UP FRONT (fixed count) so
        // branch choices never shift the PRNG stream for later tracks.
        const theta0 = rand() * Math.PI * 2;
        const p0 = 0.6 + rand() * (momentumSpread * 1.4);
        const q = rand() < 0.5 ? 1 : -1;
        const isV0 = rand() < v0Fraction;
        const gapFrac = 0.05 + rand() * 0.12;
        const vee = 0.3 + rand() * 0.4;
        const dPos0 = rand();
        const dPos1 = rand();
        const dHead0 = rand();
        const dHead1 = rand();
        const deltaRoll = rand();
        const color = contrastFloor(fgColors[colorTick % fgColors.length], bg);
        colorTick++;

        if (drawn >= TRACK_BUDGET) continue;

        if (isV0) {
          // Neutral parent: an invisible straight gap, then a decay vee of two
          // oppositely-charged daughters — the signature V0.
          const gap = (gapFrac * S) / granularity;
          const dx = vx + Math.cos(theta0) * gap;
          const dy = vy + Math.sin(theta0) * gap;
          const pd = 0.55 + p0 * 0.5;
          strokeTrack(ctx, integrateTrack(dx, dy, theta0 - vee, pd, 1, st), color, lineWidth);
          strokeTrack(ctx, integrateTrack(dx, dy, theta0 + vee, pd, -1, st), color, lineWidth);
          drawn += 2;
          continue;
        }

        const pts = integrateTrack(vx, vy, theta0, p0, q, st);
        strokeTrack(ctx, pts, color, lineWidth);
        drawn += 1;

        // Delta rays: knocked-out electrons at points along the track, tiny
        // momentum so they immediately coil into detached tea-cups.
        const nDelta = Math.min(2, Math.floor(deltaRoll * deltaRayRate * 3));
        const nPairs = pts.length / 2;
        const dPos = [dPos0, dPos1];
        const dHead = [dHead0, dHead1];
        for (let d = 0; d < nDelta && drawn < TRACK_BUDGET; d++) {
          const idx = Math.min(nPairs - 1, Math.max(1, Math.floor(dPos[d] * nPairs)));
          const ex = pts[idx * 2];
          const ey = pts[idx * 2 + 1];
          const delta = integrateTrack(ex, ey, dHead[d] * Math.PI * 2, 0.16, d === 0 ? 1 : -1, st);
          strokeTrack(ctx, delta, color, Math.max(0.8, lineWidth * 0.8));
          drawn += 1;
        }
      }
    }
    ctx.setLineDash([]);

    // ── Fiducial reference crosses on a sparse grid ──────────────────────────
    const fidStep = S / (3.5 * granularity);
    const arm = Math.max(2, S * 0.012);
    ctx.strokeStyle = withAlpha(contrastFloor(fgColors[fgColors.length - 1], bg), 0.28);
    ctx.lineWidth = Math.max(0.75, S * 0.0016);
    ctx.beginPath();
    for (let gx = fidStep; gx < width; gx += fidStep) {
      for (let gy = fidStep; gy < height; gy += fidStep) {
        ctx.moveTo(gx - arm, gy);
        ctx.lineTo(gx + arm, gy);
        ctx.moveTo(gx, gy - arm);
        ctx.lineTo(gx, gy + arm);
      }
    }
    ctx.stroke();

    // ── Soft radial vignette (chamber glass falloff) ─────────────────────────
    const cx = width / 2;
    const cy = height / 2;
    const outer = Math.hypot(width, height) / 2;
    const vig = ctx.createRadialGradient(cx, cy, outer * 0.55, cx, cy, outer);
    const edge = darken(bg, 0.4);
    vig.addColorStop(0, withAlpha(edge, 0));
    vig.addColorStop(1, withAlpha(edge, 0.55));
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, width, height);
  },
};
