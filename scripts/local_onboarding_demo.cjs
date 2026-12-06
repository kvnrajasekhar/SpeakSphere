/* Local onboarding preview: no .env, database drivers, cloud SDKs, or outbound requests.
 * Run after `npm run build` in dashboard: node scripts/local_onboarding_demo.cjs
 * Profiles live in RAM; /demo/reset starts onboarding again for this browser.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const dist = path.resolve(__dirname, '../dashboard/dist');
const languages = { en: 'Latin', te: 'Telugu', hi: 'Devanagari' };
const inventory = [
  { sku_id: 'local-cotton', variant_id: 'local-cotton-l', item_name: 'Cotton Shirt (L)', variant_label: 'L', current_stock: 200, unit: 'pieces', unit_cost: 200, reorder_level: 50 },
  { sku_id: 'local-linen', variant_id: 'local-linen-m', item_name: 'Linen Kurta (M)', variant_label: 'M', current_stock: 150, unit: 'pieces', unit_cost: 450, reorder_level: 50 },
];
const googleFixture = `<script>
window.google = { accounts: { id: {
  initialize(options) { this.callback = options.callback; },
  renderButton(container) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Continue with local demo';
    button.className = 'ob-local-demo-button';
    button.onclick = () => this.callback({ credential: 'local-demo-only' });
    container.replaceChildren(button);
  }
} } };
</script>`;

function createDemoServer() {
  const visitors = new Map();
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-src 'none'");
    const json = (body, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let id = /(?:^|;\s*)ss_local_demo=([^;]+)/.exec(req.headers.cookie || '')?.[1];
      if (!id || !visitors.has(id)) {
        id = randomUUID();
        visitors.set(id, { csrf: randomUUID(), language: 'en', session: null, profileSaves: 0 });
        res.setHeader('Set-Cookie', `ss_local_demo=${id}; HttpOnly; SameSite=Strict; Path=/`);
      }
      const visitor = visitors.get(id);
      if (url.pathname === '/demo/reset') {
        visitors.delete(id);
        res.writeHead(303, { Location: '/dashboard/' }); return res.end();
      }
      if (url.pathname === '/demo/status') return json({ storage: 'process memory only', databaseConfigured: false, profileSaves: visitor.profileSaves, onboarded: Boolean(visitor.session && !visitor.session.needs_onboarding) });
      if (url.pathname.startsWith('/api/')) {
        let body = {};
        if (req.method === 'POST') {
          let raw = '';
          for await (const chunk of req) {
            raw += chunk;
            if (raw.length > 16384) return json({ detail: 'Request too large' }, 413);
          }
          try { body = JSON.parse(raw || '{}'); } catch { return json({ detail: 'Invalid JSON' }, 400); }
          if (url.pathname !== '/api/v1/auth/google' && req.headers['x-csrf-token'] !== visitor.csrf) return json({ detail: 'Invalid local CSRF token' }, 403);
        }
        switch (url.pathname) {
          case '/api/v1/auth/config': return json({ google_client_id: 'local-preview-only', development_login_enabled: false });
          case '/api/v1/auth/session': return json(visitor.session || { detail: 'No local session' }, visitor.session ? 200 : 401);
          case '/api/v1/auth/onboarding':
            if (req.method === 'POST') {
              if (body.step !== 'language' || !languages[body.value]) return json({ detail: 'Choose English, Telugu, or Hindi' }, 422);
              visitor.language = body.value;
            }
            return json({ step: visitor.session ? 'name' : req.method === 'POST' ? 'sign_in' : 'language', preferred_language: visitor.language, csrf_token: visitor.csrf, session: visitor.session });
          case '/api/v1/auth/google':
            if (body.credential !== 'local-demo-only') return json({ detail: 'This preview accepts only simulated local sign-in' }, 401);
            visitor.session = { merchant_id: '', name: 'Ravi', business_name: '', auth_provider: 'google', needs_onboarding: true, preferred_language: visitor.language, script_preference: languages[visitor.language], csrf_token: visitor.csrf };
            return json(visitor.session);
          case '/api/v1/auth/onboard':
            if (!visitor.session) return json({ detail: 'Use local demo sign-in first' }, 401);
            if (!body.name?.trim() || !body.business_name?.trim() || body.name.length > 120 || body.business_name.length > 150 || !languages[body.preferred_language]) return json({ detail: 'Enter your name, shop name, and a supported language' }, 422);
            visitor.profileSaves++;
            visitor.session = { ...visitor.session, name: body.name.trim(), business_name: body.business_name.trim(), phone_number: body.phone_number || '', preferred_language: body.preferred_language, script_preference: languages[body.preferred_language], merchant_id: 'local-demo-merchant', needs_onboarding: false };
            return json(visitor.session);
          case '/api/v1/auth/logout': visitor.session = null; return json({});
          default:
            if (!visitor.session || visitor.session.needs_onboarding) return json({ detail: 'Complete local onboarding first' }, 401);
            if (req.method !== 'GET') return json({ detail: 'This preview supports onboarding practice only. No cloud request was made.' }, 501);
            if (url.pathname === '/api/v1/dashboard/inventory') return json(inventory);
            if (url.pathname === '/api/v1/dashboard/summary') return json({ sales_total: 0, sales_count: 0, cash_received: 0, upi_received: 0, credit_extended: 0, collections_total: 0, total_receivables_outstanding: 0 });
            if (url.pathname === '/api/v1/dashboard/parties') return json([{ party_id: 'local-suresh', display_name: 'Suresh Traders', outstanding_balance: 0 }, { party_id: 'local-ramesh', display_name: 'Ramesh Textiles', outstanding_balance: 0 }]);
            if (['/api/v1/dashboard/candidates', '/api/v1/dashboard/transactions'].includes(url.pathname)) return json([]);
            return json({ detail: 'Live cloud services are disabled in this preview' }, 501);
        }
      }
      if (req.method !== 'GET') return json({ detail: 'Method not allowed' }, 405);
      if (['/', '/dashboard/', '/workspace'].includes(url.pathname)) {
        let html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
        html = html.replace(/<script[^>]+src="https:\/\/accounts\.google\.com[^>]*><\/script>/, googleFixture)
          .replace(/<link\b[^>]*href="https:\/\/fonts\.[^>]*>/g, '')
          .replace('<title>SpeakSphere — Voice Merchant Workspace</title>', '<title>SpeakSphere — Local demo (memory only)</title>');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(html);
      }
      const asset = path.resolve(dist, decodeURIComponent(url.pathname.replace(/^\/dashboard\//, '')));
      if (!asset.startsWith(dist + path.sep) || !fs.existsSync(asset) || !fs.statSync(asset).isFile()) return json({ detail: 'Not found' }, 404);
      const type = { '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[path.extname(asset)] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type }); fs.createReadStream(asset).pipe(res);
    } catch (error) {
      if (!res.headersSent) json({ detail: 'Local preview could not process this request' }, 500);
      else res.end();
      console.error('Local preview error:', error.message);
    }
  });
}

if (require.main === module) {
  if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('Build dashboard first: cd dashboard; npm run build');
  const server = createDemoServer();
  server.on('upgrade', (req, socket) => socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'));
  server.listen(4174, '127.0.0.1', () => console.log('Local-only demo: http://127.0.0.1:4174/dashboard/\nRestart onboarding: http://127.0.0.1:4174/demo/reset\nStorage: RAM only. No cloud database, credentials, Gemini, or real Google sign-in.'));
}
module.exports = { createDemoServer };
