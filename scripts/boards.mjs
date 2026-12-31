// Node 22.18+ runs the shared file reader directly. No npm install required.
// Never take a bearer token on the command line, send it on redirects or
// silently resubmit a proposal that might already be waiting in a member's tab.
import { readFile, stat, writeFile } from "node:fs/promises"
import { basename } from "node:path"
import { parseArgs } from "node:util"
import {
  batchFiles,
  checkBodySize,
  isGalleryImage,
} from "../src/features/drawings/batch-files.ts"

const usage = `Set EXCALISELF_URL and EXCALISELF_TOKEN in the environment.
node scripts/boards.mjs <command> [options]
  spaces
  list [--space ID] [--folder ID]
  folders [--space ID]
  import --space ID --key KEY [--folder ID] [--dry-run] [--attach]
         [--gallery-name NAME] [--columns 1..12] FILE...
  inspect --id ID [--element ID ...] [--change CHANGE_ID]
  read --id ID
  history --id ID
  export --id ID --out FILE.png|FILE.svg|FILE.excalidraw
  preview --id ID [--input EDIT.json] [--out FILE.png] [PICTURE...]
  propose --id ID --summary TEXT [--input EDIT.json] [PICTURE...]
  status --change PROPOSAL_ID
  append --id ID --key KEY --summary TEXT [--input EDIT.json] [PICTURE...]
  commit --id ID --key KEY --revision REV --summary TEXT [--input EDIT.json] [PICTURE...]
  rollback --id ID --key KEY --revision REV --summary TEXT --change CHANGE_ID
An edit file may contain add, change, remove, brief, images or gallery.
Pass --columns with local pictures. Append, commit and rollback need an edit service.
Use read or inspect for the revision. A service preview is optional.
An append accepts new content only, without a revision.
Import, append, commit and rollback verify the resulting revisions and images.
Retry only the identical write with its original key and credential.`

const string = { type: "string" }
const flag = { type: "boolean" }
const definition = {
  space: string,
  key: string,
  id: string,
  element: { type: "string", multiple: true },
  revision: string,
  change: string,
  summary: string,
  folder: string,
  columns: string,
  "gallery-name": string,
  input: string,
  out: string,
  attach: flag,
  "dry-run": flag,
  help: flag,
}

function client() {
  const token = process.env.EXCALISELF_TOKEN
  if (!token || /\s/.test(token))
    throw new Error("Set EXCALISELF_TOKEN to a single bearer token.")
  const base = URL.parse(process.env.EXCALISELF_URL ?? "")
  if (
    !base ||
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash ||
    !(
      base.protocol === "https:" ||
      (base.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))
    )
  )
    throw new Error(
      "Set EXCALISELF_URL to the HTTPS origin. Plain HTTP is allowed only on loopback.",
    )
  const protocol = "2025-11-25"
  let id = 0
  const send = async (path, body) => {
    const response = await fetch(base.origin + path, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(90000),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        ...(path === "/api/mcp" ? { "MCP-Protocol-Version": protocol } : {}),
      },
      body,
    })
    if (!response.ok) {
      const error =
        path === "/api/import-batch"
          ? (await response.json().catch(() => null))?.error
          : null
      throw new Error(
        `HTTP ${response.status} ${typeof error === "string" ? error : response.status === 401 ? "Check the token, role and expiry." : "Request refused."}`,
      )
    }
    return response
  }
  const rpc = async (method, params, notification = false) => {
    const requestId = notification ? undefined : ++id
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: requestId,
      method,
      params,
    })
    if (Buffer.byteLength(body) > 4 * 1024 * 1024)
      throw new Error("Split this edit. MCP requests must fit in 4 MiB.")
    const response = await send("/api/mcp", body)
    const text = await response.text()
    if (notification) return
    const events = response.headers
      .get("content-type")
      ?.includes("text/event-stream")
      ? text
          .split(/\r?\n\r?\n/)
          .map((event) =>
            event
              .split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trimStart())
              .join("\n"),
          )
          .filter(Boolean)
      : [text]
    const reply = events
      .map((data) => JSON.parse(data))
      .find((value) => value.id === requestId)
    if (!reply || reply.error)
      throw new Error(reply?.error?.message ?? "MCP response unavailable.")
    return reply.result
  }
  return {
    origin: base.origin,
    async start() {
      await rpc("initialize", {
        protocolVersion: protocol,
        capabilities: {},
        clientInfo: { name: "excaliself-boards", version: "1" },
      })
      await rpc("notifications/initialized", {}, true)
    },
    async batch(payload) {
      const body = JSON.stringify(payload)
      checkBodySize(body)
      return (await send("/api/import-batch", body)).json()
    },
    async tool(name, args = {}) {
      const result = await rpc("tools/call", { name, arguments: args })
      const text = result.content.find((c) => c.type === "text")?.text
      if (result.isError) throw new Error(text ?? "MCP tool refused.")
      return {
        data: name === "read_drawing" ? { text } : JSON.parse(text),
        attachment: result.content.find(
          (c) => c.type === "image" || c.type === "resource",
        ),
      }
    },
  }
}

