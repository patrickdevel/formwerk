// Vercel Serverless Function: /api/ai
// Env-Variablen in Vercel: OPENROUTER_API_KEY, OPENROUTER_API_KEY_2, OPENROUTER_API_KEY_3 (Fallbacks),
// optional OPENROUTER_MODEL, STANDARD_MODEL
const DEFAULT_MODEL = 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free'; // Bilder + Reasoning, kostenlos

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(url, headers, body, ms = 55000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
    const raw = await r.text();
    let d; try { d = JSON.parse(raw); } catch { d = raw; }
    return { ok: r.ok, status: r.status, d };
  } finally { clearTimeout(t); }
}

async function pro(messages, thinking) {
  const keys = [process.env.OPENROUTER_API_KEY, process.env.OPENROUTER_API_KEY_2, process.env.OPENROUTER_API_KEY_3].filter(Boolean);
  if (!keys.length) return { status: 500, error: 'OPENROUTER_API_KEY fehlt in Vercel' };

  const body = {
    model: process.env.OPENROUTER_MODEL || DEFAULT_MODEL,
    messages,
    max_tokens: 8000,
  };
  if (thinking) body.reasoning = { effort: 'medium' };

  let last = { status: 502, error: 'OpenRouter nicht erreichbar' };
  for (let i = 0; i < keys.length; i++) {
    try {
      const r = await post(
        'https://openrouter.ai/api/v1/chat/completions',
        { Authorization: 'Bearer ' + keys[i], 'Content-Type': 'application/json' },
        body
      );
      const m = r.d?.choices?.[0]?.message;
      if (r.ok && m?.content) return { text: m.content, reasoning: m.reasoning || '' };
      last = { status: r.status || 502, error: (r.d?.error?.message || 'Leere Antwort') + ` (Key ${i + 1})` };
      // Tageslimit (429) oder fehlendes Guthaben (402) trifft meist alle Keys desselben Accounts -> trotzdem nächsten Key probieren
    } catch (e) {
      last = { status: 502, error: `Key ${i + 1}: ${e.name === 'AbortError' ? 'Zeitüberschreitung' : e.message}` };
    }
  }
  return last; // alle Keys fehlgeschlagen
}

async function standard(messages) {
  const clean = messages.map((m) => ({
    role: m.role,
    content: Array.isArray(m.content) ? m.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n') : m.content,
  }));
  let last = { status: 502, error: 'Standard-KI nicht erreichbar' };
  for (let i = 0; i < 3; i++) {
    try {
      const r = await post('https://chatgpt4free-psi.vercel.app/v1/chat', { 'Content-Type': 'application/json' },
        { model: process.env.STANDARD_MODEL || 'openai', messages: clean });
      const d = r.d;
      const text = d?.choices?.[0]?.message?.content ?? (typeof d === 'string' ? d : null);
      if (r.ok && typeof text === 'string' && text.trim()) return { text: text.trim(), reasoning: '' };
      last = { status: r.status || 502, error: `Standard-KI Fehler (${r.status})` };
      if (r.status && r.status < 500 && r.status !== 429) break; // Client-Fehler nicht wiederholen
    } catch (e) {
      last = { status: 502, error: 'Standard-KI: ' + (e.name === 'AbortError' ? 'Zeitüberschreitung' : e.message) };
    }
    await sleep(800 * (i + 1));
  }
  return last;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
  const { mode, messages, thinking } = req.body || {};
  if (!Array.isArray(messages)) return res.status(400).json({ error: 'Ungültige Anfrage' });
  const out = mode === 'pro' ? await pro(messages, thinking) : await standard(messages);
  if (out.error) return res.status(out.status || 502).json({ error: out.error });
  return res.json(out);
};
