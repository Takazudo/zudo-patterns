// =============================================================================
//   triskele-spin-drift — celtic triskele field with slowly spinning arms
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
//   NO TIME MATH — motion comes from host-resolved u_spinPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same polar mapping, same hard floor()).

uniform float u_cells;     // triskele cells across short edge = cellCount*granularity
uniform float u_spinPhase; // host-resolved angular spin offset (turns, neutral 0)
uniform float u_armCount;  // spiral arms per triskele
uniform float u_twist;     // log-spiral twist strength

const float TSD_TWO_PI = 6.28318530717958647692;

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

  float spiral = ang + u_twist * r + u_spinPhase * TSD_TWO_PI;
  float armBand = floor((spiral / TSD_TWO_PI) * u_armCount + r * u_cells);

  float bucketF;
  if (r < 0.45) {
    bucketF = mod(mod(armBand, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE));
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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(armBand));
  }

  outColor = vec4(rgb, 1.0);
}
