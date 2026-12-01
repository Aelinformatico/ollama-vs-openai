export type Message = {
  role: "user" | "assistant"
  content: string
}

export type DebateMessage = Message & {
  provider?: "ollama" | "openai" | "mistral"
}

export type DebatePersonalities = {
  ollama: string
  openai: string
}

const MAX_TURNS = 5

type DebateJudgment = {
  winner: "ollama" | "openai" | "tie"
  shouldIntervene: boolean
  intervention: string
}

async function fetchResponse(
  endpoint: "ollama" | "openai",
  messages: Message[],
  personality?: string
): Promise<string> {
  const response = await fetch(
    `http://127.0.0.1:3000/api/${endpoint}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages, personality }),
    }
  )
  const data: unknown = await response.json()

  if (!response.ok || typeof data !== "object" || data === null || !("message" in data) || typeof data.message !== "string") {
    throw new Error(`Error en ${endpoint}: ${typeof data === "object" && data !== null && "error" in data ? data.error : "respuesta inválida"}`)
  }

  return data.message
}

function parseJudgment(content: string): DebateJudgment {
  const jsonMatch = content.match(/\{[\s\S]*\}/)

  if (jsonMatch) {
    try {
      const parsed: unknown = JSON.parse(jsonMatch[0])
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "winner" in parsed &&
        (parsed.winner === "ollama" || parsed.winner === "openai" || parsed.winner === "tie") &&
        "shouldIntervene" in parsed &&
        typeof parsed.shouldIntervene === "boolean" &&
        "intervention" in parsed &&
        typeof parsed.intervention === "string" &&
        (!parsed.shouldIntervene || parsed.intervention.trim().length > 0)
      ) {
        return {
          winner: parsed.winner,
          shouldIntervene: parsed.shouldIntervene,
          intervention: parsed.intervention.trim(),
        }
      }
    } catch {
      throw new Error("Mistral devolvió un veredicto no válido.")
    }
  }

  throw new Error("Mistral devolvió un veredicto no válido.")
}

async function getJudgment(debateResults: DebateMessage[]): Promise<DebateJudgment> {
  const apiKey = process.env.MISTRAL_API_KEY
  if (!apiKey) {
    throw new Error("Falta configurar MISTRAL_API_KEY en el servidor.")
  }

  const transcript = debateResults.map((message) => {
    const speaker =
      message.role === "user"
        ? "Usuario"
        : "provider" in message && message.provider === "ollama"
          ? "Ollama"
          : "provider" in message && message.provider === "openai"
            ? "ChatGPT"
            : "Asistente"
    return `${speaker}: ${message.content.replace(/^\[(Ollama|ChatGPT)\]\s*/, "")}`
  }).join("\n")

  const response = await fetch("https://api.mistral.ai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: process.env.MISTRAL_MODEL || "mistral-small-latest",
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "debate_judgment",
          strict: true,
          schema: {
            type: "object",
            properties: {
              winner: { type: "string", enum: ["ollama", "openai", "tie"] },
              shouldIntervene: { type: "boolean" },
              intervention: { type: "string" },
            },
            required: ["winner", "shouldIntervene", "intervention"],
            additionalProperties: false,
          },
        },
      },
      messages: [
        {
          role: "system",
          content:
            "Actúa como árbitro neutral del debate. Evalúa argumentos, precisión, coherencia y claridad. En winner indica exactamente ollama, openai o tie (empate). Establece shouldIntervene en true solo si es necesaria una corrección o aclaración importante no cubierta por los participantes; en ese caso, escribe la intervención en intervention. Si no es necesaria, usa false y una cadena vacía en intervention.",
        },
        {
          role: "user",
          content: `Transcripción completa:\n\n${transcript}`,
        },
      ],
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
        : "Mistral no pudo juzgar el debate."
    throw new Error(detail)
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
    !("content" in data.choices[0].message) ||
    typeof data.choices[0].message.content !== "string"
  ) {
    throw new Error("La respuesta de Mistral no es válida.")
  }

  return parseJudgment(data.choices[0].message.content)
}

export async function judgeDebate(debateResults: DebateMessage[]): Promise<DebateMessage> {
  const judgment = await getJudgment(debateResults)
  const winnerLabel =
    judgment.winner === "ollama"
      ? "Ollama"
      : judgment.winner === "openai"
        ? "ChatGPT"
        : "Empate"

  const judgmentText =
    judgment.shouldIntervene && judgment.intervention
      ? `Ganador: ${winnerLabel}. Intervención: ${judgment.intervention}`
      : `Ganador: ${winnerLabel}.`

  return {
    role: "assistant",
    content: `[Mistral] ${judgmentText}`,
    provider: "mistral",
  }
}

export async function generateDebate(initialMessages: Message[], personalities?: DebatePersonalities): Promise<DebateMessage[]> {
  const conversationHistory: Message[] = [...initialMessages]
  const debateResults: DebateMessage[] = [...initialMessages]

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const isOllamaTurn = turn % 2 === 0
    const provider = isOllamaTurn ? "ollama" : "openai"

    const response = await fetchResponse(provider, conversationHistory, personalities?.[provider])
    const assistantName = isOllamaTurn ? "Ollama" : "ChatGPT"

    conversationHistory.push({
      role: "assistant",
      content: response,
    })

    debateResults.push({
      role: "assistant",
      content: `[${assistantName}] ${response}`,    
      provider,
    })

    if (turn < MAX_TURNS - 1) {
      conversationHistory.push({
        role: "user",
        content: "Continúa.",
      })
    }
  }

  debateResults.push(await judgeDebate(debateResults))

  return debateResults
}
