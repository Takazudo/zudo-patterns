// =============================================================================
//   orbit-drift-satellites — satellite dots orbiting concentric rings (animated)
//   Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by the loader — DO NOT redeclare. patternFragCoord() comes from
//   the `transform` chunk.
//
//   Standard uniforms available: u_resolution, u_seed, u_palette[24], v_uv,
//   outColor, u_modActive. u_timeSec exists but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same radius normalization, same hard floor()
//   ring bucketing, same even/odd counter-orbit direction, same dot-distance gate.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   orbit-drift-satellites.ts). Uniform list MUST match buildUniforms()'s return.

// Concentric orbit ring count across the short half-edge (= orbitCount * granularity).
uniform float u_orbitScale;

// Already-modulated orbital drift phase in turns (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at driftPhase=0.
uniform float u_driftPhase;

// Number of satellite dots per orbit ring.
uniform float u_satelliteCount;

// Angular radius of each satellite dot, as a fraction of its angular slot.
uniform float u_dotSize;

const float ODS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float halfEdge = shortEdge * 0.5;
  vec2 p = fragCoord - u_resolution * 0.5;

  float r = length(p) / halfEdge;
  float angle = atan(p.y, p.x);

  // Which orbit ring this pixel belongs to (hard floor — byte-stable).
  float ringRaw = floor(r * u_orbitScale);
  int bucket = int(mod(ringRaw, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  // Alternate rings counter-orbit: even +drift, odd −drift. mod(ringRaw,2.0)
  // is 0.0 on even rings (→ +1) and 1.0 on odd rings (→ −1), matching the CPU
  // `ringRaw % 2 === 0 ? 1 : -1` test.
  float dir = (mod(ringRaw, 2.0) < 0.5) ? 1.0 : -1.0;

  // Angular slot position within this ring, rotated by the drift phase.
  float slot01Raw = angle / ODS_TWO_PI + 0.5 - dir * u_driftPhase;
  float slotPos = slot01Raw * u_satelliteCount;
  float slotFrac = slotPos - floor(slotPos);

  // Distance from the satellite center (slot center at 0.5) → dot test.
  float distToDot = abs(slotFrac - 0.5) * 2.0;

  vec3 bg = paletteRGB(0);
  vec3 dot = paletteRGB(bucket);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard dot edge, must match CPU generate() exactly.
    rgb = (distToDot < u_dotSize) ? dot : bg;
  } else {
    // Animated branch — soft-edged dot so the satellites glide smoothly.
    float edge = smoothstep(u_dotSize, u_dotSize - 0.12, distToDot);
    rgb = mix(bg, dot, edge);
  }

  outColor = vec4(rgb, 1.0);
}
