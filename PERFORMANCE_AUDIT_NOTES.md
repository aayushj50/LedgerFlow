# LedgerFlow Lighthouse remediation notes

Source baseline: LedgerFlow 2.3.33. This patch preserves the existing application version and does not include a rebuilt APK.

## Changes applied

- Deferred Chart.js download and parsing until the user opens Reports. Reports still render their summary/KPI content if the CDN is unavailable, and chart rendering is retried when the Reports panel is opened.
- Reduced unnecessary early connection setup: only the Tailwind CDN and Google Fonts origins are preconnected; jsDelivr and Google sign-in use DNS prefetch because they are not required for the first paint.
- Added a service-worker cache version bump (`ledgerflow-cache-v42`) to invalidate stale markup after deployment; all three service-worker copies are aligned.
- Added Vercel cache policies: HTML, the service worker, manifest, and update metadata revalidate; static app scripts and icons use a short cache with stale-while-revalidate.
- Added `scope="col"` to table headers for assistive-technology semantics.
- Added an accessible-name guard for dynamically generated icon-only buttons and table headers, while preserving existing labels and visible button text.
- Improved light-theme contrast for muted text and semantic accent colors without overriding dark-theme colors.
- Disabled ambient background animation on mobile and for reduced-motion preferences to reduce recurring paint work.
- Preserved the existing responsive layout, profile controls, financial reports, import/export flows, cloud sync, and Android-bundled web assets.

## Validation performed

- Parsed `vercel.json` and `package.json` as JSON.
- Checked inline JavaScript syntax in all three HTML bundles with Node.js.
- Checked service-worker syntax and verified the cache version is aligned in root, web, and Android copies.
- Verified static table headers have `scope` attributes and the initial Chart.js script tag is removed from the page head.

## Remaining work that requires a browser/Lighthouse run

- The runtime Tailwind CDN still generates CSS in the browser and is the main remaining opportunity for faster mobile first paint and less unused JavaScript/CSS. Replacing it safely requires compiling the exact Tailwind version and testing dynamic classes throughout the app.
- Lighthouse's console-error row does not show the actual error text in the provided screenshots. The specific console error must be expanded or captured from DevTools before it can be fixed responsibly; this patch does not suppress console errors.
- Forced-reflow attribution and the exact failing contrast elements should be rechecked in the detailed Lighthouse trace. No new Lighthouse scores are claimed because the deployed site was not re-run from this environment.
- No APK was rebuilt. The web source should be deployed and functionally checked before creating a new Android release.
