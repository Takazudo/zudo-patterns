// =============================================================================
//   scanline-glitch — GPU port of scanline-glitch.ts
// =============================================================================
//
//   Horizontal scanlines. Each row receives a hash-based horizontal pixel
//   displacement, gated by a sweeping band: step(threshold, sin(row + phase)).
//   As phase advances (sawtooth 0→2π) the glitch bands sweep down the canvas
//   and wrap seamlessly (sin is periodic in phase). Thin dark gaps between
//   scanlines give the CRT look; fg colour blocks fill the rows.
//
//   Standard lib chunks are prepended by the loader; this file only references
//   them (paletteRGB, patternFragCoord, hash11/hash21...).
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//     1. Seed-randomized sliders (rowScale) read their DEFAULT on the GPU; the
//        CPU path seed-randomizes them. Per-seed variety on the GPU comes from
//        u_seed (mixed into the row hash below).

uniform float u_rowScale;      // scanline density (rows per height)
uniform float u_amount;        // max horizontal displacement fraction [0..1]
uniform float u_threshold;     // glitch-band gate threshold [-1..1 mapped]
uniform float u_phase;         // already-modulated motion phase (neutral = 0)
uniform float u_granularity;   // zoom knob; larger = coarser
// Grid phase offset for center-root anchoring — mirrors centeredGridOrigin(width, height, rowHeight).
uniform float u_oy;

// Hash helper mixing u_seed in (CPU parity: hash of row + seed).
float rowHash(float row) {
  return hash21(vec2(row, u_seed * 100.0));
}

void main() {
  vec2 fragCoord = patternFragCoord();

  // Row index in scanline space. u_oy is the center-root phase offset (see buildUniforms).
  float density = (u_rowScale / u_granularity);
  float rowHeight = max(1.0, u_resolution.y / density);
  float rowF = floor((fragCoord.y - u_oy) / rowHeight);

  // Glitch gate: a band sweeping down as phase advances. sin keeps it seamless.
  float gate = step(u_threshold, sin(rowF * 0.6 + u_phase));

  // Hash-based horizontal displacement for this row, gated by the band.
  float disp = (rowHash(rowF) * 2.0 - 1.0) * u_amount * gate;
  float xShift = fragCoord.x / u_resolution.x + disp;
  xShift = fract(xShift);                      // wrap so shifted block stays on canvas

  // Column index → which fg colour block this displaced pixel lands in.
  float blockF = floor(xShift * 8.0);
  int slot = 1 + int(mod(blockF + rowF, 7.0));
  vec3 block = paletteRGB(slot);

  // Thin dark scanline gaps: darken the bottom fraction of each row.
  float withinRow = fract((fragCoord.y - u_oy) / rowHeight);
  float gap = step(0.85, withinRow);           // 1 in the gap band
  vec3 bg = paletteRGB(0);
  vec3 col = mix(block, bg * 0.4, gap);

  outColor = vec4(col, 1.0);
}
