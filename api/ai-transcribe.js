// Authenticated, bounded audio transcription endpoint for JARVIS voice messages.
// The audio is sent to Gemini from the server and is never stored in Supabase.
import { createClient } from '@supabase/supabase-js'
import { corsDecision, preflight, withCors } from './_lib/ai/cors.js'
import { consumeAiRequest } from './_lib/ai/usage.js'
import { resolveNamed } from './_lib/ai/provider.js'
import { transcribeGeminiAudio } from './_lib/ai/providers/gemini.js'

const MAX_BYTES = 5 * 1024 * 1024
const ALLOWED_MIME = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/aac'])
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

async function readAudio(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += b.length
    if (size > MAX_BYTES) throw Object.assign(new Error('too_large'), { code: 'too_large' })
    chunks.push(b)
  }
  return Buffer.concat(chunks)
}

async function run(req, res) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim()
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim()
  const webRequest = new Request(new URL(req.url || '/api/ai-transcribe', `${proto}://${host}`), {
    method: req.method,
    headers: { ...(req.headers.origin ? { origin: req.headers.origin } : {}), host },
  })
  const decision = corsDecision(webRequest, process.env)
  const early = preflight(webRequest, decision)
  if (early) { res.statusCode = early.status; early.headers.forEach((v, k) => res.setHeader(k, v)); res.end(); return }
  if (decision.blocked) return send(res, withCors(json(403, { error: 'origin_not_allowed' }), decision))
  if (req.method !== 'POST') return send(res, withCors(json(405, { error: 'method_not_allowed' }), decision))

  const env = process.env
  const supabaseUrl = env.VITE_SUPABASE_URL || env.SUPABASE_URL
  const anonKey = env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY
  const geminiConfig = resolveNamed('gemini', env)
  if (!supabaseUrl || !anonKey || geminiConfig.status !== 'ready') return send(res, withCors(json(503, { error: 'transcription_unavailable' }), decision))

  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!token) return send(res, withCors(json(401, { error: 'unauthorized' }), decision))
  const client = createClient(supabaseUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${token}` } } })
  const { data: authData, error: authError } = await client.auth.getUser(token)
  if (authError || !authData?.user) return send(res, withCors(json(401, { error: 'unauthorized' }), decision))
  const { data: profile, error: profileError } = await client.from('profiles').select('ai_enabled').eq('user_id', authData.user.id).maybeSingle()
  if (profileError || typeof profile?.ai_enabled !== 'boolean') return send(res, withCors(json(503, { error: 'transcription_unavailable' }), decision))
  if (!profile.ai_enabled) return send(res, withCors(json(403, { error: 'ai_disabled' }), decision))

  const usage = await consumeAiRequest(client)
  if (!usage.available) return send(res, withCors(json(503, { error: 'usage_limit_unavailable' }), decision))
  if (!usage.allowed) return send(res, withCors(json(429, { error: 'rate_limited' }), decision))

  const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
  if (!ALLOWED_MIME.has(mime)) return send(res, withCors(json(415, { error: 'unsupported_audio' }), decision))
  let audio
  try { audio = await readAudio(req) } catch (e) {
    if (e?.code === 'too_large') return send(res, withCors(json(413, { error: 'too_large' }), decision))
    return send(res, withCors(json(400, { error: 'bad_request' }), decision))
  }
  if (!audio.length) return send(res, withCors(json(400, { error: 'bad_request' }), decision))

  let transcript
  try {
    transcript = await transcribeGeminiAudio({
      apiKey: geminiConfig.apiKey,
      model: geminiConfig.model,
      audio,
      mimeType: mime,
      signal: AbortSignal.timeout(25000),
    })
  } catch (e) {
    console.error('Gemini transcription failed:', e?.kind || e?.code || 'provider_error')
    return send(res, withCors(json(503, { error: 'transcription_unavailable' }), decision))
  }
  transcript = String(transcript || '').trim()
  if (!transcript) return send(res, withCors(json(422, { error: 'empty_transcript' }), decision))
  return send(res, withCors(json(200, { transcript: transcript.slice(0, 4000) }), decision))
}

function send(res, response) {
  res.statusCode = response.status
  response.headers.forEach((v, k) => res.setHeader(k, v))
  return response.arrayBuffer().then(buf => res.end(Buffer.from(buf)))
}

export const config = { api: { bodyParser: false }, maxDuration: 30 }
export default async function handler(req, res) {
  try { await run(req, res) } catch (e) {
    console.error('ai-transcribe failed:', e?.code || e?.name || 'unknown')
    if (!res.headersSent) { res.statusCode = 500; res.setHeader('content-type', 'application/json'); res.setHeader('cache-control', 'no-store') }
    res.end(JSON.stringify({ error: 'transcription_unavailable' }))
  }
}
