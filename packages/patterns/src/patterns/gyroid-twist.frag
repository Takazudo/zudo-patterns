// =============================================================================
//   gyroid-twist — gyroid iso-slice with a radial screw twist
//   GLSL Animated Patterns epic pgen#2637, batch 35 sub pgen#2644
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash,
//   noise2d, fbm, helpers2, palette) — DO NOT redeclare. The `transform` chunk
//   provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_twistPhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate() exactly.
//     Same screw-twist + field math + hard floor() bucketing. The rotation is
//     written explicitly (not via rot2) so it byte-matches the CPU path.

// Surface frequency = surfaceFreq * granularity (folded JS-side).
uniform float u_freq;

// Already-modulated twist phase in radians: drives both the screw rotation and
// the z-slice. Neutral = 0 → static output matching CPU generate() at
// twistPhase=0. The shader contains NO time math.
uniform float u_twistPhase;

// Screw rate: radians of (x,y) rotation per unit radius. The `twistStrength`
// structural slider (seedRandomize:false, default 1.5 ≡ old TWIST_K). Threaded
// identically to generate().
uniform float u_twistK;

// Gyroid field with a radial screw twist, normalized to [0,1]. Mirrors the .ts.
float gyroidTwistField(vec2 q, float phase, float twistK) {
  float r = length(q);
  float a = r * twistK + phase;
  float ca = cos(a);
  float sa = sin(a);
  // Rotate (q.x,q.y) by angle a — written out for CPU byte-match.
  float rx = q.x * ca - q.y * sa;
  float ry = q.x * sa + q.y * ca;
  float pz = phase;
  float v = sin(rx) * cos(ry)
          + sin(ry) * cos(pz)
          + sin(pz) * cos(rx);
  return (v + 3.0) / 6.0; // [-3,3] -> [0,1]
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 q = (fragCoord - u_resolution * 0.5) / shortEdge * u_freq;

  float field = gyroidTwistField(q, u_twistPhase, u_twistK);

  float f = field * float(PALETTE_SIZE);
  float bucketF = floor(f);

  // §6 u_modActive gate: static branch uses hard floor() (byte-stable vs CPU);
  // modulated branch may interpolate between adjacent palette buckets.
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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
  }

  outColor = vec4(rgb, 1.0);
}
