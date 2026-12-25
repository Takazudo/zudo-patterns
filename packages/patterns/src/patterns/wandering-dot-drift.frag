// =============================================================================
//   wandering-dot-drift — grid dots orbiting their cell centers (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY: regular lattice (no hash). The u_modActive == 0.0 static
//   branch evaluates at driftPhase=0, matching the CPU generate() frame.
//
//   Uniform list MUST match buildUniforms() in wandering-dot-drift.ts 1:1.

uniform float u_gridDim;     // dots per shorter side = round(BASE * granularity)
uniform float u_dotRadius;   // dot radius as fraction of cell
uniform float u_orbitRadius; // orbit radius as fraction of cell
uniform float u_driftPhase;  // host-resolved orbit phase, neutral = 0

const float WDD_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);

  float cell = minDim / u_gridDim;

  vec2 cellIdx = floor(fragCoord / cell);
  vec2 cellCenter = (cellIdx + 0.5) * cell;

  // Per-cell orbit phase offset so neighbours drift out of step.
  float cellPhase = (cellIdx.x * 0.37 + cellIdx.y * 0.61) * WDD_TWO_PI;

  float ang;
  if (u_modActive == 0.0) {
    // Static branch — driftPhase=0 (matches CPU static frame).
    ang = cellPhase;
  } else {
    ang = u_driftPhase + cellPhase;
  }

  vec2 orbit = vec2(cos(ang), sin(ang)) * (u_orbitRadius * cell);
  vec2 dotPos = cellCenter + orbit;
  vec2 d = fragCoord - dotPos;
  float distNorm = length(d) / cell;

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (distNorm < u_dotRadius) {
    float t = distNorm / max(u_dotRadius, 1e-4);
    int ci = int(mod(cellIdx.x * 5.0 + cellIdx.y * 9.0, float(PALETTE_SIZE - 1))) + 1;
    ci = clamp(ci, 1, PALETTE_SIZE - 1);
    vec3 fg = paletteRGB(ci);
    float disc = 1.0 - t * t;
    rgb = mix(bg, fg, disc);
  }

  outColor = vec4(rgb, 1.0);
}
