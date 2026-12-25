// =============================================================================
//   radio-signal-flicker — electronic balloons flickering / scan-line shift
//   Fukidashi family, animated batch #8 (wobble emotion). Issue pgen#3234 / pgen#3226.
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord(); the
//   `hash` chunk provides hash21() (bit-exact iqint1 twin used CPU-side too).
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive (0.0/1.0 — gates the static byte-match branch).
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_flickerPhase uniform.
//
//   VISUAL:
//     A lattice of boxy electronic radio balloons (OPEN rounded-rect outlines)
//     with horizontal scan-lines. The outline FLICKERS between two palette
//     colors and the scan-lines SHIFT vertically as u_flickerPhase scrolls.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). The
//     field is seed-INDEPENDENT and every decision is a hard discrete threshold
//     (no mix() in the static branch), so the float32 paths agree.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   radio-signal-flicker.ts). Listed in the same order as buildUniforms() returns.

// Balloon lattice density after granularity fold (cellScale * granularity).
uniform float u_cellScale;

// Pre-granularity cell scale, for the center-anchored granularity zoom.
uniform float u_baseCellScale;

// Box half-extent as a fraction of the cell.
uniform float u_boxScale;

// Outline half-width as a fraction of the cell.
uniform float u_lineWidth;

// Number of horizontal scan-lines across the interior.
uniform float u_scanLines;

// Already-modulated flicker phase in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate().
uniform float u_flickerPhase;

// 1 / (2π) — scan-line scroll constant. MUST match the CPU twin exactly so the
// u_modActive==0.0 branch byte-matches (scrolls one scan-line per 2π of phase).
const float RS_INV_TWO_PI = 0.159154943;

// Signed distance to a centered box of half-extents (bx, by). Mirrors boxSDF()
// in the .ts twin float-for-float. Positive outside, negative inside.
float rsBoxSDF(vec2 p, float bx, float by) {
  float dx = abs(p.x) - bx;
  float dy = abs(p.y) - by;
  float ox = max(dx, 0.0);
  float oy = max(dy, 0.0);
  float outside = sqrt(ox * ox + oy * oy);
  float inside = min(max(dx, dy), 0.0);
  return outside + inside;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // ── Granularity Root Point — scale about the canvas CENTER ────────────────
  // Mirrors centeredCoord() in generators/_setup.ts float-for-float.
  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 wp = (uv - c) * u_cellScale + c * u_baseCellScale;

  vec2 cellId = floor(wp);

  // Per-cell random in [0,1) — bit-exact hash21 twin.
  float cellHash = hash21(cellId);

  vec2 local = (wp - cellId) - 0.5;

  // Rounded-rect electronic balloon SDF + its outline band.
  float sdf = rsBoxSDF(local, u_boxScale, u_boxScale * 0.7);
  float halfWidth = u_lineWidth;
  bool onOutline = abs(sdf) < halfWidth;

  // Interior scan-lines: horizontal stripes that shift vertically with phase.
  bool insideBox = sdf < -halfWidth;
  float scanArg = local.y * u_scanLines + u_flickerPhase * RS_INV_TWO_PI;
  float scanFrac = scanArg - floor(scanArg);
  bool onScan = step(0.5, scanFrac) > 0.5;

  // Per-cell flicker gate: hard 50%-duty toggle (trig-free, byte-parity-safe at
  // u_flickerPhase=0). Mirrors the CPU gateArg/gateFrac.
  float gateArg = cellHash + (u_flickerPhase * 2.0) * RS_INV_TWO_PI;
  float gateFrac = gateArg - floor(gateArg);
  bool lit = gateFrac < 0.5;

  // Two bright candidates per cell (palette[1..7]); flicker swaps them.
  int idxA = int(cellHash * 7.0) + 1;
  idxA = clamp(idxA, 1, PALETTE_SIZE - 1);
  int idxB = idxA + 1;
  if (idxB > PALETTE_SIZE - 1) idxB = 1;
  int brightIdx = lit ? idxA : idxB;

  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard discrete decisions, must match CPU generate() exactly.
    bool ink = onOutline || (insideBox && onScan);
    rgb = ink ? bright : base;
  } else {
    // Animated branch — soft outline edge for a smoother electronic glow; the
    // scan-lines stay crisp (the raster look is intentional).
    float aa = halfWidth * 1.5;
    float edge = 1.0 - smoothstep(halfWidth - aa, halfWidth + aa, abs(sdf));
    float scanInk = (insideBox && onScan) ? 1.0 : 0.0;
    float ink = clamp(max(edge, scanInk), 0.0, 1.0);
    rgb = mix(base, bright, ink);
  }

  outColor = vec4(rgb, 1.0);
}
