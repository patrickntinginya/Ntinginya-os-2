import { supabase } from '../lib/supabase'
import { db } from './db'
import { todayISO } from '../utils/date'
import { getLang, tr } from '../i18n/index.js'
import { aiErrorMessage } from './aiErrors'
import { resolveAiEndpoint } from '../lib/apiBase'
import { isNativePlatform } from '../lib/platform'
import { getAiSelection } from '../lib/aiProvider'

const endpoint = () =>
  resolveAiEndpoint({
    native: isNativePlatform(),
    apiBase: import.meta.env.VITE_API_BASE_URL,
  })

const notSetUp = () =>
  tr(
    'The AI Assistant is not set up for the Android app yet. The app owner must provide the server address.',
  )

/** Every AI failure the user should read as-is. */
export class AiError extends Error {}
export class AiNotConfiguredError extends AiError {}
export class AiUnavailableError extends AiError {}

/** Checks server AI status without exposing the AI API key to the browser. */
export async function getAiStatus() {
  const { url } = endpoint()
  if (!url) return { reachable: false, configured: false }

  try {
    const res = await fetch(`${url}?status=1`)
    if (!res.ok) return { reachable: false, configured: false }

    const body = await res.json()

    return {
      reachable: true,
      configured: Boolean(body.configured),
      provider: body.provider || null,
      status: body.status || null,
      model: body.model || null,
      dailyLimit: body.dailyLimit ?? null,
      missing: body.missing || null,
      providers: Array.isArray(body.providers) ? body.providers.map((p) => ({ name: String(p.name), health: p.health === 'ok' ? 'ok' : 'degraded' })) : [],
    }
  } catch {
    return { reachable: false, configured: false }
  }
}

/** Supported modes: chat, daily_review, weekly_review, idea_validation,
 * finance_advice, goal_coach, learning_plan.
 */
export async function sendToAssistant({
  conversationId,
  message,
  mode = 'chat',
  entityId,
  contextCategories = [],
}) {
  const { url } = endpoint()
  if (!url) throw new AiUnavailableError(notSetUp())

  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token

  if (!token) throw new AiError(aiErrorMessage('unauthorized'))

  let res

  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        conversation_id: conversationId || null,
        message,
        mode,
        entity_id: entityId || null,
        context_categories: contextCategories,
        today: todayISO(),
        lang: getLang(),
        provider: getAiSelection(),
      }),
    })
  } catch {
    throw new AiUnavailableError(
      tr('Could not reach the server. Check your connection and try again.'),
    )
  }

  if (res.status === 404) {
    throw new AiUnavailableError(
      tr(
        'The AI service is not available here. When running locally, start the app with "vercel dev" instead of "npm run dev".',
      ),
    )
  }

  let body = null

  try {
    body = await res.json()
  } catch {
    // The server may return a non-JSON error page.
  }

  if (res.status === 403 && body?.error === 'ai_disabled') {
    throw new AiNotConfiguredError(aiErrorMessage('ai_disabled'))
  }

  if (res.status === 503 && body?.error === 'ai_not_configured') {
    throw new AiNotConfiguredError(aiErrorMessage('ai_not_configured'))
  }

  if (!res.ok) throw new AiError(aiErrorMessage(body?.error))

  return body
}

export const listConversations = () =>
  db.list('ai_conversations', {
    order: [{ column: 'updated_at', ascending: false }],
    limit: 100,
  })

export const listMessages = (conversationId) =>
  db.list('ai_messages', {
    filters: [
      { op: 'eq', column: 'conversation_id', value: conversationId },
    ],
    order: [{ column: 'created_at', ascending: true }],
    limit: 500,
  })

export const listActionRequests = (conversationId) =>
  db.list('ai_action_requests', {
    filters: [
      { op: 'eq', column: 'conversation_id', value: conversationId },
    ],
    order: [{ column: 'created_at', ascending: true }],
    limit: 200,
  })

