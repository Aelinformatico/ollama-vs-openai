"use client"

import { useState, type FormEvent } from "react"

type Message = {
  role: "user" | "assistant"
  content: string
}

type DebateMessage = Message & {
  provider?: "ollama" | "openai" | "mistral"
}

export default function Page() {
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const content = input.trim()
    if (!content || loading) return

    setLoading(true)
    setError("")

    try {
      const response = await fetch("/api/debate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content }] }),
      })
      const data: { debate?: Message[]; error?: string } = await response.json()

      if (!response.ok) {
        throw new Error(data.error || "Error al obtener respuesta.")
      }

      if (data.debate) {
        setMessages(data.debate)
      }

      setInput("")
    } catch (error) {
      setError(error instanceof Error ? error.message : "Error en la conexión.")
    } finally {
      setLoading(false)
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
