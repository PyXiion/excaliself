import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import {
  createServiceToken,
  createToken,
} from "@/features/access-tokens/server"
import { AccessTokensSection } from "./AccessTokensSection"

vi.mock("@/features/account/server", () => ({ getCurrentUser: vi.fn() }))
vi.mock("@/features/access-tokens/server", () => ({
  createServiceToken: vi.fn(),
  createToken: vi.fn(),
  getAccessTokens: vi.fn(),
  revokeToken: vi.fn(),
}))

function setup(admin = true, enabled = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  })
  client.setQueryData(["account", "currentUser"], {
    role: admin ? "admin" : "user",
    inTeam: true,
    sharedSpaces: [{ id: "team", name: "Team", permission: "edit" }],
  })
  client.setQueryData(
    ["account", "accessTokens"],
    [
      {
        id: "old",
        name: "Grokbot",
        start: "exs_demo",
        spaceIds: ["team"],
        serviceRole: null,
        expiresAt: null,
        lastUsedAt: null,
      },
    ],
  )
  render(
    <QueryClientProvider client={client}>
      <AccessTokensSection
        servicesEnabled={enabled}
        origin="https://draw.example.org"
      />
    </QueryClientProvider>,
  )
  vi.mocked(createServiceToken).mockResolvedValue({
    id: "00000000-0000-4000-8000-000000000001",
    token: "exsa_example",
    expiresAt: new Date(Date.now() + 86400000),
  })
  vi.mocked(createToken).mockResolvedValue({
    id: "00000000-0000-4000-8000-000000000001",
    token: "exs_example",
    expiresAt: null,
  })
}
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

async function choose(name: string) {
  const trigger = screen.getByRole("button", { name: /Actions for Grokbot/ })
  fireEvent.pointerDown(trigger)
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole("menuitem", { name }))
  return within(await screen.findByRole("dialog"))
}
test("change permissions replaces Grokbot only after confirmation and shows all client instructions", async () => {
  setup()
  const dialog = await choose("Change permissions")
  fireEvent.click(dialog.getByRole("radio", { name: /Automatic edits/ }))
  expect(createServiceToken).not.toHaveBeenCalled()
  fireEvent.click(dialog.getByRole("button", { name: "Regenerate token" }))
  await dialog.findByText("exsa_example")
  expect(createServiceToken).toHaveBeenCalledWith({
    data: {
      name: "Grokbot",
      replaceId: "old",
      space: "team",
      role: "edit",
      days: 7,
    },
  })
  expect(createToken).not.toHaveBeenCalled()
  expect(dialog.getByText(/claude mcp add/).textContent).toContain(
    'https://draw.example.org/api/mcp --header "Authorization: Bearer exsa_example"',
  )
  const select = (name: string) =>
    fireEvent.click(dialog.getByRole("radio", { name }))
  select("Claude Desktop")
  const desktop = JSON.parse(dialog.getByText(/mcpServers/).textContent ?? "")
    .mcpServers.excaliself
  expect(desktop.args).toContain("mcp-remote")
  expect(desktop.env.AUTH_HEADER).toBe("Bearer exsa_example")
  select("Cursor")
  expect(
    JSON.parse(dialog.getByText(/mcpServers/).textContent ?? "").mcpServers
      .excaliself,
  ).toEqual({
    url: "https://draw.example.org/api/mcp",
    headers: { Authorization: "Bearer exsa_example" },
  })
  select("Codex")
  expect(dialog.getByText(/bearer_token_env_var/).textContent).not.toContain(
    "exsa_example",
  )
  select("Other clients")
  dialog.getByText("Bearer exsa_example")
  fireEvent.click(dialog.getByRole("button", { name: "Done" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})
test("instructions opened from the list show a placeholder only", async () => {
  setup()
  const dialog = await choose("Connection instructions")
  dialog.getByText(/claude mcp add.*YOUR_TOKEN/)
  expect(dialog.queryByText(/exs_demo/)).toBeNull()
  expect(createToken).not.toHaveBeenCalled()
})
test("regeneration keeps scope and permissions", async () => {
  setup()
  const dialog = await choose("Regenerate token")
  expect(dialog.queryByRole("radio", { name: /Automatic edits/ })).toBeNull()
  fireEvent.click(dialog.getByRole("button", { name: "Regenerate token" }))
  await dialog.findByText("exs_example")
  expect(createToken).toHaveBeenCalledWith({
    data: { name: "Grokbot", replaceId: "old", spaceIds: ["team"] },
  })
})
test.each([
  [true, false],
  [false, true],
  [true, true],
])("new token with admin=%s and services=%s", async (admin, enabled) => {
  setup(admin, enabled)
  fireEvent.click(screen.getByRole("button", { name: "New token" }))
  const dialog = within(await screen.findByRole("dialog"))
  expect(
    dialog.getByRole<HTMLInputElement>("radio", { name: /Edit with approval/ })
      .checked,
  ).toBe(true)
  expect(!!dialog.queryByRole("radio", { name: /Automatic edits/ })).toBe(
    admin && enabled,
  )
  fireEvent.change(dialog.getByRole("textbox"), { target: { value: "Client" } })
  if (admin && enabled) {
    fireEvent.click(dialog.getByRole("radio", { name: /Read and import/ }))
    expect(
      dialog.getByRole<HTMLButtonElement>("button", { name: "Create token" })
        .disabled,
    ).toBe(true)
    fireEvent.click(dialog.getByRole("radio", { name: /Edit with approval/ }))
  }
  fireEvent.click(dialog.getByRole("button", { name: "Create token" }))
  await dialog.findByText("exs_example")
  expect(createToken).toHaveBeenCalledWith({
    data: { name: "Client", spaceIds: null },
  })
  expect(createServiceToken).not.toHaveBeenCalled()
})

test("read and import requires an explicit space and uses the selected lifetime", async () => {
  setup()
  fireEvent.click(screen.getByRole("button", { name: "New token" }))
  const dialog = within(await screen.findByRole("dialog"))
  fireEvent.change(dialog.getByRole("textbox"), {
    target: { value: "Importer" },
  })
  fireEvent.click(dialog.getByRole("radio", { name: /Read and import/ }))
  async function pick(name: string, choice: string) {
    fireEvent.click(dialog.getByRole("combobox", { name }))
    const option = await screen.findByRole("option", { name: choice })
    fireEvent.pointerDown(option)
    fireEvent.pointerUp(option)
    fireEvent.click(option)
  }
  await pick("Space", "Team")
  await pick("Valid for", "30 days")
  fireEvent.click(dialog.getByRole("button", { name: "Create token" }))
  await dialog.findByText("exsa_example")
  expect(createServiceToken).toHaveBeenCalledWith({
    data: { name: "Importer", space: "team", role: "import", days: 30 },
  })
})
