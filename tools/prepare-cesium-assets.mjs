// HERMES milestone 1 — prepare CesiumJS assets for self-hosting.
//
// Mirrors tools/prepare-map-worker.mjs: copy the runtime assets CesiumJS
// needs from the installed package into public/vendor/cesium/<version>/,
// so the viewer loads them from this app and never touches a CDN or
// Cesium ion. The viewer reads public/vendor/cesium/current.json to learn
// which version directory to load.
//
// Copied: Cesium.js (combined UMD build), Workers/, Assets/, Widgets/,
// ThirdParty/. Fails loudly if the package layout changed (e.g. a future
// Cesium version drops the combined build) — in that case the fallbacks
// are Build/CesiumUnminified/Cesium.js, or the ESM build via
// `import * as Cesium from 'cesium'` with worker bundling configured.
import { copyFile, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const source = new URL('node_modules/cesium/', root);
const pkgPath = new URL('package.json', source);
if (!existsSync(pkgPath)) {
  throw new Error('prepare-cesium-assets: cesium is not installed — run `npm install cesium` first');
}
const { version } = JSON.parse(await readFile(pkgPath, 'utf8'));
const buildDir = new URL('Build/Cesium/', source);
const combined = new URL('Cesium.js', buildDir);
if (!existsSync(combined)) {
  throw new Error(
    'prepare-cesium-assets: node_modules/cesium/Build/Cesium/Cesium.js is missing — ' +
      'this Cesium version may have dropped the combined UMD build. ' +
      'Try Build/CesiumUnminified/Cesium.js, or the ESM build.',
  );
}

const vendor = new URL('public/vendor/cesium/', root);
const target = new URL(`${version}/`, vendor);
await mkdir(target, { recursive: true });

await copyFile(combined, new URL('Cesium.js', target));
for (const dir of ['Workers', 'Assets', 'Widgets', 'ThirdParty']) {
  const from = new URL(dir, buildDir);
  if (!existsSync(from)) {
    console.log(`prepare-cesium-assets: skipping missing ${dir}/`);
    continue;
  }
  await cp(from, new URL(dir, target), { recursive: true, force: true });
}

// The viewer fetches this to learn which version directory to load.
await writeFile(new URL('current.json', vendor), JSON.stringify({ version }, null, 2));

// Prune everything but the installed version, so the tree can only ever
// hold what the bundle actually asks for (same rule as prepare-map-worker).
for (const entry of await readdir(vendor, { withFileTypes: true })) {
  if (entry.isDirectory() && entry.name !== version) {
    await rm(new URL(`${entry.name}/`, vendor), { recursive: true, force: true });
    console.log(`prepare-cesium-assets: pruned stale cesium ${entry.name}`);
  }
}
console.log(`prepare-cesium-assets: cesium ${version} staged under public/vendor/cesium/${version}/`);
