// =============================================================================
//   domain-warp-flow — domain-warped value-noise flow (animated)
//   Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979)
// =============================================================================
//
//   User-source half. Lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, helpers2, palette) are prepended — DO NOT redeclare. valueNoise() (the
//   hash21-lattice value noise) comes from helpers2.glsl and is parity-safe.
//
//   NO TIME MATH — motion comes from host-resolved u_warpPhase.
//
//   CPU/GPU PARITY: the warp displacement and the final lookup all use
//   valueNoise(), mirroring valueNoise2D() in _gpu-parity-noise.ts; the static
//   branch buckets with the same hard floor() the CPU generate() uses → byte-match
//   at warpPhase=0.

uniform float u_freq;        // noise frequency; granularity folded JS-side
uniform float u_warpPhase;   // host-resolved warp drift (neutral 0 = static)
uniform float u_warpAmount;  // domain-warp displacement strength
uniform float u_bandCount;   // palette bands over the [0,1] field

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  vec2 s = uv * u_freq;

  // Domain warp — displace by a value-noise vector field. Offsets / seeds mirror
  // the CPU generate() exactly so the warped coords agree float-for-float.
  float wx = valueNoise(vec2(s.x + u_warpPhase, s.y + 1.7));
  float wy = valueNoise(vec2(s.x + 5.2, (s.y + u_warpPhase) + 9.3));
  vec2 p = vec2(
    s.x + u_warpAmount * (wx - 0.5),
    s.y + u_warpAmount * (wy - 0.5)
  );

  float h = valueNoise(p);

  float bandF = floor(h * u_bandCount);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(h * u_bandCount));
  }

  outColor = vec4(rgb, 1.0);
}
