'use strict';
/**
 * In-app GitHub Release update checker for eslamar3y/LaraSam.
 */
const https = require('https');
const pkg = require('../package.json');

const REPO = 'eslamar3y/LaraSam';

function cmpSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

function checkForUpdates() {
  const current = pkg.version || '0.0.0';
  return new Promise((resolve) => {
    const req = https.get('https://api.github.com/repos/' + REPO + '/releases/latest', {
      headers: {
        'User-Agent': 'LaraSam/' + current,
        'Accept': 'application/vnd.github+json',
      },
      timeout: 12000,
    }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d.toString('utf8'); });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          return resolve({ ok: false, current, message: 'GitHub returned HTTP ' + res.statusCode });
        }
        try {
          const rel = JSON.parse(body);
          const latest = String(rel.tag_name || '').replace(/^v/, '');
          const zipAsset = (rel.assets || []).find((a) => /\.zip$/i.test(a.name || ''));
          resolve({
            ok: true,
            current,
            latest,
            hasUpdate: cmpSemver(latest, current) > 0,
            title: rel.name || ('LaraSam v' + latest),
            notes: String(rel.body || '').slice(0, 1200),
            releaseUrl: rel.html_url || ('https://github.com/' + REPO + '/releases/latest'),
            downloadUrl: zipAsset ? zipAsset.browser_download_url : (rel.html_url || ''),
          });
        } catch (e) {
          resolve({ ok: false, current, message: 'Could not parse GitHub response' });
        }
      });
    });
    req.on('error', (e) => resolve({ ok: false, current, message: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, current, message: 'Update check timed out' }); });
  });
}

module.exports = { checkForUpdates, cmpSemver, REPO };
