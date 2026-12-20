import { useCallback, useEffect, useRef, useState } from 'react'
import { History, MessageSquarePlus, Pencil, Send, Sparkles, Trash2, Mic, Volume2, VolumeX, ShieldCheck } from 'lucide-react'
import PageHeader from '../components/ui/PageHeader'
import Button from '../components/ui/Button'
import Modal from '../components/ui/Modal'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import ErrorState from '../components/ui/ErrorState'
import Spinner from '../components/ui/Spinner'
import AiActionCard from '../components/ai/AiActionCard'
import AiContextSelector from '../components/ai/AiContextSelector'
import VoiceRecorder from '../components/voice/VoiceRecorder'
import VoicePlayer from '../components/voice/VoicePlayer'
import {
  AiError, AiNotConfiguredError, deleteConversation, getAiStatus, listActionRequests,
  listConversations, listMessages, renameConversation, sendToAssistant, transcribeAiAudio, generateAiVoice,
} from '../services/aiClient'
import { friendlyError } from '../utils/format'
import { getLang, localeOf, tr } from '../i18n'
import { getJarvisLaunchableApps, launchJarvisApp } from '../native/jarvisAppControl'

// Questions that the assistant answers from the user's own data (it never sees anything else).
const SUGGESTED = [
  'What do I need to do today?',
  'How much did I spend this month?',
  'What are my biggest expenses?',
  'Which goal is falling behind?',
  'Plan my day.',
  'What should I prioritize?',
  'How can I reduce my expenses?',
  'Analyze my progress this week.',
]

