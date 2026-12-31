import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import { currentUserQueryOptions } from "@/features/account/queries"
import { foldersQueryOptions } from "@/features/folders/queries"
import { BatchImportSection } from "./BatchImportSection"

vi.mock("@/features/account/server", () => ({}))
vi.mock("@/features/drawings/server", () => ({}))
vi.mock("@/features/folders/server", () => ({}))
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    params,
    children,
  }: {
    params: { id: string }
    children: string
  }) => <a href={`/draw/${params.id}`}>{children}</a>,
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test("checks without saving, rechecks after a change and retries a lost response with the same key", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  })
  client.setQueryData(currentUserQueryOptions().queryKey, {
    role: "user",
    sharedSpaces: [],
  } as never)
  client.setQueryData(foldersQueryOptions().queryKey, [])
  const preview = () =>
    Response.json({ saved: false, drawings: [{ elements: 3, images: 1 }] })
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(preview())
    .mockResolvedValueOnce(preview())
    .mockRejectedValueOnce(new TypeError("network"))
    .mockResolvedValueOnce(
      Response.json({
        saved: true,
        drawings: [{ id: "abc", elements: 3, images: 1 }],
      }),
    )
  vi.stubGlobal("fetch", send)
  render(
    <QueryClientProvider client={client}>
      <BatchImportSection />
    </QueryClientProvider>,
  )
  const input = screen.getByLabelText(/Drop files here/)
  fireEvent.change(input, {
    target: {
      files: [new File(["picture"], "Robot.png", { type: "image/png" })],
    },
  })
  fireEvent.click(screen.getByRole("button", { name: "Check files" }))
  await screen.findByText(/Ready to import/)
  expect(send).toHaveBeenCalledTimes(1)
  fireEvent.change(screen.getByLabelText("Gallery name"), {
    target: { value: "Faces" },
  })
  fireEvent.click(screen.getByRole("button", { name: "Check files" }))
  fireEvent.click(await screen.findByRole("button", { name: /Import 1 scene/ }))
  await screen.findByRole("alert")
  fireEvent.click(screen.getByRole("button", { name: /Import 1 scene/ }))
  expect(
    (await screen.findByRole("link", { name: "Faces" })).getAttribute("href"),
  ).toBe("/draw/abc")
  const bodies = send.mock.calls.map(([path, options]) => {
    expect(path).toBe("/api/import-batch")
    expect(options?.headers).toMatchObject({
      "X-Excaliself-Import": "settings",
    })
    return JSON.parse(String(options?.body))
  })
  expect(bodies.map((b) => b.dryRun)).toEqual([true, true, false, false])
  expect(bodies[0].idempotencyKey).not.toBe(bodies[1].idempotencyKey)
  expect(bodies[2]).toEqual({ ...bodies[1], dryRun: false })
  expect(bodies[3]).toEqual(bodies[2])
})
