const fs = require('node:fs');
const path = require('node:path');

// Derive the network source from the validated release artifact, once at image build.
function renderWebConfig(manifest) {
  const api = new URL(manifest.apiEndpoint);
  if (manifest.component !== 'web' || api.protocol !== 'https:' || api.username ||
      api.password || !/^[a-z0-9.-]+(?::\d+)?$/i.test(api.host) || api.search || api.hash) {
    throw new Error('Expected the HTTPS API endpoint of a packaged Web release');
  }
  const template = fs.readFileSync(path.join(__dirname, 'Caddyfile.web'), 'utf8');
  return template.replace('__API_ORIGIN__', api.origin);
}
if (require.main === module) {
  const manifest = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  fs.writeFileSync(process.argv[3], renderWebConfig(manifest));
}
module.exports = { renderWebConfig };
