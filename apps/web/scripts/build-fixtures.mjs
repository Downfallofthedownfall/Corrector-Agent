/**
 * Builds the synthetic fixture PDFs from their committed *.src.html sources
 * (docs/09). Formulas are typeset with KaTeX and then replaced by PNG images,
 * so — like real browser-exported notes — the PDF text layer has no formulas.
 *
 *   pnpm fixtures:build            (PW_CHANNEL=msedge|chrome to use an installed browser)
 */
import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import katex from 'katex'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..', '..', 'fixtures', 'synthetic')
const katexDist = join(dirname(createRequire(import.meta.url).resolve('katex/package.json')), 'dist')

const PAGE_CSS = `
  @page { size: A4; margin: 18mm 16mm; }
  /* Lay out at the A4 content width (210 mm − 2 × 16 mm) so screenshots match the printed page. */
  body { font: 11pt/1.45 'Segoe UI', Arial, sans-serif; color: #111; margin: 0; width: 178mm; }
  h1 { font-size: 16pt; } h2 { font-size: 13pt; margin-top: 1.2em; }
  .meta { color: #444; }
  .mm { margin: 0.4em 0; }
  /* A display line that is wider than the page and cut off at the right edge. */
  .cut { width: 100%; overflow: hidden; white-space: nowrap; }
  .cut .mm { width: max-content; }
  .cut .katex-display { text-align: left; }
  .cut .katex { font-size: 1.6em; }
  img.formula { vertical-align: middle; }
`

function typeset(html) {
  return html
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, tex) => `<span class="mm">${katex.renderToString(tex, { displayMode: true, throwOnError: true })}</span>`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, tex) => `<span class="m">${katex.renderToString(tex, { throwOnError: true })}</span>`)
    .replace('</head>', `<link rel="stylesheet" href="katex/katex.min.css"><style>${PAGE_CSS}</style></head>`)
}

const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {})
const context = await browser.newContext({ deviceScaleFactor: 2 })
try {
  for (const fixture of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    const dir = join(root, fixture.name)
    for (const src of readdirSync(dir).filter((n) => n.endsWith('.src.html'))) {
      const work = mkdtempSync(join(tmpdir(), 'corrector-fixture-'))
      cpSync(katexDist, join(work, 'katex'), { recursive: true })
      writeFileSync(join(work, 'page.html'), typeset(readFileSync(join(dir, src), 'utf8')))
      const page = await context.newPage()
      await page.goto(pathToFileURL(join(work, 'page.html')).href)
      await page.evaluate(() => document.fonts.ready)
      // A "cut" line must really run past the page edge, or the fixture tests nothing.
      const cuts = await page.evaluate(() =>
        [...document.querySelectorAll('.cut')].map((el) => ({ container: el.clientWidth, content: el.scrollWidth })),
      )
      for (const c of cuts) {
        if (c.content < c.container + 40) {
          throw new Error(`a .cut line is not truncated (content ${Math.round(c.content)}px, page ${c.container}px) in ${src}`)
        }
      }
      // Replace every formula (and every cut-off line, as a whole) with a screenshot.
      const targets = page.locator('.cut, .mm:not(.cut .mm), .m:not(.cut .m)')
      const count = await targets.count()
      const shots = []
      for (let i = 0; i < count; i++) {
        const el = targets.nth(i)
        const box = await el.boundingBox()
        shots.push({ png: (await el.screenshot()).toString('base64'), width: box.width, height: box.height })
      }
      await page.evaluate((images) => {
        const els = [...document.querySelectorAll('.cut, .mm:not(.cut .mm), .m:not(.cut .m)')]
        els.forEach((el, i) => {
          const img = document.createElement('img')
          img.className = 'formula'
          img.src = `data:image/png;base64,${images[i].png}`
          img.style.width = `${images[i].width}px`
          img.style.height = `${images[i].height}px`
          img.alt = ''
          if (el.classList.contains('m')) el.replaceWith(img)
          else {
            const block = document.createElement('div')
            block.append(img)
            el.replaceWith(block)
          }
        })
      }, shots)
      const out = join(dir, src.replace('.src.html', '.pdf'))
      await page.pdf({ path: out, format: 'A4', printBackground: true })
      await page.close()
      console.log(`built ${out} (${count} formula images)`)
    }
  }
} finally {
  await browser.close()
}
