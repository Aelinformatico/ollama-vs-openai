import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { after, test } from "node:test"
import { isChatBody, isDebateBody } from "../lib/chat.ts"
import { generateDebate } from "../lib/debate.ts"

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context)
    }
    return nextResolve(specifier, context)
  },
})

test("valida la pregunta y las personalidades, conservando el formato anterior", () => {
  const personalities = { ollama: "Optimista", openai: "Escéptico" }
  const messages = [{ role: "user", content: "Un tema" }]

  assert.equal(isDebateBody({ question: "Un tema", personalities }), true)
  assert.equal(isDebateBody({ messages }), true)
  assert.equal(isDebateBody({ messages, personalities }), true)
  assert.equal(isDebateBody({ question: " " }), false)
  assert.equal(isDebateBody({ question: "Un tema", messages }), false)
  assert.equal(isDebateBody({ question: "Un tema", personalities: { ollama: "Optimista" } }), false)
  assert.equal(isDebateBody({ question: "Un tema", personalities: { ...personalities, openai: " " } }), false)
  assert.equal(isChatBody({ messages, personality: " " }), false)
})

const originalFetch = globalThis.fetch
const originalKey = process.env.MISTRAL_API_KEY
const originalOpenAIKey = process.env.OPENAI_API_KEY
after(() => {
  globalThis.fetch = originalFetch
  if (originalKey === undefined) delete process.env.MISTRAL_API_KEY
  else process.env.MISTRAL_API_KEY = originalKey
  if (originalOpenAIKey === undefined) delete process.env.OPENAI_API_KEY
  else process.env.OPENAI_API_KEY = originalOpenAIKey
})

test("envía cada personalidad a su participante y mantiene el arbitraje de Mistral", async () => {
  process.env.MISTRAL_API_KEY = "test-key"
  const calls = []
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body)
    calls.push({ url, body })
    if (url === "https://api.mistral.ai/v1/chat/completions") {
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ winner: "tie", shouldIntervene: false, intervention: "" }) } }],
      })
    }
    return Response.json({ message: `Respuesta ${calls.length}` })
  }

  const debate = await generateDebate([{ role: "user", content: "Un tema" }], {
    ollama: "Optimista",
    openai: "Escéptico",
  })

  assert.deepEqual(calls.slice(0, 5).map(({ url, body }) => [url.split("/").pop(), body.personality]), [
    ["ollama", "Optimista"],
    ["openai", "Escéptico"],
    ["ollama", "Optimista"],
    ["openai", "Escéptico"],
    ["ollama", "Optimista"],
  ])
  assert.equal(debate.at(-1).provider, "mistral")
  assert.match(debate.at(-1).content, /Empate/)
})

test("solicita un veredicto con esquema estricto y muestra la intervención", async () => {
  process.env.MISTRAL_API_KEY = "test-key"
  let format
  globalThis.fetch = async (url, options) => {
    if (url !== "https://api.mistral.ai/v1/chat/completions") {
      return Response.json({ message: "Respuesta" })
    }
    format = JSON.parse(options.body).response_format
    return Response.json({
      choices: [{ message: { content: JSON.stringify({
        winner: "ollama",
        shouldIntervene: true,
        intervention: "Una aclaración necesaria.",
      }) } }],
    })
  }

  const debate = await generateDebate([{ role: "user", content: "Un tema" }])
  assert.equal(format.type, "json_schema")
  assert.equal(format.json_schema.strict, true)
  assert.deepEqual(format.json_schema.schema.properties.winner.enum, ["ollama", "openai", "tie"])
  assert.deepEqual(format.json_schema.schema.required, ["winner", "shouldIntervene", "intervention"])
  assert.equal(format.json_schema.schema.properties.shouldIntervene.type, "boolean")
  assert.equal(format.json_schema.schema.properties.intervention.type, "string")
  assert.equal(format.json_schema.schema.additionalProperties, false)
  assert.equal(debate.at(-1).content, "[Mistral] Ganador: Ollama. Intervención: Una aclaración necesaria.")
})

test("rechaza veredictos inválidos sin inventar un ganador ni omitir una intervención", async () => {
  process.env.MISTRAL_API_KEY = "test-key"
  let judgment
  globalThis.fetch = async (url) => {
    if (url !== "https://api.mistral.ai/v1/chat/completions") {
      return Response.json({ message: "Respuesta" })
    }
    return Response.json({ choices: [{ message: { content: judgment } }] })
  }

  for (const invalid of [
    { winner: "ollama|openai|tie", shouldIntervene: false, intervention: "" },
    { winner: "openai", shouldIntervene: true, intervention: " " },
  ]) {
    judgment = JSON.stringify(invalid)
    await assert.rejects(generateDebate([{ role: "user", content: "Tema" }]), /veredicto no válido/)
  }
  judgment = "{"
  await assert.rejects(generateDebate([{ role: "user", content: "Tema" }]), /veredicto no válido/)
})

