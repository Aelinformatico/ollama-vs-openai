import assert from "node:assert/strict"
import { createServer } from "node:http"
import { registerHooks } from "node:module"
import { after, test } from "node:test"
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from "undici"

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context)
    }
    return nextResolve(specifier, context)
  },
})

const { isChatBody, isDebateBody } = await import("../lib/chat.ts")
const { generateDebate } = await import("../lib/debate.ts")
const { getVisibleDebateTurns } = await import("../lib/debate-navigation.ts")
const { getDebateAvatarReaction } = await import("../lib/debate-avatar.ts")
const { buildDebateStart, buildDebateTurnPrompt } = await import("../lib/debate-prompt.ts")
const { buildPersonalityInstructions, DEFAULT_PERSONALITY_PRESET, PERSONALITY_PRESETS } =
  await import("../lib/personalities.ts")

test("navega y filtra los turnos recibidos sin contar el turno pendiente", () => {
  const messages = [
    { role: "user", content: "Tema" },
    { role: "assistant", provider: "openai", personalidad: "analitica", content: "[OpenAI] Primera respuesta" },
    { role: "assistant", provider: "mistral", personalidad: "creativa", content: "[Mistral] Segunda respuesta" },
    { role: "assistant", provider: "openai", personalidad: "analitica", content: "[OpenAI] " },
  ]
  const all = { openai: true, mistral: true }
  assert.deepEqual(getVisibleDebateTurns(messages, all).map(({ turnNumber }) => turnNumber), [1, 2])
  assert.deepEqual(getVisibleDebateTurns(messages, { openai: false, mistral: true })
    .map(({ message, index, turnNumber }) => [message.personalidad, index, turnNumber]), [["creativa", 2, 2]])
  assert.deepEqual(getVisibleDebateTurns(messages, { openai: false, mistral: false }), [])

  messages[3].content = "[OpenAI] Respuesta parcial"
  assert.deepEqual(getVisibleDebateTurns(messages, all).map(({ turnNumber }) => turnNumber), [1, 2, 3])
  assert.deepEqual(getVisibleDebateTurns(messages, { openai: true, mistral: false })
    .map(({ turnNumber }) => turnNumber), [1, 3])
})

test("ofrece las seis personalidades con descripción e instrucciones propias", () => {
  assert.deepEqual(PERSONALITY_PRESETS.map(({ id }) => id), [
    "analitica",
    "esceptica",
    "pragmatica",
    "creativa",
    "empatica",
    "estratega",
  ])
  for (const preset of PERSONALITY_PRESETS) {
    assert.ok(preset.description.trim())
    assert.ok(preset.instructions.trim())
  }
  assert.equal(DEFAULT_PERSONALITY_PRESET, "analitica")
  assert.match(buildPersonalityInstructions("esceptica"), /Estilo Escéptica:/)
  assert.match(buildPersonalityInstructions("esceptica"), /calidad de la evidencia/)
})

test("admite los 28 estados de BoopFace y conserva el texto si la expresión no es válida", async () => {
  const { DEBATE_EXPRESSIONS, parseTurnContent } = await import("../lib/debate-expression.ts")
  const required = [
    "idle", "bored", "waiting-spin", "waiting-wrap", "waiting-wave", "input",
    "affirm", "success", "failure", "wary", "inspect", "observe", "think", "ponder",
    "bow", "angry", "refuse", "shake", "surprise", "love", "wink", "smug",
    "bounce", "smug-bounce", "dizzy", "random", "sleep", "wake",
  ]
  assert.deepEqual(DEBATE_EXPRESSIONS, required)
  for (const expresion of required) {
    assert.deepEqual(parseTurnContent(JSON.stringify({ texto: "Una respuesta.", expresion })), {
      texto: "Una respuesta.", expresion,
    })
  }
  for (const expresion of [undefined, "desconocida", 42]) {
    assert.deepEqual(parseTurnContent(JSON.stringify({ texto: "Una respuesta.", expresion })), {
      texto: "Una respuesta.", expresion: "idle",
    })
  }
})

