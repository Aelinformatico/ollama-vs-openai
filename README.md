# Next.js template

## Chat con Ollama

Inicia Ollama en `http://127.0.0.1:11434` e instala un modelo, por ejemplo
`ollama pull llama3.2`. El chat utiliza `llama3.2` por defecto. Para elegir
otro modelo instalado, define `OLLAMA_MODEL` en `.env.local` y reinicia Next.js.
Por ejemplo, para usar DeepSeek local:

```env
OLLAMA_MODEL=deepseek-r1:8b
```

La aplicación envía la conversación a `POST /api/ollama`, que consulta
`POST /api/chat` de Ollama. Las respuestas se reciben completas, sin streaming.
DeepSeek se ejecuta como modelo de Ollama y no necesita un endpoint separado.
Se pide al modelo que responda brevemente, salvo cuando se solicite o necesite
más detalle.
Ambos endpoints utilizan una perspectiva de izquierda y de respeto al medio
ambiente, diferenciando opiniones de hechos.
Las personalidades de Ollama y OpenAI se pueden modificar por separado en
`lib/personalities.ts`.

## Debate entre Ollama y ChatGPT

Escribe un tema para debatir y ambas IA responden por turnos durante 5 turnos totales con respuestas breves.
Al finalizar, Mistral evalúa el debate, declara un ganador o empate y puede añadir una intervención breve si considera necesaria una corrección o aclaración importante.
Requiere `OPENAI_API_KEY` y `MISTRAL_API_KEY` configurados en `.env.local`.

## Endpoint de OpenAI

Añade tu clave al archivo `.env.local` (sin compartirla) y reinicia Next.js:

```env
OPENAI_API_KEY=tu_clave
OPENAI_MODEL=gpt-4o-mini
```

`OPENAI_MODEL` es opcional; por defecto se usa `gpt-4o-mini`. Envía una
petición `POST /api/openai` con `{"messages":[{"role":"user","content":"Hola"}]}`.
Devuelve `{"message":"..."}` y envía la conversación a OpenAI. El chat de la
página sigue utilizando Ollama.

This is a Next.js template with shadcn/ui.

## Adding components

To add components to your app, run the following command:

```bash
npx shadcn@latest add button
```

This will place the ui components in the `components` directory.

## Using components

To use the components in your app, import them as follows:

```tsx
import { Button } from "@/components/ui/button";
```
