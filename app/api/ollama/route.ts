import { isChatBody } from "@/lib/chat"
import { ollamaPersonality } from "@/lib/personalities"

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "El cuerpo de la petición no es JSON válido." }, { status: 400 })
  }

  if (!isChatBody(body)) {
    return Response.json({ error: "La conversación no es válida." }, { status: 400 })
  }

  try {
    const response = await fetch("http://127.0.0.1:11434/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.OLLAMA_MODEL || "llama3.2",
        messages: [{ ...ollamaPersonality, content: body.personality?.trim() ?? ollamaPersonality.content }, ...body.messages],
        stream: false,
      }),
    })
    const data: unknown = await response.json()

    if (!response.ok) {
      const detail = typeof data === "object" && data !== null && "error" in data && typeof data.error === "string"
        ? data.error
        : "Ollama no pudo procesar la petición."
      return Response.json({ error: detail }, { status: 502 })
    }

    if (
      typeof data !== "object" ||
      data === null ||
      !("message" in data) ||
      typeof data.message !== "object" ||
      data.message === null ||
      !("content" in data.message) ||
      typeof data.message.content !== "string"
    ) {
      return Response.json({ error: "La respuesta de Ollama no es válida." }, { status: 502 })
    }

    return Response.json({ message: data.message.content })
  } catch (error) {
    console.error("Error al consultar Ollama:", error)
    return Response.json({ error: "No se pudo conectar con Ollama." }, { status: 502 })
  }
}
