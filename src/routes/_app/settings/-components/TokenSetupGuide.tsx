import { Check, Copy } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useCopy } from "@/hooks/use-copy"
import { m } from "@/paraglide/messages"
import { claudeCanReach } from "./assistants"

export function CopyBox({
  label,
  value,
  message = false,
}: {
  label: string
  value: string
  message?: boolean
}) {
  const { copied, copy } = useCopy()

  return (
    <div className="grid min-w-0 gap-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div
        className={
          message
            ? "flex flex-col items-end gap-3 rounded-md bg-well px-3 py-3 shadow-well"
            : "flex items-start gap-2 rounded-md bg-well px-3 py-2 shadow-well"
        }
      >
        {message ? (
          <p className="min-w-0 flex-1 break-words text-sm leading-relaxed">
            {value}
          </p>
        ) : (
          <code className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-xs text-foreground">
            {value}
          </code>
        )}
        <button
          type="button"
          aria-label={message ? m.settings_tokens_copy_message() : undefined}
          onClick={() => copy(value)}
          className="touch-target flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-iris animate-in zoom-in-50 fade-in-0 duration-150 ease-out motion-reduce:animate-none" />
              {m.settings_copied()}
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              {message ? m.settings_tokens_copy_message() : m.settings_copy()}
            </>
          )}
        </button>
      </div>
    </div>
  )
}

const clients = ["agent", "Hermes", "Codex", "Claude"] as const
type SetupClient = (typeof clients)[number]

export function TokenSetupGuide({
  origin,
  token,
  summary,
  onClose,
}: {
  origin: string
  token?: string
  summary: string
  onClose: () => void
}) {
  const [client, setClient] = useState<SetupClient>("agent")
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {token ? m.settings_tokens_copy_title() : m.settings_tokens_guide()}
        </DialogTitle>
        <DialogDescription className="break-words">{summary}</DialogDescription>
      </DialogHeader>
      {token && (
        <CopyBox label={m.settings_tokens_token_label()} value={token} />
      )}
      <p className="text-xs text-muted-foreground">
        {token
          ? m.settings_tokens_copy_description()
          : m.settings_tokens_placeholder()}
      </p>
      <fieldset className="grid min-w-0 gap-3">
        <legend className="mb-2 text-sm font-medium">
          {m.settings_tokens_guide()}
        </legend>
        <div className="flex flex-wrap gap-1 rounded-lg bg-well p-1">
          {clients.map((c) => (
            <label
              key={c}
              className="flex-auto cursor-pointer rounded-md px-2 py-1.5 text-center text-xs text-muted-foreground has-checked:bg-panel has-checked:text-foreground has-checked:shadow-sm has-focus-visible:ring-2 has-focus-visible:ring-ring"
            >
              <input
                className="sr-only"
                type="radio"
                name="client"
                checked={c === client}
                onChange={() => setClient(c)}
              />
              {c === "agent" ? m.settings_tokens_agent() : c}
            </label>
          ))}
        </div>
        <ClientInstructions key={client} client={client} origin={origin} />
      </fieldset>
      <DialogFooter>
        <Button size="sm" onClick={onClose}>
          {m.settings_done()}
        </Button>
      </DialogFooter>
    </>
  )
}

// Only the dedicated token field ever receives the secret. Instructions
// must be safe to forward, including immediately after token creation.
function ClientInstructions({
  client,
  origin,
}: {
  client: SetupClient
  origin: string
}) {
  const url = new URL("/api/mcp", origin).href
  switch (client) {
    case "agent":
      return (
        <CopyBox
          message
          label={m.settings_tokens_agent_hint()}
          value={m.settings_tokens_prompt({ url })}
        />
      )
    case "Hermes":
      return (
        <CopyBox
          label={m.settings_tokens_hermes()}
          value={`hermes mcp add excaliself --url ${url}`}
        />
      )
    case "Codex":
      return (
        <CopyBox
          label={m.settings_tokens_codex()}
          value={`codex mcp add excaliself --url ${url} --bearer-token-env-var EXCALISELF_TOKEN`}
        />
      )
    case "Claude":
      return (
        <>
          {claudeCanReach(origin) ? (
            <CopyBox label={m.settings_tokens_claude()} value={url} />
          ) : (
            <p className="text-xs text-muted-foreground">
              {m.settings_assistants_unreachable_body({ name: "Claude" })}
            </p>
          )}
          <CopyBox
            label={m.settings_tokens_claude_code_label()}
            value={`claude mcp add --transport http excaliself ${url} --header "Authorization: Bearer $EXCALISELF_TOKEN"`}
          />
        </>
      )
  }
}