async function localFiles(paths, opts) {
  if (!paths.length || paths.length > 178)
    throw new Error("Select 1 to 178 local files.")
  const files = []
  for (const path of paths) {
    const info = await stat(path)
    if (!info.isFile()) throw new Error("Use regular files only.")
    files.push({
      name: basename(path),
      size: info.size,
      text: async () =>
        new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path)),
      base64: async () => (await readFile(path)).toString("base64"),
    })
  }
  if (opts.columns !== undefined && !/^([1-9]|1[0-2])$/.test(opts.columns))
    throw new Error("--columns must be an integer from 1 to 12.")
  return batchFiles(files, {
    galleryName: opts["gallery-name"] ?? "Gallery",
    columns: opts.columns ? Number(opts.columns) : undefined,
    attach: opts.attach,
  })
}

async function localEdit(paths, opts) {
  let edit = {}
  if (opts.input) {
    if ((await stat(opts.input)).size > 4 * 1024 * 1024)
      throw new Error("Edit JSON exceeds 4 MiB.")
    try {
      edit = JSON.parse(await readFile(opts.input, "utf8"))
    } catch {
      throw new Error("Cannot read the edit JSON file.")
    }
    if (
      !edit ||
      typeof edit !== "object" ||
      Array.isArray(edit) ||
      Object.keys(edit).some(
        (k) =>
          ![
            "add",
            "change",
            "remove",
            "images",
            "gallery",
            "brief",
            "libraryItems",
            "embeds",
          ].includes(k),
      )
    )
      throw new Error(
        "Supply only edit fields in --input. Keep the id, key, revision and summary on the command line.",
      )
  }
  if (paths.length) {
    if (edit.gallery || !paths.every((p) => isGalleryImage(basename(p))))
      throw new Error("Pass picture files or a gallery in --input, only once.")
    edit.gallery = (await localFiles(paths, opts))[0].gallery
  }
  if (!Object.keys(edit).length)
    throw new Error("Provide --input or picture files.")
  return edit
}

async function save(file, attachment) {
  const data =
    attachment?.type === "image" ? attachment.data : attachment?.resource?.blob
  if (!data) throw new Error("The server returned no attachment.")
  await writeFile(file, Buffer.from(data, "base64"), {
    mode: 0o600,
    flag: "wx",
  })
}

async function verify(api, receipt, scoped = false) {
  const url = `${api.origin}/draw/${encodeURIComponent(receipt.id)}`
  try {
    const { data } = await api.tool("inspect_drawing", {
      id: receipt.id,
      ...(scoped && { changeId: receipt.changeId }),
    })
    const exact =
      data.revision === receipt.revision &&
      data.images === receipt.images &&
      data.elements === receipt.elements
    const unchanged =
      scoped &&
      data.changeId === receipt.changeId &&
      data.changeStatus === "unchanged"
    const verified =
      (exact || unchanged) &&
      data.space === receipt.space &&
      data.missingImages === 0
    if (!verified) process.exitCode = 2
    return {
      ...receipt,
      url,
      saved: true,
      verified,
      ...(data.changeStatus && { changeStatus: data.changeStatus }),
      ...(!verified && {
        warning:
          "Saved. Inspect the current objects and images before planning another write. Do not repeat the edit with a new key.",
      }),
      currentRevision: data.revision,
      missingImages: data.missingImages,
      imageBytes: data.imageBytes,
    }
  } catch {
    process.exitCode = 2
    return {
      ...receipt,
      url,
      saved: true,
      verified: false,
      error:
        "Saved. Inspect this drawing again to confirm its current revision.",
    }
  }
}

// The first base64url character of a native id can be a dash. Node would
// treat that value as another option. Preserve actual flags and the end of
// options marker. --element=VALUE always works for unusual imported ids.
function commandArgs(args) {
  const result = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === "--") return result.concat(args.slice(i))
    const next = args[i + 1]
    if (
      arg === "--element" &&
      next &&
      /^-[\w-]+$/.test(next) &&
      next !== "--" &&
      (!next.startsWith("--") || !Object.hasOwn(definition, next.slice(2)))
    ) {
      result.push(`--element=${next}`)
      i++
    } else result.push(arg)
  }
  return result
}

