"use client"

import { useEffect, useRef, useState, type FormEvent } from "react"
import type { DebateMessage, Message } from "@/lib/debate"
import { streamReply } from "@/lib/stream-reply"

export default function Page() {
  const [messages, setMessages] = useState<DebateMessage[]>([])
  const [input, setInput] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => () => controllerRef.current?.abort(), [])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const content = input.trim()
    if (!content || loading) return

    setLoading(true)
    setError("")
    const controller = new AbortController()
    controllerRef.current = controller
    const history: Message[] = [{ role: "user", content }]
    const transcript: DebateMessage[] = [...history]
    setMessages(transcript)

    try {
      for (let turn = 0; turn < 5; turn++) {
        const provider = turn % 2 === 0 ? "ollama" : "openai"
        const name = provider === "ollama" ? "Ollama" : "ChatGPT"
        const index = transcript.length
        let reply = ""
        setMessages((previous) => [...previous, { role: "assistant", content: `[${name}] `, provider }])

        for await (const chunk of streamReply(provider, history, controller.signal)) {
          reply += chunk
          const current = reply
          setMessages((previous) => previous.map((message, i) =>
            i === index ? { ...message, content: `[${name}] ${current}` } : message
          ))
        }

        transcript.push({ role: "assistant", content: `[${name}] ${reply}`, provider })
        history.push({ role: "assistant", content: reply })
        if (turn < 4) history.push({ role: "user", content: "Continúa." })
      }

      const response = await fetch("/api/debate/judge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: transcript }),
        signal: controller.signal,
      })
      const data: { message?: DebateMessage; error?: string } = await response.json()

      if (!response.ok) {
        throw new Error(data.error || "Error al juzgar el debate.")
      }
      if (!data.message || data.message.role !== "assistant" ||
          data.message.provider !== "mistral" || typeof data.message.content !== "string") {
        throw new Error("El veredicto recibido no es válido.")
      }
      const verdict = data.message
      setMessages((previous) => [...previous, verdict])
      setInput("")
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(error instanceof Error ? error.message : "Error en la conexión.")
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false)
      if (controllerRef.current === controller) controllerRef.current = null
    }
  }

  return (
    <main className="chat-shell">
      <div className="chat-card">
        <div className="chat-messages" aria-live="polite">
          {messages.map((message, index) => (
            <p className={`chat-message chat-message-${message.role}`} key={index}>
              <strong>{message.role === "user" ? "Tú" : message.content.startsWith("[ChatGPT]") ? "ChatGPT" : message.content.startsWith("[Ollama]") ? "Ollama" : message.content.startsWith("[Mistral]") ? "Mistral" : "IA"}:</strong>{" "}
              {message.content.replace(/^\[(Ollama|ChatGPT|Mistral)\]\s*/, "")}
            </p>
          ))}
          {loading && <p>Iniciando debate...</p>}
        </div>
        {error && <p className="chat-error" role="alert">{error}</p>}
        <form className="chat-form" onSubmit={handleSubmit}>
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
            disabled={loading || !input.trim()}
          >
            Debatir
          </button>
        </form>
      </div>
    </main>
  )
}
