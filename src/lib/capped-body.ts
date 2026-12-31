// Caps the bytes read; `content-length` is optional, so a chunked body could
// otherwise stream unbounded into memory. A body cut off mid-way reads as an
// empty one, which is a 400.
export async function readCappedBody(
  request: Request,
  maxBytes: number,
): Promise<Buffer | "too-large"> {
  const stream = request.body
  if (!stream) return Buffer.alloc(0)

  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) return "too-large"
      chunks.push(value)
    }
  } catch {
    return Buffer.alloc(0)
  } finally {
    await reader.cancel().catch(() => {})
  }
  return Buffer.concat(chunks)
}