test("adapta la expresión de BoopFace a las conclusiones del moderador", () => {
  assert.deepEqual(getDebateAvatarReaction({ agreements: ["Coinciden en el objetivo."], disagreements: [] }), {
    action: "affirm",
    label: "El moderador detecta acuerdos",
  })
  assert.deepEqual(getDebateAvatarReaction({ agreements: [], disagreements: ["Difieren en el enfoque."] }), {
    action: "shake",
    label: "El moderador detecta desacuerdos",
  })
  assert.deepEqual(getDebateAvatarReaction({ agreements: ["Coinciden."], disagreements: ["Difieren."] }), {
    action: "ponder",
    label: "El debate combina acuerdos y desacuerdos",
  })
  assert.deepEqual(getDebateAvatarReaction({ agreements: [], disagreements: [] }), {
    action: "ponder",
    label: "El moderador plantea una cuestión abierta",
  })
})

test("fija OpenAI en GPT-4o mini y rechaza otros modelos", async () => {
  const { POST } = await import("../app/api/openai/route.ts")
  process.env.OPENAI_API_KEY = "test-key"
  const originalModel = process.env.OPENAI_MODEL
  process.env.OPENAI_MODEL = "gpt-4.1"
  let upstreamCalls = 0
  globalThis.fetch = async (_url, options) => {
    upstreamCalls++
    assert.equal(JSON.parse(options.body).model, "gpt-4o-mini")
    return Response.json({ choices: [{ message: { content: "Respuesta" } }] })
  }
  const request = (model) => new Request("http://localhost/api/openai", {
    method: "POST",
    body: JSON.stringify({ messages: [{ role: "user", content: "Tema" }], model }),
  })

  try {
    assert.equal((await POST(request("gpt-4o-mini"))).status, 200)
    assert.equal((await POST(request(undefined))).status, 200)
    assert.equal((await POST(request("gpt-4.1"))).status, 400)
    assert.equal(upstreamCalls, 2)
  } finally {
    if (originalModel === undefined) delete process.env.OPENAI_MODEL
    else process.env.OPENAI_MODEL = originalModel
  }
})

test("usa el modelo elegido para las intervenciones de Mistral", async () => {
  const { POST } = await import("../app/api/mistral/route.ts")
  process.env.MISTRAL_API_KEY = "test-key"
  let upstreamCalls = 0
  globalThis.fetch = async (_url, options) => {
    upstreamCalls++
    const body = JSON.parse(options.body)
    assert.equal(body.model, "mistral-large-latest")
    assert.equal(body.messages[0].content, "Perfil Mistral")
    return Response.json({ choices: [{ message: { content: "Respuesta" } }] })
  }
  const request = (model) => new Request("http://localhost/api/mistral", {
    method: "POST",
    body: JSON.stringify({
      messages: [{ role: "user", content: "Tema" }],
      personality: "Perfil Mistral",
      model,
    }),
  })

  assert.equal((await POST(request("mistral-large-latest"))).status, 200)
  assert.equal((await POST(request("modelo-inexistente"))).status, 400)
  assert.equal(upstreamCalls, 1)
})

