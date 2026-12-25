/** Text that `build-site.ts` writes on `<html>`. Undefined in the lab, where the page has a server behind it. */
export const SITE_LABEL: string | undefined =
  typeof document === 'undefined' ? undefined : document.documentElement.dataset.site;
