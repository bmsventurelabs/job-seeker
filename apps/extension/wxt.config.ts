import { defineConfig } from 'wxt';

// The public half of a throwaway key: gives the unpacked build a fixed id, llfmpigahgaginpeonjlhpnnpjoddgam,
// which is on the api's EXTENSION_IDS list locally. The Web Store build has no key; the store assigns its id.
const DEV_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA4qM65Lm4PoKJhlUhHVbCAoJ1wWsazGsunKQqwEupWQTz12isnJqF9dOSeZBoSS9Krj3QL+r0HqfFlM/SMsJn4qJ5cy+unFJrKApo2CYJnfekBIhtY/MQzP7ZevKTxrFTFhmRr96sTfap/KQa7jzGFnSQsPOhjRxxRpK5uz0756vaLzRdBF6UFMbE2A6mtKhFk82r7WBYmKX/dnHsJv9I5IHt7eU/Fvq1cxeKJXufnR/NJWnO3cvPKNoW1Hx9sf3nPLfua+oeO21GNOUq14D48gMa1kBVV0SLsrtt9PIq3mBoD1xqXtWKIyG+u/W0OR0uZ62BEfu3vEf62ZOWx96seQIDAQAB';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  // Nothing opens a browser by itself: load .output/chrome-mv3-dev unpacked. The api has port 3000.
  webExt: { disabled: true },
  // The end-to-end test's build points at its own api, so it doesn't replace the one you have loaded.
  outDir: process.env.E2E ? '.output/e2e' : '.output',
  dev: { server: { port: 3100 } },
  manifest: ({ mode }) => {
    // No secrets here or anywhere in this app: everything in it ships to users.
    const apiUrl = process.env.WXT_API_URL ?? 'http://localhost:3000';
    return {
      name: 'Job Seeker',
      description: 'Find jobs in South Africa and fill in applications. You always press Submit.',
      // alarms and notifications: the hourly check for new jobs over the alert score and follow-ups due (Settings).
      permissions: ['sidePanel', 'identity', 'storage', 'activeTab', 'scripting', 'alarms', 'notifications'],
      host_permissions: [`${new URL(apiUrl).origin}/*`],
      // Autofill asks for one site at a time, when the person presses it on a job; "Pages I visit" asks for all sites
      // when the person turns it on. Nothing is asked at install.
      optional_host_permissions: ['https://*/*', 'http://*/*'],
      action: { default_title: 'Job Seeker' },
      ...(mode === 'development' ? { key: DEV_KEY } : {}),
    };
  },
  hooks: {
    // The Web Store build (`pnpm build:store`) needs the real api: the .co.za name is still to be registered.
    'build:before': (wxt) => {
      if (wxt.config.mode === 'production' && !process.env.WXT_API_URL) {
        throw new Error('Set WXT_API_URL to build for the Web Store');
      }
      if (wxt.config.mode === 'production' && !process.env.WXT_SITE_URL) {
        throw new Error('Set WXT_SITE_URL to build for the Web Store: the privacy policy is linked from sign-in');
      }
    },
  },
  vite: () => ({
    define: {
      'import.meta.env.WXT_API_URL': JSON.stringify(process.env.WXT_API_URL ?? 'http://localhost:3000'),
      // The website, for the privacy policy: apps/site, which `pnpm dev` serves on 4173.
      'import.meta.env.WXT_SITE_URL': JSON.stringify(process.env.WXT_SITE_URL ?? 'http://localhost:4173'),
    },
  }),
});
