import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Trace Scale' }),
  {
    type: 'slider',
    key: 'packetSpeed',
    label: 'Packet Speed',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'tailLength',
    label: 'Tail Length',
    min: 0.08,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.18,
  },
];

interface Node {
  x: number;
  y: number;
}

interface Trace {
  a: number; // node index
  b: number; // node index
  bend: { x: number; y: number }; // L-route corner (Manhattan)
  len: number; // total path length in px
  color: string;
  speed: number; // travel cycles over the loop
  offset: number; // initial phase 0..1
}

/**
 * packet-relay-trace — a PCB-style node network whose orthogonal (Manhattan-routed)
 * traces each carry a glowing data packet that relays from node to node. The packet
 * head leaves a fading comet tail behind it; each node flares brightly the moment a
 * packet arrives, then settles back to a dim solder pad.
 *
 * Motion: every packet advances by an integer number of full trace traversals over
 * the 4s loop (`loopT * speed`, speed integer), so t=0 and t=4s land on the same
 * position along every trace (seamless). Node flare is derived from the same packet
 * positions, so it loops with them.
 */
// scheme-mode: indexed — each trace/packet pulls a color from fgColors by route index
export const packetRelayTrace: PatternGenerator = {
  name: 'packet-relay-trace',
  displayName: 'Packet Relay Trace',
  description: 'Glowing data packets relay from node to node along right-angled PCB traces, flaring each pad as they arrive',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const packetSpeed = Math.round(getParam(options, paramDefs, 'packetSpeed'));
    const tailLength = getParam(options, paramDefs, 'tailLength');

    const palette = fgColors.length > 0 ? fgColors : [lighten(bg, 0.4)];

    // Node grid: granularity scales how dense the lattice is (more granularity =
    // finer grid = more nodes/traces). Anchored on min dimension so it stays
    // roughly square-celled across aspect ratios.
    const minDim = Math.min(width, height);
    const baseCell = minDim / 4.5;
    const cell = Math.max(18, baseCell / granularity);
    const cols = Math.max(2, Math.round(width / cell) + 1);
    const rows = Math.max(2, Math.round(height / cell) + 1);

    // Jittered lattice nodes — gives the board an organic, hand-routed feel.
    const nodes: Node[] = [];
    const gx = width / (cols - 1 || 1);
    const gy = height / (rows - 1 || 1);
    const jitter = Math.min(gx, gy) * 0.22;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        nodes.push({
          x: c * gx + (rand() - 0.5) * 2 * jitter,
          y: r * gy + (rand() - 0.5) * 2 * jitter,
        });
      }
    }

    const idx = (c: number, r: number): number => r * cols + c;

    // Build Manhattan-routed traces connecting each node to a right and/or down
    // neighbour. Each trace bends through one corner (an L-route, like real PCB
    // traces avoiding 45°-only constraints here for a blockier circuit look).
    const traces: Trace[] = [];
    let routeCount = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = idx(c, r);
        const tryConnect = (c2: number, r2: number): void => {
          if (c2 >= cols || r2 >= rows) return;
          // Skip some edges so the board isn't a full grid — sparser = more circuit-like.
          if (rand() < 0.32) return;
          const b = idx(c2, r2);
          const na = nodes[a];
          const nb = nodes[b];
          // Corner: horizontal-then-vertical or vertical-then-horizontal.
          const horizFirst = rand() < 0.5;
          const bend = horizFirst
            ? { x: nb.x, y: na.y }
            : { x: na.x, y: nb.y };
          const len =
            Math.hypot(bend.x - na.x, bend.y - na.y) +
            Math.hypot(nb.x - bend.x, nb.y - bend.y);
          traces.push({
            a,
            b,
            bend,
            len,
            color: palette[routeCount % palette.length],
            speed: packetSpeed,
            offset: rand(),
          });
          routeCount++;
        };
        tryConnect(c + 1, r); // right neighbour
        tryConnect(c, r + 1); // down neighbour
      }
    }

    // Seamless loop position 0..1 (integer packetSpeed traversals per loop).
    const durationSec = 4;
    const loopT = (((options.timeSec ?? 0) / durationSec) % 1 + 1) % 1;

    // ── Pass 1: dim static traces (the copper) ──────────────────────────────
    const traceWidth = Math.max(1, minDim / 220);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const tr of traces) {
      const na = nodes[tr.a];
      const nb = nodes[tr.b];
      ctx.strokeStyle = withAlpha(tr.color, 0.22);
      ctx.lineWidth = traceWidth;
      ctx.beginPath();
      ctx.moveTo(na.x, na.y);
      ctx.lineTo(tr.bend.x, tr.bend.y);
      ctx.lineTo(nb.x, nb.y);
      ctx.stroke();
    }

    // Position a fraction `p` (0..1) along a trace's L-route.
    const pointAt = (tr: Trace, p: number): { x: number; y: number } => {
      const na = nodes[tr.a];
      const nb = nodes[tr.b];
      const seg1 = Math.hypot(tr.bend.x - na.x, tr.bend.y - na.y);
      const total = tr.len || 1;
      const target = p * total;
      if (target <= seg1) {
        const f = seg1 === 0 ? 0 : target / seg1;
        return { x: na.x + (tr.bend.x - na.x) * f, y: na.y + (tr.bend.y - na.y) * f };
      }
      const seg2 = total - seg1;
      const f = seg2 === 0 ? 0 : (target - seg1) / seg2;
      return { x: tr.bend.x + (nb.x - tr.bend.x) * f, y: tr.bend.y + (nb.y - tr.bend.y) * f };
    };

    // ── Pass 2: glowing packet comet tails ──────────────────────────────────
    const tailSteps = 10;
    const headW = Math.max(1.5, traceWidth * 2.2);
    // Accumulate per-node flare so a pad lights up as a packet nears it.
    const flare = new Float64Array(nodes.length);

    for (const tr of traces) {
      const headP = (((loopT * tr.speed + tr.offset) % 1) + 1) % 1;
      // Comet tail: sample backwards from the head, fading out.
      for (let s = 0; s < tailSteps; s++) {
        const back = (s / tailSteps) * tailLength;
        let p = headP - back;
        if (p < 0) p += 1; // wrap tail around the route seam
        const pt = pointAt(tr, p);
        const fade = 1 - s / tailSteps;
        const col = s === 0 ? lighten(tr.color, 0.5) : lerpColor(tr.color, lighten(tr.color, 0.5), fade);
        ctx.strokeStyle = withAlpha(col, 0.18 + fade * 0.7);
        ctx.lineWidth = headW * (0.4 + fade * 0.6);
        const ptPrev = pointAt(tr, (p - 0.004 + 1) % 1);
        ctx.beginPath();
        ctx.moveTo(ptPrev.x, ptPrev.y);
        ctx.lineTo(pt.x, pt.y);
        ctx.stroke();
      }

      // Flare contribution: bright when the packet is near a route endpoint.
      // headP→0 means leaving node a; headP→1 means arriving at node b.
      const arriveB = Math.max(0, 1 - Math.abs(1 - headP) / 0.18);
      const leaveA = Math.max(0, 1 - Math.abs(0 - headP) / 0.18);
      flare[tr.b] = Math.max(flare[tr.b], arriveB);
      flare[tr.a] = Math.max(flare[tr.a], leaveA);
    }

    // ── Pass 3: solder pads / nodes (dim base + flare on packet arrival) ─────
    const padR = Math.max(2, minDim / 90);
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const f = flare[i];
      // Dim pad.
      ctx.fillStyle = withAlpha(palette[i % palette.length], 0.45);
      ctx.beginPath();
      ctx.arc(n.x, n.y, padR, 0, Math.PI * 2);
      ctx.fill();
      if (f > 0.01) {
        // Flare halo.
        ctx.fillStyle = withAlpha(lighten(palette[i % palette.length], 0.6), f * 0.85);
        ctx.beginPath();
        ctx.arc(n.x, n.y, padR * (1 + f * 1.8), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
