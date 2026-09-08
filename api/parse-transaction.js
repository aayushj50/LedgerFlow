const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const KV_URL = process.env.KV_REST_API_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN;

const MAX_TEXT_CHARS = 120000;
const MAX_IMAGE_CHARS = 12_000_000;

async function sharedHint(merchant) {
  if (!KV_URL || !KV_TOKEN || !merchant) return null;
  try {
    const key = String(merchant).toLowerCase()
      .replace(/\b(?:upi|imps|neft|rtgs|pos|payment|paid|received|from|to|via|ref|txn|transaction|order|purchase|transfer|debited|credited)\b/g, ' ')
      .replace(/\d+/g, ' ').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
    const r = await fetch(KV_URL, { method: 'POST', headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(['HGETALL', `ledgerflow:learning:merchant:${key}`]) });
    const d = await r.json();
    const entries = Object.entries(d?.result || {}).sort((a, b) => Number(b[1]) - Number(a[1]));
    const total = entries.reduce((n, [, v]) => n + Number(v), 0);
    return entries[0] && Number(entries[0][1]) / Math.max(total, 1) >= 0.6 ? entries[0][0] : null;
  } catch { return null; }
}

const jsonInstruction = `Return ONLY valid JSON: {"transactions":[{"date":"YYYY-MM-DD or empty","description":"string","amount":number,"type":"Payment or Receive","source":"string","referenceId":"string or empty","category":"string or empty","confidence":0-1}]}. Extract every individual transaction supported by evidence and never invent values. AMOUNT RULE: use only the actual money amount explicitly attached to currency or transaction words such as ₹, INR, Rs, amount, paid, debited, credited or received. Never use account numbers, UTRs, transaction IDs, reference numbers, dates, phone numbers or balances as amounts. DESCRIPTION RULE: use the actual merchant/payee/payer when present; do not copy IDs, account numbers or the entire SMS. For statements, first identify the statement provider from document headers and structure before considering bank names inside transaction rows. A Paytm statement mentioning HDFC, Kotak, PNB or another bank is still a Paytm statement. Return each individual transaction row and never return opening balance, closing balance, available balance, statement total, total money paid/received or a period summary as a transaction. DIRECTION RULE: classify a transaction as Receive whenever the evidence says money was received, credited, added, deposited, refunded, cash-in, incoming, salary credited, or transferred to the user/account. Classify as Payment only when money was paid, sent, debited, spent, withdrawn, purchased, or transferred out. Never infer Payment merely because the image is a payment-app screenshot, was sent/shared by another person, or shows a transfer interface; the direction must follow the explicit transaction wording and visual evidence. If the screenshot explicitly says Received, Credited, Money received, Amount credited, Received from, Refund, Cashback, Deposit, or Incoming, classify it as Receive even when the screenshot was shared with the LedgerFlow user by someone else. When direction is ambiguous, return the most evidence-supported direction with lower confidence rather than guessing. Classify categories such as Food, Shopping, Bills, Travel, Transfer, Salary, Investment, Entertainment, Health, Education, Other when confidence permits.`;

function dataUrlParts(value) {
  const match = String(value || '').match(/^data:([^;]+);base64,(.+)$/s);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function cleanJson(value) {
  const text = String(value || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = text.indexOf('{'); const end = text.lastIndexOf('}');
  return JSON.parse(start >= 0 && end >= start ? text.slice(start, end + 1) : text);
}

function normalizeTransactions(parsed) {
  return Array.isArray(parsed?.transactions) ? parsed.transactions.slice(0, 500).filter(tx => tx && typeof tx === 'object') : [];
}

async function callOpenRouter({ text, imageDataUrl }) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('OpenRouter is not configured');
  const model = process.env.OPENROUTER_TRANSACTION_MODEL || 'openrouter/free';
  const content = [{ type: 'text', text: `${jsonInstruction}${text ? `\n\nContent:\n${text}` : ''}` }];
  if (imageDataUrl) content.push({ type: 'image_url', image_url: { url: imageDataUrl } });
  const response = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(process.env.APP_URL ? { 'HTTP-Referer': process.env.APP_URL } : {}),
      'X-Title': 'LedgerFlow'
    },
    body: JSON.stringify({ model, messages: [{ role: 'user', content }], temperature: 0, max_tokens: 12000 })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error?.message || `OpenRouter request failed (${response.status})`);
  return { transactions: normalizeTransactions(cleanJson(payload?.choices?.[0]?.message?.content)), provider: 'openrouter', model };
}

