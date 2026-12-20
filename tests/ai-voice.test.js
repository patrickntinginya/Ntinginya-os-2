import test from 'node:test'
import assert from 'node:assert/strict'
import { generateGeminiSpeech } from '../api/_lib/ai/gemini-voice.js'
import { handleAiVoiceRequest } from '../api/ai-voice.js'

const withFetch = async (impl, fn) => {
  const original = globalThis.fetch
  globalThis.fetch = impl
  try { return await fn() } finally { globalThis.fetch = original }
}

test('Gemini voice sends Kore request to v1beta interactions and returns WAV bytes', async () => {
  const audio = Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.alloc(40),
  ])
  const encoded = audio.toString('base64')
  let seen

  const result = await withFetch(async (url, init) => {
    seen = { url: String(url), init, body: JSON.parse(init.body) }
    return new Response(JSON.stringify({
      steps: [{ content: [{ type: 'audio', data: encoded }] }],
    }))
  }, () => generateGeminiSpeech({
    apiKey: 'test-key',
    text: 'Habari, karibu.',
  }))

  assert.equal(seen.url, 'https://generativelanguage.googleapis.com/v1beta/interactions')
  assert.equal(seen.init.headers['x-goog-api-key'], 'test-key')
  assert.equal(seen.body.model, 'gemini-3.8-flash-tts')
  assert.equal(seen.body.generation_config.speech_config[0].voice, 'Kore')
  assert.deepEqual(result, audio)
  assert.ok(!seen.url.includes('test-key'))
})

test('Gemini voice rejects empty and oversized text before network access', async () => {
  await assert.rejects(
    generateGeminiSpeech({ apiKey: 'k', text: ' ' }),
    /invalid_voice_text/,
  )
  await assert.rejects(
    generateGeminiSpeech({ apiKey: 'k', text: 'x'.repeat(4001) }),
    /invalid_voice_text/,
  )
})

test('Gemini voice rejects a provider response without audio', async () => {
  await withFetch(
    async () => new Response(JSON.stringify({ steps: [] })),
    async () => {
      await assert.rejects(
        generateGeminiSpeech({ apiKey: 'k', text: 'Hello' }),
        /voice_audio_missing/,
      )
    },
  )
})

const env = {
  GEMINI_API_KEY: 'test-key',
  VITE_SUPABASE_URL: 'https://example.supabase.co',
  VITE_SUPABASE_ANON_KEY: 'anon',
}

test('AI voice endpoint rejects foreign origins before authentication', async () => {
  const response = await handleAiVoiceRequest(new Request(
    'https://app.example/api/ai-voice',
    {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
      body: JSON.stringify({ text: 'Hello' }),
    },
  ), env)

  assert.equal(response.status, 403)
  assert.equal((await response.json()).error, 'origin_not_allowed')
})

test('AI voice endpoint requires a bearer token', async () => {
  const response = await handleAiVoiceRequest(new Request(
    'https://app.example/api/ai-voice',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Hello' }),
    },
  ), env)

  assert.equal(response.status, 401)
  assert.equal((await response.json()).error, 'unauthorized')
})

test('AI voice endpoint rejects unsupported methods', async () => {
  const response = await handleAiVoiceRequest(new Request(
    'https://app.example/api/ai-voice',
    { method: 'GET' },
  ), env)

  assert.equal(response.status, 405)
})
