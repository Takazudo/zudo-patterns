// =============================================================================
//   orb-gel-beads — gel beads that analytically merge (smin) into shaded blobs
//   GLSL Animated Patterns epic pgen#2637, batch 38 (orbs), sub pgen#2647
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) are
//   prepended by the loader — DO NOT redeclare. transform → patternFragCoord().
//   helpers2 provides smin(a, b, k) — IQ polynomial smooth-min.
//
//   Standard uniforms consumed: u_resolution, u_seed, u_palette[24], v_uv,
//     outColor, u_modActive. u_timeSec available but MUST NOT drive motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_mergePhase.
//
//   ANALYTIC MERGED-BLOB SHADING (no raymarch): each grid cell holds one bead.
//   For each pixel, the normalized distance to the bead in its own cell AND its
//   neighbors is combined with smin() → a smooth merged distance field. Inside
//   the blob (d < 1) z = sqrt(1 - d^2) reconstructs a rounded surface; N is the
//   2D field gradient (analytic) lifted to (gx, gy, z) → Lambert shading. The
//   mergePhase grows/shrinks the bead radius so neighbors merge and separate.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU matches CPU generate();
//   the static branch hard-quantizes, the animated branch may mix().

// Cell size in pixels after granularity fold (= BASE_CELL / granularity).
uniform float u_cell;

// Base bead radius as a fraction of the cell half-extent (0..1).
uniform float u_radius;

// Already-modulated merge phase in radians (resolveModulatedParams host-side).
// Neutral = 0 → static output matching CPU generate() at mergePhase=0.
uniform float u_mergePhase;

// Structural sliders (seedRandomize:false, not modulatable). Threaded identically
// to generate(): smin blend width and specular tightness. Defaults (0.6 / 24.0)
// reproduce the old constants.
uniform float u_mergeK;
uniform float u_specPower;

// Fixed light direction (normalized), shared with the CPU path.
const vec3 OGB_LIGHT = vec3(0.5773502691896258, 0.5773502691896258, 0.5773502691896258);

// Normalized distance from pixel `p` (pixels) to the bead centered in cell
// (ci, cj), divided by the bead radius in pixels. < 1 means inside that bead.
float beadDist(vec2 p, float ci, float cj, float cell, float beadR) {
  vec2 center = vec2((ci + 0.5) * cell, (cj + 0.5) * cell);
  return length(p - center) / beadR;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  // Bead radius breathes with the merge phase (0.6..1.0 of base).
  float beadR = u_radius * u_cell * 0.5 * (0.8 + 0.2 * sin(u_mergePhase));
  // smin blend width in the same (normalized) units as beadDist.
  float k = u_mergeK;

  vec2 base = floor(fragCoord / u_cell);

  // Combine the 3x3 neighborhood of beads with smin → merged distance field.
  float d = 1e9;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      float di = beadDist(fragCoord, base.x + float(i), base.y + float(j), u_cell, beadR);
      d = smin(d, di, k);
    }
  }

  vec3 rgb;
  if (d > 1.0) {
    rgb = paletteRGB(0);
  } else {
    float z = sqrt(max(0.0, 1.0 - d * d));
    // Approximate surface normal: gradient of the field via finite differences.
    float eps = 1.5;
    float dx = 0.0;
    float dy = 0.0;
    {
      float dxp = 1e9; float dxm = 1e9; float dyp = 1e9; float dym = 1e9;
      for (int j = -1; j <= 1; j++) {
        for (int i = -1; i <= 1; i++) {
          float ci = base.x + float(i);
          float cj = base.y + float(j);
          dxp = smin(dxp, beadDist(fragCoord + vec2(eps, 0.0), ci, cj, u_cell, beadR), k);
          dxm = smin(dxm, beadDist(fragCoord - vec2(eps, 0.0), ci, cj, u_cell, beadR), k);
          dyp = smin(dyp, beadDist(fragCoord + vec2(0.0, eps), ci, cj, u_cell, beadR), k);
          dym = smin(dym, beadDist(fragCoord - vec2(0.0, eps), ci, cj, u_cell, beadR), k);
        }
      }
      dx = (dxp - dxm);
      dy = (dyp - dym);
    }
    vec3 nrm = normalize(vec3(dx, dy, max(0.001, z)));
    float diff = max(0.0, dot(nrm, OGB_LIGHT));
    vec3 h = normalize(OGB_LIGHT + vec3(0.0, 0.0, 1.0));
    float spec = pow(max(0.0, dot(nrm, h)), u_specPower);
    float v = clamp(0.18 + 0.7 * diff + 0.5 * spec, 0.0, 1.0);

    float f = v * 7.0;
    float bucketF = floor(f);
    if (u_modActive == 0.0) {
      int bucket = 1 + int(clamp(bucketF, 0.0, 6.0));
      rgb = paletteRGB(bucket);
    } else {
      int i0 = 1 + int(clamp(bucketF, 0.0, 6.0));
      int i1 = 1 + int(clamp(bucketF + 1.0, 0.0, 6.0));
      rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
    }
  }

  outColor = vec4(rgb, 1.0);
}
