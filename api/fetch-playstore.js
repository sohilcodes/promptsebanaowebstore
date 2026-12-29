const crypto = require('crypto');
const gplayModule = require('google-play-scraper');
const gplay = gplayModule.default || gplayModule;

function isAuthorized(req) {
  const expected = process.env.ADMIN_SECRET || '';
  const provided = req.headers['x-admin-secret'] || '';
  if (!expected || !provided) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(provided), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractAppId(rawInput) {
  if (!rawInput || typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();

  // Extract from Play Store URL: ?id=com.example.app
  const urlMatch = trimmed.match(/[?&]id=([a-zA-Z0-9._]+)/);
  if (urlMatch && urlMatch[1]) return urlMatch[1];

  // Or accept direct package ID: com.example.app
  if (/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!process.env.ADMIN_SECRET) {
    return res.status(500).json({ error: 'Server missing ADMIN_SECRET env variable' });
  }

  if (!isAuthorized(req)) {
    return res.status(401).json({ error: 'Unauthorized: Invalid admin secret' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const appId = extractAppId(body.input);

    if (!appId) {
      return res.status(400).json({
        error: 'Invalid Play Store URL or Package ID (e.g., com.openai.chatgpt)'
      });
    }

    const data = await gplay.app({ appId, lang: 'en', country: 'in' });

    const rating =
      data.scoreText ||
      (typeof data.score === 'number' && data.score > 0 ? data.score.toFixed(1) : '4.5');

    return res.status(200).json({
      ok: true,
      app: {
        id: appId,
        name: data.title || appId,
        developer: data.developer || 'Unknown Developer',
        category: data.genre || 'AI Tools',
        rating: String(rating),
        installs: data.installs || '10K+',
        price: data.free ? 'Free' : (data.priceText || 'Paid'),
        badge: data.free ? 'FREE' : 'PRO',
        platform: 'Android',
        icon: data.icon || '',
        summary: (data.summary || (data.description || '').slice(0, 160)).trim(),
        description: (data.description || data.summary || '').slice(0, 700).trim(),
        screenshots: Array.isArray(data.screenshots) ? data.screenshots.slice(0, 4) : [],
        downloadUrl: data.url || `https://play.google.com/store/apps/details?id=${appId}`
      }
    });
  } catch (err) {
    return res.status(404).json({
      error: 'Could not fetch app from Google Play Store. Check the package ID or URL.',
      details: err && err.message ? err.message : 'Unknown error'
    });
  }
};
