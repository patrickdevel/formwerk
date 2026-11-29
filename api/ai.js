// Vercel Serverless Function: /api/ai
// Env-Variablen in Vercel: OPENROUTER_API_KEY, OPENROUTER_API_KEY_2, OPENROUTER_API_KEY_3 (Fallbacks),
// optional OPENROUTER_MODEL, STANDARD_MODEL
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

  // Fallback-Kette kostenloser Modelle, die Bilder & Reasoning unterstützen
  const models = process.env.OPENROUTER_MODEL
    ? [process.env.OPENROUTER_MODEL]
    : ['openrouter/free'];

  const body = {
    models,
    messages,
    max_tokens: 4096,
  };
  if (thinking) body.reasoning = { effort: 'low' }; // 'low' verhindert, dass Reasoning alle 4096 Tokens auffrisst

  let last = { status: 502, error: 'OpenRouter nicht erreichbar' };
  for (let i = 0; i < keys.length; i++) {
    try {
      const r = await post('https://openrouter.ai',
        { Authorization: 'Bearer ' + keys[i], 'Content-Type': 'application/json' }, body);

      const m = r.d?.choices?.[0]?.message;
      const thought = m?.reasoning || m?.reasoning_content || '';
      const content = m?.content?.trim();

      if (r.ok && content) {
        return { text: content, reasoning: thought };
      }
      // Falls das Modell nur gedacht hat, aber keine finale Antwort mehr in max_tokens passte:
      if (r.ok && thought) {
        return { text: thought, reasoning: '' };
      }

      last = {
        status: r.status || 502,
        error: (r.d?.error?.message || `Leere Antwort (finish: ${r.d?.choices?.[0]?.finish_reason || 'unbekannt'})`) + ` (Key ${i + 1})`
      };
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
      const r = await post('https://vercel.app', { 'Content-Type': 'application/json' },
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
