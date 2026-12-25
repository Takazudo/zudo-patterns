import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'latticeDivisions', label: 'Bobbins Across', type: 'slider', min: 4, max: 20, step: 1, defaultValue: 9 },
  // Held near the diagonal: a mashrabiya lattice is a 45-degree rhombic grid, and
  // letting this reach 0/90 squares it up into a plain orthogonal trellis.
  { key: 'latticeAngle', label: 'Lattice Angle', type: 'slider', min: 30, max: 60, step: 1, defaultValue: 45 },
  // Capped well short of the point where four bobbins around a cell close ranks:
  // past ~0.26 the wood fuses into an unbroken slab and the openings become the
  // only readable shape — a pierced screen, which is the opposite of this pattern.
  { key: 'bobbinThickness', label: 'Bobbin Thickness', type: 'slider', min: 0.15, max: 0.25, step: 0.01, defaultValue: 0.22 },
  { key: 'bulbCount', label: 'Bulbs Per Bobbin', type: 'slider', min: 2, max: 4, step: 1, defaultValue: 3 },
  { key: 'collarStrength', label: 'Collar Rings', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  { key: 'waistPinch', label: 'Neck Waist', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  { key: 'jointSize', label: 'Ball Joint Size', type: 'slider', min: 0.35, max: 0.8, step: 0.05, defaultValue: 0.5 },
  // Direction TOWARD the light source, screen coords (y down). At the default
  // 45-degree lattice, 180 is the angle that gives BOTH bobbin families an equal
  // and strong cross-ramp; 225 would sit square along one family's axis.
  { key: 'lightAngle', label: 'Light Angle', type: 'slider', min: 0, max: 360, step: 5, defaultValue: 180 },
  { key: 'voidBloom', label: 'Daylight Bloom', type: 'slider', min: 0, max: 0.6, step: 0.05, defaultValue: 0.3 },
  { key: 'grainStrength', label: 'Wood Grain', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  granularityParam(),
];

/** Upper bound on lathe bulbs — the rand() draw pool is sized to this so the
 * bulbCount slider never redraws the bulbs it is not adding/removing. */
const MAX_BULBS = 4;

/** Samples along the lathe axis when emitting a bobbin silhouette. */
const PROFILE_STEPS = 40;

/** Below this the bobbin silhouette collapses to a smear; hold a floor so high
 * granularity degrades to "very fine screen" rather than mush. */
const MIN_SPACING_PX = 6;

/**
 * Lathe bulbs live inside this span of the axis, leaving long bare necks at both
 * ends. Two constraints fix this span, and both were arrived at by reading the
 * rendered silhouette:
 *
 *  - The necks must stay clear of the ball joint (which covers roughly the first
 *    `jointSize * bobbinThickness` of the axis) or the ball swallows the stem and
 *    the bobbin reads as a pointed leaf instead of a turned spool.
 *  - The beads must sit close together relative to the neck. The eye groups a run
 *    of beads into one piece only when the gap BETWEEN pieces (the neck) is
 *    markedly deeper than the waists WITHIN a piece. Spread them wider and every
 *    bead reads as its own lump: one endless scalloped rod, no bobbins.
 */
const BULB_SPAN_MIN = 0.36;
const BULB_SPAN_MAX = 0.64;

interface Bulb {
  centre: number;
  width: number;
  amp: number;
}

interface BulbSeed {
  widthJitter: number;
  amp: number;
}

interface LatheProfile {
  neck: number;
  bulbs: Bulb[];
  collar: number;
  collarAt: number;
  collarWidth: number;
  waist: number;
  waistWidth: number;
  /** normalises the profile's peak to 1 so `bobbinThickness` means what it says */
  norm: number;
}

function gauss(t: number, centre: number, width: number): number {
  const z = (t - centre) / width;
  return Math.exp(-z * z);
}

/**
 * Radius of the turned stock at axial position `t` in [0,1] — the lathe profile.
 * Reads joint-outward as: thin neck → collar ring → bulb(s) → waist → mirror.
 * Symmetric about t=0.5 because a real bobbin is turned to socket at either end.
 */
function latheRadius(p: LatheProfile, t: number): number {
  let r = p.neck;
  for (let i = 0; i < p.bulbs.length; i++) {
    const b = p.bulbs[i];
    r += b.amp * gauss(t, b.centre, b.width);
  }
  r += p.collar * (gauss(t, p.collarAt, p.collarWidth) + gauss(t, 1 - p.collarAt, p.collarWidth));
  r -= p.waist * (gauss(t, 0.5, p.waistWidth) * (p.bulbs.length % 2 === 0 ? 1 : 0));
  return Math.max(p.neck * 0.5, r) / p.norm;
}

/** The light sits out of the screen plane, tilted toward the viewer. An
 * in-plane light would leave any bobbin whose axis points at it uniformly
 * unlit — a real degeneracy, and `lightAngle` seed-randomizes right through it.
 * With a z component every tube keeps a lit crown and dark rims at every angle,
 * and the in-plane part still decides WHICH flank is bright. */
const LIGHT_Z = 0.62;
const LIGHT_XY = Math.sqrt(1 - LIGHT_Z * LIGHT_Z);

/** Stops used to bake the cylinder's shading curve into a linear gradient. */
const SHADE_STOPS = 8;

/** Darkest the unlit rim may go, as a fraction of the wood tone. */
const SHADE_FLOOR = 0.3;

/** How far toward white the lit crown climbs. */
const SHADE_LIFT = 0.7;

/**
 * Maps a 0..1 lambert term onto the wood tone, darkening below mid and
 * lightening above so one palette colour carries the whole round.
 *
 * NOTE the two helpers are not symmetric: `darken`'s factor is a MULTIPLIER
 * (0 = black, 1 = unchanged) while `lighten`'s is an AMOUNT (0 = unchanged).
 * The floor keeps the unlit rim off pure black.
 */
function shadeWood(wood: string, v: number): string {
  return v <= 0.5
    ? darken(wood, Math.max(SHADE_FLOOR, v * 2))
    : lighten(wood, (v - 0.5) * 2 * SHADE_LIFT);
}

/**
 * Cross-axis gradient that shades a bobbin as a solid of revolution — the cue
 * that separates turned round stock from a flat cut-out silhouette.
 *
 * Walks the cross-section explicitly rather than guessing stops: at cross
 * position u in [-1,1] the surface normal of a cylinder is `n*u + z*sqrt(1-u^2)`,
 * so the lambert term is `u*(n . light_xy) + sqrt(1-u^2)*light_z`. That yields a
 * bright band offset toward the lit flank and darkened rims on both sides.
 *
 * @param nlxy `n . light_xy` for this bobbin — its sign picks the lit flank.
 */
function crossGradient(
  ctx: CanvasRenderingContext2D,
  wood: string,
  midX: number,
  midY: number,
  nx: number,
  ny: number,
  maxR: number,
  nlxy: number,
): CanvasGradient {
  const g = ctx.createLinearGradient(
    midX - nx * maxR,
    midY - ny * maxR,
    midX + nx * maxR,
    midY + ny * maxR,
  );
  for (let i = 0; i <= SHADE_STOPS; i++) {
    const s = i / SHADE_STOPS;
    const u = s * 2 - 1;
    const lambert = u * nlxy * LIGHT_XY + Math.sqrt(Math.max(0, 1 - u * u)) * LIGHT_Z;
    g.addColorStop(s, shadeWood(wood, 0.34 + 0.66 * Math.max(0, lambert)));
  }
  return g;
}

/**
 * Mashrabiya Bobbin Screen — the turned-wood window screen of a Cairene
 * mashrabiya. Every edge of a diagonal lattice hosts one lathe-turned bobbin,
 * emitted by sweeping a radius-along-axis profile out to either flank, and
 * shaded with a gradient ACROSS its axis so it reads as a solid of revolution.
 * Bobbins socket end to end at ball joints; the daylight voids are the residue
 * between packed round stock, not holes punched from a slab.
 */
// scheme-mode: semantic — daylight bg + bloom; wood + joints from fg pool
export const mashrabiyaBobbinScreen: PatternGenerator = {
  name: 'mashrabiya-bobbin-screen',
  displayName: 'Mashrabiya Bobbin Screen',
  description:
    'Lathe-turned wooden bobbins with bulbs, necks and collar rings socketed end to end into a diagonal lattice, daylight showing through the rounded voids between them',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const { fgColors } = setupPatternRender(ctx, options);

    const latticeDivisions = getParam(options, paramDefs, 'latticeDivisions');
    const latticeAngle = getParam(options, paramDefs, 'latticeAngle');
    const bobbinThickness = getParam(options, paramDefs, 'bobbinThickness');
    const bulbCount = Math.round(getParam(options, paramDefs, 'bulbCount'));
    const collarStrength = getParam(options, paramDefs, 'collarStrength');
    const waistPinch = getParam(options, paramDefs, 'waistPinch');
    const jointSize = getParam(options, paramDefs, 'jointSize');
    const lightAngle = getParam(options, paramDefs, 'lightAngle');
    const voidBloom = getParam(options, paramDefs, 'voidBloom');
    const grainStrength = getParam(options, paramDefs, 'grainStrength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    // Granularity drives the lattice pitch — the screen's one real scale.
    const spacing = Math.max(MIN_SPACING_PX, minDim / latticeDivisions / granularity);
    const maxR = spacing * bobbinThickness;

    // ── Lathe profile ───────────────────────────────────────────────────────
    // Bulbs are spread evenly down the axis and mirrored about its midpoint, so
    // the piece always reads as turned beadwork: distinct beads separated by
    // waists, never one shapeless swelling. The rand pool is fixed-size and
    // indexed symmetrically (Math.min(k, count-1-k)), so bulbCount adds beads
    // without redrawing existing ones — and every MAX_BULBS entry is drawn even
    // when bulbCount is smaller, keeping the PRNG stream stable across the slider.
    const bulbPool: BulbSeed[] = [];
    for (let i = 0; i < MAX_BULBS; i++) {
      bulbPool.push({ widthJitter: 0.9 + rand() * 0.25, amp: 0.72 + rand() * 0.28 });
    }
    // bulbCount is ∈{2,3,4} (slider min:2), so bulbCount - 1 is always ≥ 1.
    const span = BULB_SPAN_MAX - BULB_SPAN_MIN;
    // Bead width tracks bead SPACING, so packing more beads in narrows each one
    // and neighbours keep overlapping into shallow waists at every count.
    const baseWidth = span / (bulbCount - 1) / 2.2;
    const bulbs: Bulb[] = [];
    for (let k = 0; k < bulbCount; k++) {
      const src = bulbPool[Math.min(k, bulbCount - 1 - k)];
      const at = BULB_SPAN_MIN + (k / (bulbCount - 1)) * span;
      bulbs.push({ centre: at, width: baseWidth * src.widthJitter, amp: src.amp });
    }

    const profile: LatheProfile = {
      // Deliberately far thinner than the waists between beads. This asymmetry
      // is the whole reason a run of bobbins reads as separate turned pieces
      // rather than as one continuously scalloped rod. Not thinner still: it has
      // to survive as a visible stem, not taper to a point.
      neck: 0.14,
      bulbs,
      collar: collarStrength * 0.42,
      // Sits on the exposed neck, clear of the ball — the thin turned ring that
      // reads as a lathe stop between joint and bead.
      collarAt: 0.22 + rand() * 0.03,
      collarWidth: 0.014 + rand() * 0.01,
      // An even bead count already leaves a natural waist mid-axis; this only
      // deepens it, so it stays modest or it would cut the piece in two.
      waist: waistPinch * 0.18,
      waistWidth: 0.06 + rand() * 0.04,
      norm: 1,
    };
    let peak = 0;
    for (let i = 0; i <= 64; i++) {
      const r = latheRadius(profile, i / 64);
      if (r > peak) peak = r;
    }
    profile.norm = peak > 0 ? peak : 1;

    const wood = fgColors[0];
    const jointWood = fgColors[1 % fgColors.length];
    const daylight = fgColors[2 % fgColors.length];

    const la = (lightAngle * Math.PI) / 180;
    const lx = Math.cos(la);
    const ly = Math.sin(la);

    // ── Lattice ─────────────────────────────────────────────────────────────
    // Rooted at the canvas centre so granularity scales the screen about the
    // middle rather than growing it out of the top-left corner.
    const a = (latticeAngle * Math.PI) / 180;
    const e1x = spacing * Math.cos(a);
    const e1y = spacing * Math.sin(a);
    const e2x = -spacing * Math.sin(a);
    const e2y = spacing * Math.cos(a);
    const ox = width / 2;
    const oy = height / 2;

    // The basis is orthogonal with |e1|=|e2|=spacing, so the inverse is the
    // transpose over spacing^2.
    const s2 = spacing * spacing;
    let iMin = Infinity;
    let iMax = -Infinity;
    let jMin = Infinity;
    let jMax = -Infinity;
    const corners = [
      [0, 0],
      [width, 0],
      [0, height],
      [width, height],
    ];
    for (let c = 0; c < corners.length; c++) {
      const px = corners[c][0] - ox;
      const py = corners[c][1] - oy;
      const i = (px * e1x + py * e1y) / s2;
      const j = (px * e2x + py * e2y) / s2;
      if (i < iMin) iMin = i;
      if (i > iMax) iMax = i;
      if (j < jMin) jMin = j;
      if (j > jMax) jMax = j;
    }
    const i0 = Math.floor(iMin) - 2;
    const i1 = Math.ceil(iMax) + 2;
    const j0 = Math.floor(jMin) - 2;
    const j1 = Math.ceil(jMax) + 2;

    const nodeAt = (i: number, j: number): [number, number] => [
      ox + i * e1x + j * e2x,
      oy + i * e1y + j * e2y,
    ];

    // ── Daylight behind the screen ──────────────────────────────────────────
    if (voidBloom > 0) {
      // Kept small and weak — a hint of daylight deep in the opening, not a wash
      // over it. A bright bloom filling the void flips the read: the opening
      // becomes the figure and the screen collapses into a pierced slab.
      const bloomR = spacing * 0.32;
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          // Cell centres sit half a step along both basis vectors.
          const cx = ox + (i + 0.5) * e1x + (j + 0.5) * e2x;
          const cy = oy + (i + 0.5) * e1y + (j + 0.5) * e2y;
          if (cx < -bloomR || cx > width + bloomR || cy < -bloomR || cy > height + bloomR) continue;
          const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, bloomR);
          g.addColorStop(0, withAlpha(daylight, voidBloom * 0.55));
          g.addColorStop(1, withAlpha(daylight, 0));
          ctx.fillStyle = g;
          ctx.fillRect(cx - bloomR, cy - bloomR, bloomR * 2, bloomR * 2);
        }
      }
    }

    // ── Bobbins ─────────────────────────────────────────────────────────────
    const drawBobbin = (ax: number, ay: number, bx: number, by: number): void => {
      const vx = bx - ax;
      const vy = by - ay;
      const len = Math.sqrt(vx * vx + vy * vy);
      if (len < 1e-6) return;
      const dx = vx / len;
      const dy = vy / len;
      const nx = -dy;
      const ny = dx;

      const midX = (ax + bx) * 0.5;
      const midY = (ay + by) * 0.5;
      if (midX < -len || midX > width + len || midY < -len || midY > height + len) return;

      ctx.beginPath();
      for (let i = 0; i <= PROFILE_STEPS; i++) {
        const t = i / PROFILE_STEPS;
        const r = latheRadius(profile, t) * maxR;
        const px = ax + dx * (t * len) + nx * r;
        const py = ay + dy * (t * len) + ny * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      for (let i = PROFILE_STEPS; i >= 0; i--) {
        const t = i / PROFILE_STEPS;
        const r = latheRadius(profile, t) * maxR;
        ctx.lineTo(ax + dx * (t * len) - nx * r, ay + dy * (t * len) - ny * r);
      }
      ctx.closePath();

      ctx.fillStyle = crossGradient(ctx, wood, midX, midY, nx, ny, maxR, nx * lx + ny * ly);
      ctx.fill();

      // Contact shadow. Without it every bobbin fill abuts its neighbours with
      // no seam and the whole screen fuses into one slab — at which point the
      // only thing left to read is the hole, i.e. exactly the pierced-jali look
      // this pattern is not. The rim is what keeps each turned piece a piece.
      ctx.lineWidth = Math.max(0.4, maxR * 0.06);
      ctx.strokeStyle = darken(wood, 0.42);
      ctx.stroke();

      if (grainStrength > 0) {
        ctx.save();
        ctx.clip();
        ctx.lineWidth = Math.max(0.5, maxR * 0.1);
        ctx.strokeStyle = withAlpha(darken(wood, 0.55), grainStrength * 0.3);
        for (let k = -1; k <= 1; k++) {
          const off = k * maxR * 0.42;
          ctx.beginPath();
          ctx.moveTo(ax + nx * off, ay + ny * off);
          ctx.lineTo(bx + nx * off, by + ny * off);
          ctx.stroke();
        }
        ctx.restore();
      }
    };

    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const [ax, ay] = nodeAt(i, j);
        const [b1x, b1y] = nodeAt(i + 1, j);
        const [b2x, b2y] = nodeAt(i, j + 1);
        drawBobbin(ax, ay, b1x, b1y);
        drawBobbin(ax, ay, b2x, b2y);
      }
    }

    // ── Ball joints ─────────────────────────────────────────────────────────
    // Sized against the beads rather than the neck, so each node reads as a
    // turned ball the four bobbins socket into — the join that makes the screen
    // an assembly of solids instead of a slab. Shaded radially from a focus
    // offset toward the light: the four bobbins meeting here arrive with four
    // different normals, and only a sphere reads correctly against all of them.
    const ballR = Math.max(0.6, maxR * jointSize);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const [cx, cy] = nodeAt(i, j);
        if (cx < -ballR || cx > width + ballR || cy < -ballR || cy > height + ballR) continue;
        const fx = cx + lx * ballR * 0.45;
        const fy = cy + ly * ballR * 0.45;
        const g = ctx.createRadialGradient(fx, fy, ballR * 0.05, cx, cy, ballR * 1.25);
        g.addColorStop(0, lighten(jointWood, 0.5));
        g.addColorStop(0.45, jointWood);
        g.addColorStop(1, darken(jointWood, 0.58));
        ctx.beginPath();
        ctx.arc(cx, cy, ballR, 0, Math.PI * 2);
        ctx.fillStyle = g;
        ctx.fill();
        ctx.lineWidth = Math.max(0.4, ballR * 0.07);
        ctx.strokeStyle = darken(jointWood, 0.72);
        ctx.stroke();
      }
    }
  },
};
