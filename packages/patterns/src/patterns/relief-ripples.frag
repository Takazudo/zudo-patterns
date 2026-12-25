// =============================================================================
//   relief-ripples — concentric water ripples as a shaded heightfield (animated)
//   GLSL Animated Patterns epic pgen#2522 / batch 33, sub pgen#2642
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_ripplePhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output matches CPU generate() — both use
//     the same height/normal/shade math and the same hard floor() height bucket.

// Ring frequency = rippleFreq * granularity.
uniform float u_freq;

// Already-modulated ripple phase (radians). Neutral = 0 → static output.
uniform float u_ripplePhase;

// Structural slider (seedRandomize:false, not modulatable). Specular highlight
// strength on the wave crests. Default 0.35 reproduces the old constant.
uniform float u_specStrength;

const float RR_EPS = 0.004;

float rrHeight(vec2 n, float freq, float phase) {
  float r = length(n);
  return sin(r * freq - phase);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 n = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Central finite differences → surface normal.
  float hL = rrHeight(n - vec2(RR_EPS, 0.0), u_freq, u_ripplePhase);
  float hR = rrHeight(n + vec2(RR_EPS, 0.0), u_freq, u_ripplePhase);
  float hD = rrHeight(n - vec2(0.0, RR_EPS), u_freq, u_ripplePhase);
  float hU = rrHeight(n + vec2(0.0, RR_EPS), u_freq, u_ripplePhase);
  vec3 N = normalize(vec3(hL - hR, hD - hU, 2.0 * RR_EPS));

  // Fixed light dir + Lambert diffuse + small specular (mirror CPU constants).
  vec3 L = vec3(0.45, 0.5, 0.74);
  float diff = max(0.0, dot(N, L));
  float spec = pow(max(0.0, N.z), 24.0) * u_specStrength;
  float lit = diff + spec;

  float h = rrHeight(n, u_freq, u_ripplePhase);
  float t = (h + 1.0) * 0.5;             // [-1,1] -> [0,1]
  float f = t * float(PALETTE_SIZE);
  float bucketF = floor(f);
  float shadeMul = min(1.0, lit);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(bucketF);
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket) * shadeMul;
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    int i0 = clamp(int(bucketF), 0, PALETTE_SIZE - 1);
    int i1 = clamp(int(bucketF) + 1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f)) * shadeMul;
  }

  outColor = vec4(rgb, 1.0);
}
