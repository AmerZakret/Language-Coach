const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const base = path.resolve(__dirname, '../deployment/staging');

test('packaged SPA restricts scripts and binds connections to the manifest API origin', () => {
  const { renderWebConfig } = require('../deployment/staging/render-web-config.cjs');
  const render = apiEndpoint => renderWebConfig({ component: 'web', apiEndpoint });
  const site = render('https://api.example.invalid:8443/v1');
  assert.match(site, /connect-src 'self' https:\/\/api\.example\.invalid:8443;/);
  for (const directive of ["script-src 'self';", "frame-ancestors 'none';", "base-uri 'none';", "object-src 'none';"]) {
    assert.ok(site.includes(directive));
  }
  for (const endpoint of ['http://api.example.invalid', 'https://*.example.invalid', 'https://user@api.example.invalid']) {
    assert.throws(() => render(endpoint));
  }
  const image = fs.readFileSync(path.join(base, 'Dockerfile.web'), 'utf8');
  assert.ok(image.includes('render-web-config.cjs /out/web/release-manifest.json /out/Caddyfile'));
  assert.ok(image.includes('COPY --from=build /out/Caddyfile /etc/caddy/Caddyfile'));
});
