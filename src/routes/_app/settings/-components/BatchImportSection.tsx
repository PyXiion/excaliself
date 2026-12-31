import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { CheckCircle2, Files, LoaderCircle } from "lucide-react"
import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  acceptedBatchFiles,
  BatchFileError,
  type BatchItem,
  batchFiles,
  checkBodySize,
  isGalleryImage,
} from "@/features/drawings/batch-files"
import { drawingsQueryOptions } from "@/features/drawings/queries"
import { foldersQueryOptions } from "@/features/folders/queries"
import { folderPaths } from "@/features/folders/subtree"
import { PRIVATE_SPACE } from "@/features/spaces/space-ids"
import { m } from "@/paraglide/messages"
import { ChoiceField, useEditableSpaces } from "./SpaceChoice"

type Body = {
  space: string
  folderId?: string
  idempotencyKey: string
  drawings: BatchItem[]
}
type Report = {
  saved: boolean
  drawings: { elements: number; images: number; id?: string }[]
}

function base64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(String(reader.result).split(",")[1])
    reader.readAsDataURL(file)
  })
}

async function send(payload: Body, dryRun: boolean): Promise<Report> {
  const body = JSON.stringify({ ...payload, dryRun })
  checkBodySize(body)
  const response = await fetch("/api/import-batch", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Excaliself-Import": "settings",
    },
    credentials: "same-origin",
    redirect: "error",
    body,
  })
  if (response.status === 413) throw new BatchFileError("size", "")
  const result = await response.json()
  if (!response.ok)
    throw new Error(typeof result.error === "string" ? result.error : "")
  if (
    result.saved !== !dryRun ||
    result.drawings.length !== payload.drawings.length
  )
    throw new Error()
  return result
}

/** Two explicit steps. Keep exactly the checked payload and key until the
 * destination or input changes. A lost response can safely be retried. */
