const DEFAULT_MODEL = 'gemini-3.8-flash-tts'
const MODEL_PATTERN = /^gemini-[a-z0-9.-]+-tts$/

function extractAudio(payload) {
  if (typeof payload?.output_audio?.data === 'string') {
    return payload.output_audio.data
  }

  for (const step of payload?.steps || []) {
    for (const part of step?.content || []) {
      if (part?.type === 'audio' && typeof part.data === 'string') {
        return part.data
      }
    }
  }

  return ''
}

export async function generateGeminiSpeech({
  apiKey,
  text,
  model = DEFAULT_MODEL,
  signal,
}) {
  const input = String(text || '').trim()

  if (!apiKey) throw new Error('voice_not_configured')
  if (!input || input.length > 4000) throw new Error('invalid_voice_text')
  if (!MODEL_PATTERN.test(model)) throw new Error('invalid_voice_model')

  const response = await fetch(
    'https://generativelanguage.googleapis.com/v1beta/interactions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        model,
        input: [{
          type: 'user_input',
          content: [{
            type: 'text',
            text: input,
            annotations: [{
              type: 'speech_metadata',
              style: 'A calm, confident, warm and clear personal AI assistant. Speak naturally in the same language as the text, with measured pacing and a friendly professional tone.',
            }],
          }],
        }],
        response_format: { type: 'audio' },
        generation_config: {
          speech_config: [{ voice: 'Kore' }],
        },
      }),
      signal,
    },
  )

  if (!response.ok) {
    throw new Error(`voice_provider_${response.status}`)
  }

  const payload = await response.json()
  const encoded = extractAudio(payload)

  if (!encoded) throw new Error('voice_audio_missing')

  const audio = Buffer.from(encoded, 'base64')
  if (audio.length < 44 || audio.length > 8 * 1024 * 1024) {
    throw new Error('voice_audio_invalid')
  }

  return audio
}
