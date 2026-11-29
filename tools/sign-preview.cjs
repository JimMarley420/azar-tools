const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const versionPattern = /^(?:[2-9]|[1-9][0-9]{1,4})\.(?:0|[1-9][0-9]{0,4})\.(?:0|[1-9][0-9]{0,4})(?![\s\S])/;
const validVersion = value => typeof value === 'string' && versionPattern.test(value) &&
  value.split('.').every(part => Number(part) <= 65534);
const pss = { padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 };
const architectures = require('../Installer/architectures.json');
function distribution(architecture) {
  if (!Object.hasOwn(architectures, architecture)) throw Error('Unsupported installer architecture');
  return architectures[architecture];
}
const installerName = (version, architecture) => `AzarRemote-${version}-Setup${distribution(architecture).suffix}.exe`;
const product = architecture => 'AzarRemote-' + distribution(architecture).rid;
const maximum = 512 * 1024 * 1024;
const nowSeconds = () => Math.floor(Date.now() / 1000);

function readJson(file) {
  if (fs.statSync(file).size > 262144) throw Error('Metadata too large');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function privateKey(keyPath) {
  const key = crypto.createPrivateKey(fs.readFileSync(keyPath));
  if (key.asymmetricKeyType !== 'rsa' || ![3072, 4096].includes(key.asymmetricKeyDetails.modulusLength))
    throw Error('Expected RSA 3072 or 4096 private key');
  return key;
}
const levels = ["optional", "recommended", "required"];
const validFloor = value => value === "0.0.0" || validVersion(value);
function validatePolicy(data) {
  if (!validVersion(data.version) || !validFloor(data.minimum_supported_version) ||
      !levels.includes(data.policy) || compare(data.minimum_supported_version, data.version) > 0 ||
      (data.policy === "required" && data.minimum_supported_version !== data.version))
    throw Error("Invalid release policy");
}
function validate(data, channel, requireFresh = true, architecture = 'x64') {
  validatePolicy(data);
  if (data.schema !== 2 || data.product !== product(architecture) || data.channel !== channel ||
      Object.keys(data).sort().join(",") !== "channel,expires,minimum_supported_version,policy,product,schema,sha256,size,source,version" ||
      typeof data.source !== "string" || !/^[0-9a-f]{40}$/.test(data.source) ||
      !Number.isSafeInteger(data.size) || data.size <= 0 || data.size > maximum ||
      typeof data.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(data.sha256) ||
      !Number.isSafeInteger(data.expires) ||
      (requireFresh && (data.expires <= nowSeconds() || data.expires > nowSeconds() + 7 * 86400)))
    throw Error('Invalid signed release metadata');
  return data;
}
function readSigned(file, key, channel, requireFresh = true, architecture = 'x64') {
  if (fs.statSync(file).size > 16384) throw Error('Signed metadata too large');
  const envelope = readJson(file);
  if (Object.keys(envelope).sort().join(",") !== "payload,signature" ||
      typeof envelope.payload !== "string" || typeof envelope.signature !== "string")
    throw Error("Invalid release envelope");
  const payload = Buffer.from(envelope.payload, 'base64');
  const signature = Buffer.from(envelope.signature, 'base64');
  const publicKey = key.type === "public" ? key : crypto.createPublicKey(key);
  if (payload.length > 4096 || signature.length !== publicKey.asymmetricKeyDetails.modulusLength / 8 ||
      !crypto.verify('sha256', payload, { key: publicKey, ...pss }, signature))
    throw Error('Invalid release signature');
  return validate(JSON.parse(payload.toString('utf8')), channel, requireFresh, architecture);
}
async function artifact(installer, version, architecture) {
  if (!validVersion(version) || path.basename(installer) !== installerName(version, architecture))
    throw Error('Unexpected installer/version');
  const hash = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of fs.createReadStream(installer)) {
    size += chunk.length;
    if (size > maximum) throw Error('Installer too large');
    hash.update(chunk);
  }
  if (!size) throw Error('Empty installer');
  return { size, sha256: hash.digest('hex') };
}
function sameArtifact(expected, actual) {
  if (expected.size !== actual.size || expected.sha256 !== actual.sha256)
    throw Error('Installer differs from validated artifact');
}
function writeSigned(output, key, channel, policy, file, architecture) {
  const data = validate({ schema: 2, product: product(architecture), channel, version: policy.version, source: policy.source ?? policy.sha,
    policy: policy.policy, minimum_supported_version: policy.minimum_supported_version,
    ...file, expires: nowSeconds() + 3 * 86400 }, channel, true, architecture);
  const payload = Buffer.from(JSON.stringify(data));
  const signature = crypto.sign('sha256', payload, { key, ...pss });
  fs.writeFileSync(output, JSON.stringify({ payload: payload.toString('base64'), signature: signature.toString('base64') }) + '\n', { flag: 'wx' });
}
function compare(a, b) {
  const left = a.split('.').map(Number), right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] - right[i];
  return 0;
}
async function signPreview(installer, keyPath, receiptPath, planPath, output) {
  const receipt = readJson(receiptPath);
  const architecture = receipt.architecture ?? 'x64';
  if (typeof receipt.commit !== 'string' || !/^[0-9a-f]{40}$/.test(receipt.commit) ||
      typeof receipt.workflow !== 'string' || !/^[0-9a-f-]{36}$/.test(receipt.workflow) ||
      !/^[1-9][0-9]*$/.test(String(receipt.job))) throw Error('Missing Windows candidate receipt');
  const version = receipt.version;
  if (!validVersion(version)) throw Error('Invalid candidate version');
  if (receipt.architecture !== undefined && receipt.installer !== installerName(version, architecture))
    throw Error('Installer identity does not match candidate receipt');
  const plan = readJson(planPath);
  if (plan.schema !== 1 || plan.release !== true || plan.sha !== receipt.commit ||
      plan.version !== version || plan.tag !== "v" + version)
    throw Error("Release plan does not match candidate receipt");
  validatePolicy(plan);
  const key = privateKey(keyPath);
  const fingerprint = crypto.createHash('sha256').update(crypto.createPublicKey(key).export({ format: 'der', type: 'spki' })).digest('hex');
  if (receipt.updateKeySha256 !== fingerprint) throw Error('Candidate was not built for this update signing key');
  if (receipt.updateRepository !== "JimMarley420/azar-tools")
    throw Error("Candidate update repository does not match");
  const file = await artifact(installer, version, architecture);
  sameArtifact(receipt, file);
  writeSigned(output, key, 'preview', { version, source: receipt.commit, policy: plan.policy,
    minimum_supported_version: plan.minimum_supported_version }, file, architecture);
}
async function promote(installer, keyPath, previewPath, approvedSha256, previousStablePath, output, requireFresh = true, architecture = 'x64') {
  const key = privateKey(keyPath);
  const preview = readSigned(previewPath, key, 'preview', requireFresh, architecture);
  if (preview.sha256 !== approvedSha256) throw Error('Tester-approved digest does not match');
  let floor = "0.0.0";
  if (previousStablePath !== '--first-release') {
    const previous = readSigned(previousStablePath, key, 'stable', false);
    if (compare(preview.version, previous.version) <= 0) throw Error('Stable version must increase');
    floor = previous.minimum_supported_version;
  }
  if (compare(preview.minimum_supported_version, floor) < 0 ||
      (preview.policy !== "required" && preview.minimum_supported_version !== floor))
    throw Error("Stable minimum version cannot decrease or change without required policy");
  const file = await artifact(installer, preview.version, architecture);
  sameArtifact(preview, file);
  writeSigned(output, key, 'stable', preview, file, architecture);
}
async function renewManifest(installer, keyPath, previousPath, output, channel, architecture = 'x64') {
  const key = privateKey(keyPath);
  const previous = readSigned(previousPath, key, channel, false, architecture);
  const file = await artifact(installer, previous.version, architecture);
  sameArtifact(previous, file);
  writeSigned(output, key, channel, previous, file, architecture);
}
const renewStable = (installer, key, previous, output, arch) => renewManifest(installer, key, previous, output, 'stable', arch);
const renewPreview = (installer, key, previous, output, arch) => renewManifest(installer, key, previous, output, 'preview', arch);
function verifyLedger(file, channel, publicKey, architecture = 'x64') {
  if (!["stable", "preview"].includes(channel)) throw Error("Invalid ledger channel");
  const key = crypto.createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
  if (key.asymmetricKeyType !== "rsa" || ![3072,4096].includes(key.asymmetricKeyDetails.modulusLength))
    throw Error("Invalid ledger public key");
  return readSigned(file, key, channel, false, architecture);
}
function verifySigningKey(keyPath, configured) {
  const actual = crypto.createPublicKey(privateKey(keyPath)).export({ format: "der", type: "spki" });
  if (typeof configured !== "string" || !actual.equals(Buffer.from(configured, "base64")))
    throw Error("Signing key does not match configured public key");
}
if (require.main === module && process.argv[2] === "verify-key") {
  try {
    if (process.argv.length !== 4) throw Error("Expected verify-key <private-key.pem>");
    verifySigningKey(process.argv[3], process.env.V2UpdatePublicKey);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
} else if (require.main === module && process.argv[2] === "verify-ledger") {
  try {
    if (![5, 6].includes(process.argv.length) || !process.env.V2UpdatePublicKey) throw Error("Expected verify-ledger <manifest> <channel> and V2UpdatePublicKey");
    console.log(JSON.stringify(verifyLedger(process.argv[3], process.argv[4], process.env.V2UpdatePublicKey, process.argv[5])));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
} else if (require.main === module) {
  const [mode, ...args] = process.argv.slice(2);
  const promotion = fresh => (...values) => promote(...values.slice(0, 6), fresh, values[6]);
  const operations = { preview: [signPreview, [5]], promote: [promotion(true), [6, 7]],
    "promote-approved": [promotion(false), [6, 7]], renew: [renewStable, [4, 5]], "renew-preview": [renewPreview, [4, 5]] };
  if (!Object.hasOwn(operations, mode) || !operations[mode][1].includes(args.length)) {
    console.error('Usage:\n  preview <installer> <private-key.pem> <candidate.json> <release-plan.json> <output>\n  promote <installer> <private-key.pem> <preview.json> <approved-sha256> <previous-stable.json|--first-release> <output>\n  renew <installer> <private-key.pem> <previous-stable.json> <output>');
    process.exitCode = 1;
  } else {
    operations[mode][0](...args).catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}
module.exports = { signPreview, promote, renewStable, renewPreview, verifyLedger, verifySigningKey };