function ConversationList({ items, activeId, onSelect, onNew, onRename, onDelete }) {
  return (
    <div>
      <Button onClick={onNew} className="mb-3 w-full"><MessageSquarePlus size={18} aria-hidden="true" /> {tr('New conversation')}</Button>
      {items.length === 0 ? (
        <p className="py-4 text-center text-sm text-slate-500 dark:text-slate-400">{tr('No conversations yet.')}</p>
      ) : (
        <ul className="space-y-1">
          {items.map((c) => (
            <li key={c.id} className={`flex items-center rounded-xl ${c.id === activeId ? 'bg-brand-100 dark:bg-brand-500/20' : ''}`}>
              <button type="button" onClick={() => onSelect(c)} className="min-h-[48px] min-w-0 flex-1 truncate px-3 text-left text-sm font-medium">
                {c.title}
              </button>
              <button type="button" className="icon-btn" onClick={() => onRename(c)} aria-label={`Rename ${c.title}`}><Pencil size={16} /></button>
              <button type="button" className="icon-btn hover:!text-red-600" onClick={() => onDelete(c)} aria-label={`Delete ${c.title}`}><Trash2 size={16} /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default function AiAssistant() {
  const [status, setStatus] = useState(null) // { reachable, configured }
  const [conversations, setConversations] = useState([])
  const [active, setActive] = useState(null) // conversation row or null (= new)
  const [messages, setMessages] = useState([])
  const [actions, setActions] = useState([])
  const [loadingConv, setLoadingConv] = useState(false)
  const [input, setInput] = useState('')
  const [personalDataOpen, setPersonalDataOpen] = useState(false)
  const [contextCategories, setContextCategories] = useState([])
  const [listening, setListening] = useState(false)
  const [speechError, setSpeechError] = useState(null)
  const [transcribing, setTranscribing] = useState(false)
  const [voiceOutput, setVoiceOutput] = useState(true)
  const recognitionRef = useRef(null)
  const voiceOutputRef = useRef(true)
  const audioUrlsRef = useRef([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [failedMessage, setFailedMessage] = useState('')
  const [listError, setListError] = useState(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [renaming, setRenaming] = useState(null)
  const [renameValue, setRenameValue] = useState('')
  const [toDelete, setToDelete] = useState(null)
  const [appPanelOpen, setAppPanelOpen] = useState(false)
  const [launchableApps, setLaunchableApps] = useState([])
  const [appsLoading, setAppsLoading] = useState(false)
  const [appsError, setAppsError] = useState('')
  const [appSearch, setAppSearch] = useState('')
  const [appToLaunch, setAppToLaunch] = useState(null)
  const [appLaunching, setAppLaunching] = useState(false)
  const endRef = useRef(null)

  const isNativePlatform = () => window.Capacitor?.isNativePlatform?.() === true

  const startVoiceInput = async () => {
    setSpeechError(null)

    if (listening) {
      try {
        if (isNativePlatform()) {
          const { SpeechRecognition } = await import('@capacitor-community/speech-recognition')
          await SpeechRecognition.stop()
        } else {
          recognitionRef.current?.stop()
        }
      } catch {}
      setListening(false)
      return
    }

    if (isNativePlatform()) {
      try {
        const { SpeechRecognition } = await import('@capacitor-community/speech-recognition')
        const { available } = await SpeechRecognition.available()

        if (!available) {
          setSpeechError(tr('Voice input is not supported on this browser.'))
          return
        }

        let permission = await SpeechRecognition.checkPermissions()

        if (permission.speechRecognition !== 'granted') {
          permission = await SpeechRecognition.requestPermissions()
        }

        if (permission.speechRecognition !== 'granted') {
          setSpeechError(tr('Microphone permission was denied.'))
          return
        }

        setListening(true)

        const result = await SpeechRecognition.start({
          language: localeOf(getLang()),
          maxResults: 1,
          prompt: tr('Speak'),
          popup: true,
          partialResults: false,
        })

        const transcript = result.matches?.[0]?.trim()

        if (transcript) {
          setInput((current) => current ? `${current} ${transcript}` : transcript)
        } else {
          setSpeechError(tr('Voice input could not be completed. Please try again.'))
        }
      } catch {
        setSpeechError(tr('Voice input could not be completed. Please try again.'))
      } finally {
        setListening(false)
      }
      return
    }

    const WebSpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition

    if (!WebSpeechRecognition) {
      setSpeechError(tr('Voice input is not supported on this browser.'))
      return
    }

    try {
      const recognition = new WebSpeechRecognition()
      recognition.lang = localeOf(getLang())
      recognition.continuous = false
      recognition.interimResults = false
      recognition.maxAlternatives = 1

      recognition.onstart = () => setListening(true)

      recognition.onresult = (event) => {
        const transcript = Array.from(event.results)
          .map((result) => result[0]?.transcript || '')
          .join(' ')
          .trim()

        if (transcript) {
          setInput((current) => current ? `${current} ${transcript}` : transcript)
        }
      }

      recognition.onerror = (event) => {
        setSpeechError(
          event.error === 'not-allowed'
            ? tr('Microphone permission was denied.')
            : tr('Voice input could not be completed. Please try again.')
        )
      }

      recognition.onend = () => {
        setListening(false)
        recognitionRef.current = null
      }

      recognitionRef.current = recognition
      recognition.start()
    } catch {
      recognitionRef.current = null
      setListening(false)
      setSpeechError(tr('Could not start the microphone. Please try again.'))
    }
  }

  const createReplyAudio = async (text) => {
    if (!voiceOutputRef.current || !text?.trim()) return null

    try {
      const url = await generateAiVoice(text)
      audioUrlsRef.current.push(url)
      return url
    } catch {
      setSpeechError(tr('AI voice could not be generated. Your text reply is still available.'))
      return null
    }
  }

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop()

      if (isNativePlatform()) {
        import('@capacitor-community/speech-recognition')
          .then(({ SpeechRecognition }) => SpeechRecognition.stop().catch(() => {}))
          .catch(() => {})
      }

      audioUrlsRef.current.forEach((url) => URL.revokeObjectURL(url))
      audioUrlsRef.current = []
    }
  }, [])

  useEffect(() => {
    voiceOutputRef.current = voiceOutput
  }, [voiceOutput])

  const loadConversations = useCallback(async () => {
    try {
      setConversations(await listConversations())
      setListError(null)
    } catch (e) {
      setListError(friendlyError(e))
    }
  }, [])

  useEffect(() => {
    getAiStatus().then(setStatus)
    loadConversations()
  }, [loadConversations])

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [messages, actions, busy])

  const openConversation = async (conv) => {
    setActive(conv)
    setHistoryOpen(false)
    setError(null)
    setLoadingConv(true)
    try {
      const [m, a] = await Promise.all([listMessages(conv.id), listActionRequests(conv.id)])
      setMessages(m)
      setActions(a)
    } catch (e) {
      setError(friendlyError(e))
    } finally {
      setLoadingConv(false)
    }
  }

  const startNew = () => {
    setActive(null)
    setMessages([])
    setActions([])
    setError(null)
    setHistoryOpen(false)
  }

  const send = async (text) => {
    const message = text.trim()
    if (!message || busy) return
    setInput('')
    setError(null)
    setFailedMessage('')
    setBusy(true)
    setMessages((m) => [...m, { id: `tmp-${Date.now()}`, role: 'user', content: message }])
    try {
      const res = await sendToAssistant({ conversationId: active?.id, message, mode: 'chat', contextCategories })
      const replyId = `reply-${Date.now()}`
      setMessages((m) => [...m, {
        id: replyId,
        role: 'assistant',
        content: res.reply,
        via: res.fallback_used ? res.provider : null,
      }])

      if (voiceOutputRef.current) {
        const audioUrl = await createReplyAudio(res.reply)
        if (audioUrl) {
          setMessages((m) => m.map((item) =>
            item.id === replyId ? { ...item, audioUrl } : item
          ))
        }
      }

      setActions((a) => [...a, ...(res.actions || [])])
      if (!active) setActive({ id: res.conversation_id, title: message.slice(0, 60) })
      loadConversations()
    } catch (e) {
      setMessages((m) => m.slice(0, -1))
      setInput(message)
      setFailedMessage(message)
      if (e instanceof AiNotConfiguredError) setStatus({ reachable: true, configured: false })
      else setError(e instanceof AiError ? e.message : friendlyError(e))
    } finally {
      setBusy(false)
    }
  }

  const sendVoiceRecording = async ({ file }) => {
    setSpeechError(null)
    setTranscribing(true)
    try {
      const { transcript } = await transcribeAiAudio(file)
      await send(transcript)
    } catch (e) {
      setSpeechError(e instanceof Error ? e.message : tr('Voice transcription could not be completed. Please try again.'))
    } finally {
      setTranscribing(false)
    }
  }

  const doRename = async (e) => {
    e.preventDefault()
    try {
      await renameConversation(renaming.id, renameValue)
      if (active?.id === renaming.id) setActive({ ...active, title: renameValue.trim() || 'New conversation' })
      setRenaming(null)
      loadConversations()
    } catch (err) {
      setListError(friendlyError(err))
      setRenaming(null)
    }
  }

  const doDelete = async () => {
    await deleteConversation(toDelete.id)
    if (active?.id === toDelete.id) startNew()
    loadConversations()
  }

  const loadLaunchableApps = async () => {
    setAppsLoading(true)
    setAppsError('')
    try {
      const apps = await getJarvisLaunchableApps()
      setLaunchableApps(apps)
      if (apps.length === 0) setAppsError('No launchable apps were found.')
    } catch (e) {
      setAppsError(e instanceof Error ? e.message : tr('Could not load installed apps.'))
    } finally {
      setAppsLoading(false)
    }
  }

  const confirmLaunchApp = async () => {
    if (!appToLaunch || appLaunching) return
    setAppLaunching(true)
    setAppsError('')
    try {
      await launchJarvisApp(appToLaunch.packageName)
      setAppToLaunch(null)
    } catch (e) {
      setAppsError(e instanceof Error ? e.message : tr('Could not open this app.'))
    } finally {
      setAppLaunching(false)
    }
  }

  const filteredLaunchableApps = launchableApps.filter((app) =>
    app.name.toLowerCase().includes(appSearch.trim().toLowerCase())
  )

  const notConfigured = status && status.reachable && !status.configured
  const unreachable = status && !status.reachable

  const list = (
    <ConversationList
      items={conversations} activeId={active?.id} onSelect={openConversation} onNew={startNew}
      onRename={(c) => { setRenaming(c); setRenameValue(c.title) }} onDelete={setToDelete}
    />
  )

  return (
    <div className="premium-page premium-ai-page md:flex md:gap-6">
      <aside className="premium-ai-history hidden w-64 shrink-0 md:block" aria-label={tr('Conversations')}>{list}</aside>

      <div className="premium-ai-workspace jarvis-workspace flex min-h-[calc(100dvh-11rem)] min-w-0 flex-1 flex-col md:min-h-[calc(100dvh-8rem)]">
        <PageHeader
          title={tr('AI Assistant')}
          subtitle={active ? active.title : 'Answers can use personal data you choose to share.'}
          action={
            <div className="flex items-center gap-1 md:hidden">
              <button type="button" className="icon-btn" onClick={() => setHistoryOpen(true)} aria-label={tr('Conversation history')}><History size={20} /></button>
              <button type="button" className="icon-btn" onClick={startNew} aria-label={tr('New conversation')}><MessageSquarePlus size={20} /></button>
            </div>
          }
        />

        {notConfigured && (
          <p role="status" className="mb-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            {tr('AI Assistant is not configured yet. Your conversations are saved, but answers need an AI provider set up on the server (see the README). Everything else in the app works without it.')}
          </p>
        )}
        {unreachable && (
          <p role="status" className="mb-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            {tr('The AI service could not be reached. When running locally, start the app with')} <code>vercel dev</code>.
          </p>
        )}
        {listError && <div className="mb-4"><ErrorState message={listError} compact /></div>}

        <div className="mb-3 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => setPersonalDataOpen(true)}
            className="btn btn-secondary inline-flex min-h-[40px] items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold"
          >
            <ShieldCheck size={16} />
            {tr('Personal data & privacy')}
          </button>
          <button
            type="button"
            onClick={() => {
              const next = !appPanelOpen
              setAppPanelOpen(next)
              if (next && launchableApps.length === 0) loadLaunchableApps()
            }}
            className="btn btn-secondary inline-flex min-h-[40px] items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold"
          >
            <Sparkles size={16} />
            {appPanelOpen ? tr('Close apps') : tr('Open apps')}
          </button>
        </div>

        {appPanelOpen && (
          <section className="mb-4 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-700 dark:bg-slate-900" aria-label={tr("App launcher")}>
            <div className="mb-3 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold">{tr("Android apps")}</h3>
                <p className="text-xs text-slate-500">{tr("Choose an app. JARVIS will ask before opening it.")}</p>
              </div>
              <button type="button" className="text-xs font-semibold text-brand-600" onClick={loadLaunchableApps} disabled={appsLoading}>
                {tr('Refresh')}
              </button>
            </div>

            <input
              type="search"
              value={appSearch}
              onChange={(e) => setAppSearch(e.target.value)}
              placeholder={tr("Search installed apps…")}
              aria-label={tr("Search installed apps")}
              className="input mb-3 min-h-[42px] w-full rounded-xl"
            />

            {appsLoading && <p role="status" className="text-sm text-slate-500">{tr("Loading installed apps…")}</p>}
            {appsError && <p role="status" className="mb-2 text-sm text-amber-700 dark:text-amber-300">{appsError}</p>}

            {!appsLoading && filteredLaunchableApps.length > 0 && (
              <div className="grid max-h-56 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
                {filteredLaunchableApps.map((app) => (
                  <button
                    key={app.packageName}
                    type="button"
                    onClick={() => setAppToLaunch(app)}
                    className="min-h-[44px] rounded-xl border border-slate-200 px-3 py-2 text-left text-sm font-medium hover:border-brand-400 hover:bg-brand-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    {app.name}
                  </button>
                ))}
              </div>
            )}

            {appToLaunch && (
              <div className="mt-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-800">
                <p className="text-sm">{tr("Open")} <strong>{appToLaunch.name}</strong>?</p>
                <div className="mt-3 flex gap-2">
                  <button type="button" className="btn btn-secondary min-h-[40px] flex-1" onClick={() => setAppToLaunch(null)} disabled={appLaunching}>
                    {tr('Cancel')}
                  </button>
                  <button type="button" className="btn btn-primary min-h-[40px] flex-1" onClick={confirmLaunchApp} disabled={appLaunching}>
                    {appLaunching ? tr('Opening…') : tr('Confirm & open')}
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        <div className="jarvis-conversation flex-1 space-y-4 rounded-3xl px-2 py-3 sm:px-4" aria-live="polite">
          {loadingConv ? (
            <Spinner />
          ) : messages.length === 0 ? (
            <div className="jarvis-welcome mx-auto w-full max-w-3xl rounded-3xl border px-4 py-8 text-center shadow-sm sm:px-6 sm:py-10">
              <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-brand-100 text-brand-700 dark:bg-brand-500/20 dark:text-brand-200">
                <Sparkles size={26} aria-hidden="true" />
              </div>
              <p className="text-xl font-semibold">{tr('How can I help you today?')}</p>
              <p className="mx-auto mt-1 max-w-sm text-sm text-slate-500 dark:text-slate-400">
                {tr('Choose which personal data categories to share. Changes are only made after you confirm them.')}
              </p>
              <div className="mx-auto mt-5 grid w-full max-w-2xl grid-cols-2 gap-2 text-left">
                {SUGGESTED.map((p) => (
                  <button key={p} type="button" disabled={busy || notConfigured} onClick={() => send(p)} className="btn btn-secondary min-h-[42px] justify-start whitespace-normal rounded-xl px-2.5 py-2 text-left text-xs !font-medium leading-snug transition-colors hover:border-brand-400 hover:bg-brand-50 dark:hover:bg-brand-500/10">
                    {p}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => (
              <div key={m.id} className={`flex gap-2 ${m.role === 'user' ? 'justify-end' : 'items-start justify-start'}`}>
                {m.role !== 'user' && <span className="jarvis-avatar mt-1" aria-label={tr('Ntinginya AI')}><Sparkles size={14} aria-hidden="true" /></span>}
                <div className="flex min-w-0 max-w-[88%] flex-col">
                  <div className={`jarvis-bubble max-w-full whitespace-pre-line rounded-2xl px-4 py-3 text-sm leading-relaxed sm:text-base ${
                    m.role === 'user' ? 'jarvis-user-bubble' : 'jarvis-ai-bubble'
                  }`}>
                    {m.content}
                  </div>
                  {m.via && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{tr('Answered by {name} because the first AI service was unavailable.', { name: m.via === 'openrouter' ? 'OpenRouter' : 'Gemini' })}</p>}
                  {m.role === 'assistant' && m.audioUrl && voiceOutput && (
                    <div className="mt-2 w-full">
                      <VoicePlayer src={m.audioUrl} light label={tr('AI-generated voice reply')} />
                    </div>
                  )}
                </div>
              </div>
            ))
          )}

          {actions.length > 0 && (
            <div className="space-y-3 pt-2">
              <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">{tr('Proposed changes (nothing is saved until you confirm)')}</p>
              {actions.map((a) => <AiActionCard key={a.id} request={a} />)}
            </div>
          )}

          {busy && <div className="jarvis-thinking flex items-center gap-2 py-2" role="status">
            <span className="jarvis-thinking-orb"><Sparkles size={13} /></span>
            <span>{tr('Thinking...')}</span>
            <span className="jarvis-thinking-dots" aria-hidden="true"><i /><i /><i /></span>
          </div>}
          {error && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-300">
              <span className="min-w-0 flex-1">{error}</span>
              {failedMessage && !notConfigured && (
                <Button type="button" variant="secondary" disabled={busy} onClick={() => send(failedMessage)} className="shrink-0">
                  {tr('Retry')}
                </Button>
              )}
            </div>
          )}
          <p className="pt-2 text-xs text-slate-500 dark:text-slate-400">
            {tr('AI can make mistakes. Financial comments are general guidance, not professional financial advice.')}
          </p>
          <div ref={endRef} />
        </div>

        <div className="premium-ai-composer jarvis-composer sticky bottom-20 mt-4 space-y-3 rounded-3xl border p-3 md:bottom-4">
          <div className="premium-ai-controls flex flex-wrap items-center gap-2">
            <VoiceRecorder onSend={sendVoiceRecording} disabled={busy || transcribing || notConfigured} />

            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setVoiceOutput((enabled) => {
                voiceOutputRef.current = !enabled
                return !enabled
              })}
              aria-pressed={voiceOutput}
            >
              {voiceOutput
                ? <Volume2 size={18} aria-hidden="true" />
                : <VolumeX size={18} aria-hidden="true" />}
              {voiceOutput ? tr('Voice output on') : tr('Voice output off')}
            </button>
          </div>

          {transcribing && <p role="status" className="text-sm text-slate-500">{tr('Transcribing your recording…')}</p>}

          {speechError && (
            <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
              {speechError}
            </p>
          )}

          <form onSubmit={(e) => { e.preventDefault(); send(input) }} className="flex min-w-0 gap-2">
            <label htmlFor="ai-input" className="sr-only">{tr('Message')}</label>
            <textarea id="ai-input" className="input min-h-[48px] min-w-0 flex-1 resize-y rounded-2xl py-3" placeholder={tr('Ask about your day, money or goals')} maxLength={4000} rows={1} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                if (input.trim() && !busy && !notConfigured) send(input)
              }
            }} />
            <Button type="submit" disabled={!input.trim() || busy || notConfigured} aria-label={tr('Send')} className="!px-4"><Send size={20} aria-hidden="true" /></Button>
          </form>
        </div>
      </div>

      {personalDataOpen && (
        <Modal title={tr('Personal data & privacy')} onClose={() => setPersonalDataOpen(false)}>
          <div className="space-y-3">
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {tr('Choose which personal data categories to share. Changes are only made after you confirm them.')}
            </p>
            <AiContextSelector
              categories={contextCategories}
              onChange={setContextCategories}
            />
          </div>
        </Modal>
      )}
      {historyOpen && <Modal title={tr('Conversations')} onClose={() => setHistoryOpen(false)}>{list}</Modal>}

      {renaming && (
        <Modal title={tr('Rename conversation')} onClose={() => setRenaming(null)}>
          <form onSubmit={doRename} className="space-y-4">
            <div>
              <label htmlFor="conv-title" className="label">{tr('Title')}</label>
              <input id="conv-title" className="input" value={renameValue} maxLength={120} onChange={(e) => setRenameValue(e.target.value)} autoFocus />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Button variant="secondary" onClick={() => setRenaming(null)}>{tr('Cancel')}</Button>
              <Button type="submit">{tr('Save')}</Button>
            </div>
          </form>
        </Modal>
      )}

      {toDelete && (
        <ConfirmDialog
          title={tr('Delete conversation?')} message={`"${toDelete.title}" and its messages will be permanently deleted.`}
          onConfirm={doDelete} onClose={() => setToDelete(null)}
        />
      )}
    </div>
  )
}
