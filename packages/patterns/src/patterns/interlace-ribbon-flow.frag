// =============================================================================
//   interlace-ribbon-flow — over/under basket-weave ribbons with a flowing band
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
//   NO TIME MATH — motion comes from host-resolved u_flowPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same weave parity, same hard floor()).

uniform float u_ribbons;     // ribbon cells across short edge = ribbonCount*granularity
uniform float u_flowPhase;   // host-resolved flow offset along ribbons (cells, neutral 0)
uniform float u_ribbonWidth; // ribbon half-width as fraction of cell

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float u = (fragCoord.x / shortEdge) * u_ribbons;
  float v = (fragCoord.y / shortEdge) * u_ribbons;

  float colF = floor(u);
  float rowF = floor(v);
  float fracU = u - colF;
  float fracV = v - rowF;

  float over = mod(mod(colF + rowF, 2.0) + 2.0, 2.0);

  bool onVertical = abs(fracU - 0.5) < u_ribbonWidth;
  bool onHorizontal = abs(fracV - 0.5) < u_ribbonWidth;

  float flowH = floor(u + u_flowPhase);
  float flowV = floor(v + u_flowPhase);

  float bucketF;
  bool overIsVertical = (over == 0.0);
  bool onOver = overIsVertical ? onVertical : onHorizontal;
  bool onUnder = overIsVertical ? onHorizontal : onVertical;

  if (onOver) {
    float band = overIsVertical ? flowV : flowH;
    bucketF = mod(mod(band, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE));
  } else if (onUnder) {
    float band = (overIsVertical ? flowH : flowV) + 3.0;
    bucketF = mod(mod(band, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE));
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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u + u_flowPhase));
  }

  outColor = vec4(rgb, 1.0);
}
