/** One splittable block of a rendered report. */
export interface ReportUnit {
  text: string
  /** Separator placed before this unit when it follows another unit in the same part. */
  sep: string
  /** Heading to repeat when this unit opens a new part (e.g. "## B) …" for 🟡 after 🔴). */
  continuationHeading?: string | undefined
}

export interface SplitInput {
  title: string
  units: ReportUnit[]
  maxLength: number
  /** Marker appended to each part; omitted for GUI exports. */
  marker?: ((index: number, total: number) => string) | undefined
}

const PARA = '\n\n'

/** Break one oversized text into pieces ≤ budget: paragraphs, then lines, then characters. */
function breakText(text: string, budget: number): string[] {
  if (text.length <= budget) return [text]
  for (const [sep, re] of [[PARA, /\n{2,}/], ['\n', /\n/]] as const) {
    const pieces = text.split(re)
    if (pieces.length > 1) {
      const out: string[] = []
      let current = ''
      for (const piece of pieces.flatMap((p) => breakText(p, budget))) {
        const candidate = current ? current + sep + piece : piece
        if (candidate.length <= budget) current = candidate
        else {
          if (current) out.push(current)
          current = piece
        }
      }
      if (current) out.push(current)
      return out
    }
  }
  const out: string[] = []
  for (let i = 0; i < text.length; i += budget) out.push(text.slice(i, i + budget))
  return out
}

/**
 * Pack report units into parts of at most `maxLength` characters, each opening
 * with the title suffixed "(i/n)" and closing with its own marker. Units are
 * kept whole where possible; a unit larger than a part is broken at paragraph,
 * then line, then character boundaries.
 */
export function splitReport(input: SplitInput): string[] {
  const { title, maxLength } = input
  // Reserve room for the widest title suffix and marker we could emit.
  const reserveSuffix = ' (999/999)'
  const reserveMarker = input.marker ? input.marker(999, 999).length + 2 : 1
  const headerLength = `## ${title}${reserveSuffix}${PARA}`.length
  const budget = maxLength - headerLength - reserveMarker
  if (budget < 200) throw new Error(`maxLength ${maxLength} is too small to split the report`)

  const units: ReportUnit[] = input.units.flatMap((unit) => {
    const headingCost = unit.continuationHeading ? unit.continuationHeading.length + PARA.length : 0
    const pieces = breakText(unit.text, budget - headingCost)
    return pieces.map((text, i) => ({
      text,
      sep: i === 0 ? unit.sep : PARA,
      continuationHeading: i === 0 ? unit.continuationHeading : undefined,
    }))
  })

  const bodies: string[] = []
  let current = ''
  for (const unit of units) {
    if (!current) {
      current = unit.continuationHeading ? unit.continuationHeading + PARA + unit.text : unit.text
      continue
    }
    const candidate = current + unit.sep + unit.text
    if (candidate.length <= budget) current = candidate
    else {
      bodies.push(current)
      current = unit.continuationHeading ? unit.continuationHeading + PARA + unit.text : unit.text
    }
  }
  if (current) bodies.push(current)

  const total = bodies.length
  return bodies.map((body, i) => {
    const head = `## ${title}${total > 1 ? ` (${i + 1}/${total})` : ''}`
    const marker = input.marker ? `\n${input.marker(i + 1, total)}` : ''
    return `${head}${PARA}${body}${marker}\n`
  })
}