test("usa el modelo de Mistral elegido y rechaza valores no permitidos", async () => {
  const { POST } = await import("../app/api/debate/judge/route.ts")
  process.env.MISTRAL_API_KEY = "test-key"
  let upstreamCalls = 0
  globalThis.fetch = async (_url, options) => {
    upstreamCalls++
    assert.equal(JSON.parse(options.body).model, "mistral-large-latest")
    return Response.json({
      choices: [{ message: { content: JSON.stringify({
        winner: "tie",
        shouldIntervene: false,
        intervention: "",
      }) } }],
    })
  }
  const messages = [
    { role: "user", content: "Tema" },
    { role: "assistant", provider: "ollama", content: "Argumento" },
  ]
  const request = (model) => new Request("http://localhost/api/debate/judge", {
    method: "POST",
    body: JSON.stringify({ messages, model }),
  })

  assert.equal((await POST(request("mistral-large-latest"))).status, 200)
  assert.equal((await POST(request("modelo-inexistente"))).status, 400)
  assert.equal(upstreamCalls, 1)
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

test("mantiene cada respuesta anclada al tema y señala a quién responder", () => {
  const firstTurn = buildDebateTurnPrompt("¿Cómo afecta la contaminación?")
  const nextTurn = buildDebateTurnPrompt(
    "¿Cómo afecta la contaminación?",
    "Ollama",
    "Los aviones conectan regiones, aunque también generan emisiones."
  )

  assert.match(firstTurn, /Tema original del debate: ¿Cómo afecta la contaminación\?/)
  assert.match(firstTurn, /plantea una postura clara/)
  assert.match(firstTurn, /máximo cinco líneas de texto/)
  assert.match(firstTurn, /No incluyas etiquetas como \[OpenAI\] o \[Mistral\]/)
  assert.match(nextTurn, /Tema original del debate: ¿Cómo afecta la contaminación\?/)
  assert.match(nextTurn, /Intervención anterior de Ollama/)
  assert.match(nextTurn, /"Los aviones conectan regiones, aunque también generan emisiones\."/)
  assert.match(nextTurn, /Responde directamente al argumento central de Ollama/)
  assert.match(nextTurn, /añade una razón, consecuencia o ejemplo nuevo/)
  assert.match(nextTurn, /máximo cinco líneas de texto/)
})

test("mantiene las instrucciones fuera de la transcripción visible", () => {
  const start = buildDebateStart("Historia del arte")

  assert.equal(start.transcriptTopic, "Historia del arte")
  assert.match(start.initialPrompt, /Tema original del debate: Historia del arte/)
  assert.notEqual(start.transcriptTopic, start.initialPrompt)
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
  assert.equal(calls[1].body.messages.at(-2).content, "[Ollama] Respuesta 1")
  assert.equal(calls[2].body.messages.at(-2).content, "[ChatGPT] Respuesta 2")
  assert.match(calls[1].body.messages.at(-1).content, /Responde directamente al argumento central de Ollama/)
  assert.match(calls[2].body.messages.at(-1).content, /Responde directamente al argumento central de ChatGPT/)
  assert.match(calls[0].body.messages[0].content, /Tema original del debate: Un tema/)
  assert.match(calls[2].body.messages.at(-1).content, /Tema original del debate: Un tema/)
  assert.match(calls[2].body.messages.at(-1).content, /Intervención anterior de ChatGPT/)
  assert.match(calls[2].body.messages.at(-1).content, /Respuesta 2/)
  assert.equal(debate.at(-1).provider, "mistral")
  assert.match(debate.at(-1).content, /Empate/)
})

test("el debate del servidor conserva el texto y limita los saltos de línea en el contexto", async () => {
  process.env.MISTRAL_API_KEY = "test-key"
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) })
    if (url === "https://api.mistral.ai/v1/chat/completions") {
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ winner: "tie", shouldIntervene: false, intervention: "" }) } }],
      })
    }
    return Response.json({ message: "Una\nDos\nTres\nCuatro\nCinco\nSeis" })
  }
  const debate = await generateDebate([{ role: "user", content: "Tema" }])
  const expected = "Una\nDos\nTres\nCuatro\nCinco Seis"
  assert.equal(debate[1].content, `[Ollama] ${expected}`)
  assert.equal(calls[1].body.messages.at(-2).content, `[Ollama] ${expected}`)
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

test("falla explícitamente si Mistral no responde", async () => {
  process.env.MISTRAL_API_KEY = "test-key"
  const originalSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (callback, _delay, ...args) => originalSetTimeout(callback, 0, ...args)

  try {
    globalThis.fetch = (url, options) => {
      if (url !== "https://api.mistral.ai/v1/chat/completions") {
        return Promise.resolve(Response.json({ message: "Respuesta" }))
      }
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })
      })
    }

    await assert.rejects(
      generateDebate([{ role: "user", content: "Un tema" }]),
      /Mistral no respondió en 60 segundos/
    )
  } finally {
    globalThis.setTimeout = originalSetTimeout
  }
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
  const moderationRequests = []
  const moderation = {
    agreements: ["Ambos mencionan un beneficio."],
    disagreements: ["Difieren en prioridades."],
    openQuestion: "¿Qué se debería priorizar?",
  }

  globalThis.fetch = async (url, options) => {
    if (url === "http://127.0.0.1:3000/api/ollama") return ollamaPost(new Request(url, options))
    if (url === "http://127.0.0.1:3000/api/openai") return openaiPost(new Request(url, options))
    const body = JSON.parse(options.body)
    if (url === "http://127.0.0.1:11434/api/generate") {
      moderationRequests.push(body.prompt)
      return Response.json({ response: JSON.stringify({ ...moderation, texto: "Conclusión del debate." }) })
    }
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
  assert.deepEqual(result.debate, [
    { role: "user", content: "¿Un tema?" },
    { role: "assistant", provider: "ollama", content: "[Ollama] Respuesta de Ollama" },
    { role: "assistant", provider: "openai", content: "[ChatGPT] Respuesta de ChatGPT" },
    { role: "assistant", provider: "ollama", content: "[Ollama] Respuesta de Ollama" },
    { role: "assistant", provider: "openai", content: "[ChatGPT] Respuesta de ChatGPT" },
    { role: "assistant", provider: "ollama", content: "[Ollama] Respuesta de Ollama" },
    { role: "assistant", provider: "mistral", content: "[Mistral] Ganador: OpenAI." },
  ])
  assert.deepEqual(result.moderation, moderation)
  assert.match(moderationRequests[0], /Usuario: ¿Un tema\?/)
  assert.equal((moderationRequests[0].match(/Ollama: Respuesta de Ollama/g) || []).length, 3)
  assert.equal((moderationRequests[0].match(/OpenAI: Respuesta de ChatGPT/g) || []).length, 2)
  assert.doesNotMatch(moderationRequests[0], /Mistral|Ganador/)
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
  assert.deepEqual((await legacyResponse.json()).moderation, moderation)
  assert.deepEqual(systemMessages.slice(0, 2), [
    ["ollama", ollamaPersonality],
    ["openai", openaiPersonality],
  ])
})

