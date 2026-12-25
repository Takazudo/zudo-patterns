// =============================================================================
//   relief-dunes — ridged-fbm sand dunes as a shaded heightfield (animated)
//   GLSL Animated Patterns epic pgen#2522 / batch 33, sub pgen#2642
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. fbm() is provided by the lib (do not redeclare).
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY:
//     Same height/normal/shade math on both backends. fbm gradients differ
//     (lib simplex vs CPU Perlin, DELTA #1) so exact pixel-equality is not
//     guaranteed for this fbm pattern; the static branch still uses hard
//     floor() bucketing matching CPU generate()'s strategy.

// Dune field frequency = duneScale * granularity.
uniform float u_freq;

// Already-modulated horizontal drift offset. Neutral = 0 → static output.
uniform float u_driftPhase;

// Structural sliders (seedRandomize:false, not modulatable). fbm octave count
// (default 5.0) and specular highlight strength (default 0.3) reproduce the old
// constants. u_octaves is float but step:1 keeps it on an exact integer so the
// fbm floor() matches the CPU twin's Math.floor(octaves).
uniform float u_octaves;
uniform float u_specStrength;

const float RD_EPS = 0.01;

// Ridged fbm height ∈ ~[0, 1].
float rdHeight(vec2 n, float freq, float drift, float octaves) {
  vec2 p = vec2(n.x + drift, n.y) * freq;
  return 1.0 - abs(fbm(p, octaves));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 n = (fragCoord - u_resolution * 0.5) / shortEdge;

  float hL = rdHeight(n - vec2(RD_EPS, 0.0), u_freq, u_driftPhase, u_octaves);
  float hR = rdHeight(n + vec2(RD_EPS, 0.0), u_freq, u_driftPhase, u_octaves);
  float hD = rdHeight(n - vec2(0.0, RD_EPS), u_freq, u_driftPhase, u_octaves);
  float hU = rdHeight(n + vec2(0.0, RD_EPS), u_freq, u_driftPhase, u_octaves);
  vec3 N = normalize(vec3(hL - hR, hD - hU, 2.0 * RD_EPS));

  vec3 L = vec3(0.5, 0.42, 0.76);
  float diff = max(0.0, dot(N, L));
  float spec = pow(max(0.0, N.z), 18.0) * u_specStrength;
  float lit = min(1.0, diff + spec);

  float h = rdHeight(n, u_freq, u_driftPhase, u_octaves);
  float t = clamp(h, 0.0, 1.0);
  float f = t * float(PALETTE_SIZE);
  float bucketF = floor(f);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = clamp(int(bucketF), 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket) * lit;
  } else {
    int i0 = clamp(int(bucketF), 0, PALETTE_SIZE - 1);
    int i1 = clamp(int(bucketF) + 1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f)) * lit;
  }

  outColor = vec4(rgb, 1.0);
}
