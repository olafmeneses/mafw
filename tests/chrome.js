import { computeExecutablePath, install } from '@puppeteer/browsers';
import { PUPPETEER_REVISIONS } from 'puppeteer-core';
import { fileURLToPath } from 'node:url';

const options = {
  browser: 'chrome',
  buildId: PUPPETEER_REVISIONS.chrome,
  cacheDir: fileURLToPath(new URL('../.cache/', import.meta.url)),
};

export const chromePath = process.env.MAFW_E2E_CHROME || process.env.MAFW_CHROME || computeExecutablePath(options);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await install(options);
  console.log('Chrome for Testing installed at', computeExecutablePath(options));
}