test("el endpoint informa si la síntesis no está disponible", async () => {
  const { POST } = await import("../app/api/debate/route.ts")
  process.env.MISTRAL_API_KEY = "test-key"
  globalThis.fetch = async (url) => {
    if (url === "https://api.mistral.ai/v1/chat/completions") {
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        winner: "tie", shouldIntervene: false, intervention: "",
      }) } }] })
    }
    if (url === "http://127.0.0.1:11434/api/generate") {
      return Response.json({ error: "modelo no encontrado" }, { status: 404 })
    }
    return Response.json({ message: "Respuesta" })
  }
  const originalError = console.error
  console.error = () => {}
  try {
    const response = await POST(new Request("http://localhost/api/debate", {
      method: "POST",
      body: JSON.stringify({ question: "Tema" }),
    }))
    assert.equal(response.status, 502)
    assert.match((await response.json()).error, /modelo no encontrado/)
  } finally {
    console.error = originalError
  }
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
  assert.match((await response.json()).message.content, /Ganador: OpenAI/)
  assert.match(transcript, /Ollama: Primer argumento/)
  assert.match(transcript, /OpenAI: Segundo argumento/)
  assert.equal((await POST(request([{ role: "assistant", content: "Sin proveedor" }]))).status, 400)
})

test("comprueba Ollama local y envía la transcripción desde el navegador", async () => {
  const { checkLocalModerator, requestLocalModeration } = await import("../lib/moderator.ts")
  const messages = [
    { role: "user", content: "Tema" },
    { role: "assistant", provider: "openai", content: "Primero" },
    { role: "assistant", provider: "mistral", content: "Segundo" },
  ]
  const content = JSON.stringify({ agreements: [], disagreements: [], openQuestion: "¿Y ahora?", texto: "Conclusión.", expresion: "wary" })
  const urls = []
  globalThis.fetch = async (url, options) => {
    urls.push(url)
    assert.equal(options.targetAddressSpace, "loopback")
    const body = JSON.parse(options.body)
    assert.equal(body.model, "deepseek-r1:1.5b")
    if (url.endsWith("/api/show")) return Response.json({})
    assert.match(body.prompt, /OpenAI: Primero/)
    assert.match(body.prompt, /Mistral: Segundo/)
    assert.match(body.system, /expresion/)
    return Response.json({ response: content })
  }
  const signal = new AbortController().signal
  await checkLocalModerator(signal)
  assert.equal(await requestLocalModeration(messages, signal), content)
  assert.deepEqual(urls, ["http://127.0.0.1:11434/api/show", "http://127.0.0.1:11434/api/generate"])
})

test("la comprobación local informa de conexión, modelo ausente y cancelación", async () => {
  const { checkLocalModerator } = await import("../lib/moderator.ts")
  globalThis.fetch = async () => { throw new TypeError("fetch failed") }
  await assert.rejects(checkLocalModerator(new AbortController().signal), /OLLAMA_ORIGINS/)
  globalThis.fetch = async () => new Response(null, { status: 404 })
  await assert.rejects(checkLocalModerator(new AbortController().signal), /ollama pull deepseek-r1:1.5b/)
  const controller = new AbortController()
  controller.abort()
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.signal.aborted, true)
    throw new DOMException("Aborted", "AbortError")
  }
  await assert.rejects(checkLocalModerator(controller.signal), { name: "AbortError" })
})

