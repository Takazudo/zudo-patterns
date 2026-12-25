// =============================================================================
//   isoline-ripple — radiating isoline rings rippling outward (animated)
//   Maps & Terrain family, batch basic-194 (epic pgen#2960)
// =============================================================================
//
//   User-source half. Lib chunks (precision, uniforms, transform, hash,
//   noise2d, fbm, palette, helpers2) are prepended — DO NOT redeclare.
//
//   NO TIME MATH — motion comes from host-resolved u_ripplePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same radial+lobe field, same hard floor()
//   ring bucketing, no mix() in the static branch.

uniform float u_isolineCount;  // isolineCount * granularity
uniform float u_ripplePhase;   // host-resolved ripple offset (neutral 0)
uniform float u_lobeCount;     // angular lobe count
uniform float u_lobeAmp;       // angular lobe amplitude

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float r = length(p);
  float angle = atan(p.y, p.x);

  // Angular lobes deform the radius; ripplePhase shifts the field.
  float lobe = u_lobeAmp * sin(angle * u_lobeCount);
  float field = (r + lobe + u_ripplePhase) * u_isolineCount;

  float bandF = floor(field);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent isoline rings.
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(field));
  }

  outColor = vec4(rgb, 1.0);
}
