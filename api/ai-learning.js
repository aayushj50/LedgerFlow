const KV_URL = process.env.KV_REST_API_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN;

function normalize(value = '') {
  return String(value).toLowerCase()
    .replace(/\b(?:upi|imps|neft|rtgs|pos|payment|paid|received|from|to|via|ref|txn|transaction|order|purchase|transfer|debited|credited)\b/g, ' ')
    .replace(/\d+/g, ' ')
    .replace(/[^a-z ]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 100);
}

function safeCategory(value = '') {
  return String(value).replace(/[^a-zA-Z &/-]/g, '').trim().slice(0, 60);
}

async function kv(command) {
  if (!KV_URL || !KV_TOKEN) return null;
  const response = await fetch(KV_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(command)
  });
  if (!response.ok) throw new Error('Shared AI learning store is unavailable.');
  return response.json();
}

function rank(values) {
  const entries = Object.entries(values || {}).sort((a, b) => Number(b[1]) - Number(a[1]));
  const total = entries.reduce((sum, [, count]) => sum + Number(count || 0), 0);
  const [value, count] = entries[0] || [];
  return { value: value || null, samples: total, confidence: value && total ? Number(count) / total : 0 };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!KV_URL || !KV_TOKEN) return res.status(200).json({ enabled: false, message: 'Server-side learning storage is not configured.' });

  try {
    const { action, merchant, category, patternType = 'merchant', pattern } = req.body || {};
    const rawPattern = pattern || merchant;
    const keyPattern = normalize(rawPattern);
    const type = String(patternType).replace(/[^a-z-]/g, '').slice(0, 40) || 'merchant';
    const redisKey = `ledgerflow:learning:${type}:${keyPattern}`;

    if (!keyPattern) return res.status(400).json({ error: 'A generalized pattern is required.' });

    if (action === 'learn') {
      const safe = safeCategory(category);
      if (!safe) return res.status(400).json({ error: 'A category or classification is required.' });
      // Intentionally persist only the normalized pattern and aggregated vote count.
      // Raw transaction text, amounts, dates, account data, PDFs, images and profile IDs are never stored here.
      await kv(['HINCRBY', redisKey, safe, '1']);
      await kv(['EXPIRE', redisKey, '31536000']);
      return res.status(200).json({ enabled: true, learned: true, pattern: keyPattern, retained: 'aggregated-pattern-only' });
    }

    if (action === 'lookup') {
      const payload = await kv(['HGETALL', redisKey]);
      const result = rank(payload?.result || {});
      return res.status(200).json({ enabled: true, pattern: keyPattern, ...result });
    }

    if (action === 'feedback') {
      const expected = safeCategory(req.body?.expectedCategory);
      const predicted = safeCategory(req.body?.predictedCategory);
      if (!expected) return res.status(400).json({ error: 'An expected classification is required.' });
      await kv(['HINCRBY', redisKey, expected, '1']);
      if (predicted && predicted !== expected) await kv(['HINCRBY', `ledgerflow:correction:${type}:${keyPattern}`, `${predicted}->${expected}`, '1']);
      await kv(['EXPIRE', redisKey, '31536000']);
      return res.status(200).json({ enabled: true, learned: true, pattern: keyPattern });
    }

    return res.status(400).json({ error: 'Unsupported action.' });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Unable to process AI learning data.' });
  }
}
