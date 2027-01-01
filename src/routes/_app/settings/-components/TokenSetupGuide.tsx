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

export function CopyBox({ label, value }: { label: string; value: string }) {
  const { copied, copy } = useCopy()

  return (
    <div className="grid min-w-0 gap-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex items-start gap-2 rounded-md bg-well px-3 py-2 shadow-well">
        <code className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-xs text-foreground">
          {value}
        </code>
        <button
          type="button"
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
              {m.settings_copy()}
            </>
          )}
        </button>
      </div>
    </div>
  )
}

const clients = [
  "Claude Code",
  "Claude Desktop",
  "Cursor",
  "Codex",
  "other",
] as const
export type SetupClient = (typeof clients)[number]

export function TokenSetupGuide({
  origin,
  token,
  summary,
  onClose,
  initialClient = "Claude Code",
}: {
  origin: string
  token?: string
  summary: string
  onClose: () => void
  initialClient?: SetupClient
}) {
  const [client, setClient] = useState<SetupClient>(initialClient)
  const url = new URL("/api/mcp", origin).href
  const bearer = `Bearer ${token ?? "YOUR_TOKEN"}`
  const desktop = client === "Claude Desktop"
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
              {c === "other" ? m.settings_assistants_other_name() : c}
            </label>
          ))}
        </div>
        <div key={client} className="grid min-w-0 gap-3">
          {client === "Claude Code" ? (
            <CopyBox
              label={m.settings_tokens_claude_code_label()}
              value={`claude mcp add --transport http excaliself ${url} --header "Authorization: ${bearer}"`}
            />
          ) : desktop || client === "Cursor" ? (
            <CopyBox
              label={
                desktop
                  ? m.settings_tokens_desktop()
                  : m.settings_tokens_cursor()
              }
              value={JSON.stringify(
                {
                  mcpServers: {
                    excaliself: desktop
                      ? {
                          command: "npx",
                          args: [
                            "-y",
                            "mcp-remote",
                            url,
                            "--header",
                            `Authorization:\${AUTH_HEADER}`,
                          ],
                          env: { AUTH_HEADER: bearer },
                        }
                      : { url, headers: { Authorization: bearer } },
                  },
                },
                null,
                2,
              )}
            />
          ) : client === "Codex" ? (
            <CopyBox
              label={m.settings_tokens_codex()}
              value={`[mcp_servers.excaliself]\nurl = "${url}"\nbearer_token_env_var = "EXCALISELF_TOKEN"`}
            />
          ) : (
            <>
              <CopyBox label={m.settings_assistants_url_label()} value={url} />
              <CopyBox label="Authorization" value={bearer} />
            </>
          )}
        </div>
      </fieldset>
      <DialogFooter>
        <Button size="sm" onClick={onClose}>
          {m.settings_done()}
        </Button>
      </DialogFooter>
    </>
  )
}
