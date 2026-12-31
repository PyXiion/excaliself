import { useQuery } from "@tanstack/react-query"
import { useId } from "react"
import { sharedSpaceName } from "@/components/space-label"
import { Field, FieldLabel } from "@/components/ui/field"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { currentUserQueryOptions } from "@/features/account/queries"
import { TEAM_SPACE } from "@/features/spaces/space-ids"
import { m } from "@/paraglide/messages"
import { getLocale } from "@/paraglide/runtime"

export function useEditableSpaces() {
  const { data: user } = useQuery(currentUserQueryOptions())
  const spaces = (user?.sharedSpaces ?? [])
    .filter((space) => space.permission === "edit")
    .map((space) => ({ value: space.id, label: sharedSpaceName(space) }))
  // A solo admin's empty Team is hidden in the navigation but is a real
  // shared Space. They can populate it before inviting another member.
  if (
    user?.role === "admin" &&
    user.inTeam &&
    !spaces.some((s) => s.value === TEAM_SPACE)
  )
    spaces.unshift({ value: TEAM_SPACE, label: m.spaces_team() })
  const labels = spaces.map((s) => s.label)
  return spaces.map((s) =>
    labels.indexOf(s.label) === labels.lastIndexOf(s.label)
      ? s
      : { ...s, label: `${s.label} · ${s.value}` },
  )
}

export function ServiceDuration({
  value,
  onChange,
  disabled,
}: {
  value: 1 | 7 | 30
  onChange: (days: 1 | 7 | 30) => void
  disabled?: boolean
}) {
  const duration = new Intl.NumberFormat(getLocale(), {
    style: "unit",
    unit: "day",
    unitDisplay: "long",
  })
  return (
    <ChoiceField
      label={m.settings_service_duration()}
      value={value}
      onChange={onChange}
      disabled={disabled}
      items={([1, 7, 30] as const).map((days) => ({
        value: days,
        label: duration.format(days),
      }))}
    />
  )
}

export function ChoiceField<T extends string | number>({
  label,
  value,
  onChange,
  items,
  disabled,
}: {
  label: string
  value: T | null
  onChange: (value: T) => void
  items: { value: T; label: string }[]
  disabled?: boolean
}) {
  const id = useId()
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select<T>
        items={items}
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) onChange(next)
        }}
      >
        <SelectTrigger
          id={id}
          className="w-full min-w-0 *:data-[slot=select-value]:truncate"
        >
          <SelectValue
            placeholder={
              items.find((item) => item.value === value)?.label ??
              m.settings_space_choose()
            }
          />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}
