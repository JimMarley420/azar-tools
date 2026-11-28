const fs = require('node:fs');
const path = require('node:path');

const source = path.join(__dirname, '..', 'extension');
const files = [
  'manifest.json', 'launcher.html', 'launcher.js', 'session-host.html', 'session-host.js',
  'session-language.js', 'session-client.js', 'session-spotify.js', 'session-audio.js',
  'session-content.js', 'session-theme.css',
  'session-update.js', 'session-update-worker.js', 'session-update-banner.js',
  'icons/icon16.png', 'icons/icon32.png', 'icons/icon48.png', 'icons/icon128.png',
];
function packageExtension(destination) {
  // Refuse to reuse a directory: an old legacy file must never leak into a v2 package.
  fs.mkdirSync(destination);
  for (const notice of ['LICENSE.txt', 'PROJECT-NOTICE.txt']) {
    fs.copyFileSync(path.join(source, '..', notice), path.join(destination, notice), fs.constants.COPYFILE_EXCL);
  }
  for (const file of files) {
    const output = path.join(destination, file);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.copyFileSync(path.join(source, file), output, fs.constants.COPYFILE_EXCL);
  }
}
if (require.main === module) {
  const output = path.join(__dirname, '..', 'dist', 'extension-v2');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  packageExtension(output);
  console.log(output);
}
module.exports = { packageExtension };
