// =============================================================================
//   runic-stave-scroll — vertical runic stave marks scrolling as an inscription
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
//   NO TIME MATH — motion comes from host-resolved u_scrollPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same stave mapping, same hard floor(), same hash).

uniform float u_staves;      // stave columns across short edge = staveCount*granularity
uniform float u_scrollPhase; // host-resolved vertical scroll offset (rows, neutral 0)
uniform float u_markWidth;   // branch-stroke half-width as fraction of cell

// Deterministic per-cell hash in [0,1). Mirrors cellHash() in the .ts.
float cellHash(float c, float r) {
  float s = sin(c * 12.9898 + r * 78.233) * 43758.5453;
  return s - floor(s);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float u = (fragCoord.x / shortEdge) * u_staves;
  float v = (fragCoord.y / shortEdge) * u_staves + u_scrollPhase;

  float colF = floor(u);
  float rowF = floor(v);
  float fracU = u - colF;
  float fracV = v - rowF;
  float staveDist = abs(fracU - 0.5);

  float h = cellHash(colF, rowF);
  float branchY = h;
  float branchDist = abs(fracV - branchY);

  float bucketF;
  if (staveDist < 0.05) {
    bucketF = mod(mod(colF, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE));
  } else if (branchDist < u_markWidth) {
    bucketF = mod(mod(colF + rowF, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE));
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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(v));
  }

  outColor = vec4(rgb, 1.0);
}