export function BatchImportSection() {
  const queryClient = useQueryClient()
  const spaces = [
    { value: PRIVATE_SPACE, label: m.spaces_private() },
    ...useEditableSpaces(),
  ]
  const { data: folders = [] } = useQuery(foldersQueryOptions())
  const [space, setSpace] = useState(PRIVATE_SPACE)
  const [folderId, setFolderId] = useState("")
  const choices = [
    { value: "", label: m.gallery_selection_no_folder() },
    ...[...folderPaths(folders.filter((f) => f.space === space))].map(
      ([value, label]) => ({ value, label }),
    ),
  ]
  const [files, setFiles] = useState<File[]>([])
  const [name, setName] = useState<string>(m.settings_batch_gallery())
  const [columns, setColumns] = useState("")
  const [attach, setAttach] = useState(false)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const [error, setError] = useState("")
  const [plan, setPlan] = useState<{ body: Body; report: Report } | null>(null)
  const count = files.filter((file) => isGalleryImage(file.name)).length
  const canAttach = count > 0 && files.length - count === 1
  const valid =
    files.length > 0 &&
    spaces.some((s) => s.value === space) &&
    choices.some((f) => f.value === folderId) &&
    (!count ||
      ((attach || name.trim()) &&
        (!columns || /^([1-9]|1[0-2])$/.test(columns))))
  const edit = () => {
    setError("")
    setPlan(null)
  }
  const choose = (next: File[]) => {
    if (!next.length || running.current) return
    edit()
    setFiles(next)
    setAttach(false)
  }
  const submit = async () => {
    if (!valid || running.current || plan?.report.saved) return
    running.current = true
    setBusy(true)
    setError("")
    try {
      const body = plan?.body ?? {
        space,
        folderId: folderId || undefined,
        idempotencyKey: crypto.randomUUID(),
        drawings: await batchFiles(
          files.map((file) => ({
            name: file.name,
            size: file.size,
            text: async () =>
              new TextDecoder("utf-8", { fatal: true }).decode(
                await file.arrayBuffer(),
              ),
            base64: () => base64(file),
          })),
          {
            galleryName: name,
            columns: columns ? Number(columns) : undefined,
            attach,
          },
        ),
      }
      const report = await send(body, !plan)
      setPlan({ body, report })
      if (report.saved)
        void queryClient.invalidateQueries({
          queryKey: drawingsQueryOptions().queryKey,
        })
    } catch (reason) {
      setError(
        reason instanceof BatchFileError
          ? reason.code === "size"
            ? m.settings_batch_size()
            : m.settings_batch_files()
          : reason instanceof Error &&
              reason.message &&
              !(reason instanceof TypeError)
            ? reason.message
            : m.settings_batch_error(),
      )
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  const saved = plan?.report.saved
  const thumbnails = plan?.body.drawings
    .find((item) => item.gallery)
    ?.gallery?.images.slice(0, 8)
  return (
    <section
      className="grid min-w-0 gap-4"
      aria-label={m.settings_batch_title()}
    >
      <div>
        <h2 className="text-sm font-medium text-foreground">
          {m.settings_batch_title()}
        </h2>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {m.settings_batch_description()}
        </p>
      </div>
      {!saved && (
        <>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <ChoiceField
              disabled={busy}
              label={m.settings_space_label()}
              value={space}
              items={spaces}
              onChange={(value) => {
                edit()
                setSpace(value)
                setFolderId("")
              }}
            />
            <ChoiceField
              disabled={busy}
              label={m.gallery_filter_folder()}
              value={folderId}
              items={choices}
              onChange={(value) => {
                edit()
                setFolderId(value)
              }}
            />
          </div>
          <label
            className="flex min-w-0 cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-dashed border-border py-5 text-center text-xs text-muted-foreground transition-colors hover:bg-accent focus-within:ring-2 focus-within:ring-iris-ring"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault()
              event.stopPropagation()
              choose([...event.dataTransfer.files])
            }}
          >
            <input
              className="sr-only"
              type="file"
              multiple
              disabled={busy}
              accept={acceptedBatchFiles}
              onChange={(event) => {
                choose([...(event.currentTarget.files ?? [])])
                event.currentTarget.value = ""
              }}
            />
            <Files className="size-5 text-iris" />
            <span className="font-medium text-foreground">
              {m.settings_import_files_drop()}
            </span>
            {files.length
              ? m.settings_batch_selected({
                  files: files.length,
                  images: count,
                })
              : m.settings_batch_size()}
          </label>
          {count > 0 && (
            <>
              <div className="grid min-w-0 gap-3 sm:grid-cols-[2fr_1fr]">
                <Field>
                  <FieldLabel htmlFor="gallery-name">
                    {m.settings_batch_name()}
                  </FieldLabel>
                  <Input
                    id="gallery-name"
                    maxLength={200}
                    disabled={busy || attach}
                    value={name}
                    onChange={(event) => {
                      edit()
                      setName(event.target.value)
                    }}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="gallery-columns">
                    {m.settings_batch_columns()}
                  </FieldLabel>
                  <Input
                    id="gallery-columns"
                    disabled={busy}
                    type="number"
                    min={1}
                    max={12}
                    placeholder="1–12"
                    value={columns}
                    onChange={(event) => {
                      edit()
                      setColumns(event.target.value)
                    }}
                  />
                </Field>
              </div>
              {canAttach && (
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={attach}
                    onChange={(event) => {
                      edit()
                      setAttach(event.target.checked)
                    }}
                  />
                  {m.settings_batch_attach()}
                </label>
              )}
            </>
          )}
        </>
      )}
      {plan && (
        <div className="grid min-w-0 gap-3 rounded-xl border border-border/70 p-4">
          <p
            className="flex items-center gap-1.5 text-sm font-medium"
            role="status"
          >
            <CheckCircle2 className="size-4 text-iris" />
            {saved ? m.settings_batch_saved() : m.settings_batch_checked()}
          </p>
          {thumbnails?.length ? (
            <div className="flex gap-2 overflow-hidden">
              {thumbnails.map((image, i) => (
                <img
                  key={`${image.caption}-${i}`}
                  alt={image.caption}
                  src={image.dataUrl}
                  className="size-12 shrink-0 rounded-lg bg-well object-contain"
                />
              ))}
            </div>
          ) : null}
          <ul className="divide-y divide-border/60 text-xs">
            {plan.report.drawings.map((drawing, i) => {
              const title = plan.body.drawings[i].name
              return (
                <li
                  key={`${title}-${i}`}
                  className="flex flex-wrap items-center justify-between gap-1.5 py-2"
                >
                  {drawing.id ? (
                    <Link
                      className="truncate font-medium text-iris-strong hover:underline"
                      to="/draw/$id"
                      params={{ id: drawing.id }}
                    >
                      {title}
                    </Link>
                  ) : (
                    <span className="truncate font-medium">{title}</span>
                  )}
                  <span className="text-muted-foreground">
                    {m.settings_batch_counts({
                      elements: drawing.elements,
                      images: drawing.images,
                    })}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {error && (
        <p role="alert" className="break-words text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end">
        {saved ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              edit()
              setFiles([])
              setAttach(false)
            }}
          >
            {m.settings_import_more()}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={!valid || busy}
            onClick={() => void submit()}
          >
            {busy && <LoaderCircle className="size-4 animate-spin" />}
            {plan
              ? m.settings_import_start({ count: plan.report.drawings.length })
              : m.settings_batch_check()}
          </Button>
        )}
      </div>
    </section>
  )
}
