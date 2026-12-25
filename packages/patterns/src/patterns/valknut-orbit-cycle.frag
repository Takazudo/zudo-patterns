// =============================================================================
//   valknut-orbit-cycle — valknut triangle grid whose colours orbit the palette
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
//   NO TIME MATH — motion comes from host-resolved u_orbitPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (same polar fold, same hard floor()).

uniform float u_cells;       // valknut cells across short edge = cellCount*granularity
uniform float u_orbitPhase;  // host-resolved palette orbit offset (bands, neutral 0)
uniform float u_sectorCount; // triangle sector count

const float VOC_TWO_PI = 6.28318530717958647692;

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
  float ang = atan(ly, lx) / VOC_TWO_PI + 0.5;

  float sector = floor(ang * u_sectorCount);
  float ring = floor(r * u_cells * 2.0);

  float bucketF;
  if (r < 0.45) {
    float bandRaw = sector + ring + floor(u_orbitPhase);
    bucketF = mod(mod(bandRaw, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE));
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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u_orbitPhase));
  }

  outColor = vec4(rgb, 1.0);
}
