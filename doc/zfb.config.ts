import { defineConfig } from '@takazudo/zfb/config';
import { zudoDoc } from '@takazudo/zudo-doc/config';

const card = 'https://zudo-patterns.zudolab.dev/img/social-card.png';
const alt = 'The white four-arc zudo-patterns mark and name surrounded by curved tiles on charcoal.';

export default defineConfig(zudoDoc({
  siteName: 'zudo-patterns',
  siteDescription: 'Draw deterministic canvas patterns and build your own.',
  base: '/doc/',
  siteUrl: 'https://zudo-patterns.zudolab.dev',
  trailingSlash: true,
  favicon: { svg: '/img/favicon.svg', png16: '/img/favicon-16x16.png', png32: '/img/favicon-32x32.png' },
  head: {
    meta: [
      { property: 'og:image', content: card },
      { property: 'og:image:width', content: '1200' },
      { property: 'og:image:height', content: '630' },
      { property: 'og:image:alt', content: alt },
      { name: 'twitter:card', content: 'summary_large_image' },
      { name: 'twitter:image', content: card },
      { name: 'twitter:image:alt', content: alt },
    ],
  },
  headerRightItems: [
    { type: 'html', html: '<a href="https://zudo-patterns.zudolab.dev/">Viewer</a>' },
    { type: 'component', component: 'theme-toggle' },
    { type: 'component', component: 'search' },
  ],
  headerBrand: { icon: '/img/mark.svg' },
  githubUrl: 'https://github.com/Takazudo/zudo-patterns',
}));
