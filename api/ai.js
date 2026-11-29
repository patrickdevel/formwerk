// Vercel Serverless Function: /api/ai
// Env-Variablen in Vercel setzen: OPENROUTER_API_KEY (Pflicht für Pro), OPENROUTER_MODEL (optional)
module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
  const { mode, messages, thinking } = req.body || {};
  if (!Array.isArray(messages)) return res.status(400).json({ error: 'Ungültige Anfrage' });

  try {
    if (mode === 'pro') {
      const key = process.env.OPENROUTER_API_KEY;
      if (!key) return res.status(500).json({ error: 'OPENROUTER_API_KEY fehlt in Vercel' });
      const body = {
        model: process.env.OPENROUTER_MODEL || 'google/gemini-2.5-flash', // Vision-fähig
        messages,
        max_tokens: 8000,
      };
      if (thinking) body.reasoning = { effort: 'medium' };
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!r.ok) return res.status(r.status).json({ error: d.error?.message || 'OpenRouter-Fehler' });
      const m = d.choices?.[0]?.message || {};
      return res.json({ text: m.content || '', reasoning: m.reasoning || '' });
    }

    // Standard (kostenlos, nur Text)
    const clean = messages.map((m) => ({
      role: m.role,
      content: Array.isArray(m.content)
        ? m.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')
        : m.content,
    }));
    const r = await fetch('https://chatgpt4free-psi.vercel.app/v1/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: process.env.STANDARD_MODEL || 'openai', messages: clean }),
    });
    const raw = await r.text();
    let d;
    try { d = JSON.parse(raw); } catch { d = raw; }
    if (!r.ok) return res.status(r.status).json({ error: 'Standard-KI nicht erreichbar (' + r.status + ')' });
    const text =
      d?.choices?.[0]?.message?.content ?? d?.response ?? d?.content ?? d?.message ?? d?.text ??
      (typeof d === 'string' ? d : JSON.stringify(d));
    return res.json({ text: String(text), reasoning: '' });
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Serverfehler' });
  }
};
