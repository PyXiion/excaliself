import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useRef, useState } from "react"
import {
  ClientSpacesChoice,
  clientSpacesLabel,
} from "@/components/client-spaces"
import { useSharedSpaces } from "@/components/space-label"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  type AccessToken,
  accessTokensQueryOptions,
} from "@/features/access-tokens/queries"
import {
  createServiceToken,
  createToken,
} from "@/features/access-tokens/server"
import { TEAM_SPACE } from "@/features/spaces/space-ids"
import { m } from "@/paraglide/messages"
import { getLocale } from "@/paraglide/runtime"
import { ChoiceField, ServiceDuration, useEditableSpaces } from "./SpaceChoice"
import { type SetupClient, TokenSetupGuide } from "./TokenSetupGuide"

type Permission = AccessToken["serviceRole"]
export type TokenAction =
  | { kind: "new"; token?: never }
  | { kind: "guide" | "change" | "regenerate"; token: AccessToken }

export function permissionLabel(role: Permission) {
  if (role === "edit") return m.settings_app_automation()
  if (role === "import") return m.settings_service_import()
  return m.settings_tokens_approval()
}

export function useTokenScope() {
  const shared = useSharedSpaces()
  return ({
    spaceIds,
    expiresAt,
    serviceRole,
  }: Pick<AccessToken, "spaceIds" | "expiresAt" | "serviceRole">) => {
    const space =
      serviceRole &&
      spaceIds?.[0] === TEAM_SPACE &&
      !shared.some((s) => s.id === TEAM_SPACE)
        ? m.spaces_team()
        : clientSpacesLabel(spaceIds, shared)
    const lifetime = !expiresAt
      ? m.settings_tokens_forever()
      : new Date(expiresAt).getTime() <= Date.now()
        ? m.settings_app_automation_expired()
        : m.settings_service_until({
            date: new Date(expiresAt).toLocaleString(getLocale(), {
              dateStyle: "medium",
              timeStyle: "short",
            }),
          })
    return `${space} · ${lifetime}`
  }
}

