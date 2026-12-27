import { defineConfig } from '@takazudo/zfb/config';
import { zudoDoc } from '@takazudo/zudo-doc/config';

export default defineConfig(zudoDoc({
  siteName: 'zudo-patterns',
  siteDescription: 'Draw deterministic canvas patterns and build your own.',
  base: '/doc/',
  siteUrl: 'https://zudo-patterns.zudolab.dev',
  trailingSlash: true,
  favicon: 'data:,',
  headerRightItems: [
    { type: 'component', component: 'theme-toggle' },
    { type: 'component', component: 'search' },
  ],
  headerBrand: false,
  githubUrl: 'https://github.com/Takazudo/zudo-patterns',
  headerNav: [{ label: 'Pattern viewer', path: 'https://zudo-patterns.zudolab.dev/' }],
}));
