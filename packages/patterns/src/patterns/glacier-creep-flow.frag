// =============================================================================
//   glacier-creep-flow — slow shearing glacier flow bands (animated)
//   Maps & Terrain family, batch basic-194 (epic pgen#2960)
// =============================================================================
//
//   User-source half. Lib chunks (precision, uniforms, transform, hash,
//   noise2d, fbm, palette, helpers2) are prepended — DO NOT redeclare.
//
//   NO TIME MATH — motion comes from host-resolved u_creepPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same velocity profile, same shear, same hard
//   floor() band bucketing, no mix() in the static branch.

uniform float u_iceBands;       // iceBands * granularity
uniform float u_creepPhase;     // host-resolved creep offset (neutral 0)
uniform float u_shearAmp;       // shear amplitude
uniform float u_profilePower;   // velocity-profile sharpness

const float GCF_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Velocity profile: peaks mid-stream (p.y≈0), zero toward the margins.
  float margin = min(abs(p.y) * 2.0, 1.0);
  float velocity = pow(1.0 - margin, u_profilePower);

  // Shear the horizontal coordinate by velocity·shear, advance by creep.
  float sheared = p.x + (velocity * u_shearAmp + u_creepPhase) * sin(p.y * GCF_TWO_PI);

  float bandF = floor(sheared * u_iceBands);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent ice bands.
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(sheared * u_iceBands));
  }

  outColor = vec4(rgb, 1.0);
}