export function TokenDialog({
  action = { kind: "new" },
  origin,
  canAutomate,
  onClose,
  initialClient,
}: {
  action?: TokenAction
  origin: string
  canAutomate: boolean
  onClose: () => void
  initialClient?: SetupClient
}) {
  const old = action.token
  const fixed = action.kind === "regenerate"
  const queryClient = useQueryClient()
  const shared = useSharedSpaces()
  const spaces = useEditableSpaces()
  const scope = useTokenScope()
  const nameRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(true)
  const [name, setName] = useState(old?.name ?? "")
  const [role, setRole] = useState<Permission>(old?.serviceRole ?? null)
  const [spaceIds, setSpaceIds] = useState<string[] | null>(
    old?.spaceIds ?? null,
  )
  const [space, setSpace] = useState<string | null>(
    old?.spaceIds?.length === 1 &&
      spaces.some((s) => s.value === old.spaceIds?.[0])
      ? old.spaceIds[0]
      : null,
  )
  const [days, setDays] = useState<1 | 7 | 30>(7)
  const close = () => setOpen(false)
  const create = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      const data = { name: name.trim(), replaceId: old?.id }
      if (!role) return createToken({ data: { ...data, spaceIds } })
      if (!canAutomate || !space) throw new Error("Service access unavailable")
      return createServiceToken({ data: { ...data, role, space, days } })
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: accessTokensQueryOptions().queryKey,
      })
    },
  })
  const ready =
    !!name.trim() &&
    !create.isPending &&
    (role
      ? canAutomate && spaces.some((s) => s.value === space)
      : spaceIds?.length !== 0)
  const permissions: Permission[] = canAutomate
    ? ["import", null, "edit"]
    : [null]
  const showGuide = action.kind === "guide" || !!create.data
  const title = fixed
    ? m.settings_tokens_regenerate()
    : old
      ? m.settings_tokens_change()
      : m.settings_tokens_new_title()
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!create.isPending) setOpen(next)
      }}
      onOpenChangeComplete={(visible) => {
        if (!visible) onClose()
      }}
    >
      <DialogContent
        focusRef={old ? undefined : nameRef}
        className="max-h-[calc(100dvh-2rem)] grid-cols-1 overflow-y-auto sm:max-w-lg"
        showCloseButton={!create.isPending}
      >
        {showGuide ? (
          <TokenSetupGuide
            origin={origin}
            initialClient={initialClient}
            token={create.data?.token}
            onClose={close}
            summary={[
              name.trim(),
              permissionLabel(role),
              scope(
                action.kind === "guide"
                  ? action.token
                  : {
                      spaceIds: role && space ? [space] : spaceIds,
                      serviceRole: role,
                      expiresAt: create.data?.expiresAt ?? null,
                    },
              ),
            ].join(" · ")}
          />
        ) : (
          <form
            className="grid min-w-0 grid-cols-1 gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (ready) create.mutate()
            }}
          >
            <DialogHeader>
              <DialogTitle className="break-words pr-5">
                {title}
                {old && ` · ${old.name}`}
              </DialogTitle>
              <DialogDescription>
                {old
                  ? m.settings_tokens_replace_hint()
                  : m.settings_tokens_new_description()}
              </DialogDescription>
            </DialogHeader>
            {!old && (
              <Field>
                <FieldLabel htmlFor="token-name">
                  {m.settings_tokens_name_label()}
                </FieldLabel>
                <Input
                  id="token-name"
                  ref={nameRef}
                  value={name}
                  maxLength={100}
                  disabled={create.isPending}
                  placeholder={m.settings_tokens_name_placeholder()}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
            )}
            <fieldset
              className="grid min-w-0 gap-1.5"
              disabled={create.isPending}
            >
              <legend className="mb-2 text-xs text-muted-foreground">
                {m.settings_service_role()}
              </legend>
              {(fixed ? [role] : permissions).map((option) => (
                <label
                  key={option ?? "personal"}
                  className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border px-3 py-2 has-checked:border-iris has-checked:bg-iris-muted"
                >
                  <input
                    type="radio"
                    className="mt-1 accent-iris"
                    name="permission"
                    checked={role === option}
                    disabled={fixed || !canAutomate}
                    onChange={() => setRole(option)}
                  />
                  <span className="text-sm font-medium">
                    {permissionLabel(option)}
                    {role === option && (
                      <span className="mt-1 block text-xs font-normal leading-relaxed text-muted-foreground">
                        {option === "edit"
                          ? m.settings_service_warning()
                          : option === "import"
                            ? m.settings_service_read()
                            : m.settings_tokens_approval_hint()}
                      </span>
                    )}
                  </span>
                </label>
              ))}
              {!canAutomate && !fixed && (
                <p className="text-xs text-muted-foreground break-words">
                  {m.settings_tokens_requirements()}
                </p>
              )}
            </fieldset>
            {role ? (
              <div className="grid min-w-0 gap-3 sm:grid-cols-[1.5fr_1fr]">
                <ChoiceField
                  label={m.settings_space_label()}
                  items={spaces}
                  value={space}
                  onChange={setSpace}
                  disabled={fixed || create.isPending}
                />
                <ServiceDuration
                  value={days}
                  onChange={setDays}
                  disabled={create.isPending}
                />
                {(!spaces.length || (fixed && !space)) && (
                  <p className="text-xs text-destructive sm:col-span-2">
                    {m.client_spaces_gone()}
                  </p>
                )}
              </div>
            ) : fixed && old ? (
              <p className="text-sm">{scope(old)}</p>
            ) : (
              <fieldset disabled={create.isPending} className="min-w-0">
                <ClientSpacesChoice
                  sharedSpaces={shared}
                  value={spaceIds}
                  onChange={setSpaceIds}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  {m.settings_tokens_forever()}
                </p>
              </fieldset>
            )}
            {create.error && (
              <p role="alert" className="text-sm text-destructive">
                {m.settings_tokens_create_failed()}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={create.isPending}
                onClick={close}
              >
                {m.settings_cancel()}
              </Button>
              <Button type="submit" size="sm" disabled={!ready}>
                {create.isPending
                  ? m.settings_tokens_creating()
                  : old
                    ? m.settings_tokens_regenerate()
                    : m.settings_tokens_create()}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
