const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { signPreview, promote, renewStable, renewPreview, verifyLedger, verifySigningKey } = require('./sign-preview.cjs');

test('architecture signatures bind the canonical installer and renew without changing it', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'azar-arch-signing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = name => path.join(root, name);
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
  const key = at('key.pem');
  fs.writeFileSync(key, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const publicDer = publicKey.export({ format: 'der', type: 'spki' });
  const version = '2.5.0', sha = 'a'.repeat(40);
  const plan = { schema: 1, release: true, sha, version, tag: 'v' + version,
    policy: 'required', minimum_supported_version: version };
  fs.writeFileSync(at('plan.json'), JSON.stringify(plan));
  for (const [arch, name] of [['x64', 'AzarRemote-2.5.0-Setup.exe'], ['x86', 'AzarRemote-2.5.0-Setup_x86.exe'],
    ['arm64', 'AzarRemote-2.5.0-Setup_arm64.exe']]) {
    const installer = at(name), bytes = Buffer.from(arch), receipt = at(arch + '-receipt.json');
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    fs.writeFileSync(installer, bytes);
    fs.writeFileSync(receipt, JSON.stringify({ architecture: arch, installer: name, version, commit: sha,
      workflow: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', job: 123, size: bytes.length,
      sha256: digest, updateRepository: 'JimMarley420/azar-tools',
      updateKeySha256: crypto.createHash('sha256').update(publicDer).digest('hex') }));
    const preview = at(arch + '-preview.json'), stable = at(arch + '-stable.json'), renewed = at(arch + '-renewed.json');
    await signPreview(installer, key, receipt, at('plan.json'), preview);
    const check = (file, channel, target) => verifyLedger(file, channel, publicDer.toString('base64'), target);
    assert.equal(check(preview, 'preview', arch).product, 'AzarRemote-win-' + arch);
    assert.throws(() => check(preview, 'preview', arch === 'x64' ? 'arm64' : 'x64'), /metadata/);
    await assert.rejects(promote(installer, key, preview, 'b'.repeat(64), '--first-release', stable, true, arch), /approved digest/);
    fs.writeFileSync(installer, Buffer.from('altered bytes'));
    await assert.rejects(promote(installer, key, preview, digest, '--first-release', stable, true, arch), /differs/);
    fs.writeFileSync(installer, bytes);
    await promote(installer, key, preview, digest, '--first-release', stable, true, arch);
    await renewStable(installer, key, stable, renewed, arch);
    assert.equal(check(renewed, 'stable', arch).sha256, digest);
  }
});

