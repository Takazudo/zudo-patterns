// =============================================================================
//   nordic-star-pulse-bloom — eight-point nordic stars whose rings bloom outward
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
//   NO TIME MATH — motion comes from host-resolved u_bloomPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same polar mapping, same hard floor()).

uniform float u_cells;       // star cells across short edge = starCount*granularity
uniform float u_bloomPhase;  // host-resolved radial bloom offset (rings, neutral 0)
uniform float u_pointCount;  // star points (8 = selburose)
uniform float u_spikeAmp;    // point spike amplitude

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float u = (fragCoord.x / shortEdge) * u_cells;
  float v = (fragCoord.y / shortEdge) * u_cells;

  float colF = floor(u);
  float rowF = floor(v);
  float lx = u - colF - 0.5;
  float ly = v - rowF - 0.5;

  float r = sqrt(lx * lx + ly * ly);
  float ang = atan(ly, lx);

  float spike = u_spikeAmp * cos(u_pointCount * ang);
  float edge = 0.4 + spike;

  float bucketF;
  if (r < edge) {
    float ring = floor(r * u_cells * 3.0 - u_bloomPhase);
    bucketF = mod(mod(ring, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE));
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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u_bloomPhase));
  }

  outColor = vec4(rgb, 1.0);
}
