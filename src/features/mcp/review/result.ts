import type { Review } from "./review"

/** A review as tool content: its findings as JSON, then the PNG. */
export function reviewResult(review: Review, head: Record<string, unknown>) {
  const { png, image, issues, moreIssues, screens, notes } = review
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          ...head,
          issues,
          ...(moreIssues ? { moreIssues } : {}),
          ...(screens.length ? { screens } : {}),
          ...(notes.length ? { notes } : {}),
          // The scene area the image shows, and pixels per scene pixel.
          ...(image ? { image } : {}),
        }),
      },
      ...(png
        ? [
            {
              type: "image" as const,
              data: png.toString("base64"),
              mimeType: "image/png",
            },
          ]
        : []),
    ],
  }
}
