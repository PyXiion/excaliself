import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Bot } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  type ConnectedApp,
  connectedAppsQueryOptions,
} from "@/features/oauth/queries"
import { enableAppAutomation } from "@/features/oauth/server"
import { m } from "@/paraglide/messages"
import { getLocale } from "@/paraglide/runtime"
import { ChoiceField, ServiceDuration, useEditableSpaces } from "./SpaceChoice"

export function AppAutomation({
  app,
  enabled,
}: {
  app: ConnectedApp
  enabled: boolean
}) {
  if (app.serviceExpiresAt) {
    const end = new Date(app.serviceExpiresAt)
    return (
      <p
        suppressHydrationWarning
        className="mt-1 text-xs font-medium text-iris-strong"
      >
        {m.settings_app_automation()} ·{" "}
        {end.getTime() <= Date.now()
          ? m.settings_app_automation_expired()
          : !enabled
            ? m.settings_app_automation_paused()
            : m.settings_service_until({
                date: end.toLocaleString(getLocale(), {
                  dateStyle: "medium",
                  timeStyle: "short",
                }),
              })}
      </p>
    )
  }
  return enabled ? <EnableAutomation key={app.id} app={app} /> : null
}

function EnableAutomation({ app }: { app: ConnectedApp }) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [space, setSpace] = useState<string | null>(null)
  const [days, setDays] = useState<1 | 7 | 30>(7)
  const spaces = useEditableSpaces().filter(
    ({ value }) => app.spaceIds === null || app.spaceIds.includes(value),
  )
  const enable = useMutation({
    mutationFn: enableAppAutomation,
    onSuccess: () => {
      setOpen(false)
      toast.success(m.settings_app_automation_refresh())
    },
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: connectedAppsQueryOptions().queryKey,
      }),
  })
  if (spaces.length === 0) return null
  const ready = !enable.isPending && spaces.some((s) => s.value === space)
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="-ml-2 mt-1 h-6 gap-1.5 px-2 text-xs font-medium text-iris-strong"
        onClick={() => setOpen(true)}
      >
        <Bot className="size-3.5" />
        {m.settings_app_automation()}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!enable.isPending) setOpen(value)
        }}
        onOpenChangeComplete={(visible) => {
          if (visible) return
          setSpace(null)
          setDays(7)
          enable.reset()
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (ready && space)
                enable.mutate({ data: { id: app.id, space, days } })
            }}
          >
            <DialogHeader>
              <DialogTitle>{m.settings_app_automation()}</DialogTitle>
              <DialogDescription>
                {m.settings_app_automation_scope()}
              </DialogDescription>
            </DialogHeader>
            <div className="flex min-w-0 items-center gap-3 rounded-lg border px-3 py-2.5">
              <Bot className="size-5 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <bdi className="block truncate text-sm font-medium">
                  {app.clientName}
                </bdi>
                <bdi
                  dir="ltr"
                  className="block break-all font-mono text-xs text-muted-foreground"
                >
                  {app.redirectHost}
                </bdi>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-[1.5fr_1fr]">
              <ChoiceField
                label={m.settings_space_label()}
                items={spaces}
                value={space}
                onChange={setSpace}
                disabled={enable.isPending}
              />
              <ServiceDuration
                value={days}
                onChange={setDays}
                disabled={enable.isPending}
              />
            </div>
            <p className="rounded-md bg-iris-muted px-3 py-2 text-xs leading-relaxed text-iris-strong">
              {m.settings_service_warning()}
            </p>
            {enable.error && (
              <p role="alert" className="text-sm text-destructive">
                {m.settings_app_automation_failed()}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={enable.isPending}
                onClick={() => setOpen(false)}
              >
                {m.settings_cancel()}
              </Button>
              <Button type="submit" size="sm" disabled={!ready}>
                {m.settings_app_automation_enable()}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
