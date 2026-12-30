import type { SnapshotFile } from '@corrector/core'
import { isImagePath, isPdfPath, isTextPath } from './extract.ts'

/** How the submission should be read; not the same as its media type. */
export type SubmissionKind = 'notebook' | 'code' | 'document' | 'image' | 'mixed'

const PROSE_EXT = /\.(?:md|markdown|tex|txt|rst)$/i

/**
 * What the agent is looking at. The extract stage uses this to decide between reading
 * text (code, prose, notebooks) and looking at pages (PDFs, images), so a programming
 * submission never gets rendered or OCR'd (docs/02 "阶段 1").
 */
export function submissionKind(files: readonly Pick<SnapshotFile, 'path'>[], opts: { allowSubmissionCode?: boolean } = {}): SubmissionKind {
  const paths = files.map((f) => f.path.replace(/\\/g, '/'))
  if (paths.length === 0) return 'mixed'
  const isNotebook = (p: string) => p.toLowerCase().endsWith('.ipynb')
  if (paths.some(isNotebook)) {
    return paths.every((p) => isNotebook(p) || isTextPath(p)) ? 'notebook' : 'mixed'
  }
  if (paths.every(isTextPath)) {
    if (paths.length > 1 || opts.allowSubmissionCode) return 'code'
    return PROSE_EXT.test(paths[0]!) ? 'document' : 'code'
  }
  if (paths.every(isPdfPath)) return 'document'
  if (paths.every(isImagePath)) return 'image'
  return 'mixed'
}

/** Model-facing instructions for stage 1, tailored to the submission kind. */
export function readingGuidance(kind: SubmissionKind, opts: { deepseekOcr?: boolean; hasPdf?: boolean } = {}): string {
  switch (kind) {
    case 'notebook':
      return (
        'The submission contains a Jupyter notebook. Read it with corrector_extract_text: it returns the cells, ' +
        'their code and their outputs as text (other text files in the same submission are read the same way). ' +
        'Do NOT call corrector_render_pages, corrector_crop or OCR, and do not treat image outputs as pages; ' +
        'cite notebook locations with Location.cell (1-based cell number).'
      )
    case 'code':
      return (
        'The submission is source code. Read the files with corrector_extract_text (use lineNumbers: true for files ' +
        'you will cite) and list the tree with corrector_list_files. Do NOT call corrector_render_pages: code is text, ' +
        'not a page image. Cite code locations with Location.file and Location.line (1-based).'
      )
    case 'document':
      return opts.hasPdf
        ? 'The submission is a PDF document. Read its text with corrector_extract_text' +
            (opts.deepseekOcr
              ? ', or with source: "ocr" to let the DeepSeek file API read the PDF directly (no local page rendering needed)'
              : '') +
            '. Look at page images with corrector_render_pages for formulas or handwriting, and note content cut off at page edges.'
        : 'The submission is prose. Read it with corrector_extract_text; it has no pages, so do not call corrector_render_pages.'
    case 'image':
      return 'The submission is an image. View it with corrector_render_pages; OCR is only a fallback when the model cannot see images.'
    case 'mixed':
      return 'The submission mixes file types. Read text files with corrector_extract_text and page images with corrector_render_pages; never render code or notebooks.'
  }
}
