// =============================================================================
//   plasma-flow-river — flowing plasma river (animated)
//   GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958)
// =============================================================================
//
//   Domain-warped sine-sum plasma sheared along X so the field reads as a slow
//   horizontal river of molten colour. The loader prepends the standard lib
//   chunks (precision, uniforms, transform, hash, noise2d, fbm, palette) — this
//   file must NOT redeclare them.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_flowPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() output. Both paths use the same sine-sum field and the same hard
//   floor() bucketing — no mix() in the static branch.

uniform float u_freq;       // base spatial frequency = BASE_FREQ * granularity
uniform float u_warp;       // vertical meander amount
uniform float u_shear;      // horizontal stretch
uniform float u_flowPhase;  // already-modulated motion phase (neutral = 0)

const float PFR_TWO_PI = 6.28318530717958647692;

// Sine-sum river field. Mirrors riverField() in the .ts term-for-term.
float riverField(vec2 n, float freq, float warp, float shear, float phase) {
  float wy = n.y + sin(n.x * freq * 0.5 + phase) * warp;
  float v = 0.0;
  v += sin(n.x * (freq / shear) + phase);
  v += sin(wy * freq * 1.4 + phase * 0.7);
  v += sin((n.x / shear + wy) * freq * 0.6 - phase * 0.9);
  return (v + 3.0) / 6.0;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 n = (fragCoord - u_resolution * 0.5) / shortEdge;

  float field = riverField(n, u_freq, u_warp, u_shear, u_flowPhase);
  float cycled = field + u_flowPhase / PFR_TWO_PI;
  float bucketF = floor(cycled * float(PALETTE_SIZE));

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(cycled * float(PALETTE_SIZE)));
  }

  outColor = vec4(rgb, 1.0);
}