test("el servidor valida y atribuye la respuesta local sin volver a llamar a Ollama", async () => {
  const { POST } = await import("../app/api/debate/moderator/route.ts")
  globalThis.fetch = async () => { throw new Error("No debe llamar a Ollama desde el servidor") }
  const request = (response) => new Request("http://localhost/api/debate/moderator", {
    method: "POST",
    body: JSON.stringify({ response }),
  })
  const content = { agreements: [], disagreements: [], openQuestion: "¿Y ahora?", texto: "Conclusión.", expresion: "desconocida" }
  const response = await POST(request(JSON.stringify(content)))
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).turno, {
    modelo: "deepseek", personalidad: "moderadora", texto: "Conclusión.", expresion: "idle",
  })
  assert.equal((await POST(request(""))).status, 400)
  const originalError = console.error
  console.error = () => {}
  try {
    assert.equal((await POST(request("no es JSON"))).status, 502)
    assert.equal((await POST(request(JSON.stringify({ ...content, texto: "" })))).status, 502)
  } finally {
    console.error = originalError
  }
})

test("comprueba Ollama en el servidor antes del debate", async () => {
  const { GET } = await import("../app/api/debate/moderator/route.ts")
  const originalModel = process.env.OLLAMA_MODERATOR_MODEL
  const originalError = console.error
  process.env.OLLAMA_MODERATOR_MODEL = "deepseek-test"
  console.error = () => {}
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(url, "http://127.0.0.1:11434/api/show")
      assert.deepEqual(JSON.parse(options.body), { model: "deepseek-test" })
      assert.equal(options.targetAddressSpace, undefined)
      return Response.json({})
    }
    const request = () => new Request("http://localhost/api/debate/moderator")
    const response = await GET(request())
    assert.equal(response.status, 200)
    const check = await response.json()
    assert.equal(check.available, true)
    assert.match(check.debateId, /^[0-9a-f-]{36}$/)

    globalThis.fetch = async () => new Response(null, { status: 404 })
    const missing = await GET(request())
    assert.equal(missing.status, 502)
    assert.match((await missing.json()).error, /ollama pull deepseek-test/)
    globalThis.fetch = async () => { throw new TypeError("fetch failed") }
    const unavailable = await GET(request())
    assert.equal(unavailable.status, 502)
    assert.match((await unavailable.json()).error, /Ollama desde el servidor/)
  } finally {
    console.error = originalError
    if (originalModel === undefined) delete process.env.OLLAMA_MODERATOR_MODEL
    else process.env.OLLAMA_MODERATOR_MODEL = originalModel
  }
})

test("el moderador envía el debate completo a DeepSeek y devuelve sus conclusiones", async () => {
  const { POST } = await import("../app/api/debate/moderator/route.ts")
  const originalModel = process.env.OLLAMA_MODERATOR_MODEL
  process.env.OLLAMA_MODERATOR_MODEL = "deepseek-test"
  const transcript = [
    { role: "user", content: "Aviones" },
    { role: "assistant", provider: "openai", content: "[OpenAI] Intervención 1" },
    { role: "assistant", provider: "mistral", content: "Intervención 2" },
    { role: "assistant", provider: "openai", content: "[OpenAI] Intervención 3" },
    { role: "assistant", provider: "mistral", content: "[Mistral] Intervención 4" },
    { role: "assistant", provider: "openai", content: "[OpenAI] Intervención 5" },
  ]
  const moderation = {
    agreements: ["Ambos reconocen beneficios."],
    disagreements: ["Difieren sobre el impacto."],
    openQuestion: "¿Cómo reducir las emisiones?",
  }
  let calls = 0
  globalThis.fetch = async (url, options) => {
    calls++
    assert.equal(url, "http://127.0.0.1:11434/api/generate")
    assert.equal(options.targetAddressSpace, undefined)
    const body = JSON.parse(options.body)
    assert.equal(body.model, "deepseek-test")
    assert.equal(body.stream, true)
    assert.equal(body.think, false)
    assert.deepEqual(body.format.required, ["agreements", "disagreements", "openQuestion", "texto"])
    assert.match(body.system, /expresion/)
    assert.match(body.system, /wary/)
    assert.equal(body.prompt, [
      "Transcripción completa:", "", "Usuario: Aviones", "OpenAI: Intervención 1",
      "Mistral: Intervención 2", "OpenAI: Intervención 3",
      "Mistral: Intervención 4", "OpenAI: Intervención 5",
    ].join("\n"))
    const content = JSON.stringify({ ...moderation, texto: "Conclusión del debate.", expresion: "wary" })
    const half = Math.floor(content.length / 2)
    const lines = [{ response: content.slice(0, half) }, { response: content.slice(half) }, { response: "", done: true }]
    return new Response(lines.map((line) => JSON.stringify(line)).join("\n") + "\n")
  }
  const request = (messages) => new Request("http://localhost/api/debate/moderator", {
    method: "POST",
    body: JSON.stringify({ messages }),
  })

  try {
    const response = await POST(request(transcript))
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      moderation,
      turno: { modelo: "deepseek", personalidad: "moderadora", texto: "Conclusión del debate.", expresion: "wary" },
      turnos: [
        { modelo: "openai", texto: "Intervención 1" },
        { modelo: "mistral", texto: "Intervención 2" },
        { modelo: "openai", texto: "Intervención 3" },
        { modelo: "mistral", texto: "Intervención 4" },
        { modelo: "openai", texto: "Intervención 5" },
      ],
    })
    assert.equal((await POST(request(transcript.slice(0, 2)))).status, 400)
    assert.equal(calls, 1)
  } finally {
    if (originalModel === undefined) delete process.env.OLLAMA_MODERATOR_MODEL
    else process.env.OLLAMA_MODERATOR_MODEL = originalModel
  }
})

