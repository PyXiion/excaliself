import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Ellipsis, Plus } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { accessTokensQueryOptions } from "@/features/access-tokens/queries"
import { revokeToken } from "@/features/access-tokens/server"
import { currentUserQueryOptions } from "@/features/account/queries"
import { formatAgo } from "@/lib/relative-time"
import { m } from "@/paraglide/messages"
import {
  permissionLabel,
  type TokenAction,
  TokenDialog,
  useTokenScope,
} from "./TokenDialog"

export function AccessTokensSection({
  origin,
  servicesEnabled = false,
}: {
  origin: string
  servicesEnabled?: boolean
}) {
  const { data: user } = useQuery(currentUserQueryOptions())
  const canAutomate = servicesEnabled && user?.role === "admin"
  const { data: tokens, isPending } = useQuery(accessTokensQueryOptions())
  const [action, setAction] = useState<TokenAction | null>(null)
  const scope = useTokenScope()
  const queryClient = useQueryClient()
  const revoke = useMutation({
    mutationFn: revokeToken,
    onError: () => toast.error(m.settings_tokens_revoke_failed()),
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: accessTokensQueryOptions().queryKey,
      }),
  })
  return (
    <section>
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium text-foreground">
            {m.settings_tokens_title()}
          </h2>
          <p className="text-xs text-muted-foreground">
            {m.settings_tokens_description()}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={() => setAction({ kind: "new" })}
        >
          <Plus className="size-3.5" />
          {m.settings_tokens_new()}
        </Button>
      </div>
      {isPending && <Skeleton className="h-16 rounded-xl" />}
      {tokens &&
        (tokens.length === 0 ? (
          <p className="py-6 text-center text-sm text-faint-foreground">
            {m.settings_tokens_empty()}
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border/60 rounded-xl border border-border/60">
            {tokens.map((token) => {
              const paused = !!token.serviceRole && !canAutomate
              return (
                <li
                  key={token.id}
                  className="flex items-center gap-2 px-4 py-3 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium">{token.name}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {token.start}…
                      </span>
                      <span className="rounded-md bg-iris-muted px-2 py-0.5 text-xs font-medium text-iris-strong">
                        {permissionLabel(token.serviceRole)}
                      </span>
                    </div>
                    <p
                      suppressHydrationWarning
                      className="mt-1 break-words text-xs text-muted-foreground"
                    >
                      {paused && `${m.settings_app_automation_paused()} · `}
                      {scope(token)} ·{" "}
                      {token.lastUsedAt
                        ? m.settings_last_used({
                            ago: formatAgo(token.lastUsedAt),
                          })
                        : m.settings_never_used()}
                    </p>
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={m.drawings_actions_for({
                            name: token.name,
                          })}
                        />
                      }
                    >
                      <Ellipsis className="size-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onClick={() => setAction({ kind: "guide", token })}
                      >
                        {m.settings_tokens_guide()}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={paused}
                        onClick={() => setAction({ kind: "change", token })}
                      >
                        {m.settings_tokens_change()}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={paused}
                        onClick={() => setAction({ kind: "regenerate", token })}
                      >
                        {m.settings_tokens_regenerate()}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        disabled={revoke.isPending}
                        onClick={() =>
                          revoke.mutate({ data: { id: token.id } })
                        }
                      >
                        {m.settings_revoke()}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              )
            })}
          </ul>
        ))}
      {action && (
        <TokenDialog
          action={action}
          origin={origin}
          canAutomate={canAutomate}
          onClose={() => setAction(null)}
        />
      )}
    </section>
  )
}
