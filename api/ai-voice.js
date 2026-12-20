import { createClient } from '@supabase/supabase-js'
import { corsDecision, preflight, withCors } from './_lib/ai/cors.js'
import { consumeAiRequest } from './_lib/ai/usage.js'
import { resolveNamed } from './_lib/ai/provider.js'
import { generateGeminiSpeech } from './_lib/ai/gemini-voice.js'
import { toWebRequest, sendWebResponse } from './_lib/ai/nodeAdapter.js'

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'content-type': 'application/json',
    'cache-control': 'no-store',
  },
})

export async function handleAiVoiceRequest(request, env = process.env) {
  const decision = corsDecision(request, env)
  const early = preflight(request, decision)

  if (early) return early
  if (decision.blocked) {
    return withCors(json(403, { error: 'origin_not_allowed' }), decision)
  }
  if (request.method !== 'POST') {
    return withCors(json(405, { error: 'method_not_allowed' }), decision)
  }

  const supabaseUrl = env.VITE_SUPABASE_URL || env.SUPABASE_URL
  const anonKey = env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY
  const gemini = resolveNamed('gemini', env)

  if (!supabaseUrl || !anonKey || gemini.status !== 'ready') {
    return withCors(json(503, { error: 'voice_unavailable' }), decision)
  }

  const token = (request.headers.get('authorization') || '')
    .replace(/^Bearer\s+/i, '').trim()

  if (!token) {
    return withCors(json(401, { error: 'unauthorized' }), decision)
  }

  const client = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  })

  const { data: authData, error: authError } = await client.auth.getUser(token)

  if (authError || !authData?.user) {
    return withCors(json(401, { error: 'unauthorized' }), decision)
  }

  const { data: profile, error: profileError } = await client
    .from('profiles')
    .select('ai_enabled')
    .eq('user_id', authData.user.id)
    .maybeSingle()

  if (profileError || typeof profile?.ai_enabled !== 'boolean') {
    return withCors(json(503, { error: 'voice_unavailable' }), decision)
  }

  if (!profile.ai_enabled) {
    return withCors(json(403, { error: 'ai_disabled' }), decision)
  }

  let body
  try {
    body = await request.json()
  } catch {
    return withCors(json(400, { error: 'bad_request' }), decision)
  }

  const text = typeof body?.text === 'string' ? body.text.trim() : ''

  if (!text || text.length > 4000) {
    return withCors(json(400, { error: 'invalid_voice_text' }), decision)
  }

  const usage = await consumeAiRequest(client)

  if (!usage.available) {
    return withCors(json(503, { error: 'usage_limit_unavailable' }), decision)
  }
  if (!usage.allowed) {
    return withCors(json(429, { error: 'rate_limited' }), decision)
  }

  const model = env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts'

  try {
    const audio = await generateGeminiSpeech({
      apiKey: gemini.apiKey,
      model,
      text,
      signal: AbortSignal.timeout(25000),
    })

    return withCors(new Response(audio, {
      status: 200,
      headers: {
        'content-type': 'audio/wav',
        'content-length': String(audio.length),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    }), decision)
  } catch (error) {
    console.error('Gemini voice failed:', error?.message || 'provider_error')
    return withCors(json(503, { error: 'voice_unavailable' }), decision)
  }
}

export default async function handler(req, res) {
  try {
    const request = await toWebRequest(req)
    const response = await handleAiVoiceRequest(request)
    await sendWebResponse(res, response)
  } catch (error) {
    console.error('ai-voice endpoint failed:', error?.code || error?.name || 'unknown')
    if (!res.headersSent) {
      res.statusCode = 500
      res.setHeader('content-type', 'application/json')
      res.setHeader('cache-control', 'no-store')
    }
    res.end(JSON.stringify({ error: 'voice_unavailable' }))
  }
}

export const config = { maxDuration: 30 }
