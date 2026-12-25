// =============================================================================
//   celtic-knot-pulse-weave — interlaced celtic plait with a traveling pulse
//   Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2999 (celtic-nordic, basic-186)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by the loader (assemble.ts) — DO NOT redeclare. patternFragCoord()
//   comes from the transform chunk.
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//   u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_weavePhase (the host runs
//   resolveModulatedParams BEFORE buildUniforms).
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same lattice mapping, same hard floor()).

uniform float u_knots;       // lattice cells across short edge = knotCount*granularity
uniform float u_weavePhase;  // host-resolved diagonal pulse offset (neutral 0)
uniform float u_strandWidth; // strand half-width as fraction of cell

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float u = (fragCoord.x / shortEdge) * u_knots;
  float v = (fragCoord.y / shortEdge) * u_knots;

  float da = u + v;
  float db = u - v;
  float fa = da - floor(da);
  float fb = db - floor(db);
  float distA = abs(fa - 0.5);
  float distB = abs(fb - 0.5);

  float pulse = floor(da + u_weavePhase);
  float pulseBucket = mod(mod(pulse, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE));

  float bucketF;
  if (distA < u_strandWidth) {
    bucketF = pulseBucket;
  } else if (distB < u_strandWidth) {
    bucketF = mod(pulseBucket + 3.0, float(PALETTE_SIZE));
  } else {
    bucketF = float(PALETTE_SIZE - 1);
  }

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(da + u_weavePhase));
  }

  outColor = vec4(rgb, 1.0);
}
