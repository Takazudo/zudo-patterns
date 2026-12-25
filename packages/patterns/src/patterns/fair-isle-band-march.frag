// =============================================================================
//   fair-isle-band-march — Fair-Isle knit bands whose motifs march sideways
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
//   NO TIME MATH — motion comes from host-resolved u_marchPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same band/stitch mapping, same hard floor()).

uniform float u_bands;       // knit rows across short edge = bandCount*granularity
uniform float u_marchPhase;  // host-resolved horizontal march offset (stitches, neutral 0)
uniform float u_stitchCount; // stitches per band cell

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float v = (fragCoord.y / shortEdge) * u_bands;
  float bandF = floor(v);
  float u = (fragCoord.x / shortEdge) * u_bands * u_stitchCount + u_marchPhase;
  float stitchF = floor(u);

  float checker = mod(mod(stitchF + bandF, 2.0) + 2.0, 2.0);
  float signed = (checker == 0.0) ? stitchF : -stitchF;
  float bucketRaw = bandF + signed;
  float bucketF = mod(mod(bucketRaw, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE));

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u));
  }

  outColor = vec4(rgb, 1.0);
}
