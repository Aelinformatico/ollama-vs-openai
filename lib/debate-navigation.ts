import type { DebateMessage } from "@/lib/debate"

export function getVisibleDebateTurns(
  messages: DebateMessage[],
  filters: { openai: boolean; mistral: boolean }
) {
  let turnNumber = 0
  return messages.flatMap((message, index) => {
    if (message.role !== "assistant" || (message.provider !== "openai" && message.provider !== "mistral")) {
      return []
    }
    turnNumber++
    if (!message.content.replace(/^\[(OpenAI|Mistral)\]\s*/, "").trim() || !filters[message.provider]) return []
    return [{ message, index, turnNumber }]
  })
}
