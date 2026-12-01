import { isChatBody } from "@/lib/chat"
import { openaiPersonality } from "@/lib/personalities"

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

  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) {
    return Response.json({ error: "Falta configurar OPENAI_API_KEY en el servidor." }, { status: 500 })
  }

  try {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || "gpt-4o-mini",
        messages: [openaiPersonality, ...body.messages],
        stream: false,
      }),
    })
    const data: unknown = await response.json()

    if (!response.ok) {
      const detail =
        typeof data === "object" && data !== null &&
        "error" in data && typeof data.error === "object" && data.error !== null &&
        "message" in data.error && typeof data.error.message === "string"
          ? data.error.message
          : "OpenAI no pudo procesar la petición."
      return Response.json({ error: detail }, { status: 502 })
    }

    if (
      typeof data !== "object" ||
      data === null ||
      !("choices" in data) ||
      !Array.isArray(data.choices) ||
      data.choices.length === 0 ||
      typeof data.choices[0] !== "object" ||
      data.choices[0] === null ||
      typeof data.choices[0].message !== "object" ||
      data.choices[0].message === null ||
      typeof data.choices[0].message.content !== "string"
    ) {
      return Response.json({ error: "La respuesta de OpenAI no es válida." }, { status: 502 })
    }

    return Response.json({ message: data.choices[0].message.content })
  } catch (error) {
    console.error("Error al consultar OpenAI:", error)
    return Response.json({ error: "No se pudo conectar con OpenAI." }, { status: 502 })
  }
}
