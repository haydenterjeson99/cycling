// The note summariser. Was a Cloudflare Worker route; it is a function on this
// origin now, so there is no CORS dance and no second deployment to keep in
// step with the first.
//
// This is deliberately not a general-purpose model proxy. The system prompt and
// both user prompts are built here from a fixed shape, so a leaked URL cannot
// be turned into free inference — the worst it yields is a sentence about
// somebody's bike ride.

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

const SYSTEM = `You are the analytical layer of a personal endurance training planner for a New York cyclist.

Facts about the plan you must respect:
- The goal of Block 1 is consistency, not volume. The only metric that matters is whether the week cleared its floor.
- His 52-week coefficient of variation is 67%. The failure mode is a huge week followed by a collapsed one.
- Missed volume is NEVER rolled forward. A lost ride is lost.
- Group rides are the strongest predictor of a week holding together, because someone else scheduled them.
- The Sunday-night bedtime is the single point of failure for the Monday morning group ride.

Style rules, absolute:
- No emojis, ever.
- Plain text. No markdown headers, no bold.
- Two or three sentences maximum. This is read on a phone.
- Be specific and causal. Name the mechanism, not the mood.
- Do not be encouraging for its own sake, and do not scold. State what happened and what it costs.`;

function buildPrompt(p) {
  if (p.kind === 'session-note') {
    const s = p.session || {};
    return [
      'A session did not go to plan. Turn the rough note into one or two sentences naming the actual cause and what it costs the rest of the week.',
      '',
      `Session: ${s.name} on ${s.date}`,
      `Status: ${s.status}`,
      `Planned: ${s.plannedMi} mi${s.actualMi ? `, actual ${s.actualMi} mi` : ''}`,
      `Group ride: ${s.isGroupRide ? 'yes' : 'no'}, intensity band: ${s.band}`,
      p.weekContext
        ? `Week ${p.weekContext.weekNumber}, floor ${p.weekContext.floor}, planned ${p.weekContext.plannedMi} mi, group rides ${p.weekContext.groupRides}.`
        : '',
      '',
      `His note: ${String(p.note || '').slice(0, 1200)}`,
    ].filter(Boolean).join('\n');
  }

  if (p.kind === 'week-review') {
    return [
      'Read this week and say what actually happened. Focus on cause: which constraint gave way, and what that predicts for next week. Do not restate the numbers back to him.',
      '',
      JSON.stringify(p.scorecard).slice(0, 3000),
      '',
      'His notes on individual sessions:',
      JSON.stringify(p.notes || []).slice(0, 3000),
    ].join('\n');
  }

  return null;
}

export default async function handler(req, res) {
  // The summariser is optional: it is the only thing here that costs money per
  // use, and the app is fully usable without it. A GET lets the front end ask
  // whether this deployment has a key, so it can leave the feature out
  // entirely rather than offering a button that fails when pressed.
  if (req.method === 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ configured: Boolean(process.env.ANTHROPIC_API_KEY) });
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    res.status(503).json({ error: 'ANTHROPIC_API_KEY is not set on this deployment.' });
    return;
  }

  const payload = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
  const prompt = buildPrompt(payload);
  if (!prompt) {
    res.status(400).json({ error: 'Unknown request kind.' });
    return;
  }

  try {
    const upstream = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': ANTHROPIC_VERSION,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL || 'claude-opus-5',
        max_tokens: 300,
        system: SYSTEM,
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    if (!upstream.ok) {
      const body = await upstream.text().catch(() => '');
      res.status(502).json({ error: `Anthropic call failed (${upstream.status}). ${body.slice(0, 300)}` });
      return;
    }

    const data = await upstream.json();
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ text: (data.content || []).map((c) => c.text || '').join('').trim() });
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
}