test("el endpoint aplica la personalidad al mensaje de sistema de cada modelo", async () => {
  const { POST: debatePost } = await import("../app/api/debate/route.ts")
  const { POST: ollamaPost } = await import("../app/api/ollama/route.ts")
  const { POST: openaiPost } = await import("../app/api/openai/route.ts")
  const { ollamaPersonality, openaiPersonality } = await import("../lib/personalities.ts")
  process.env.MISTRAL_API_KEY = "test-key"
  process.env.OPENAI_API_KEY = "test-key"
  const systemMessages = []

  globalThis.fetch = async (url, options) => {
    if (url === "http://127.0.0.1:3000/api/ollama") return ollamaPost(new Request(url, options))
    if (url === "http://127.0.0.1:3000/api/openai") return openaiPost(new Request(url, options))
    const body = JSON.parse(options.body)
    if (url === "http://127.0.0.1:11434/api/chat") {
      systemMessages.push(["ollama", body.messages[0]])
      return Response.json({ message: { content: "Respuesta de Ollama" } })
    }
    if (url === "https://api.openai.com/v1/chat/completions") {
      systemMessages.push(["openai", body.messages[0]])
      return Response.json({ choices: [{ message: { content: "Respuesta de ChatGPT" } }] })
    }
    assert.equal(url, "https://api.mistral.ai/v1/chat/completions")
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ winner: "openai", shouldIntervene: false, intervention: "" }) } }],
    })
  }

  const request = (body) => new Request("http://localhost/api/debate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const response = await debatePost(request({
    question: " ¿Un tema? ",
    personalities: { ollama: " Optimista ", openai: "Escéptico" },
  }))
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.debate[0].content, "¿Un tema?")
  assert.deepEqual(systemMessages.map(([provider, message]) => [provider, message.role, message.content]), [
    ["ollama", "system", "Optimista"],
    ["openai", "system", "Escéptico"],
    ["ollama", "system", "Optimista"],
    ["openai", "system", "Escéptico"],
    ["ollama", "system", "Optimista"],
  ])
  assert.equal(result.debate.at(-1).provider, "mistral")
  assert.equal((await debatePost(request({ question: "Tema", personalities: { ollama: "Una" } }))).status, 400)

  systemMessages.length = 0
  const legacyResponse = await debatePost(request({ messages: [{ role: "user", content: "Tema anterior" }] }))
  assert.equal(legacyResponse.status, 200)
  assert.deepEqual(systemMessages.slice(0, 2), [
    ["ollama", ollamaPersonality],
    ["openai", openaiPersonality],
  ])
})

test("el árbitro acepta la transcripción del navegador y rechaza mensajes inválidos", async () => {
  const { POST } = await import("../app/api/debate/judge/route.ts")
  process.env.MISTRAL_API_KEY = "test-key"
  let transcript
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "https://api.mistral.ai/v1/chat/completions")
    transcript = JSON.parse(options.body).messages[1].content
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ winner: "openai", shouldIntervene: false, intervention: "" }) } }],
    })
  }
  const request = (messages) => new Request("http://localhost/api/debate/judge", {
    method: "POST",
    body: JSON.stringify({ messages }),
  })
  const response = await POST(request([
    { role: "user", content: "Tema" },
    { role: "assistant", provider: "ollama", content: "[Ollama] Primer argumento" },
    { role: "assistant", provider: "openai", content: "[ChatGPT] Segundo argumento" },
  ]))
  assert.equal(response.status, 200)
  assert.match((await response.json()).message.content, /Ganador: ChatGPT/)
  assert.match(transcript, /Ollama: Primer argumento/)
  assert.match(transcript, /ChatGPT: Segundo argumento/)
  assert.equal((await POST(request([{ role: "assistant", content: "Sin proveedor" }]))).status, 400)
})

test("OpenAI transmite SSE sin exponer la clave y conserva respuestas normales", async () => {
  const { POST } = await import("../app/api/openai/route.ts")
  process.env.OPENAI_API_KEY = "test-key"
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/chat/completions")
    const body = JSON.parse(options.body)
    if (body.stream) return new Response('data: {"choices":[]}\n\ndata: [DONE]\n\n')
    return Response.json({ choices: [{ message: { content: "Respuesta completa" } }] })
  }
  const request = (stream) => new Request("http://localhost/api/openai", {
    method: "POST",
    body: JSON.stringify({ messages: [{ role: "user", content: "Tema" }], stream }),
  })
  const streamed = await POST(request(true))
  assert.match(streamed.headers.get("content-type"), /text\/event-stream/)
  assert.match(await streamed.text(), /\[DONE\]/)
  const normal = await POST(request(false))
  assert.equal((await normal.json()).message, "Respuesta completa")
  assert.equal((await POST(request("true"))).status, 400)
})
