const crypto = require('crypto');

const FILE_PATH = 'apps.json';

function isAuthorized(req) {
  const expected = process.env.ADMIN_SECRET || '';
  const provided = req.headers['x-admin-secret'] || '';
  if (!expected || !provided) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(provided), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isValidHttpUrl(value) {
  if (!value || typeof value !== 'string') return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function cleanStr(value, maxLen = 200) {
  return String(value || '').trim().slice(0, maxLen);
}

function slugifyId(name) {
  const base = cleanStr(name, 60)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${base || 'app'}-${Date.now().toString(36)}`;
}

async function getAppsFromGitHub({ repo, branch, token }) {
  const url = `https://api.github.com/repos/${repo}/contents/${FILE_PATH}?ref=${encodeURIComponent(branch)}`;
  const resp = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'prompt-se-banao-web-store'
    }
  });

  if (resp.status === 404) {
    return { apps: [], sha: null };
  }

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`GitHub read failed (${resp.status}): ${errText}`);
  }

  const data = await resp.json();
  const decoded = Buffer.from(data.content || '', 'base64').toString('utf8');
  let apps = [];
  try {
    const parsed = JSON.parse(decoded);
    apps = Array.isArray(parsed) ? parsed : [];
  } catch {
    apps = [];
  }
  return { apps, sha: data.sha };
}

async function saveAppsToGitHub({ repo, branch, token, apps, sha, message }) {
  const url = `https://api.github.com/repos/${repo}/contents/${FILE_PATH}`;
  const content = Buffer.from(JSON.stringify(apps, null, 2) + '\n', 'utf8').toString('base64');

  const payload = { message, content, branch };
  if (sha) payload.sha = sha;

  const resp = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'prompt-se-banao-web-store'
    },
    body: JSON.stringify(payload)
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`GitHub write failed (${resp.status}): ${errText}`);
  }

  return resp.json();
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPO; // Format: username/repo-name
  const branch = process.env.GITHUB_BRANCH || 'main';

  if (!process.env.ADMIN_SECRET || !token || !repo) {
    return res.status(500).json({
      error: 'Missing required Vercel env vars: ADMIN_SECRET, GITHUB_TOKEN, or GITHUB_REPO'
    });
  }

  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)) {
    return res.status(500).json({ error: 'GITHUB_REPO must be in "username/repo-name" format' });
  }

  if (!isAuthorized(req)) {
    return res.status(401).json({ error: 'Unauthorized: Invalid admin secret' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const action = body.action;

    const { apps, sha } = await getAppsFromGitHub({ repo, branch, token });

    // 1. Verify login & return latest GitHub apps.json
    if (action === 'verify') {
      return res.status(200).json({ ok: true, apps });
    }

    // 2. Publish or update an app
    if (action === 'publish') {
      const incoming = body.app || {};
      const name = cleanStr(incoming.name, 80);
      const downloadUrl = cleanStr(incoming.downloadUrl, 500);

      if (!name) {
        return res.status(400).json({ error: 'App name is required' });
      }
      if (!isValidHttpUrl(downloadUrl)) {
        return res.status(400).json({ error: 'Valid http/https download or app URL is required' });
      }

      const icon = isValidHttpUrl(incoming.icon) ? cleanStr(incoming.icon, 500) : '';
      const screenshots = Array.isArray(incoming.screenshots)
        ? incoming.screenshots.filter(isValidHttpUrl).map((u) => cleanStr(u, 500)).slice(0, 4)
        : [];

      const id = cleanStr(incoming.id, 120) || slugifyId(name);
      const now = new Date().toISOString();

      const existingIdx = apps.findIndex((item) => item.id === id);
      const entry = {
        id,
        name,
        developer: cleanStr(incoming.developer, 80) || 'Prompt Se Banao',
        category: cleanStr(incoming.category, 40) || 'AI Tools',
        rating: cleanStr(incoming.rating, 10) || '4.8',
        installs: cleanStr(incoming.installs, 24) || 'New',
        price: cleanStr(incoming.price, 24) || 'Free',
        badge: cleanStr(incoming.badge, 20) || 'FREE',
        platform: cleanStr(incoming.platform, 24) || 'Android',
        featured: Boolean(incoming.featured),
        icon,
        summary: cleanStr(incoming.summary, 220),
        description: cleanStr(incoming.description, 1000),
        screenshots,
        downloadUrl,
        updatedAt: now
      };

      const nextApps = [...apps];
      if (existingIdx >= 0) {
        nextApps[existingIdx] = entry;
      } else {
        nextApps.unshift(entry);
      }

      await saveAppsToGitHub({
        repo,
        branch,
        token,
        apps: nextApps,
        sha,
        message: `${existingIdx >= 0 ? 'Update' : 'Add'} app: ${name}`
      });

      return res.status(200).json({ ok: true, app: entry, apps: nextApps });
    }

    // 3. Delete an app
    if (action === 'delete') {
      const targetId = cleanStr(body.id, 120);
      if (!targetId) {
        return res.status(400).json({ error: 'App ID is required for delete' });
      }

      const targetApp = apps.find((item) => item.id === targetId);
      const nextApps = apps.filter((item) => item.id !== targetId);

      if (nextApps.length === apps.length) {
        return res.status(404).json({ error: 'App not found' });
      }

      await saveAppsToGitHub({
        repo,
        branch,
        token,
        apps: nextApps,
        sha,
        message: `Remove app: ${targetApp ? targetApp.name : targetId}`
      });

      return res.status(200).json({ ok: true, apps: nextApps });
    }

    return res.status(400).json({ error: 'Invalid action. Use verify, publish, or delete.' });
  } catch (err) {
    return res.status(500).json({
      error: err && err.message ? err.message : 'Internal server error'
    });
  }
};