export const renameConversation = (id, title) =>
  db.update('ai_conversations', id, {
    title: title.trim().slice(0, 120) || 'New conversation',
  })

export const deleteConversation = (id) =>
  db.remove('ai_conversations', id)

/** Tests the AI connection with a small ping request. */
export async function testAiConnection() {
  const { url } = endpoint()

  if (!url) return { ok: false, message: notSetUp() }

  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token

  if (!token) {
    return { ok: false, message: aiErrorMessage('unauthorized') }
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        mode: 'ping',
        lang: getLang(),
        provider: getAiSelection(),
      }),
    })

    if (res.ok) return { ok: true }

    let body = null

    try {
      body = await res.json()
    } catch {
      // Ignore non-JSON responses.
    }

    return {
      ok: false,
      message: aiErrorMessage(body?.error),
    }
  } catch {
    return {
      ok: false,
      message: tr(
        'Could not reach the server. Check your connection and try again.',
      ),
    }
  }
}

/** Administrators only (the server checks; a non-admin gets 403). Counters and timings, never keys or conversations. */
export async function getAiDiagnostics() {
  const { url } = endpoint()
  if (!url) return null
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) return null
  try {
    const res = await fetch(`${url}?diagnostics=1`, { headers: { Authorization: `Bearer ${token}` } })
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}


/** Sends a WhatsApp-style MediaRecorder audio file to the authenticated server transcription endpoint. */
export async function transcribeAiAudio(file) {
  const { url } = endpoint()
  if (!url) throw new AiUnavailableError(notSetUp())
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new AiError(aiErrorMessage('unauthorized'))
  const transcribeUrl = url.replace(/\/ai-chat\/?$/, '/ai-transcribe')
  let res
  try {
    res = await fetch(transcribeUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    })
  } catch {
    throw new AiUnavailableError(tr('Could not reach the server. Check your connection and try again.'))
  }
  let body = null
  try { body = await res.json() } catch { /* non-JSON server response */ }
  if (!res.ok) {
    const messages = {
      unsupported_audio: 'This recording format is not supported. Please record again.',
      transcription_unavailable: 'Voice transcription is temporarily unavailable. Please try again.',
      empty_transcript: 'I could not hear clear speech. Please try recording again.',
      too_large: 'That recording is larger than 5 MB.',
      ai_disabled: 'AI is turned off in your settings.',
    }
    throw new AiError(tr(messages[body?.error] || aiErrorMessage(body?.error)))
  }
  const transcript = typeof body?.transcript === 'string' ? body.transcript.trim() : ''
  if (!transcript) throw new AiError(tr('I could not hear clear speech. Please try recording again.'))
  return { transcript }
}

/** Generates assistant speech on the server and returns a local WAV object URL. */
export async function generateAiVoice(text) {
  const { url } = endpoint()
  if (!url) throw new AiUnavailableError(notSetUp())

  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token

  if (!token) throw new AiError(aiErrorMessage('unauthorized'))

  const voiceUrl = url.replace(/\/ai-chat\/?$/, '/ai-voice')

  let response
  try {
    response = await fetch(voiceUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text }),
    })
  } catch {
    throw new AiUnavailableError(
      tr('Could not reach the server. Check your connection and try again.'),
    )
  }

  if (!response.ok) {
    let body = null
    try { body = await response.json() } catch {}

    const messages = {
      voice_unavailable: 'AI voice is temporarily unavailable. Your text reply is still available.',
      rate_limited: 'The AI usage limit has been reached. Please try again later.',
      ai_disabled: 'AI is turned off in your settings.',
    }

    throw new AiError(tr(messages[body?.error] || 'AI voice could not be generated.'))
  }

  const blob = await response.blob()

  if (!blob.size || !blob.type.includes('audio')) {
    throw new AiError(tr('AI voice returned an invalid audio file.'))
  }

  return URL.createObjectURL(blob)
}