test('promotion preserves exact tested bytes, rejects altered or non-increasing releases, renews only the existing stable artifact', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'azar-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = name => path.join(root, name);
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
  fs.writeFileSync(at('test.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const version = fs.readFileSync(path.join(__dirname, '..', 'Installer', 'v2-version.txt'), 'utf8').trim();
  const installer = at('AzarRemote-' + version + '-Setup.exe');
  const bytes = Buffer.from('test fixture, not an executable');
  fs.writeFileSync(installer, bytes);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  const receipt = { version, commit: 'a'.repeat(40), workflow: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', job: '123', size: bytes.length, sha256: hash,
    updateRepository: 'JimMarley420/azar-tools',
    updateKeySha256: crypto.createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex') };
  fs.writeFileSync(at('candidate.json'), JSON.stringify(receipt));
  const plan = {schema:1, release:true, sha:receipt.commit, version, tag:"v"+version,
    policy:"required", minimum_supported_version:version};
  fs.writeFileSync(at('plan.json'), JSON.stringify(plan));
  const key = at('test.pem'), preview = at('preview.json'), stable = at('stable.json');
  const read = file => {
    const envelope = JSON.parse(fs.readFileSync(file));
    const payload = Buffer.from(envelope.payload, 'base64');
    assert.ok(crypto.verify('sha256', payload, { key: publicKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(envelope.signature, 'base64')));
    return JSON.parse(payload);
  };
  fs.writeFileSync(at('candidate.json'), JSON.stringify({ ...receipt, updateKeySha256: null }));
  await assert.rejects(signPreview(installer, key, at('candidate.json'), at('plan.json'), preview), /signing key/);
  fs.writeFileSync(at('candidate.json'), JSON.stringify({ ...receipt, updateRepository: "other/repo" }));
  await assert.rejects(signPreview(installer, key, at('candidate.json'), at('plan.json'), preview), /update repository/);
  fs.writeFileSync(at('candidate.json'), JSON.stringify(receipt));
  fs.writeFileSync(installer, Buffer.from('different'));
  await assert.rejects(signPreview(installer, key, at('candidate.json'), at('plan.json'), preview), /differs/);
  assert.equal(fs.existsSync(preview), false);
  fs.writeFileSync(installer, bytes);
  fs.writeFileSync(at('plan.json'), JSON.stringify({...plan, sha:"b".repeat(40)}));
  await assert.rejects(signPreview(installer, key, at('candidate.json'), at('plan.json'), preview), /plan does not match/);
  fs.writeFileSync(at('plan.json'), JSON.stringify({...plan, minimum_supported_version:"0.0.0"}));
  await assert.rejects(signPreview(installer, key, at('candidate.json'), at('plan.json'), preview), /Invalid release policy/);
  fs.writeFileSync(at('plan.json'), JSON.stringify(plan));
  await signPreview(installer, key, at('candidate.json'), at('plan.json'), preview);
  assert.equal(read(preview).channel, 'preview');
  await assert.rejects(promote(installer, key, preview, '0'.repeat(64), '--first-release', stable), /approved/);
  fs.writeFileSync(installer, Buffer.from('tampered'));
  await assert.rejects(promote(installer, key, preview, hash, '--first-release', stable), /differs/);
  assert.equal(fs.existsSync(stable), false);
  fs.writeFileSync(installer, bytes);
  const tampered = JSON.parse(fs.readFileSync(preview));
  tampered.signature = Buffer.alloc(384).toString('base64');
  fs.writeFileSync(at('bad.json'), JSON.stringify(tampered));
  await assert.rejects(promote(installer, key, at('bad.json'), hash, '--first-release', stable), /signature/);
  const changedPolicy = JSON.parse(fs.readFileSync(preview));
  const changedData = JSON.parse(Buffer.from(changedPolicy.payload, 'base64'));
  changedData.policy = "optional";
  changedPolicy.payload = Buffer.from(JSON.stringify(changedData)).toString('base64');
  fs.writeFileSync(at('changed-policy.json'), JSON.stringify(changedPolicy));
  await assert.rejects(promote(installer, key, at('changed-policy.json'), hash, '--first-release', stable), /signature/);
  await promote(installer, key, preview, hash, '--first-release', stable);
  const approved = read(stable), candidate = read(preview);
  assert.equal(approved.channel, 'stable');
  assert.equal(approved.version, candidate.version);
  assert.equal(approved.sha256, candidate.sha256);
  assert.equal(approved.size, candidate.size);
  assert.equal(approved.source, receipt.commit);
  assert.equal(candidate.source, receipt.commit);
  const pinnedKey = publicKey.export({format:"der",type:"spki"}).toString("base64");
  verifySigningKey(key, pinnedKey);
  assert.throws(() => verifySigningKey(key, Buffer.alloc(400).toString("base64")), /configured public key/);
  assert.deepEqual(verifyLedger(stable, "stable", pinnedKey), approved);
  assert.throws(() => verifyLedger(preview, "stable", pinnedKey), /Invalid signed release metadata/);
  assert.equal(approved.policy, "required");
  assert.equal(approved.minimum_supported_version, version);
  assert.equal(candidate.minimum_supported_version, version);
  await assert.rejects(promote(installer, key, preview, hash, stable, at('next.json')), /increase/);
  await assert.rejects(promote(installer, key, preview, hash, '--first-release', stable), /EEXIST/);
  await renewStable(installer, key, stable, at('renewed.json'));
  assert.equal(read(at('renewed.json')).sha256, hash);
  assert.equal(read(at('renewed.json')).source, receipt.commit);
  assert.equal(read(at('renewed.json')).minimum_supported_version, version);
  assert.equal(read(at('renewed.json')).policy, "required");
  await renewPreview(installer, key, preview, at("renewed-preview.json"));
  const renewedPreview = read(at("renewed-preview.json"));
  assert.deepEqual({...renewedPreview, expires: candidate.expires}, candidate);
  await assert.rejects(renewPreview(installer, key, stable, at("wrong-channel.json")), /Invalid signed release metadata/);
  // A valid major release must retain the same cryptographic and artifact checks.
  const nextMajor = String(Number(version.split('.')[0]) + 1) + '.0.0';
  const majorInstaller = at('AzarRemote-' + nextMajor + '-Setup.exe');
  fs.writeFileSync(majorInstaller, bytes);
  const majorPayload = Buffer.from(JSON.stringify({ ...candidate, version: nextMajor, policy: 'recommended' }));
  const majorSignature = crypto.sign('sha256', majorPayload, {
    key: privateKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32
  });
  fs.writeFileSync(at('major-preview.json'), JSON.stringify({
    payload: majorPayload.toString('base64'), signature: majorSignature.toString('base64')
  }));
  const lowered = Buffer.from(JSON.stringify({...candidate, version:nextMajor, policy:"optional", minimum_supported_version:"0.0.0"}));
  fs.writeFileSync(at('lowered.json'), JSON.stringify({payload:lowered.toString('base64'),
    signature:crypto.sign('sha256', lowered, {key:privateKey,padding:crypto.constants.RSA_PKCS1_PSS_PADDING,saltLength:32}).toString('base64')}));
  await assert.rejects(promote(majorInstaller, key, at('lowered.json'), hash, stable, at('lowered-stable.json')), /minimum version/);
  await promote(majorInstaller, key, at('major-preview.json'), hash, stable, at('major-stable.json'));
  assert.equal(read(at('major-stable.json')).version, nextMajor);
  assert.equal(read(at('major-stable.json')).sha256, hash);
  await assert.rejects(promote(installer, key, preview, hash, at('major-stable.json'), at('downgrade.json')), /increase/);
  fs.writeFileSync(installer, Buffer.from('wrong'));
  await assert.rejects(renewStable(installer, key, stable, at('renewed-bad.json')), /differs/);
  await assert.rejects(renewPreview(installer, key, preview, at("renewed-bad-preview.json")), /differs/);
});
