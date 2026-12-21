'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const forge = require('../vendor/node-forge');
const { paths, isWin } = require('./config');
const { runElevated } = require('./elevate');

const pki = forge.pki;
const CA_CRT = path.join(paths.ssl.dir, 'larasam-ca.crt');
const CA_KEY = path.join(paths.ssl.dir, 'larasam-ca.key');
const CA_META = path.join(paths.ssl.dir, 'ca.json');

function sitePaths(domain) {
  const safe = String(domain).replace(/[^a-z0-9.-]/gi, '_');
  return {
    crt: path.join(paths.ssl.sites, safe + '.crt'),
    key: path.join(paths.ssl.sites, safe + '.key'),
  };
}

function randomSerial() {
  const buf = crypto.randomBytes(16);
  buf[0] = (buf[0] & 0x7f) | 0x01;
  return buf.toString('hex');
}

function caExists() { return fs.existsSync(CA_CRT) && fs.existsSync(CA_KEY); }

function loadCA() {
  if (!caExists()) return null;
  return {
    cert: pki.certificateFromPem(fs.readFileSync(CA_CRT, 'utf8')),
    key: pki.privateKeyFromPem(fs.readFileSync(CA_KEY, 'utf8')),
  };
}

function createCA() {
  fs.mkdirSync(paths.ssl.dir, { recursive: true });
  const keys = pki.rsa.generateKeyPair(2048);
  const cert = pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = randomSerial();
  cert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000);
  cert.validity.notAfter = new Date(Date.now() + 3650 * 24 * 3600 * 1000);
  const attrs = [
    { name: 'commonName', value: 'LaraSam Local CA' },
    { name: 'organizationName', value: 'LaraSam' },
    { shortName: 'OU', value: 'Local development' },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true, pathLenConstraint: 0 },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, digitalSignature: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  fs.writeFileSync(CA_CRT, pki.certificateToPem(cert));
  fs.writeFileSync(CA_KEY, pki.privateKeyToPem(keys.privateKey));
  fs.writeFileSync(CA_META, JSON.stringify({
    commonName: 'LaraSam Local CA',
    created: new Date().toISOString(),
    notAfter: cert.validity.notAfter.toISOString(),
    thumbprint: thumbprint(cert),
  }, null, 2));
  return { cert, key: keys.privateKey };
}

function thumbprint(cert) {
  const der = forge.asn1.toDer(pki.certificateToAsn1(cert)).getBytes();
  return forge.md.sha1.create().update(der).digest().toHex().toUpperCase();
}

function caMeta() {
  try { return JSON.parse(fs.readFileSync(CA_META, 'utf8')); } catch (e) { return null; }
}

function isTrusted() {
  if (!caExists()) return false;
  const meta = caMeta();
  if (!meta || !meta.thumbprint) return false;
  if (!isWin) return false;
  try {
    const r = spawnSync('certutil', ['-store', 'Root', meta.thumbprint], { windowsHide: true, timeout: 15000 });
    return r.status === 0;
  } catch (e) {
    return false;
  }
}

function trustCA() {
  if (!caExists()) createCA();
  const meta = caMeta();
  const r = runElevated([
    "  certutil -addstore -f Root '" + CA_CRT.replace(/'/g, "''") + "' | Out-Null",
  ], 'trust-ca');
  return {
    ok: r.ok,
    message: r.ok ? 'Certificate authority added to the Windows trust store' : r.message,
    thumbprint: meta && meta.thumbprint,
    certPath: CA_CRT,
    command: 'certutil -addstore -f Root "' + CA_CRT + '"',
    alreadyAdmin: r.elevated,
  };
}

function untrustCA() {
  const meta = caMeta();
  if (!meta || !meta.thumbprint) return { ok: false, message: 'No LaraSam CA to remove' };
  const r = runElevated([
    "  certutil -delstore Root '" + meta.thumbprint + "' | Out-Null",
  ], 'untrust-ca');
  return { ok: r.ok, message: r.ok ? 'LaraSam CA removed from the trust store' : r.message };
}

function issue(domain) {
  const ca = loadCA() || createCA();
  const out = sitePaths(domain);
  fs.mkdirSync(paths.ssl.sites, { recursive: true });
  const keys = pki.rsa.generateKeyPair(2048);
  const cert = pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = randomSerial();
  cert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000);
  cert.validity.notAfter = new Date(Date.now() + 825 * 24 * 3600 * 1000);
  cert.setSubject([
    { name: 'commonName', value: domain },
    { name: 'organizationName', value: 'LaraSam' },
  ]);
  cert.setIssuer(ca.cert.subject.attributes);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames: [
      { type: 2, value: domain },
      { type: 2, value: 'www.' + domain },
    ] },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(ca.key, forge.md.sha256.create());
  fs.writeFileSync(out.crt, pki.certificateToPem(cert) + pki.certificateToPem(ca.cert));
  fs.writeFileSync(out.key, pki.privateKeyToPem(keys.privateKey));
  return { crt: out.crt, key: out.key, notAfter: cert.validity.notAfter.toISOString() };
}

function remove(domain) {
  const out = sitePaths(domain);
  for (const f of [out.crt, out.key]) {
    try { fs.unlinkSync(f); } catch (e) {}
  }
}

function status() {
  const meta = caMeta();
  return {
    ca: caExists(),
    created: meta ? meta.created : null,
    notAfter: meta ? meta.notAfter : null,
    thumbprint: meta ? meta.thumbprint : null,
    trusted: isTrusted(),
    caFile: CA_CRT,
  };
}

module.exports = { status, createCA, issue, remove, trustCA, untrustCA, sitePaths, caExists, isTrusted };
