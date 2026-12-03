"use client"

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react"
import type { BoopFaceAction } from "boopface"
import type { DebateMessage, Message } from "@/lib/debate"
import { getVisibleDebateTurns } from "@/lib/debate-navigation"
import { formatModeration, isModeration, type Moderation } from "@/lib/chat"
import { buildDebateStart, buildDebateTurnPrompt } from "@/lib/debate-prompt"
import { DEBATE_EXPRESSIONS, isModeratorTurn, type DebateExpression, type ModeratorTurn } from "@/lib/debate-expression"
import {
  buildPersonalityInstructions,
  DEFAULT_PERSONALITY_PRESET,
  getPersonalityPreset,
  PERSONALITY_PRESETS,
} from "@/lib/personalities"
import { streamDebateTurn } from "@/lib/stream-reply"
import { findBrowserModel, requestBrowserModeration } from "@/lib/ollama-browser"
import { BoopFaceAvatar } from "@/components/boopface-avatar"

type AvatarActor = "openai" | "mistral" | "deepseek"
type AvatarState = { action: BoopFaceAction; label: string; playbackKey: number }

const AVATAR_COLORS = {
  openai: "#258fe6",
  mistral: "#e38630",
  deepseek: "#835bc9",
} as const
const AVATAR_NAMES = { openai: "OpenAI", mistral: "Mistral", deepseek: "DeepSeek" } as const
const EXPRESSION_LABELS: Record<DebateExpression, string> = {
  idle: "Reposo",
  bored: "Aburrido",
  "waiting-spin": "Espera · giro",
  "waiting-wrap": "Espera · vuelta",
  "waiting-wave": "Espera · ola",
  input: "Escribiendo",
  affirm: "Asentir",
  success: "Éxito",
  failure: "Fallo",
  wary: "Recelo",
  inspect: "Inspeccionar",
  observe: "Observar",
  think: "Pensar",
  ponder: "Reflexionar",
  bow: "Reverencia",
  angry: "Enfadado",
  refuse: "Rechazar",
  shake: "Negar",
  surprise: "Sorpresa",
  love: "Amor",
  wink: "Guiño",
  smug: "Presumido",
  bounce: "Rebotar",
  "smug-bounce": "Rebotar presumido",
  dizzy: "Mareado",
  random: "Aleatorio",
  sleep: "Dormir",
  wake: "Despertar",
}

function initialAvatars(): Record<AvatarActor, AvatarState> {
  return {
    openai: { action: "idle", label: "En espera", playbackKey: 0 },
    mistral: { action: "idle", label: "En espera", playbackKey: 0 },
    deepseek: { action: "idle", label: "En espera", playbackKey: 0 },
  }
}

