import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const releasePath = path.join(root, 'release.json');
const release = JSON.parse(fs.readFileSync(releasePath, 'utf8'));

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
if (!semver.test(String(release.version))) {
  throw new Error(`Invalid release version: ${release.version}. Use semantic versioning such as 2.3.15.`);
}
if (!Number.isInteger(release.versionCode) || release.versionCode < 1) {
  throw new Error('release.json versionCode must be a positive integer.');
}
if (!release.apkUrl) throw new Error('release.json apkUrl is required.');

const version = String(release.version);
const versionCode = release.versionCode;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}
function updatePackage(file) {
  if (!fs.existsSync(file)) return;
  const pkg = readJson(file);
  pkg.version = version;
  writeJson(file, pkg);
}
function updateConfig(file) {
  if (!fs.existsSync(file)) return;
  let text = fs.readFileSync(file, 'utf8');
  text = text.replace(/(appVersion:\s*['"])[^'"]+(['"])/, `$1${version}$2`);
  fs.writeFileSync(file, text);
}
function updateIndex(file) {
  if (!fs.existsSync(file)) return;
  let text = fs.readFileSync(file, 'utf8');
  text = text.replace(/(const LEDGERFLOW_APP_VERSION\s*=\s*['"])[^'"]+(['"])/, `$1${version}$2`);
  text = text.replace(/(id="ledgerflow-update-version-badge"[^>]*>Version\s+)[^<]+(<\/span>)/, `$1${version}$2`);
  text = text.replace(/(id="ledgerflow-current-version"[^>]*>)[^<]+(<\/div>)/, `$1${version}$2`);
  fs.writeFileSync(file, text);
}

const appUpdate = {
  version,
  versionCode,
  message: String(release.message || `LedgerFlow ${version}`),
  apkUrl: String(release.apkUrl),
  ...(release.sha256 ? { sha256: String(release.sha256) } : {}),
  releaseNotes: release.releaseNotes || {}
};

for (const file of [path.join(root, 'package.json'), path.join(root, 'package-lock.json')]) updatePackage(file);
for (const file of [
  path.join(root, 'js/config.js'),
  path.join(root, 'www/js/config.js'),
  path.join(root, 'android/app/src/main/assets/public/js/config.js')
]) updateConfig(file);
for (const file of [
  path.join(root, 'index.html'),
  path.join(root, 'www/index.html'),
  path.join(root, 'android/app/src/main/assets/public/index.html')
]) updateIndex(file);
for (const file of [
  path.join(root, 'app-update.json'),
  path.join(root, 'www/app-update.json'),
  path.join(root, 'android/app/src/main/assets/public/app-update.json')
]) writeJson(file, appUpdate);

console.log(`LedgerFlow release synchronized: ${version} (versionCode ${versionCode})`);
