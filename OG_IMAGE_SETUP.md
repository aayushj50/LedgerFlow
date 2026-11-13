# Automatic Open Graph image

The Vercel build runs `npm run build`, which installs the isolated Playwright dependency under `scripts/og`, launches the real `index.html` in Chromium, and captures a 1200 × 628 dashboard preview. The generator blocks Google/API requests, hides the sign-in and startup overlays, substitutes clearly fictional sample totals, and adds LedgerFlow branding. It does not sign in or access Google Drive.

The generated `og-image.png` is deployed as a public static asset and referenced by the Open Graph and Twitter metadata. The image is regenerated on every Vercel deployment. If Vercel is configured to ignore the repository's build command, set the Project Build Command to `npm run build`.
