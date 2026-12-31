// Self-contained fixture generator. No downloads or external images.
// Usage: node scripts/sample-batch.mjs /path/to/a/new/directory
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

const directory = process.argv[2]
if (!directory) throw new Error("Provide a new output directory")
await mkdir(directory)
const save = (name, data) =>
  writeFile(join(directory, name), data, { flag: "wx" })
const colors = [
  ["#c9ebed", "#137179"],
  ["#fce2cc", "#b25027"],
  ["#dee1ff", "#4856ae"],
  ["#fee0eb", "#a44269"],
  ["#daecd1", "#4b793c"],
  ["#f9eab5", "#926324"],
]
const names =
  "Acorn Bay Cloud Dawn Elm Fern Grove Hill Iris Jade Kite Leaf Maple Nova Oak Plum Quartz Reed Sage Tide Umber Vale Willow Xenon Yarrow Zinnia".split(
    " ",
  )
for (const [i, name] of names.entries()) {
  const [paper, ink] = colors[i % colors.length]
  const radius = [12, 32, 60, 16, 42][i % 5]
  const nose = [8, 12, 17, 9][i % 4]
  const eyes =
    i % 3 === 0
      ? '<path d="M80 132q8 -14 16 0M144 132q8 -14 16 0" fill="none" stroke="#263048" stroke-width="6" stroke-linecap="round"/>'
      : '<circle cx="88" cy="129" r="7"/><circle cx="152" cy="129" r="7"/>'
  await save(
    `${String(i + 1).padStart(2, "0")} ${name}.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="264" viewBox="0 0 240 264">
    <rect width="240" height="264" rx="12" fill="${paper}"/>
    <circle cx="120" cy="132" r="100" fill="white" opacity=".42"/>
    <path d="M40 264q6 -64 80 -64t80 64" fill="${ink}"/>
    <rect x="100" y="180" width="40" height="44" rx="16" fill="#2c3851"/>
    <path d="M120 80V36" stroke="#2c3851" stroke-width="6"/>
    <circle cx="120" cy="36" r="${nose}" fill="${ink}"/>
    <rect x="27" y="105" width="186" height="45" rx="12" fill="#2c3851"/>
    <rect x="40" y="66" width="160" height="128" rx="${radius}" fill="${ink}"/>
    <rect x="58" y="92" width="124" height="72" rx="${radius / 1.6}" fill="white"/>
    <g fill="#263048">${eyes}</g>
    <path d="M110 140q10 ${8 + (i % 7)} 20 0" fill="none" stroke="#263048" stroke-width="4" stroke-linecap="round"/>
    <circle cx="120" cy="244" r="7" fill="white"/>
  </svg>`,
  )
}

for (const [title, stages] of [
  ["Release flow", ["Plan", "Build", "Review", "Ship"]],
  ["Data flow", ["Collect", "Validate", "Store", "Report"]],
]) {
  const elements = []
  const place = (type, x, y, width, height, more) => {
    const i = elements.length + 1
    elements.push({
      id: `step-${i}`,
      type,
      x,
      y,
      width,
      height,
      angle: 0,
      roughness: 0,
      opacity: 100,
      strokeColor: "#243353",
      backgroundColor: "transparent",
      fillStyle: "solid",
      strokeStyle: "solid",
      strokeWidth: 2,
      groupIds: [],
      isDeleted: false,
      version: 1,
      versionNonce: i,
      seed: i,
      ...more,
    })
  }
  const label = (text, x, y, fontSize, width, textAlign) =>
    place("text", x, y, width, fontSize * 1.25, {
      text,
      originalText: text,
      fontFamily: 6,
      fontSize,
      textAlign,
      verticalAlign: "top",
      lineHeight: 1.25,
      autoResize: false,
    })
  label(title, 0, 0, 34, 640, "left")
  for (const [i, stage] of stages.entries()) {
    const x = i * 244
    const [backgroundColor, strokeColor] = colors[i]
    place("rectangle", x, 84, 166, 78, {
      backgroundColor,
      strokeColor,
      roundness: { type: 3 },
    })
    label(stage, x, 108, 24, 166, "center")
    if (i < 3)
      place("arrow", x + 176, 123, 58, 0, {
        points: [
          [0, 0],
          [58, 0],
        ],
        startArrowhead: null,
        endArrowhead: "arrow",
      })
  }
  await save(
    `${title}.excalidraw`,
    JSON.stringify({
      type: "excalidraw",
      version: 2,
      elements,
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
    }),
  )
}
