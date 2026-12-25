import { describe, expect, it } from 'vitest';
import { createRandom, type ColorScheme, type PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  resolveWaveInterferenceSources,
  waveInterference,
} from '../wave-interference.js';

const THREE_SLOT_SCHEME: ColorScheme = {
  id: 'builtin:default',
  name: 'default',
  palette: ['#2d2d2d', '#b5524a', '#5ea85e'],
};

const CASES = [
  {
    slug: 'mac-gpu-a',
    params: { sourceCount: 10, frequency: 0.01, wavePhase: 0, freqSpread: 1.4 },
  },
  {
    slug: 'mac-gpu-b',
    params: { sourceCount: 3, frequency: 0.09, wavePhase: 0, freqSpread: 1.1 },
  },
] as const;

function options(params: Record<string, number>): PatternOptions {
  return {
    width: 400,
    height: 400,
    rand: createRandom(42),
    colorScheme: THREE_SLOT_SCHEME,
    params,
  };
}

describe('wave-interference #4742 seeded parity regression', () => {
  it.each(CASES)('$slug uploads the complete canonical CPU source field', ({ params }) => {
    const sources = resolveWaveInterferenceSources(
      params.sourceCount,
      params.frequency,
      params.freqSpread,
    );
    const uniforms = waveInterference.gpu!.buildUniforms!(options(params));

    expect(uniforms.u_sourceCount).toBe(params.sourceCount);
    expect(uniforms.u_wavePhase).toBe(params.wavePhase);
    expect(uniforms.u_totalAmplitude).toBe(Math.fround(
      sources.reduce((sum, source) => sum + source.amplitude, 0),
    ));
    for (let i = 0; i < sources.length; i++) {
      const source = sources[i]!;
      expect(uniforms[`u_sources[${i}]`]).toEqual([
        source.xUnit,
        source.yUnit,
        source.frequency,
        source.phase,
      ]);
      expect(uniforms[`u_amplitudes[${i}]`]).toBe(source.amplitude);
    }
    expect(Object.keys(uniforms).filter((key) => key.startsWith('u_sources['))).toHaveLength(12);
    expect(Object.keys(uniforms).filter((key) => key.startsWith('u_amplitudes['))).toHaveLength(12);
  });

  it('keeps source geometry stable while resolved parameters change frequency and active count', () => {
    const a = resolveWaveInterferenceSources(10, 0.01, 1.4);
    const b = resolveWaveInterferenceSources(3, 0.09, 1.1);

    expect(a).toHaveLength(10);
    expect(b).toHaveLength(3);
    for (let i = 0; i < b.length; i++) {
      expect(b[i]!.xUnit).toBe(a[i]!.xUnit);
      expect(b[i]!.yUnit).toBe(a[i]!.yUnit);
      expect(b[i]!.phase).toBe(a[i]!.phase);
      expect(b[i]!.amplitude).toBe(a[i]!.amplitude);
      expect(b[i]!.frequency).not.toBe(a[i]!.frequency);
    }
  });

  it('rounds structural sourceCount identically and bounds it to the shader capacity', () => {
    expect(resolveWaveInterferenceSources(2.49, 0.04, 1.5)).toHaveLength(2);
    expect(resolveWaveInterferenceSources(2.5, 0.04, 1.5)).toHaveLength(3);
    expect(resolveWaveInterferenceSources(99, 0.04, 1.5)).toHaveLength(12);
  });

  it('uses uploaded sources, the shared normalizer, and corresponding palette bands in GLSL', async () => {
    const shader = await waveInterference.gpu!.loadFragSource();

    expect(shader).toContain('uniform vec4 u_sources[MAX_SOURCES];');
    expect(shader).toContain('uniform float u_amplitudes[MAX_SOURCES];');
    expect(shader).toContain('sum / u_totalAmplitude');
    expect(shader).toContain('normalized * float(PALETTE_SIZE - 1)');
    expect(shader).toContain('paletteRGB(colorIdx)');
    expect(shader).not.toContain('mix(paletteRGB');
    expect(shader).not.toContain('hash21(');
    expect(shader).not.toContain('u_baseFreq');
    expect(shader).not.toContain('u_freqSpread');
  });

  it('keeps global phase as a host-resolved uniform instead of source topology', () => {
    const params = { ...CASES[0].params, wavePhase: 1.75 };
    const sourcesAtZero = resolveWaveInterferenceSources(10, 0.01, 1.4);
    const uniforms = waveInterference.gpu!.buildUniforms!(options(params));

    expect(uniforms.u_wavePhase).toBe(1.75);
    expect(uniforms['u_sources[0]']).toEqual([
      sourcesAtZero[0]!.xUnit,
      sourcesAtZero[0]!.yUnit,
      sourcesAtZero[0]!.frequency,
      sourcesAtZero[0]!.phase,
    ]);
  });
});
