import { isChatBody } from "@/lib/chat"
import { isMistralModel } from "@/lib/models"
import { mistralPersonality } from "@/lib/personalities"
import { providerHttpError, providerRequestError } from "@/lib/provider-errors"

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

  if ("model" in body && body.model !== "" && !isMistralModel(body.model)) {
    return Response.json({ error: "El modelo de Mistral no es válido." }, { status: 400 })
  }

  if ("stream" in body && typeof body.stream !== "boolean") {
    return Response.json({ error: "El valor de stream no es válido." }, { status: 400 })
  }
  const stream = "stream" in body && body.stream === true
  if ("json" in body && typeof body.json !== "boolean") {
    return Response.json({ error: "El valor de json no es válido." }, { status: 400 })
  }

  const apiKey = process.env.MISTRAL_API_KEY
  if (!apiKey) {
    return Response.json({ error: "Falta configurar MISTRAL_API_KEY en el servidor." }, { status: 500 })
  }

  try {
    const response = await fetch("https://api.mistral.ai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "model" in body && isMistralModel(body.model)
          ? body.model
          : process.env.MISTRAL_MODEL || "mistral-small-latest",
        messages: [{ ...mistralPersonality, content: body.personality?.trim() ?? mistralPersonality.content }, ...body.messages],
        stream,
        ...("json" in body && body.json === true ? { response_format: { type: "json_object" } } : {}),
      }),
      signal: request.signal,
    })

    if (!response.ok) {
      const error = await providerHttpError(response, "Mistral")
      return Response.json({ error }, { status: response.status === 408 || response.status === 504 ? 504 : 502 })
    }

    if (stream) {
      if (!response.body) {
        return Response.json({ error: "La respuesta de Mistral no contiene un flujo." }, { status: 502 })
      }
      return new Response(response.body, {
        headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" },
      })
    }

    const data: unknown = await response.json()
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
      return Response.json({ error: "La respuesta de Mistral no es válida." }, { status: 502 })
    }

    return Response.json({ message: data.choices[0].message.content })
  } catch (error) {
    if (request.signal.aborted) throw error
    console.error("Error al consultar Mistral.")
    const failure = providerRequestError(error, "Mistral")
    return Response.json({ error: failure.error }, { status: failure.status })
  }
}