async function run() {
  const {
    values: opts,
    positionals: [command, ...paths],
  } = parseArgs({
    args: commandArgs(process.argv.slice(2)),
    allowPositionals: true,
    options: definition,
  })
  if (!command || opts.help || command === "help") return console.log(usage)
  const allowed = {
    spaces: [],
    list: ["space", "folder"],
    folders: ["space"],
    import: [
      "space",
      "key",
      "folder",
      "dry-run",
      "attach",
      "columns",
      "gallery-name",
    ],
    inspect: ["id", "element", "change"],
    read: ["id"],
    history: ["id"],
    export: ["id", "out"],
    preview: ["id", "input", "out", "columns"],
    propose: ["id", "input", "summary", "columns"],
    status: ["change"],
    append: ["id", "input", "key", "summary", "columns"],
    commit: ["id", "input", "key", "revision", "summary", "columns"],
    rollback: ["id", "change", "key", "revision", "summary"],
  }
  if (
    !Object.hasOwn(allowed, command) ||
    Object.keys(opts).some((k) => !allowed[command].includes(k)) ||
    (paths.length &&
      !["import", "preview", "propose", "append", "commit"].includes(command))
  )
    throw new Error("Unexpected command, option or file. See --help.")
  const need = (k) => {
    if (!opts[k]?.trim()) throw new Error(`Provide --${k}.`)
    return opts[k]
  }
  const api = client()
  const output = (value) => console.log(JSON.stringify(value, null, 2))
  await api.start()
  if (command === "import") {
    const space = need("space"),
      idempotencyKey = need("key")
    const drawings = await localFiles(paths, opts)
    const batch = await api.batch({
      space,
      folderId: opts.folder,
      idempotencyKey,
      dryRun: !!opts["dry-run"],
      drawings,
    })
    if (batch.saved) {
      for (const [i, receipt] of batch.drawings.entries())
        batch.drawings[i] = {
          name: drawings[i].name,
          ...(await verify(api, receipt)),
        }
    }
    return output(batch)
  }
  const args = {}
  if (allowed[command].includes("id")) args.id = need("id")
  if (
    command === "rollback" ||
    command === "status" ||
    opts.change !== undefined
  )
    args[command === "status" ? "editId" : "changeId"] = need("change")
  if (allowed[command].includes("summary")) args.summary = need("summary")
  if (allowed[command].includes("revision"))
    args.baseRevision = need("revision")
  if (allowed[command].includes("key")) args.idempotencyKey = need("key")
  if (opts.element) args.elementIds = opts.element
  if (opts.space) args.space = opts.space
  if (opts.folder) args.folderId = opts.folder
  if (allowed[command].includes("input"))
    Object.assign(args, await localEdit(paths, opts))
  const tools = {
    spaces: "list_spaces",
    folders: "list_folders",
    list: "list_drawings",
    read: "read_drawing",
    inspect: "inspect_drawing",
    history: "drawing_history",
    status: "get_drawing_edit",
    preview: "preview_drawing_edit",
    propose: "edit_drawing",
    append: "append_drawing",
    commit: "commit_drawing_edit",
    rollback: "rollback_drawing_edit",
  }
  if (command === "export") {
    const out = need("out")
    if (out.endsWith(".excalidraw")) {
      tools.export = "export_scene"
      args.includeImages = true
    } else if (/\.(png|svg)$/.test(out)) {
      tools.export = "export_drawing"
      args.format = out.split(".").at(-1)
    } else throw new Error("Export to .png, .svg or .excalidraw.")
  }
  if (command === "preview" && opts.out && !opts.out.endsWith(".png"))
    throw new Error("Preview to .png.")
  const { data, attachment } = await api.tool(tools[command], args)
  if (opts.out) await save(opts.out, attachment)
  return output(
    ["append", "commit", "rollback"].includes(command)
      ? await verify(
          api,
          data,
          command === "append" || opts.revision?.startsWith("selection:"),
        )
      : data,
  )
}

run().catch((error) => {
  // Do not dump request bodies, file contents, environment or stack traces.
  const message = String(error.message)
    .replaceAll(process.env.EXCALISELF_TOKEN || "\0", "[redacted]")
    .replace(/data:image\S+/g, "[image]")
    .slice(0, 1000)
  console.error(message)
  process.exitCode = 1
})
