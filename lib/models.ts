export const FIXED_OPENAI_MODEL = "gpt-4o-mini"

export const OPENAI_MODELS = [
  { id: FIXED_OPENAI_MODEL, label: "GPT-4o mini" },
] as const

export type OpenAIModel = (typeof OPENAI_MODELS)[number]["id"]

export function isOpenAIModel(value: unknown): value is OpenAIModel {
  return OPENAI_MODELS.some((model) => model.id === value)
}

export const MISTRAL_MODELS = [
  { id: "mistral-small-latest", label: "Mistral Small" },
  { id: "mistral-large-latest", label: "Mistral Large" },
] as const

export type MistralModel = (typeof MISTRAL_MODELS)[number]["id"]

export function isMistralModel(value: unknown): value is MistralModel {
  return MISTRAL_MODELS.some((model) => model.id === value)
}
