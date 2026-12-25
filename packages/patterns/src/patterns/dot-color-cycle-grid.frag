// =============================================================================
//   dot-color-cycle-grid — grid dots whose color index cycles (animated)
//   Batch 277 — dots-spots +5 (animated) (pgen#3066)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord().
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_cyclePhase.
//
//   CPU/GPU PARITY: regular lattice (no hash). The u_modActive == 0.0 static
//   branch evaluates at cyclePhase=0, matching the CPU generate() frame.
//
//   Uniform list MUST match buildUniforms() in dot-color-cycle-grid.ts 1:1.

uniform float u_gridDim;     // dots per shorter side = round(BASE * granularity)
uniform float u_dotRadius;   // dot radius as fraction of cell
uniform float u_cyclePhase;  // host-resolved palette-cycle offset, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);

  float cell = minDim / u_gridDim;

  vec2 cellIdx = floor(fragCoord / cell);
  vec2 dotPos = (cellIdx + 0.5) * cell;
  vec2 d = fragCoord - dotPos;
  float distNorm = length(d) / cell;

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (distNorm < u_dotRadius) {
    // Per-cell base index across the 7 fg colors; host phase shifts the cycle.
    float base = mod(cellIdx.x + cellIdx.y, float(PALETTE_SIZE - 1));

    if (u_modActive == 0.0) {
      // Static branch — cyclePhase=0 (matches CPU static frame).
      int ci = int(mod(base, float(PALETTE_SIZE - 1))) + 1;
      ci = clamp(ci, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(ci);
    } else {
      int ci = int(mod(base + u_cyclePhase, float(PALETTE_SIZE - 1))) + 1;
      ci = clamp(ci, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(ci);
    }
  }

  outColor = vec4(rgb, 1.0);
}