async function callGemini({ text, imageDataUrl }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('Gemini is not configured');
  const model = process.env.GEMINI_TRANSACTION_MODEL || 'gemini-2.5-flash';
  const parts = [{ text: `${jsonInstruction}${text ? `\n\nContent:\n${text}` : ''}` }];
  if (imageDataUrl) {
    const image = dataUrlParts(imageDataUrl);
    if (!image) throw new Error('Invalid image data');
    parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
  }
  const response = await fetch(`${GEMINI_BASE_URL}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 12000 } })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error?.message || `Gemini request failed (${response.status})`);
  const output = payload?.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('') || '';
  return { transactions: normalizeTransactions(cleanJson(output)), provider: 'gemini', model };
}

async function callOpenAI({ text, imageDataUrl }) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OpenAI is not configured');
  const content = [];
  if (text) content.push({ type: 'input_text', text: `${jsonInstruction}\n\nContent:\n${text}` });
  if (imageDataUrl) { content.push({ type: 'input_text', text: jsonInstruction }); content.push({ type: 'input_image', image_url: imageDataUrl }); }
  const model = process.env.OPENAI_TRANSACTION_MODEL || 'gpt-5-mini';
  const response = await fetch('https://api.openai.com/v1/responses', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model, input: [{ role: 'user', content }], max_output_tokens: 12000 }) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error?.message || `OpenAI request failed (${response.status})`);
  const output = payload.output_text || payload.output?.flatMap(item => item.content || []).map(item => item.text || '').join('') || '';
  return { transactions: normalizeTransactions(cleanJson(output)), provider: 'openai', model };
}

function providersForRequest() {
  const preferred = String(process.env.AI_PRIMARY_PROVIDER || 'gemini').toLowerCase();
  const all = [preferred, 'gemini', 'openrouter', 'openai'].filter((value, index, array) => array.indexOf(value) === index);
  return all.filter(provider => (provider === 'gemini' && process.env.GEMINI_API_KEY) || (provider === 'openrouter' && process.env.OPENROUTER_API_KEY) || (provider === 'openai' && process.env.OPENAI_API_KEY));
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { text = '', imageDataUrl = '', fileName = '', kind = 'transaction' } = req.body || {};
  const safeText = String(text).slice(0, MAX_TEXT_CHARS).trim();
  const safeImage = String(imageDataUrl);
  if (safeImage.length > MAX_IMAGE_CHARS) return res.status(413).json({ error: 'Image is too large for AI analysis.' });
  if (!safeText && !safeImage.trim()) return res.status(400).json({ error: 'Transaction content is required.' });

  const providers = providersForRequest();
  if (!providers.length) return res.status(503).json({ error: 'AI import is not configured. Add GEMINI_API_KEY and/or OPENROUTER_API_KEY in Vercel Environment Variables.' });

  const errors = [];
  for (const provider of providers) {
    try {
      const input = { text: safeText ? `Analyze this ${kind} content from ${fileName || 'LedgerFlow import'}.\n${safeText}` : '', imageDataUrl: safeImage };
      const result = provider === 'gemini' ? await callGemini(input) : provider === 'openrouter' ? await callOpenRouter(input) : await callOpenAI(input);
      for (const tx of result.transactions) {
        if (!tx.category && tx.description) {
          const hint = await sharedHint(tx.description);
          if (hint) { tx.category = hint; tx.categorySource = 'shared-learning'; }
        }
      }
      return res.status(200).json({ transactions: result.transactions, ai: { provider: result.provider, model: result.model } });
    } catch (error) { errors.push(`${provider}: ${error?.message || 'failed'}`); }
  }
  return res.status(502).json({ error: 'All configured AI providers are temporarily unavailable.', details: errors });
}