test("DeepSeek conserva la conclusión si falta la expresión o no pertenece al catálogo", async () => {
  const { POST } = await import("../app/api/debate/moderator/route.ts")
  const messages = [
    { role: "user", content: "Tema" },
    { role: "assistant", provider: "openai", content: "Primero" },
    { role: "assistant", provider: "mistral", content: "Segundo" },
  ]
  for (const expresion of [undefined, "desconocida", "sleep"]) {
    globalThis.fetch = async () => Response.json({
      response: JSON.stringify({ agreements: [], disagreements: [], openQuestion: "¿Y ahora?", texto: "Conclusión.", expresion }),
    })
    const response = await POST(new Request("http://localhost/api/debate/moderator", {
      method: "POST",
      body: JSON.stringify({ messages }),
    }))
    assert.equal(response.status, 200)
    assert.deepEqual((await response.json()).turno, {
      modelo: "deepseek", personalidad: "moderadora", texto: "Conclusión.",
      expresion: expresion === "sleep" ? "sleep" : "idle",
    })
  }
})

test("el moderador rechaza respuestas inválidas sin inventar conclusiones", async () => {
  const { POST } = await import("../app/api/debate/moderator/route.ts")
  const transcript = [
    { role: "user", content: "Tema" },
    { role: "assistant", provider: "openai", content: "Primero" },
    { role: "assistant", provider: "mistral", content: "Segundo" },
  ]
  const originalError = console.error
  console.error = () => {}
  try {
    for (const content of [
      "no es JSON",
      JSON.stringify({ agreements: [], disagreements: [], openQuestion: " " }),
    ]) {
      globalThis.fetch = async () => Response.json({ response: content })
      const response = await POST(new Request("http://localhost/api/debate/moderator", {
        method: "POST",
        body: JSON.stringify({ messages: transcript }),
      }))
      assert.equal(response.status, 502)
      assert.match((await response.json()).error, /moderador/i)
    }
  } finally {
    console.error = originalError
  }
})

