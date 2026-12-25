import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findForbiddenIdentifierViolations,
  GLSL_ES_300_FORBIDDEN_IDENTIFIERS,
  GLSL_ES_300_KEYWORDS,
  GLSL_ES_300_RESERVED_FOR_FUTURE,
} from '../check-glsl-reserved-words.mjs';

test('ships the complete normalized GLSL ES 3.00 §3.8 identifier tables', () => {
  assert.equal(GLSL_ES_300_KEYWORDS.size, 73);
  assert.equal(GLSL_ES_300_RESERVED_FOR_FUTURE.size, 97);
  assert.equal(GLSL_ES_300_FORBIDDEN_IDENTIFIERS.size, 170);
});

test('flags every forbidden table entry and the gl_ prefix as a declaration name', () => {
  const forbiddenNames = [
    ...GLSL_ES_300_FORBIDDEN_IDENTIFIERS,
    'gl_guardPrivate',
  ];

  for (const ident of forbiddenNames) {
    const violations = findForbiddenIdentifierViolations(`float ${ident};`);
    assert.deepEqual(
      violations.map((violation) => violation.ident),
      [ident],
      `expected ${ident} to be rejected as an identifier`,
    );
  }
});

test('flags forbidden names after commas in one declaration', () => {
  const violations = findForbiddenIdentifierViolations(
    'float ok=0., sample=1.;',
  );

  assert.deepEqual(
    violations.map(({ line, ident }) => ({ line, ident })),
    [{ line: 1, ident: 'sample' }],
  );
});

test('flags a declaration name split onto the next line', () => {
  const violations = findForbiddenIdentifierViolations('float\ncentroid;');

  assert.deepEqual(
    violations.map(({ line, ident }) => ({ line, ident })),
    [{ line: 2, ident: 'centroid' }],
  );
});

test('flags forbidden struct and custom-type declaration names', () => {
  const violations = findForbiddenIdentifierViolations(`Custom centroid;
  struct sample {
    float value;
  };`);

  assert.deepEqual(
    violations.map(({ line, ident }) => ({ line, ident })),
    [
      { line: 1, ident: 'centroid' },
      { line: 2, ident: 'sample' },
    ],
  );
});

test('flags forbidden declaration-body tags and instance names', () => {
  const violations = findForbiddenIdentifierViolations(`
    uniform LegalBlock { float value; } sample;
    layout(std140) uniform sample { float value; } legalBlock;
    struct Legal { float value; } centroid;
    struct LegalList { float value; } legal, sample, gl_private;
  `);

  assert.deepEqual(
    violations.map(({ line, ident }) => ({ line, ident })),
    [
      { line: 2, ident: 'sample' },
      { line: 3, ident: 'sample' },
      { line: 4, ident: 'centroid' },
      { line: 5, ident: 'sample' },
      { line: 5, ident: 'gl_private' },
    ],
  );
});

test('accepts legal qualifier/type syntax and ordinary declarations', () => {
  const violations = findForbiddenIdentifierViolations(`
    centroid in vec2 interpolant;
    precision highp float;
    float ordinary = mix(0.0, sampleIndex);
    float ok=0., alsoOk=1.;
    Custom centroidOffset;
    struct Sample { vec2 value; };
    uniform LegalBlock { vec2 value; } legalBlock;
    struct Legal { vec2 value; } legal, alsoLegal;
  `);

  assert.deepEqual(violations, []);
});

test('ignores declarations in comments and preprocessor directives', () => {
  const source = [
    '#define DECL float sample',
    '#define MULTI Custom centroid \\',
    '  struct sample {}',
    '// float sample = 1.0;',
    '/*',
    'Custom centroid;',
    'struct sample {};',
    '*/',
    'float ordinary;',
  ].join('\n');

  assert.deepEqual(findForbiddenIdentifierViolations(source), []);
});

test('flags forbidden declarations while preserving legal qualifier syntax and comments', () => {
  const violations = findForbiddenIdentifierViolations(`
    int sample = 0;
    vec2 centroid = vec2(0.0);
    float volatile = 0.0;
    float gl_auditPrivate = 0.0;
    int sampleIndex = 1;
    vec2 pairCenter = vec2(1.0);
    centroid in vec2 interpolant;
    // int sample = 2;
    /* vec2 centroid = vec2(2.0); */
  `);

  assert.deepEqual(
    violations.map(({ line, ident }) => ({ line, ident })),
    [
      { line: 2, ident: 'sample' },
      { line: 3, ident: 'centroid' },
      { line: 4, ident: 'volatile' },
      { line: 5, ident: 'gl_auditPrivate' },
    ],
  );
});
