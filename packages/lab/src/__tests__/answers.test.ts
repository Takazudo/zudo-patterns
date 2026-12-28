import './use-fixture-series.ts';
import { readFile } from 'node:fs/promises';
import { afterAll, expect, it } from 'vitest';
import { LabAnswers, contentType } from '../answers.ts';

const lab = new LabAnswers();
const site = new LabAnswers({ siteLabel: 'PR 14 · preview' });
afterAll(async () => {
  await lab.close();
  await site.close();
});

it('keeps Docs local to a preview and points the live lab at the published guide', async () => {
  expect(await lab.answer('/')).toContain('href="https://zudo-patterns.zudolab.dev/doc/">Docs</a>');
  const page = await site.answer('/');
  expect(page).toContain('href="/doc/">Docs</a>');
  expect(page).toContain('fill="currentColor"');
  expect(page).toContain('rel="canonical" href="https://zudo-patterns.zudolab.dev/"');
  expect(page).toContain('property="og:image" content="https://zudo-patterns.zudolab.dev/img/social-card.png"');
  expect(page).toContain('name="twitter:card" content="summary_large_image"');
});

it('lists and serves only the intended brand files without transcoding', async () => {
  const addresses = await site.addresses([]);
  for (const file of ['mark.svg', 'favicon.svg', 'favicon-16x16.png', 'favicon-32x32.png', 'social-card.png']) {
    const address = '/img/' + file;
    expect(addresses).toContain(address);
    expect(contentType(address)).toBe(file.endsWith('.svg') ? 'image/svg+xml' : 'image/png');
    expect(await lab.answer(address)).toEqual(await readFile(new URL('../../../../brand/dist/' + file, import.meta.url)));
  }
  for (const address of ['/img/lockup.svg', '/img/../package.json', '/img/%2e%2e/mark.svg'])
    expect(await lab.answer(address)).toBeNull();
});
