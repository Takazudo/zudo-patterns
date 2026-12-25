import { describe, it, expect } from 'vitest';
import { assembleShader, type LibraryName } from '../assemble.js';

// Test fixtures — short string literals so it's obvious what each chunk
// contributes to the output. We deliberately avoid importing the real
// .glsl files via `?raw` here so the test has zero build-tool dependency.
const fakeLibs: Record<LibraryName, string> = {
  precision: 'precision highp float;\n',
  uniforms: 'uniform vec2 u_resolution;\n',
  // Topic 3.5 (pgen#1227) added the pattern-param transform helper; its uniforms
  // and patternFragCoord() must be assembleable from a stub the same way.
  transform: 'uniform vec2 u_paramTranslate; vec2 patternFragCoord() { return vec2(0); }\n',
  hash: 'float hash11(float p) { return p; }\n',
  noise2d: 'float noise2D(vec2 p) { return 0.0; }\n',
  fbm: 'float fbm(vec2 p, int o) { return 0.0; }\n',
  helpers2: 'mat2 rot2(float a) { return mat2(1.0); }\n',
  palette: 'vec3 paletteRGB(int i) { return vec3(0); }\n',
};

describe('assembleShader', () => {
  it('emits #version 300 es as the first line', () => {
    const out = assembleShader({
      userSource: 'void main() {}\n',
      includes: [],
    });
    expect(out.startsWith('#version 300 es\n')).toBe(true);
  });

  it('includes default lib chunks (precision, uniforms) when includes is omitted', () => {
    const out = assembleShader({
      userSource: 'void main() {}\n',
      libModules: fakeLibs,
    });
    expect(out).toContain(fakeLibs.precision.trim());
    expect(out).toContain(fakeLibs.uniforms.trim());
    // Other libs MUST NOT be pulled in by default.
    expect(out).not.toContain(fakeLibs.hash.trim());
  });

  it('respects the include order given by the caller', () => {
    const out = assembleShader({
      userSource: 'void main() {}\n',
      includes: ['precision', 'uniforms', 'hash', 'noise2d', 'fbm', 'palette'],
      libModules: fakeLibs,
    });
    const order: LibraryName[] = ['precision', 'uniforms', 'hash', 'noise2d', 'fbm', 'palette'];
    let lastIdx = -1;
    for (const name of order) {
      const idx = out.indexOf(`// ── lib: ${name} ──`);
      expect(idx, `lib '${name}' should appear in output`).toBeGreaterThan(-1);
      expect(idx, `lib '${name}' should appear after previous`).toBeGreaterThan(lastIdx);
      lastIdx = idx;
    }
  });

  it('respects a non-default include order (precision after uniforms)', () => {
    // Unusual but legal: caller wants uniforms first.
    const out = assembleShader({
      userSource: '',
      includes: ['uniforms', 'precision'],
      libModules: fakeLibs,
    });
    const u = out.indexOf('// ── lib: uniforms ──');
    const p = out.indexOf('// ── lib: precision ──');
    expect(u).toBeGreaterThan(-1);
    expect(p).toBeGreaterThan(u);
  });

  it('de-duplicates repeated include names (first occurrence wins)', () => {
    const out = assembleShader({
      userSource: '',
      includes: ['precision', 'uniforms', 'precision'],
      libModules: fakeLibs,
    });
    // The 'precision' lib header should appear exactly once.
    const matches = out.match(/\/\/ ── lib: precision ──/g) ?? [];
    expect(matches.length).toBe(1);
  });

  it('strips any #version directive from user source', () => {
    const userSource = `#version 100\nvoid main() {}\n`;
    const out = assembleShader({
      userSource,
      includes: [],
    });
    // The '#version 100' from the user must be gone.
    expect(out).not.toContain('#version 100');
    // The runtime-controlled version must still be present, exactly once.
    const matches = out.match(/#version /g) ?? [];
    expect(matches.length).toBe(1);
  });

  it('strips a #version directive even with leading whitespace', () => {
    const userSource = `   #version 300 es\nvoid main() {}\n`;
    const out = assembleShader({
      userSource,
      includes: [],
    });
    // Only the runtime-controlled #version 300 es should remain (the leading
    // user one was stripped).
    const matches = out.match(/#version 300 es/g) ?? [];
    expect(matches.length).toBe(1);
  });

  it('produces a valid header even with empty user source', () => {
    const out = assembleShader({
      userSource: '',
      includes: ['precision', 'uniforms'],
      libModules: fakeLibs,
    });
    expect(out.startsWith('#version 300 es\n')).toBe(true);
    expect(out).toContain('precision highp float;');
    expect(out).toContain('uniform vec2 u_resolution;');
  });

  it('includes user source after all lib chunks', () => {
    const userSource = 'void main() { outColor = vec4(1.0); }\n';
    const out = assembleShader({
      userSource,
      includes: ['precision', 'uniforms', 'hash'],
      libModules: fakeLibs,
    });
    const userIdx = out.indexOf(userSource);
    const hashIdx = out.indexOf(fakeLibs.hash.trim());
    expect(userIdx).toBeGreaterThan(-1);
    expect(hashIdx).toBeGreaterThan(-1);
    expect(userIdx).toBeGreaterThan(hashIdx);
  });

  it('throws if includes references an unknown lib name', () => {
    const partial: Partial<Record<LibraryName, string>> = {
      precision: fakeLibs.precision,
      // 'uniforms' deliberately omitted to simulate a build-config error
    };
    expect(() => {
      assembleShader({
        userSource: '',
        includes: ['precision', 'uniforms'],
        libModules: partial,
      });
    }).toThrow(/uniforms.*missing from libModules/);
  });

  it('throws if includes is non-empty but libModules is omitted', () => {
    expect(() => {
      assembleShader({
        userSource: '',
        includes: ['precision'],
      });
    }).toThrow(/no 'libModules' were provided/);
  });

  it('allows empty includes array and no libModules', () => {
    // A debug shader that wants to ship only its own source.
    const out = assembleShader({
      userSource: 'void main() {}\n',
      includes: [],
    });
    expect(out).toContain('#version 300 es');
    expect(out).toContain('void main() {}');
  });

  it('preserves user source content (no transformation beyond version stripping)', () => {
    const userSource = `// my comment\nvoid main() {\n  outColor = vec4(0.5, 0.6, 0.7, 1.0);\n}\n`;
    const out = assembleShader({
      userSource,
      includes: [],
    });
    expect(out).toContain(userSource);
  });

  it('ensures trailing newline between lib chunks (no merged code)', () => {
    // Pass a chunk with NO trailing newline; assembler must add one.
    const noNewline = 'float helperA() { return 1.0; }';
    const out = assembleShader({
      userSource: 'void main() {}\n',
      includes: ['precision', 'hash'],
      libModules: {
        precision: noNewline, // intentionally missing trailing newline
        hash: 'float helperB() { return 2.0; }\n',
      },
    });
    // After 'helperA() ... 1.0; }' there must be a newline before the next
    // lib header — otherwise GLSL would see the two chunks merge into a
    // single line and (potentially) fail to parse.
    expect(out).toContain('float helperA() { return 1.0; }\n// ── lib: hash ──');
  });
});
