---
title: "Excaliself MCP: connect Claude, ChatGPT, and other AI clients"
description: Let Claude, ChatGPT, Claude Code, and other MCP clients find, read, create, import, change, export, comment on, and trash drawings, with member approval for standard edits and optional service credentials in the PyXiion fork.
---

Excaliself has an [MCP](https://modelcontextprotocol.io) server at `/api/mcp`.
Your AI client brings the model, so the instance needs no LLM API key.

In Excaliself, open **Settings**, then **AI assistants**. Each assistant has a
row: click **Connect** and follow the steps. Most clients sign in with OAuth:
they open an Excaliself page where you sign in and click **Allow**. You need
no token.

## Claude

This works in Claude on the web, on desktop, and on mobile.

1. Under **AI assistants**, click **Connect** on the Claude row, then
   **Add to Claude**. Claude opens its **Add custom connector** dialog with
   the name and URL filled in. Click **Continue**.
2. Keep **OAuth** as the sign-in method, choose
   **Automatic registration (DCR)**, and click **Add**.
3. When Excaliself opens, sign in if you need to, with your password or
   single sign-on, and click **Allow**.

To add it by hand instead, open **Customize**, then **Connectors** in Claude,
click **+ Add**, then **Add custom connector**, and enter the URL
`https://<your instance>/api/mcp`. Then follow steps 2 and 3.

Anthropic's servers connect to your instance, not your browser. The instance
must be on the public internet over HTTPS on the standard port 443, with an
IPv4 address. Claude can't connect to a URL with another port, such as
`https://draw.example.com:8443`. If a firewall stands in front of it, allow
Claude's IP range `160.79.104.0/21`.
When the instance runs on plain HTTP, on a private address, or on another
port, the settings page says that Claude can't reach it.

## ChatGPT

OpenAI lets you add a custom MCP server on the web only. Full tool access
needs a Business, Enterprise, or Edu plan. On other plans, ChatGPT may limit
the server to read tools. On Business plans, only workspace admins and
owners can add one. On Enterprise and Edu, admins choose who can.

1. Under **AI assistants**, click **Connect** on the ChatGPT row, and copy
   the server URL.
2. In ChatGPT, open **Plugins**. Click **+**, then **Add custom MCP server**.
3. Name it Excaliself, paste the URL, and choose **OAuth**.
4. Accept the warning, click **Create as a plugin**, and install it. When
   Excaliself opens, click **Allow**.

Like Claude, ChatGPT connects from its own servers, so the instance must be
on public HTTPS.

## Claude Code

Claude Code signs in with OAuth too, and it also works with an instance on
your own network:

```bash
claude mcp add --transport http excaliself https://draw.example.com/api/mcp
```

Then run `/mcp` in Claude Code, choose **excaliself**, and sign in.

## Other clients

For clients that use Streamable HTTP, the URL is
`https://<your instance>/api/mcp`. A client that supports OAuth with
dynamic client registration signs in by itself.

To use a token, go to **AI assistants → Access tokens → New token**.
Choose permissions and spaces, then save the token. It appears only once.
Reopen the instructions from **⋯ → Connection instructions**.

**Send to your agent** copies a setup message with the server URL and a
read-only check. Provide the token separately as a secret named
`EXCALISELF_TOKEN`. Keep it out of chat. For manual setup, use the commands
below with your own instance URL. Other Streamable HTTP clients can send
the header `Authorization: Bearer <token>`.

### Hermes

Run the [Hermes MCP wizard](https://hermesagent.com/docs/user-guide/features/mcp):

```bash
hermes mcp add excaliself --url https://draw.example.com/api/mcp
```

Answer yes to authentication, enter the raw token at the prompt and select
tools. Check with `hermes mcp test excaliself`. In a running Hermes session
use `/reload mcp`.

### Codex

Set `EXCALISELF_TOKEN` to the raw token in the environment that launches
[Codex](https://developers.openai.com/codex/mcp/). Run:

```bash
codex mcp add excaliself --url https://draw.example.com/api/mcp --bearer-token-env-var EXCALISELF_TOKEN
```

Restart Codex and check `/mcp`. The configuration stores the variable name.

### Claude with a token

For a publicly reachable HTTPS server, open **Connectors → Add custom
connector** in [Claude](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp).
Enter the URL, then choose **API key → Authorization: Bearer**. Paste the
raw token. Claude adds the prefix. For a managed workspace, ask the owner
to configure the connector.

For [Claude Code](https://code.claude.com/docs/en/mcp), set
`EXCALISELF_TOKEN` in Bash or zsh. Run this from the project directory:

```bash
claude mcp add --transport http excaliself https://draw.example.com/api/mcp \
  --header "Authorization: Bearer $EXCALISELF_TOKEN"
```

The CLI saves the resolved token locally. Check the connection with `/mcp`.

## Try it in preview mode

In [preview mode](/docs/environment/#previews), the instance has a public
access token for the example admin: `exs_preview-mode-public-token`. Use it
to try a client, or to let an MCP inspector list the tools, with no sign-in:

```bash
docker run -d --rm --name excaliself-preview -p 127.0.0.1:3000:3000 -e PREVIEW_MODE=true ghcr.io/maciekzygmunt/excaliself
claude mcp add --transport http excaliself-preview http://localhost:3000/api/mcp \
  --header "Authorization: Bearer exs_preview-mode-public-token"
```

Only preview mode makes this token. Other instances refuse it. Stop the
preview with `docker stop excaliself-preview`.

### Over stdio

With `MCP_STDIO=true`, the preview also serves MCP on its standard input and
output, so your client starts the container itself and stops it when it
quits. For Claude Code:

```bash
claude mcp add excaliself-preview -- docker run -i --rm -p 127.0.0.1:3000:3000 -e PREVIEW_MODE=true -e MCP_STDIO=true ghcr.io/maciekzygmunt/excaliself
```

For Claude Desktop, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "excaliself-preview": {
      "command": "docker",
      "args": [
        "run", "-i", "--rm", "-p", "127.0.0.1:3000:3000",
        "-e", "PREVIEW_MODE=true", "-e", "MCP_STDIO=true",
        "ghcr.io/maciekzygmunt/excaliself"
      ]
    }
  }
}
```

The client acts as the example admin. To watch its drawings appear live,
open `http://localhost:3000/preview/login`. Without the `-p` option, the
client still works, but you can't open the app.

## Tools

- `list_spaces` lists the spaces you can use: your private space and every
  [shared space](/docs/team-space/) you are in, empty ones included. An admin
  sees every shared space. It also says where you
  [can edit and where you can only view](/docs/team-space/#edit-or-view).
  Wherever a tool takes a space, the client can pass
  its ID or its name, such as `team` or `Design`. If two shared spaces have
  the same name, the tool refuses the name and asks for the ID.
- `list_drawings`, `search_drawings`, and `list_folders` find drawings, with
  their space and folder. Each can show one space only.
- `read_drawing` describes a drawing: its shapes, text, and what the arrows
  connect. It includes HTML screen titles, element IDs and the first five
  button destinations on each screen. Pass
  `embedId` to [inspect one screen](#connect-html-screens).
- `export_drawing` exports a drawing as a PNG or SVG image, for example to put
  it in your documentation. `export_scene` exports it as an `.excalidraw`
  file. See [Export a drawing](#export-a-drawing).
- `create_drawing` makes a new drawing in your private space or in a
  [shared space](/docs/team-space/) you are in, optionally in a folder. Use
  Team library items on their own or combine them with shapes, arrows,
  [clickable HTML screens](#connect-html-screens) and a Mermaid flowchart.
  Mermaid `style` lines color the nodes (`fill` and `stroke`, as hex or named colors).
  It returns a picture of the new drawing and its layout issues.
- `preview_drawing` and `preview_drawing_edit` show what `create_drawing` or
  `edit_drawing` would make, as a picture with a list of layout issues,
  without saving or proposing anything. See
  [Check a drawing before you see it](#check-a-drawing-before-you-see-it).
- `import_scene` makes a new drawing from a `.excalidraw` file, as
  Excalidraw's **Save to file** writes it, with its images. It takes an
  optional name, space, and folder, like `create_drawing`. The whole call can
  be up to 4 MB. The server refuses a scene that Excalidraw can't open, and
  tells the client why. Images that the file does not carry show as
  placeholders.
- `list_library_items` lists the items in your [Team library](/docs/team-library/),
  if you are in Team:
  each item's ID, name, element types, a text sample, and size. To place copies,
  pass `libraryItems: [{ id, x, y }]` to `create_drawing` or `edit_drawing`.
  `x` and `y` set the top-left corner of each copy. Items with images can't
  be placed, because the library does not keep image files.
- Team members can use `import_library` to add the items of a
  `.excalidrawlib` file to the Team library. They appear in every Team
  member’s Library panel right away. The tool returns
  each item's ID with the same details as `list_library_items`, so the client
  can place them at once. Each item can have up to 500 native elements. If
  any item contains an image or cannot be placed, the whole import fails and
  the client learns which items to fix. Importing the same file again
  returns the IDs of the items already there. Existing items never change. The
  [library limits](/docs/team-library/#limits) apply. Keep the HTTP request
  under 4 MB and send large libraries as JSON text.
- `edit_drawing` proposes a change to an existing drawing: shapes, text, and
  arrows or HTML screens to add, change, or remove, and images to add. Nothing changes until
  you click **Apply**.
  See [Change a drawing](#change-a-drawing). `get_drawing_edit` tells the
  client whether you applied it.
- `create_folder` makes a folder in your private space or in a shared space
  you are in, optionally inside another folder.
- `move_drawing` moves a drawing into a folder, or to the top of its space.
  With a destination space, it moves the drawing to another
  [shared space](/docs/team-space/#move-work-between-shared-spaces) you are in,
  optionally into a folder there. `move_folder` does the same for a folder and
  everything in it. A move between spaces takes two calls. The first moves
  nothing. It tells the client who loses access and who gains it, so the
  client can ask you. Only the second call moves the item, and only if it
  repeats that preview within 10 minutes: the same item, spaces, and folder,
  with a receipt the server signed. If anything changed, or the item moved
  somewhere else in between, nothing moves. The server checks that a matching
  preview came first, but it cannot check that you said yes: asking you is up
  to the client. A client cannot move anything into or out of your private
  space.
- `trash_drawing` and `trash_folder` move a drawing, or a folder with
  everything in it, to the trash. `restore_drawing` and `restore_folder` take
  them out again.
- `list_comments` reads a drawing's [comment threads](/docs/comments/), with
  the shape each one is pinned to. `add_comment` starts a thread on a shape
  or on the drawing, `reply_to_comment` replies, and `resolve_comment`
  resolves or reopens a thread. Comments appear at once, shown as yours
  "via" the client's name.

## Style a drawing

Ask for “a clean architecture diagram with straight lines, square corners and a
regular font.” The client can set `style` once in `create_drawing`, including
when Mermaid lays out the diagram.

```json
{
  "name": "Request path",
  "mermaid": "flowchart LR\n  web[Web app] --> api[API] --> db[(Database)]",
  "style": { "roughness": 0, "roundness": "sharp", "fontFamily": "normal" }
}
```

These settings apply to shapes, connectors, text and Mermaid subgraphs.
Library copies and HTML screens keep their own appearance. A field on an
individual element overrides the drawing style for that element and its label.
The same fields work on new elements in `edit_drawing`'s `add` list.

- `fontFamily` accepts `hand-drawn` (Excalifont, the default), `normal` (Nunito)
  or `code` (Cascadia Code). Labels wrap and shapes size to fit the chosen font.
- `roughness` sets the stroke to clean (`0`), hand-drawn (`1`, the default) or
  extra sketchy (`2`).
- `fillStyle` sets how a background color fills a shape. Choose `solid` (the
  default), `hachure` or `cross-hatch`.
- `roundness` sets corners and bends to `sharp` or `round` (the default).
- `opacity` ranges from `0` (invisible) to `100` (fully opaque, the default).
- `textAlign` accepts `left`, `center` or `right`. By default, labels are centered
  and standalone text and subgraph titles align left.

## Check a drawing before you see it

Excaliself asks your AI client to inspect a PNG, fix layout problems and
preview again before it creates a drawing or sends you a proposal. This works
out of the box with the MCP connection. It needs no extra software or API key.

- `preview_drawing` takes the content of `create_drawing`. The client adds
  the name and destination when it creates the drawing.
- `preview_drawing_edit` takes the changes from `edit_drawing`. The client
  adds a summary when it sends you the proposal.

Previews save nothing and never ask you to approve a draft. Your client
decides whether to use the tools. You still choose **Apply** or **Discard**
on the final proposal. An admin can separately authorize a
[service to write directly](#parallel-service-edits) in the PyXiion fork.

The server renders the PNG in memory with the same renderer as
`export_drawing`. You can leave the drawing closed. A client with image
support can inspect the PNG, and a text-only client can still read the
layout issues. The PNG is at most 1568 pixels on its longest side.

An edit preview shows the result of **Apply** on the current drawing.
If someone edits the drawing before the client sends the proposal, the
result can change. When the whole drawing would be too small to read, it
shows the area around the change. The client can ask for the whole drawing
or only the change.

Each issue points to existing elements by ID and new ones by their place
in the input, such as `elements[2]` or `add[0]`. The checks flag likely
problems and can miss some or flag intentional choices.

- Overlaps between shapes, text, images and screens. The checks allow
  nested shapes, bound labels and parts of the same group.
- Text that runs past a shape's edge.
- Arrows that cross unrelated shapes or lose an endpoint during an edit.
- Elements hidden under an HTML screen.
- New shapes or labels that use a different stroke or font from the rest
  of the drawing.
- HTML content that may need scrolling to fit the screen.

For HTML screens the preview also lists buttons without a destination and what the
sanitizer removes, such as scripts, remote images, and CSS that loads files.

`create_drawing` returns the same picture and issues for the drawing it made.
If that picture fails, the drawing is still created, and the result says so.
A client that doesn't want the picture can pass `"feedback": false`.

### HTML screens in previews

The preview shows a wireframe of the sanitized HTML, including text, form
controls, inline images and basic styling. This helps the client spot missing
content and estimate whether it fits. The wireframe approximates the layout.
Fonts, shadows, grid and positioning can look different on the canvas.
The preview runs no scripts and loads no external resources.

### What a preview can't show

- Exports have no emoji font. A note names text with characters that the
  picture leaves out.
- A website embed appears as a placeholder.
- An image whose file the server doesn't have yet, for example one that was
  just pasted, is blank.

## Change a drawing

Ask your AI client for a change, for example "Add a CDN in front of the API".
The client reads the drawing and proposes the change. The drawing does not
change yet.

The client can also place items from your Team library, for example "Add a
login form made from the library's buttons". Each copy keeps its groups, labels,
and arrows. The library item does not change.

The client can add images too, for example a screenshot or a picture it made,
and point arrows and text at them. It sends each image in the call as a data
URL: PNG, JPEG, GIF, WebP, SVG, BMP, ICO, or AVIF, up to 2 MB each. The whole
call can be up to 4 MB, and a drawing holds up to 20 MB of images. The server
does not download images from links. Most AI clients write the image out as
text, so this works best for small images and SVG.

1. Open the drawing in Excaliself. The client gives you its link. If the
   drawing is open already, the proposal shows at once.
2. A card shows a preview of the drawing after the change: new elements in
   green, changed ones in blue, and removed ones in red. Click the preview to
   open it larger, on a canvas you can zoom and pan but not edit.
3. Click **Apply** or **Discard**.

On **Apply**, your browser makes the change on your canvas, as if you drew
it. Everyone with the drawing open sees it live, and you can undo it with
<kbd>⌘Z</kbd> or <kbd>Ctrl Z</kbd>. The client learns whether you applied or
discarded it.

- Only you see the card, in each of your tabs on that drawing. Other members
  and guests see the change only after you apply it.
- If someone changes the same shapes before you click **Apply**, nothing is
  applied. The client reads the drawing again and proposes the change again.
- A proposal expires after 30 minutes. A new proposal for the same drawing
  replaces the old one. Proposals are kept in memory, so a restart of the
  instance drops them, and nothing changes.

### Connect HTML screens

Ask your client to “Create a clickable trip planner with an overview, a
packing checklist and a button to go back.” Excaliself tells the client
about prototypes when it connects. The tool descriptions include a working
example. If your client has cached an older tool list, reconnect it.

With `create_drawing`, the client can create up to ten linked
[HTML screens](/docs/web-embed/) in one call. It can leave out the
coordinates to place the screens in a row, or set both `x` and `y` on
a screen to position it manually.

```json
{
  "name": "Trip planner",
  "embeds": [
    {
      "id": "overview",
      "html": "<h1>Overview</h1><button id='next'>Start packing</button>",
      "links": [{ "button": "next", "to": "packing" }]
    },
    {
      "id": "packing",
      "html": "<h1>Packing list</h1><label><input type='checkbox'> Water</label><button id='back'>Back</button>",
      "links": [{ "button": "back", "to": "overview" }]
    }
  ]
}
```

Each `button` matches a button's HTML ID. Each `to` names a screen in the
same call. The result includes the drawing URL and a `screenIds` map from
these local names to the saved element IDs.

For an existing drawing, use the same `embeds` field in `edit_drawing`.
A destination can also be an existing screen's element ID. You can
inspect the proposed HTML before you click **Apply**.

To inspect a screen, call `read_drawing` with the drawing's `id` and
the screen's element ID as `embedId`. It returns `html`, `buttons` and
`links`. Use the exact `key` from each button, especially when labels
repeat or a button has no HTML ID.

Use `change` with the screen's element ID to update `x`, `y`, `width`,
`height`, `html` or `links`. Omitting `links` keeps links on surviving
buttons with unique IDs or unambiguous labels. Passing an empty list clears them.

## Export a drawing

Ask your AI client for an image, for example "Put the System overview drawing
in the README as an SVG". The image looks like Excalidraw's own
**Export image**:

- **PNG** (the default) is a bitmap that every client can show. It has twice
  the drawing's size by default, so it stays sharp on high-density screens.
  A PNG can be at most 4096 × 4096 pixels.
- **SVG** stays sharp at any size. It contains the drawing's fonts, so its text
  looks the same everywhere, also in an `<img>` tag. Because of the fonts, a
  small drawing is still about 40 KB.

PNG and SVG exports show the title of each HTML screen as a placeholder.
Use `export_scene` to keep the HTML and its button destinations. Previews
show [wireframes of HTML screens](#html-screens-in-previews).

A PNG has no emoji font, so each emoji in its text becomes a space. A sign
that the text's font does not have, such as an arrow, comes from one of
Excalidraw's other fonts. An SVG leaves emoji to the viewer's system font.

The client can also ask for dark mode, a transparent background, more or less
space around the drawing, and a different size.

The image comes back to the client as an attachment. Claude Code saves it to a
file and copies it where you want it.

### As an `.excalidraw` file

Ask for the drawing as a file, for example "Save the System overview drawing
as an .excalidraw file in docs/". The file is the same as what Excalidraw's
**Save to file** writes, so Excalidraw, excalidraw.com, and Excaliself's
[import](/docs/import/) open it. If someone has the drawing open, the file
has their latest changes.

Images are left out unless the client asks for them: their elements stay in
the file, but show as missing images. With images, the file holds them as
base64 text and can get large. A file can be at most 10 MB.

## Limit a client to some spaces

By default a client can use every space you can use, and spaces you join
later. To keep one apart, such as a work assistant that must not see your
private drawings, choose **Only some spaces** and pick them. You see the
choice on the page with **Allow**, and in **New token**.

- The client finds, reads, and changes nothing outside the spaces you pick.
  This also holds when you are an admin.
- **Private** is one of the choices. Without it, the client must name a space
  each time it creates a drawing or folder.
- The Team library works only if you pick Team.
- The limit never gives more access than you have. In a space where you can
  only view, the client can still read and comment.

Under **AI assistants**, each connection and token shows the spaces it can
use. For OAuth, reconnect and disconnect the old connection. For a token,
choose **⋯ → Change permissions** and confirm with **Regenerate token**.
This immediately revokes the old token. Update your client with the new
token and refresh its tools. Use **⋯ → Regenerate token** directly to
replace the secret with the same permissions and spaces.

## Batch tools and service access in the PyXiion fork

Build this branch from source. A normal personal token or OAuth connection
keeps the standard approval workflow. The new tools use the existing Space
permissions. In a shared Space the same drawing and images are visible to
the other members of that Space.

- `import_batch` creates new drawings in one transaction. Pass an exact
  `space` ID, optional `folderId`, an `idempotencyKey` and `drawings`.
  Each item has a `name` and one or more of `scene` (.excalidraw JSON text
  or object), `brief` and `gallery`. Run with `dryRun: true` first. Then send
  the same input with `dryRun: false`. Any missing referenced file fails the batch.
- A gallery is an object with `images` (1–128 objects with `dataUrl` and
  optional `caption`), optional `columns` (1–12) and optional `x`, `y`.
  Omitting coordinates places it below the content. This same field works
  in `preview_drawing_edit`, `edit_drawing`, `commit_drawing_edit` and
  `append_drawing`.
- `inspect_drawing` returns the current element revision including live
  changes, element and distinct image counts, bytes and missing image IDs.
  Compare these to the receipt. For a visual check use `export_drawing`.
  `drawing_history` returns recent import, edit and rollback metadata.
  Appends appear as edits. Ordinary canvas edits change the revision and do
  not appear as service entries.
- Keep MCP requests under 4 MiB. The Settings form and `scripts/boards.mjs`
  use `POST /api/import-batch` for up to 32 MiB of encoded JSON. That route
  accepts a personal or service bearer token, or the same-origin Settings
  session with its form header. OAuth grants are for `/api/mcp` only.

Service access is disabled by default and in preview mode. An administrator
can set `MCP_SERVICE_TOKENS=true`, recreate the app container and issue a
separate expiring credential under **Settings → AI assistants → New token**.
Choose **Read and import** or **Automatic edits**, one shared Space and
1, 7 or 30 days. The default **Edit with approval** creates a personal token. A service can read and export drawings and import new ones in
one shared Space. Only the edit role can change existing drawings.
Service clients cannot propose or approve member edits, move or trash
drawings, change access, manage comments or write to the Team library.

### Parallel service edits

With the edit role, writes take effect immediately. Each write to an
existing drawing needs its `id`, a short `summary` and a fresh
`idempotencyKey`. A PNG preview is optional. Keep one app replica so every
writer uses the same live Room.

**Add an independent block.** Call `append_drawing` with `add`, `brief`,
`images`, `gallery` or a combination. The server places the block below the
latest content. Coordinates are local to the block. Arrows can connect
shapes created together in that request. An append cannot reference,
change or remove existing objects. It needs no `baseRevision`. Two workers
can append independently without choosing canvas positions.

For example, replace `DRAWING_ID` with the ID of a visitor map and send
this request to `append_drawing`. Save the shape ID from `createdIds`.

```json
{
  "id": "DRAWING_ID",
  "add": [{"type": "rectangle", "label": "Entrance", "width": 240}],
  "summary": "Add an entrance to the visitor map",
  "idempotencyKey": "visitor-map-add-01"
}
```

**Change specific objects.** Call `inspect_drawing` with `elementIds`
(1–500 distinct IDs) for a compact summary of the targets and their
dependencies. Alternatively, use `read_drawing` with `focusIds` (up to six
IDs) for the full summary. Both return `selectionRevision` to an edit service.
Pass it unchanged as `baseRevision` to `commit_drawing_edit`. Include only
`change` entries for exactly those IDs. A change elsewhere on the board can
proceed independently. A change to a target, its bound label or an attached
arrow can invalidate the selection.

To rename the entrance, pass the saved shape ID to `inspect_drawing`.

```json
{"id": "DRAWING_ID", "elementIds": ["SHAPE_ID"]}
```

In the commit, replace the placeholders with the same IDs and the entire
`selectionRevision` value, including its `selection:` prefix.

```json
{
  "id": "DRAWING_ID",
  "baseRevision": "SELECTION_REVISION",
  "change": [{"id": "SHAPE_ID", "label": "Visitor entrance"}],
  "summary": "Rename the entrance on the visitor map",
  "idempotencyKey": "visitor-map-entrance-01"
}
```

**Position additions, remove objects or combine operations.** Use the
full `revision` from `read_drawing` or `inspect_drawing` as `baseRevision`
for `commit_drawing_edit`. For a layout check, `preview_drawing_edit`
returns a PNG, issues and the full `baseRevision`. For a change-only edit,
the preview can also return `selectionRevision`. Any intervening scene
edit invalidates the full revision. The service accepts native diagram
edits and pictures. It cannot replace a raw scene or add HTML embeds or
library placements. Use the editor to move or resize an endpoint of an
elbow arrow so it can reroute the arrow while preserving fixed segments.

**Verify the result.** Save the receipt, including its `changeId` and full
resulting `revision`. Pass the drawing `id` and `changeId` to `inspect_drawing`.
The returned `changeStatus` is `current` if the full revision matches. After
other edits, `unchanged` means the affected objects and dependencies still
match, `changed` means they differ and `unverified` means the server no
longer has enough information to tell. Inspect the objects before deciding
whether to edit again.

Writes that create addressable objects return their native `createdIds`.
Use those IDs as `elementIds` in `inspect_drawing`. Edit a bound label through
its parent. Check `missingImages` and use `export_drawing` for a visual review.

| Result | Next step |
| --- | --- |
| Timeout or `DRAWING_BUSY` | Wait briefly and repeat the identical request with the same key and credential. A replay returns the original receipt, including any `createdIds`. |
| `REVISION_CONFLICT` | Reread the affected objects and replan. Review intervening changes before using a new revision. |
| `KEY_REUSED` | A different request already used this key. Check the original receipt and use a fresh key for a new operation. |

### Undo a service edit

Call `rollback_drawing_edit` with the drawing `id`, the original receipt's
`changeId` and its full resulting `revision` as `baseRevision`, plus a new
key and summary. Use the original revision even after another worker has
changed the drawing. A selection revision is never valid for rollback.

The same credential can undo an eligible append or selection-only edit
after unrelated edits if its objects and dependencies are still unchanged.
The drawing retains up to 16 of these protected inverses. Each must fit
within 64 KiB, cover at most 1,024 changed IDs and contain no file bytes.
Other service edits can be undone
only while their resulting revision is still current. A successful rollback
consumes the saved inverse. Inspect again after rollback. Only a member
can remove an imported drawing using Trash.

### Automatic edits for a connected OAuth assistant

A server admin can enable `MCP_SERVICE_TOKENS=true` and recreate the app. As
the signed-in admin, go to **Settings → AI assistants**, find the exact
connection, and choose **Automatic edits**. Verify the callback host. Pick
one of the shared Spaces that connection can already use and a term of 1, 7
or 30 days. Choose **Enable automatic edits**. This grants the edit role
above to the entire connection, including any workers sharing it. Every
other connection keeps its original permissions.

The old access token stops working. The OAuth client must refresh it and
reload its tool list. Verify that `list_spaces` returns the chosen Space and
`commit_drawing_edit` and `append_drawing` are available. A new sign-in
creates an ordinary grant.
If the client cannot refresh, a separate service token works in clients that
support an Authorization header. Never paste a secret into chat. Excaliself
cannot change the host client's policies about approving tool calls.

**Disconnect** revokes early. Expiry blocks the connection. Refresh never
extends the deadline. Disabling service mode or demoting the issuer blocks
access for as long as that condition holds. Disconnect to revoke permanently.

### Editable briefs

With a personal connection, pass this object to `preview_drawing` and then
use the same `brief` in `create_drawing` with a drawing name. A service can
use `brief` in a named `import_batch` item or, with the edit role, send it to
`append_drawing` with the drawing ID, summary and key.
An edit adds a page. To revise one, read its element IDs and send changes
to those IDs.

```json
{
  "brief": {
    "title": "Open workshop",
    "subtitle": "Visitor guide",
    "theme": "ocean",
    "columns": 2,
    "sections": [
      {
        "title": "At the entrance",
        "highlight": "Four stations",
        "items": ["Display a map.", "Label each station."]
      },
      {
        "title": "Walkthrough",
        "layout": "steps",
        "items": ["Pick a station.", "Try a demo.", "Collect a postcard."]
      }
    ]
  }
}
```

Each section and the header are separate native groups. Choose `ocean`
or `paper`, 1–3 columns, 1–12 sections and 1–6 items per section. A section
can use `notes` or `steps`. A gallery of three pictures per column aligns
with the page. Personal edits still need **Apply**. An edit service can
optionally preview the layout. Briefs do not grant extra tools.

### Agent cursors on shared drawings

Open a shared drawing as a Space member. A `read_drawing` highlights a
sample of existing objects. To show which items a worker is examining,
pass `focusIds` containing up to six visible element IDs in order. For a
single HTML screen use `embedId`. The server resolves all coordinates.

For workers on one connection, keep a short distinct `cursorId` on each
worker's reads, previews, appends, commits, rollbacks, inspections and exports. Use
1–32 letters, digits, hyphens or underscores. Omit it for one worker per
credential. This only controls visual continuity. Use separate credentials
for separate permissions, revocation and audit trails.

The Room sends members a temporary drawing-specific alias, an action and
up to six points. A preview uses existing positions. After **Apply** or a
successful service write, points can carry the outline of a saved object.
The cue contains no object IDs, text or image bytes. A replay or conflict
sends no edit event. Rendering renews the indicator on slow jobs. Between
calls there is no feed of an agent's mouse or reasoning.

New shapes briefly sparkle, connectors trace their path and edited text
gets an underline. Large batches highlight a sample. Unsupported shapes
still get a pointer. A check can move that pointer while a previous
highlight finishes. Up to six pointers follow pan and zoom. An edge marker
indicates an off-screen target. Reduced motion uses a stationary badge and
a short static outline. All cues pass clicks through and disappear on idle.
Guests receive no cues. The overlay never enters the drawing, exported
files, history or participant roster. Reload an open tab after upgrading.

## Access for personal clients

A personal token or a connected app acts as you: it sees what you see, unless you
[limit it to some spaces](#limit-a-client-to-some-spaces), and it can
trash what you can trash. It can create drawings and folders, move drawings
between folders, move drawings and folders between shared spaces after you
confirm, read and write comments, and add items to the Team library.
In a space where you can only view, it can read, export, and comment, but
nothing else.
It cannot change what is in a drawing until you click **Apply**, and it
cannot delete anything permanently. Trashed items stay in **Trash** for 30 days,
where any member who can edit them can restore them. Under **Settings**, then
**AI assistants**, disconnect an assistant or revoke a token at any time.
When an admin deletes a member, that member's tokens and apps stop working.
