// Vercel Serverless Function: /api/ai
// Env-Variablen in Vercel: OPENROUTER_API_KEY, OPENROUTER_API_KEY_2, OPENROUTER_API_KEY_3 (Fallbacks),
// optional OPENROUTER_MODEL (erzwingt genau EIN Modell), STANDARD_MODEL
//
// Pro-Modus: schnelle kostenlose Modelle zuerst, bei Timeout/Fehler automatisch das nächste.
// Ohne "Denken" wird Reasoning abgeschaltet (sonst "denken" manche Modelle minutenlang).

const MODELS_TEXT = [
  'baidu/ernie-5.5-flash-preview:free',     // sehr schnell (>200 Token/s), gut im Coden
  'google/gemma-4-31b-it:free',             // 31B, solide
  'nvidia/nemotron-3-ultra-550b-a55b:free', // groß, aber langsam
];
const MODELS_VISION = [
  'google/gemma-4-31b-it:free',             // Bild + Text
  'nvidia/nemotron-3.5-super-vl:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOTAL_MS = 56000; // Gesamtbudget pro Anfrage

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

const hasImage = (messages) =>
  messages.some((m) => Array.isArray(m.content) && m.content.some((c) => c && c.type === 'image_url'));

async function pro(messages, thinking) {
  const keys = [process.env.OPENROUTER_API_KEY, process.env.OPENROUTER_API_KEY_2, process.env.OPENROUTER_API_KEY_3].filter(Boolean);
  if (!keys.length) return { status: 500, error: 'OPENROUTER_API_KEY fehlt in Vercel' };

  const models = process.env.OPENROUTER_MODEL
    ? [process.env.OPENROUTER_MODEL]
    : hasImage(messages) ? MODELS_VISION : MODELS_TEXT;

  const started = Date.now();
  const left = () => TOTAL_MS - (Date.now() - started);
  const perModel = thinking ? 38000 : 22000; // pro Modell begrenzen, damit Fallbacks noch drankommen
  const errors = [];
  let lastStatus = 502;

  for (let mi = 0; mi < models.length; mi++) {
    const model = models[mi];
    const body = { model, messages, max_tokens: thinking ? 12000 : 8000 };
    body.reasoning = thinking ? { effort: 'medium' } : { enabled: false };

    for (let i = 0; i < keys.length; i++) {
      if (left() < 4000) return { status: lastStatus, error: errors.join(' | ') || 'Zeitüberschreitung' };
      // letztes Modell darf die Restzeit nutzen, die anderen nur perModel
      const ms = mi === models.length - 1 ? left() : Math.min(perModel, left());
      try {
        const r = await post(
          'https://openrouter.ai/api/v1/chat/completions',
          { Authorization: 'Bearer ' + keys[i], 'Content-Type': 'application/json' },
          body,
          ms
        );
        const m = r.d?.choices?.[0]?.message;
        if (r.ok && m?.content && m.content.trim()) {
          return { text: m.content, reasoning: m.reasoning || '', model };
        }
        lastStatus = r.status || 502;
        errors.push(`${model}: ${r.d?.error?.message || 'Leere Antwort'}`);
        // Nur bei Key-/Guthaben-/Limit-Problemen den nächsten Key probieren, sonst gleich das nächste Modell
        if (![401, 402, 403, 429].includes(r.status)) break;
      } catch (e) {
        errors.push(`${model}: ${e.name === 'AbortError' ? 'zu langsam' : e.message}`);
        break; // nächstes Modell
      }
    }
  }
  return { status: lastStatus, error: errors.join(' | ') || 'OpenRouter nicht erreichbar' };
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