test("el moderador informa si Ollama no está disponible", async () => {
  const { POST } = await import("../app/api/debate/moderator/route.ts")
  const transcript = [
    { role: "user", content: "Tema" },
    { role: "assistant", provider: "openai", content: "Primero" },
    { role: "assistant", provider: "mistral", content: "Segundo" },
  ]
  const request = () => new Request("http://localhost/api/debate/moderator", {
    method: "POST",
    body: JSON.stringify({ messages: transcript }),
  })
  const originalError = console.error
  console.error = () => {}
  try {
    globalThis.fetch = async () => { throw new TypeError("fetch failed") }
    const response = await POST(request())
    assert.equal(response.status, 502)
    assert.match((await response.json()).error, /conectar con Ollama desde el servidor/)

    globalThis.fetch = async () => Response.json({ error: "modelo no disponible" }, { status: 503 })
    const unavailable = await POST(request())
    assert.equal(unavailable.status, 502)
    assert.match((await unavailable.json()).error, /Ollama.*HTTP 503.*modelo no disponible/)

    globalThis.fetch = async () => Response.json({
      error: "prediction aborted, token repeat limit reached",
    }, { status: 500 })
    const repeated = await POST(request())
    assert.equal(repeated.status, 502)
    assert.match((await repeated.json()).error, /repitió demasiados tokens.*reintentar la síntesis/)

    globalThis.fetch = async () => new Response("No disponible", { status: 503 })
    const invalid = await POST(request())
    assert.equal(invalid.status, 502)
    assert.match((await invalid.json()).error, /Ollama.*JSON no válido.*HTTP 503/)

    globalThis.fetch = async () => Response.json({ error: "tiempo agotado" }, { status: 504 })
    const timedOut = await POST(request())
    assert.equal(timedOut.status, 502)
    assert.match((await timedOut.json()).error, /Ollama.*tiempo de espera.*HTTP 504/)

    for (const [code, message] of [
      ["UND_ERR_HEADERS_TIMEOUT", /tiempo de espera del cliente HTTP/],
      ["UND_ERR_BODY_TIMEOUT", /tiempo de espera del cliente HTTP/],
      ["UND_ERR_SOCKET", /conexión con Ollama se interrumpió/],
    ]) {
      globalThis.fetch = async () => { throw new TypeError("fetch failed", { cause: { code } }) }
      const failed = await POST(request())
      assert.equal(failed.status, 502)
      assert.match((await failed.json()).error, message)
    }
  } finally {
    console.error = originalError
  }
})

test("la moderación evita los límites HTTP globales de cabeceras y cuerpo", async () => {
  const { moderateDebate } = await import("../lib/moderator.ts")
  const messages = [
    { role: "user", content: "Tema" },
    { role: "assistant", provider: "openai", content: "Primero" },
    { role: "assistant", provider: "mistral", content: "Segundo" },
  ]
  const result = { agreements: [], disagreements: [], openQuestion: "¿Y ahora?", texto: "Conclusión." }
  const server = createServer((_request, response) => {
    setTimeout(() => {
      response.writeHead(200, { "Content-Type": "application/json" })
      response.flushHeaders()
      setTimeout(() => response.end(JSON.stringify({ response: JSON.stringify(result) })), 2500)
    }, 2500)
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const url = `http://127.0.0.1:${address.port}`
  const oldDispatcher = getGlobalDispatcher()
  const shortTimeoutDispatcher = new Agent({ headersTimeout: 200, bodyTimeout: 200 })
  setGlobalDispatcher(shortTimeoutDispatcher)

  try {
    await assert.rejects(originalFetch(url), (error) => error.cause?.code === "UND_ERR_HEADERS_TIMEOUT")
    globalThis.fetch = (_url, options) => originalFetch(url, options)
    const response = await moderateDebate(messages, new AbortController().signal)
    assert.equal(response.texto, "Conclusión.")
  } finally {
    globalThis.fetch = originalFetch
    setGlobalDispatcher(oldDispatcher)
    server.closeAllConnections()
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await shortTimeoutDispatcher.close()
  }
})

test("la moderación no se cancela por el antiguo límite y admite cancelación externa", async () => {
  const { moderateDebate } = await import("../lib/moderator.ts")
  const messages = [
    { role: "user", content: "Tema" },
    { role: "assistant", provider: "openai", content: "Primero" },
    { role: "assistant", provider: "mistral", content: "Segundo" },
  ]
  const originalSetTimeout = globalThis.setTimeout
  const result = { agreements: [], disagreements: [], openQuestion: "¿Y ahora?", texto: "Conclusión." }
  globalThis.setTimeout = (callback, delay, ...args) =>
    originalSetTimeout(callback, delay === 300_000 ? 0 : delay, ...args)
  try {
    globalThis.fetch = (_url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })
      originalSetTimeout(() => resolve(Response.json({ response: JSON.stringify(result) })), 20)
    })
    const response = await moderateDebate(messages, new AbortController().signal)
    assert.equal(response.texto, "Conclusión.")

    globalThis.fetch = (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })
    })
    const controller = new AbortController()
    const pending = moderateDebate(messages, controller.signal)
    controller.abort()
    await assert.rejects(pending, { name: "AbortError" })
  } finally {
    globalThis.setTimeout = originalSetTimeout
  }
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
