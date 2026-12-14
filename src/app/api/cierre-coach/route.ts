import { timingSafeEqual } from 'node:crypto';

// Ruta privada para la app "Cierre en vivo" (proyecto cierre-en-vivo).
// Hace las consultas a Claude con la ANTHROPIC_API_KEY de este proyecto.
// Solo responde si la petición trae el token CIERRE_PROXY_TOKEN. No toca nada más de Chimuelo.

export const maxDuration = 60;

const ALLOWED_MODELS = new Set(['claude-haiku-5-5', 'claude-opus-5-5']);
const ALLOWED_EFFORT = new Set(['low', 'medium', 'high']);
const MAX_TOKENS = 8000;
const MAX_SYSTEM_CHARS = 40000;
const MAX_USER_CHARS = 30000;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function tokenOk(given: string | null): boolean {
  const expected = process.env.CIERRE_PROXY_TOKEN;
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  if (!process.env.CIERRE_PROXY_TOKEN) return json({ error: 'ruta no configurada' }, 503);
  if (!tokenOk(req.headers.get('x-proxy-token'))) return json({ error: 'no autorizado' }, 401);
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return json({ error: 'falta ANTHROPIC_API_KEY' }, 500);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'json inválido' }, 400); }
  const model = String(body?.model || 'claude-haiku-5-5');
  const system = String(body?.system || '');
  const user = String(body?.user || '');
  const effort = ALLOWED_EFFORT.has(body?.effort) ? body.effort : 'low';
  const maxTokens = Math.min(Math.max(Number(body?.max_tokens) || 4000, 256), MAX_TOKENS);
  if (!ALLOWED_MODELS.has(model)) return json({ error: 'modelo no permitido' }, 400);
  if (!user || system.length > MAX_SYSTEM_CHARS || user.length > MAX_USER_CHARS) {
    return json({ error: 'mensaje vacío o demasiado largo' }, 400);
  }

  const payload: Record<string, unknown> = {
    model,
    max_tokens: maxTokens,
    system: [{ type: 'text', text: system || 'Responde en español.', cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: user }],
    output_config: { effort },
  };
  const headers: Record<string, string> = {
    'x-api-key': key,
    'anthropic-version': '2023-06-01',
    'content-type': 'application/json',
  };
  if (model.startsWith('claude-opus-5')) {
    headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
    payload.fallbacks = 'default';
  }

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(55000),
    });
    const data: any = await r.json().catch(() => ({}));
    if (!r.ok) {
      return json({ error: `API de Claude ${r.status}: ${data?.error?.message || 'error'}` }, 502);
    }
    const text = (data.content || [])
      .filter((b: any) => b?.type === 'text')
      .map((b: any) => b.text)
      .join('');
    return json({ text, stop_reason: data.stop_reason, usage: data.usage, model: data.model });
  } catch (e: any) {
    return json({ error: `no se pudo llamar a Claude: ${e?.message || e}` }, 502);
  }
}