function Answer({ speaker, content }: { speaker: string; content: string }) {
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const contentId = useId()

  useEffect(() => {
    const element = contentRef.current
    if (!element || expanded) return

    const measure = () => setOverflowing(element.scrollHeight > element.clientHeight + 1)
    const frame = requestAnimationFrame(measure)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [content, expanded])

  return (
    <div className="chat-message chat-message-assistant">
      <div
        id={contentId}
        ref={contentRef}
        className={`chat-answer-content${expanded ? " chat-answer-content-expanded" : ""}`}
      >
        <strong>{speaker}:</strong>{" "}{content}
      </div>
      {(overflowing || expanded) && (
        <button
          className="chat-answer-toggle"
          type="button"
          aria-expanded={expanded}
          aria-controls={contentId}
          aria-label={`${expanded ? "Ver menos" : "Ver más"} de ${speaker}`}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Ver menos" : "Ver más"}
        </button>
      )}
    </div>
  )
}

function getTurnMetadata(message: DebateMessage) {
  const speaker = message.provider === "openai" || message.provider === "mistral" || message.provider === "deepseek"
    ? AVATAR_NAMES[message.provider]
    : "IA"
  const personality = message.personalidad === "moderadora"
    ? "Moderadora"
    : message.personalidad
      ? getPersonalityPreset(message.personalidad).label
      : "Personalidad no especificada"

  return `${speaker} · ${personality}`
}

type ModerationSource = { debateId: string; browserModel: string | null }

async function checkModerator(signal: AbortSignal): Promise<ModerationSource> {
  let serverError: string
  try {
    const response = await fetch("/api/debate/moderator", { signal })
    const data: unknown = await response.json()
    if (response.ok) {
      if (typeof data !== "object" || data === null || !("debateId" in data) || typeof data.debateId !== "string") {
        throw new Error("El servidor no devolvió el identificador del debate.")
      }
      return { debateId: data.debateId, browserModel: null }
    }
    serverError = typeof data === "object" && data !== null &&
      "error" in data && typeof data.error === "string" ? data.error : `Error HTTP ${response.status}.`
  } catch (error) {
    if (signal.aborted) throw error
    serverError = error instanceof TypeError
      ? "No se pudo conectar con el servidor para comprobar Ollama."
      : error instanceof Error ? error.message : "Error desconocido."
  }
  try {
    return { debateId: crypto.randomUUID(), browserModel: await findBrowserModel(signal) }
  } catch (error) {
    if (signal.aborted) throw error
    throw new Error(`${serverError} Alternativa con el Ollama de este ordenador: ${error instanceof Error ? error.message : "Error desconocido."}`)
  }
}

async function requestConclusion(
  transcript: DebateMessage[],
  source: ModerationSource,
  signal: AbortSignal
): Promise<{ moderation: Moderation; turno: ModeratorTurn }> {
  let response: Response
  try {
    const body = source.browserModel
      ? { response: await requestBrowserModeration(transcript, source.browserModel, signal) }
      : { messages: transcript }
    response = await fetch("/api/debate/moderator", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debate-Id": source.debateId },
      body: JSON.stringify(body),
      signal,
    })
  } catch (error) {
    if (signal.aborted || !(error instanceof TypeError)) throw error
    throw new Error("No se pudo conectar con /api/debate/moderator.")
  }
  const data: unknown = await response.json()
  if (!response.ok) {
    throw new Error(typeof data === "object" && data !== null &&
      "error" in data && typeof data.error === "string" ? data.error : `Error HTTP ${response.status}.`)
  }
  if (typeof data !== "object" || data === null || !("moderation" in data) || !isModeration(data.moderation) ||
      !("turno" in data) || !isModeratorTurn(data.turno)) {
    throw new Error("La respuesta del moderador no es válida.")
  }
  return { moderation: data.moderation, turno: data.turno }
}

