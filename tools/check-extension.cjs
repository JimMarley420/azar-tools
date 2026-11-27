const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..', 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
assert.equal(manifest.manifest_version, 3);
assert.match(manifest.version, /^\d+(\.\d+){0,3}$/);

const files = fs.readdirSync(root).filter(name => name.endsWith('.js'));
assert.ok(files.length > 0, 'No extension scripts found');
for (const file of files) {
  execFileSync(process.execPath, ['--check', path.join(root, file)], { stdio: 'inherit' });
}

const references = [
  manifest.background?.service_worker,
  manifest.action.default_popup,
  ...Object.values(manifest.icons),
  ...Object.values(manifest.action.default_icon),
  ...manifest.content_scripts.flatMap(script => script.js || []),
];
for (const file of references.filter(Boolean)) {
  assert.ok(fs.statSync(path.join(root, file)).isFile(), `Missing manifest file: ${file}`);
}
const legacy = JSON.parse(fs.readFileSync(path.join(root, 'manifest.legacy.json'), 'utf8'));
for (const file of [legacy.background.service_worker, legacy.action.default_popup,
  ...Object.values(legacy.icons), ...Object.values(legacy.action.default_icon),
  ...legacy.content_scripts.flatMap(script => script.js || [])]) {
  assert.ok(fs.statSync(path.join(root, file)).isFile(), `Missing archived legacy manifest file: ${file}`);
}
console.log('Extension syntax and manifest references passed.');
execFileSync(process.execPath, ['--test', path.join(__dirname, 'session-host.test.cjs'), path.join(__dirname, 'session-spotify.test.cjs'), path.join(__dirname, 'session-audio.test.cjs'), path.join(__dirname, 'session-isolation.test.cjs')], { stdio: 'inherit' });
