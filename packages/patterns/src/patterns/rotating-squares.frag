// =============================================================================
//   rotating-squares — GPU port of rotating-squares.ts
// =============================================================================
//
//   Grid of squares, each rotated by phase + hash21(cell)*2π so the whole field
//   spins in a staggered shimmer. Each square rendered via rotated local coords
//   + a box SDF, in a fg colour over the bg. Motion comes entirely from the
//   modulatable `phase` param (host-resolved, passed as u_phase). No time math.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//     1. Seed-randomized sliders (cellPx) read their DEFAULT on the GPU, whereas
//        the CPU path seed-randomizes them. Per-seed variety on the GPU comes
//        from u_seed below (mixed into the per-cell rotation + colour hash).

uniform float u_cellPx;        // cell size in px (seed-randomized on CPU)
uniform float u_sizeFrac;      // square half-size as fraction of cell [0..1]
uniform float u_colorIndex;    // base fg colour for the squares [0..6]
uniform float u_phase;         // already-modulated motion phase (neutral = 0)
uniform float u_granularity;   // zoom knob; larger = coarser
// Note: grid-phase centering in main() uses only the folded cell size cs; no
// separate base-scale uniform is needed for grid-loop centering.

const float TWO_PI = 6.28318530717958647692;

// Signed distance to an axis-aligned box of half-extent b, centred at origin.
float boxSDF(vec2 p, vec2 b) {
  vec2 d = abs(p) - b;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float cs = max(2.0, u_cellPx * u_granularity);

  // ── Granularity Root Point — scale about the canvas CENTER ──────────────────
  // Naively `cell = floor(fragCoord / cs)` pins cell (0,0) to the top-left
  // corner, so growing granularity (enlarging cs) zooms out of the corner.
  // Anchor the grid so the nearest cell boundary to the canvas center lands on
  // it: compute the grid-phase offset o and apply it before dividing.
  // Identity-at-1: render(default granularity=1) and render({granularity:1})
  // use the same cs → same o, so the render is identical.
  // MUST mirror centeredGridOrigin() in generators/_setup.ts.
  vec2 ctr = u_resolution * 0.5;               // canvas center in px
  vec2 o = ctr - round(ctr / cs) * cs;         // grid-phase offset

  vec2 cell = floor((fragCoord + o) / cs);
  vec2 local = fract((fragCoord + o) / cs) - 0.5; // -0.5..0.5 around cell center

  // Per-cell hash drives both rotation offset and colour pick (seed-mixed).
  float h = hash21(cell + u_seed * 199.7);

  // Rotation angle: global phase + per-cell hash offset. phase is an angle,
  // sawtooth 0..2π, so this is a seamless full rotation per loop.
  float ang = u_phase + h * TWO_PI;
  float ca = cos(ang);
  float sa = sin(ang);
  vec2 rl = vec2(ca * local.x - sa * local.y, sa * local.x + ca * local.y);

  // Box SDF in cell-fraction units; sizeFrac is the half-extent.
  float sd = boxSDF(rl, vec2(u_sizeFrac));
  float aa = fwidth(sd) + 1e-4;
  float inside = 1.0 - smoothstep(-aa, aa, sd);

  int ci = int(mod(u_colorIndex + floor(h * 7.0), 7.0));
  vec3 fg = paletteRGB(1 + ci);
  vec3 bg = paletteRGB(0);

  vec3 rgb = mix(bg, fg, inside);
  outColor = vec4(rgb, 1.0);
}