export default function Page() {
  const [messages, setMessages] = useState<DebateMessage[]>([])
  const [moderation, setModeration] = useState<Moderation | null>(null)
  const [moderatorTurn, setModeratorTurn] = useState<ModeratorTurn | null>(null)
  const [retryModeration, setRetryModeration] = useState<{ transcript: DebateMessage[]; source: ModerationSource } | null>(null)
  const [sampleMode, setSampleMode] = useState(false)
  const [debateId, setDebateId] = useState(0)
  const [selectedDebateTurn, setSelectedDebateTurn] = useState(1)
  const [participantFilters, setParticipantFilters] = useState({
    openai: true,
    mistral: true,
    deepseek: true,
  })
  const [input, setInput] = useState("")
  const [openaiPersonality, setOpenaiPersonality] = useState(DEFAULT_PERSONALITY_PRESET)
  const [mistralPersonality, setMistralPersonality] = useState(DEFAULT_PERSONALITY_PRESET)
  const [openaiProfile, setOpenaiProfile] = useState(() => buildPersonalityInstructions(DEFAULT_PERSONALITY_PRESET))
  const [mistralProfile, setMistralProfile] = useState(() => buildPersonalityInstructions(DEFAULT_PERSONALITY_PRESET))
  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState("")
  const [error, setError] = useState("")
  const [avatars, setAvatars] = useState(initialAvatars)
  const controllerRef = useRef<AbortController | null>(null)
  const messagesRef = useRef<HTMLDivElement>(null)
  const followMessagesRef = useRef(true)
  const followTurnsRef = useRef(true)
  const displayedTurnRef = useRef<string | null>(null)

  useEffect(() => () => controllerRef.current?.abort(), [])

  const updateAvatar = useCallback((actor: AvatarActor, action: BoopFaceAction, label: string) => {
    setAvatars((previous) => ({
      ...previous,
      [actor]: { action, label, playbackKey: previous[actor].playbackKey + 1 },
    }))
  }, [])

  const playTurn = useCallback((key: string, actor: AvatarActor, expression: DebateExpression) => {
    displayedTurnRef.current = key
    updateAvatar(actor, expression, `Expresión: ${expression}`)
  }, [updateAvatar])

  const stopBusyAvatar = useCallback((actor: AvatarActor) => {
    setAvatars((previous) => {
      if (previous[actor].action !== "speaking" && previous[actor].action !== "waiting") return previous
      return {
        ...previous,
        [actor]: { action: "idle", label: "En espera", playbackKey: previous[actor].playbackKey + 1 },
      }
    })
  }, [])

  const replayVisibleTurn = useCallback((element: HTMLDivElement) => {
    const viewport = element.getBoundingClientRect()
    const center = (viewport.top + viewport.bottom) / 2
    const visible = Array.from(element.querySelectorAll<HTMLElement>("[data-replay-turn]"))
      .map((node) => ({ node, rect: node.getBoundingClientRect() }))
      .filter(({ rect }) => rect.bottom > viewport.top && rect.top < viewport.bottom)
      .filter(({ node }) => {
        const index = node.dataset.replayTurn
        if (index === "moderator") return moderatorTurn !== null
        const message = messages[Number(index)]
        return message?.role === "assistant" && Boolean(message.expresion)
      })
    if (!followMessagesRef.current && element.scrollTop > 1 &&
        element.scrollHeight - element.scrollTop - element.clientHeight > 1) {
      visible.sort((a, b) =>
        Math.abs((a.rect.top + a.rect.bottom) / 2 - center) -
        Math.abs((b.rect.top + b.rect.bottom) / 2 - center)
      )
    }
    const atBottom = element.scrollTop > 1 && element.scrollHeight - element.scrollTop - element.clientHeight <= 1
    const selected = followMessagesRef.current || atBottom ? visible[visible.length - 1] : visible[0]
    if (!selected) return
    const index = selected.node.dataset.replayTurn
    const key = `${debateId}-${index}`
    if (displayedTurnRef.current === key) return

    if (index === "moderator" && moderatorTurn) {
      playTurn(key, "deepseek", moderatorTurn.expresion)
      return
    }
    const message = messages[Number(index)]
    if (message?.role === "assistant" && message.expresion &&
        (message.provider === "openai" || message.provider === "mistral" || message.provider === "deepseek")) {
      playTurn(key, message.provider, message.expresion)
    }
  }, [debateId, messages, moderatorTurn, playTurn])

  useEffect(() => {
    const element = messagesRef.current
    if (!element) return
    if (followMessagesRef.current) element.scrollTop = element.scrollHeight
    replayVisibleTurn(element)
  }, [messages, moderation, replayVisibleTurn])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const content = input.trim()
    const profiles = {
      openai: openaiProfile.trim(),
      mistral: mistralProfile.trim(),
    }
    if (loading) return

    if (!content) {
      setError("Introduce un tema para debatir.")
      return
    }

    if (!profiles.openai || !profiles.mistral) return

    setLoading(true)
    setStatus("Preparando el debate...")
    setError("")
    setSampleMode(false)
    setSelectedDebateTurn(1)
    setParticipantFilters({ openai: true, mistral: true, deepseek: true })
    followTurnsRef.current = true
    setAvatars(initialAvatars())
    const controller = new AbortController()
    controllerRef.current = controller
    const start = buildDebateStart(content)
    const history: Message[] = [{ role: "user", content: start.initialPrompt }]
    const transcript: DebateMessage[] = [{ role: "user", content: start.transcriptTopic }]
    let pendingMessage: { index: number; placeholder: string } | null = null
    let currentActor: AvatarActor = "deepseek"
    let phase = "la comprobación de Ollama"
    followMessagesRef.current = true
    displayedTurnRef.current = null
    setDebateId((previous) => previous + 1)
    setMessages([...transcript])
    setModeration(null)
    setModeratorTurn(null)
    setRetryModeration(null)

    try {
      setStatus("Comprobando Ollama...")
      updateAvatar("deepseek", "waiting", "Comprobando Ollama")
      const moderationSource = await checkModerator(controller.signal)
      const serverDebateId = moderationSource.debateId
      stopBusyAvatar("deepseek")
      for (let turn = 0; turn < 5; turn++) {
        const provider = turn % 2 === 0 ? "openai" : "mistral"
        const name = provider === "openai" ? "OpenAI" : "Mistral"
        currentActor = provider
        phase = `el turno ${turn + 1} de ${name}`
        setStatus(`Generando respuesta de ${name} (${turn + 1} de 5)...`)
        updateAvatar(provider, "waiting", `Esperando la respuesta de ${name}`)
        const index = transcript.length
        const placeholder = `[${name}] `
        let reply = ""
        let startedReply = false
        let completedTurn = null
        pendingMessage = { index, placeholder }
        setMessages((previous) => [...previous, {
          role: "assistant",
          content: placeholder,
          provider,
          personalidad: provider === "openai" ? openaiPersonality : mistralPersonality,
        }])

        for await (const event of streamDebateTurn(
          provider,
          provider === "openai" ? openaiPersonality : mistralPersonality,
          content,
          history,
          profiles[provider],
          controller.signal,
          serverDebateId
        )) {
          if (event.tipo === "turno") {
            completedTurn = event.turno
            continue
          }
          if (!startedReply) {
            startedReply = true
            if (followTurnsRef.current) setSelectedDebateTurn(turn + 1)
            updateAvatar(provider, "speaking", `${name} está respondiendo`)
          }
          reply += event.texto
          const current = reply
          setMessages((previous) => previous.map((message, i) =>
            i === index ? { ...message, content: `[${name}] ${current}` } : message
          ))
        }

        if (!completedTurn) throw new Error("El servidor no devolvió el turno completo.")
        const completedMessage: DebateMessage = {
          role: "assistant",
          content: `[${name}] ${completedTurn.texto}`,
          provider: completedTurn.modelo,
          personalidad: completedTurn.personalidad,
          expresion: completedTurn.expresion,
        }
        transcript.push(completedMessage)
        setMessages((previous) => previous.map((message, i) => i === index ? completedMessage : message))
        if (followMessagesRef.current) {
          playTurn(`${debateId + 1}-${index}`, provider, completedTurn.expresion)
        } else {
          stopBusyAvatar(provider)
        }
        history.push({ role: "assistant", content: `[${name}] ${reply}` })
        pendingMessage = null
        if (turn < 4) {
          history.push({
            role: "user",
            content: buildDebateTurnPrompt(content, name, reply),
          })
        }
      }

      currentActor = "deepseek"
      phase = "la moderación de DeepSeek mediante Ollama"
      setStatus("La moderadora DeepSeek está analizando el debate...")
      updateAvatar("deepseek", "waiting", "Analizando acuerdos y desacuerdos")
      setRetryModeration({ transcript: [...transcript], source: moderationSource })
      const data = await requestConclusion(transcript, moderationSource, controller.signal)
      setModeration(data.moderation)
      setModeratorTurn(data.turno)
      setRetryModeration(null)
      if (followMessagesRef.current) {
        playTurn(`${debateId + 1}-moderator`, "deepseek", data.turno.expresion)
      } else {
        stopBusyAvatar("deepseek")
      }
      if (!controller.signal.aborted) setInput("")
    } catch (error) {
      if (!controller.signal.aborted) {
        if (pendingMessage) {
          const pending = pendingMessage
          setMessages((previous) => previous.filter((_, index) => index !== pending.index))
        }
        setError(`Error en ${phase}: ${error instanceof Error ? error.message : "Error desconocido."}`)
        updateAvatar(currentActor, "failure", "Se produjo un error durante el debate")
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false)
        setStatus("")
      }
      if (controllerRef.current === controller) controllerRef.current = null
    }
  }

  async function handleRetryModeration() {
    if (loading || !retryModeration) return
    const controller = new AbortController()
    controllerRef.current = controller
    setLoading(true)
    setError("")
    setStatus("La moderadora DeepSeek está analizando el debate...")
    updateAvatar("deepseek", "waiting", "Analizando acuerdos y desacuerdos")
    try {
      const data = await requestConclusion(retryModeration.transcript, retryModeration.source, controller.signal)
      setModeration(data.moderation)
      setModeratorTurn(data.turno)
      setRetryModeration(null)
      if (followMessagesRef.current) {
        playTurn(`${debateId}-moderator`, "deepseek", data.turno.expresion)
      } else {
        stopBusyAvatar("deepseek")
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(`Error en la moderación de DeepSeek mediante Ollama: ${error instanceof Error ? error.message : "Error desconocido."}`)
        updateAvatar("deepseek", "failure", "Se produjo un error durante la moderación")
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false)
        setStatus("")
      }
      if (controllerRef.current === controller) controllerRef.current = null
    }
  }

  function showExpressionSample() {
    const actors: AvatarActor[] = ["openai", "mistral", "deepseek"]
    const sample: DebateMessage[] = [{ role: "user", content: "Demostración de los 28 estados de BoopFace." }]
    DEBATE_EXPRESSIONS.forEach((expresion, index) => {
      const provider = expresion === "sleep" || expresion === "wake" ? "deepseek" : actors[index % actors.length]
      sample.push({
        role: "assistant",
        provider,
        content: `Estado de prueba: ${expresion}`,
        expresion,
      })
    })
    setAvatars(initialAvatars())
    setError("")
    setStatus("")
    setModeration(null)
    setModeratorTurn(null)
    setRetryModeration(null)
    setSampleMode(true)
    displayedTurnRef.current = null
    followMessagesRef.current = false
    if (messagesRef.current) messagesRef.current.scrollTop = 0
    setDebateId((previous) => previous + 1)
    setMessages(sample)
  }

  function playSampleTurn(index: number) {
    const message = messages[index]
    if (message?.expresion &&
        (message.provider === "openai" || message.provider === "mistral" || message.provider === "deepseek")) {
      playTurn(`${debateId}-${index}`, message.provider, message.expresion)
    }
  }

  const openaiPersonalityDetails = getPersonalityPreset(openaiPersonality)
  const mistralPersonalityDetails = getPersonalityPreset(mistralPersonality)
  const debateTurns = getVisibleDebateTurns(messages, { openai: true, mistral: true })
  const visibleTurns = getVisibleDebateTurns(messages, participantFilters)
  const selectedVisibleIndex = Math.max(0, visibleTurns.findIndex(({ turnNumber }) => turnNumber === selectedDebateTurn))
  const activeTurn = visibleTurns[selectedVisibleIndex]
  const displayedMessages = sampleMode
    ? messages.map((message, index) => ({ message, index }))
    : [
        ...messages.map((message, index) => ({ message, index })).filter(({ message }) => message.role === "user"),
        ...(activeTurn ? [activeTurn] : []),
      ]

  useEffect(() => {
    if (sampleMode || !activeTurn?.message.expresion || !messagesRef.current) return
    replayVisibleTurn(messagesRef.current)
  }, [sampleMode, activeTurn?.index, activeTurn?.message.expresion, participantFilters.deepseek, replayVisibleTurn])

  return (
    <main className="chat-shell">
      <div className={`chat-card${messages.length === 0 ? " chat-card-empty" : ""}${loading ? " chat-card-debating" : ""}`}>
        <header className="chat-header">
          <div className="chat-heading">
            <h1>Debate entre OpenAI y Mistral</h1>
            <p>DeepSeek modera localmente mediante Ollama.</p>
          </div>
          <div className="chat-avatars" aria-label="Participantes y moderadora">
            {([
              { id: "openai", name: "OpenAI", color: AVATAR_COLORS.openai },
              { id: "mistral", name: "Mistral", color: AVATAR_COLORS.mistral },
              { id: "deepseek", name: "DeepSeek", color: AVATAR_COLORS.deepseek },
            ] as const).map(({ id, name, color }) => (
              <BoopFaceAvatar
                key={id}
                name={name}
                color={color}
                roleLabel={id === "deepseek" ? "Moderadora" : undefined}
                action={avatars[id].action}
                playbackKey={avatars[id].playbackKey}
                label={avatars[id].label}
              />
            ))}
          </div>
        </header>
        {moderation && moderatorTurn && participantFilters.deepseek && (
          <a className="chat-conclusion-link" href="#debate-conclusion">
            Ir a la conclusión de DeepSeek
          </a>
        )}
        <div
          ref={messagesRef}
          className="chat-messages"
          role="region"
          aria-label="Transcripción del debate"
          tabIndex={0}
          translate="no"
          onScroll={(event) => {
            const element = event.currentTarget
            followMessagesRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48
            replayVisibleTurn(element)
          }}
        >
          {messages.length > 0 ? (
            <>
              <div role="log" aria-label="Turnos del debate" aria-live="polite" aria-relevant="additions">
              {displayedMessages.map(({ message, index }) => (
                <section
                  className={message.role === "assistant" ? "chat-transcript-step chat-transcript-assistant" : "chat-transcript-step"}
                  key={`${debateId}-${index}`}
                  data-replay-turn={message.role === "assistant" ? index : undefined}
                  style={message.role === "assistant" && (message.provider === "openai" || message.provider === "mistral" || message.provider === "deepseek")
                    ? { borderLeftColor: AVATAR_COLORS[message.provider] }
                    : undefined}
                >
                  <p className="chat-turn-label">
                    <strong>{message.role === "user" ? "Tema del debate" : `Turno ${index} de ${sampleMode ? DEBATE_EXPRESSIONS.length : 5}`}</strong>
                    {message.role === "assistant" && !sampleMode && (
                      <span>{getTurnMetadata(message)}</span>
                    )}
                  </p>
                  {message.role === "user" ? (
                    <p className="chat-message chat-message-user">
                      <strong>Tú:</strong>{" "}{message.content}
                    </p>
                  ) : (
                    <Answer
                      speaker={message.provider === "openai" || message.provider === "mistral" || message.provider === "deepseek" ? AVATAR_NAMES[message.provider] : "IA"}
                      content={message.content.replace(/^\[(OpenAI|Mistral)\]\s*/, "")}
                    />
                  )}
                  {sampleMode && message.role === "assistant" && message.expresion &&
                    (message.provider === "openai" || message.provider === "mistral" || message.provider === "deepseek") && (
                      <button
                        className="chat-answer-toggle"
                        type="button"
                        onClick={() => playSampleTurn(index)}
                      >
                        Reproducir {message.expresion}
                      </button>
                    )}
                </section>
              ))}
              {!sampleMode && !activeTurn && (
                <p className="chat-empty">
                    {debateTurns.length > 0
                      ? "Activa el filtro de OpenAI o Mistral para ver sus turnos."
                      : "Esperando la primera intervención del debate."}
                </p>
              )}
              </div>
            </>
          ) : (
            <p className="chat-empty">Elige las personalidades y escribe un tema para iniciar el debate.</p>
          )}
          {moderation && moderatorTurn && participantFilters.deepseek && (
            <section className="chat-conclusion" data-replay-turn="moderator" style={{ borderLeftColor: AVATAR_COLORS.deepseek }}>
              <h2 id="debate-conclusion">Conclusión de la moderadora DeepSeek</h2>
              <Answer
                key={`${debateId}-moderation`}
                speaker="DeepSeek"
                content={`${moderatorTurn.texto}\n\n${formatModeration(moderation)}`}
              />
            </section>
          )}
        </div>
        {messages.length > 0 && !sampleMode && (
          <nav className="chat-navigation" aria-label="Navegación y filtros del debate">
            <div className="chat-navigation-controls">
              <button
                className="chat-navigation-button"
                type="button"
                disabled={!activeTurn || selectedVisibleIndex === 0}
                onClick={() => {
                  const previousTurn = visibleTurns[selectedVisibleIndex - 1]
                  if (previousTurn) {
                    followTurnsRef.current = false
                    setSelectedDebateTurn(previousTurn.turnNumber)
                  }
                }}
              >
                Anterior
              </button>
              <span className="chat-navigation-counter" aria-live="polite" aria-atomic="true">
                {activeTurn ? `${selectedVisibleIndex + 1} de ${visibleTurns.length}` : `0 de ${visibleTurns.length}`}
              </span>
              <button
                className="chat-navigation-button"
                type="button"
                disabled={!activeTurn || selectedVisibleIndex >= visibleTurns.length - 1}
                onClick={() => {
                  const nextTurn = visibleTurns[selectedVisibleIndex + 1]
                  if (nextTurn) {
                    followTurnsRef.current = selectedVisibleIndex + 1 === visibleTurns.length - 1
                    setSelectedDebateTurn(nextTurn.turnNumber)
                  }
                }}
              >
                Siguiente
              </button>
            </div>
            <div className="chat-participant-filters" role="group" aria-label="Filtrar participantes">
              <span>Mostrar:</span>
              {(["openai", "mistral", "deepseek"] as const).map((participant) => (
                <button
                  key={participant}
                  className="chat-participant-filter"
                  type="button"
                  aria-pressed={participantFilters[participant]}
                  onClick={() => {
                    const nextFilters = {
                      ...participantFilters,
                      [participant]: !participantFilters[participant],
                    }
                    const nextTurns = getVisibleDebateTurns(messages, nextFilters)
                    const nextSelection = nextTurns.find(({ turnNumber }) => turnNumber === activeTurn?.turnNumber) ?? nextTurns[0]
                    if (nextSelection) {
                      setSelectedDebateTurn(nextSelection.turnNumber)
                      followTurnsRef.current = nextSelection === nextTurns[nextTurns.length - 1]
                    }
                    setParticipantFilters(nextFilters)
                  }}
                >
                  {AVATAR_NAMES[participant]}
                </button>
              ))}
            </div>
          </nav>
        )}
        {loading && <p className="chat-status" role="status">{status}</p>}
        {error && <p className="chat-error" role="alert">{error}</p>}
        {error && retryModeration && (
          <button className="chat-retry" type="button" onClick={handleRetryModeration} disabled={loading}>
            Reintentar síntesis
          </button>
        )}
        <form className="chat-form" onSubmit={handleSubmit}>
          <div className="chat-form-row">
            <input
              className="chat-input"
              type="text"
              aria-label="Tema para debatir"
              placeholder="Introduce un tema para debatir..."
              value={input}
              onChange={(event) => setInput(event.target.value)}
              disabled={loading}
            />
            <button
              className="chat-send"
              type="submit"
              disabled={loading || !openaiProfile.trim() || !mistralProfile.trim()}
            >
              Debatir
            </button>
          </div>
          <button className="chat-answer-toggle" type="button" onClick={showExpressionSample} disabled={loading}>
            Probar los 28 estados de BoopFace
          </button>
          <div className="boopface-states-table-wrap" role="region" aria-label="Tabla de estados disponibles de BoopFace" tabIndex={0}>
            <table className="boopface-states-table">
              <caption>Estados disponibles de BoopFace</caption>
              <thead>
                <tr>
                  <th scope="col">Estado</th>
                  <th scope="col">Valor</th>
                  <th scope="col">Estado</th>
                  <th scope="col">Valor</th>
                </tr>
              </thead>
              <tbody>
                {DEBATE_EXPRESSIONS
                  .filter((_, index) => index % 2 === 0)
                  .map((expression, index) => {
                    const pairedExpression = DEBATE_EXPRESSIONS[index * 2 + 1]
                    if (!pairedExpression) return null
                    return (
                      <tr key={expression}>
                        <td>{EXPRESSION_LABELS[expression]}</td>
                        <td><code>{expression}</code></td>
                        <td>{EXPRESSION_LABELS[pairedExpression]}</td>
                        <td><code>{pairedExpression}</code></td>
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div>
          <details className="chat-profiles">
            <summary>Elegir personalidades de los participantes</summary>
            <div className="chat-profile-fields">
              <div className="chat-profile-field">
                <label htmlFor="openai-personality">Personalidad de OpenAI</label>
                <select
                  id="openai-personality"
                  className="chat-personality-select"
                  aria-describedby="openai-personality-description"
                  value={openaiPersonality}
                  onChange={(event) => {
                    const preset = PERSONALITY_PRESETS.find((item) => item.id === event.target.value)
                    if (!preset) return
                    setOpenaiPersonality(preset.id)
                    setOpenaiProfile(buildPersonalityInstructions(preset.id))
                  }}
                  disabled={loading}
                >
                  {PERSONALITY_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>{preset.label}</option>
                  ))}
                </select>
                <p id="openai-personality-description" className="chat-personality-description" aria-live="polite">
                  {openaiPersonalityDetails.description}
                </p>
                <textarea
                  className="chat-profile-input"
                  aria-label="Instrucciones de personalidad de OpenAI"
                  value={openaiProfile}
                  onChange={(event) => setOpenaiProfile(event.target.value)}
                  disabled={loading}
                />
              </div>
              <div className="chat-profile-field">
                <label htmlFor="mistral-personality">Personalidad de Mistral</label>
                <select
                  id="mistral-personality"
                  className="chat-personality-select"
                  aria-describedby="mistral-personality-description"
                  value={mistralPersonality}
                  onChange={(event) => {
                    const preset = PERSONALITY_PRESETS.find((item) => item.id === event.target.value)
                    if (!preset) return
                    setMistralPersonality(preset.id)
                    setMistralProfile(buildPersonalityInstructions(preset.id))
                  }}
                  disabled={loading}
                >
                  {PERSONALITY_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>{preset.label}</option>
                  ))}
                </select>
                <p id="mistral-personality-description" className="chat-personality-description" aria-live="polite">
                  {mistralPersonalityDetails.description}
                </p>
                <textarea
                  className="chat-profile-input"
                  aria-label="Instrucciones de personalidad de Mistral"
                  value={mistralProfile}
                  onChange={(event) => setMistralProfile(event.target.value)}
                  disabled={loading}
                />
              </div>
            </div>
          </details>
        </form>
      </div>
    </main>
  )
}
