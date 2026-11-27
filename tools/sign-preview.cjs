const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

async function signPreview(installer, keyPath, output) {
  const version = fs.readFileSync(path.join(__dirname, '..', 'Installer', 'v2-version.txt'), 'utf8').trim();
  if (!/^2\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})-preview\.[1-9][0-9]{0,8}$/.test(version) ||
      path.basename(installer) !== 'AzarRemote-' + version + '-Setup.exe') throw Error('Unexpected installer/version');
  const key = crypto.createPrivateKey(fs.readFileSync(keyPath));
  if (key.asymmetricKeyType !== 'rsa' || ![3072, 4096].includes(key.asymmetricKeyDetails.modulusLength))
    throw Error('Expected RSA 3072 or 4096 private key');
  const hash = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of fs.createReadStream(installer)) {
    size += chunk.length;
    if (size > 512 * 1024 * 1024) throw Error('Installer too large');
    hash.update(chunk);
  }
  if (!size) throw Error('Empty installer');
  const payload = Buffer.from(JSON.stringify({
    schema: 1, product: 'AzarRemote-win-x64', channel: 'preview', version, size,
    sha256: hash.digest('hex'), expires: Math.floor(Date.now() / 1000) + 3 * 86400,
  }));
  const signature = crypto.sign('sha256', payload, { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 });
  fs.writeFileSync(output, JSON.stringify({ payload: payload.toString('base64'), signature: signature.toString('base64') }) + '\n', { flag: 'wx' });
}
if (require.main === module) {
  if (process.argv.length !== 5) throw Error('Usage: node tools/sign-preview.cjs <installer> <private-key.pem> <preview.json>');
  signPreview(...process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { signPreview };
