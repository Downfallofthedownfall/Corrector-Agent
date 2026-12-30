import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import { describe, expect, it } from 'vitest'
import { assignFile, parsePositiveInt, sameRepo, targetProblem, uploadPaths } from '../src/lib/forms.ts'
import { formatBytes } from '../src/lib/format.ts'
import { rehypeDropComments } from '../src/lib/markdown.ts'
import { documentTitle } from '../src/lib/title.ts'
import { href, jobRoute, parseRoute } from '../src/router.ts'

describe('parsePositiveInt (issue and PR number fields)', () => {
  it('accepts whole numbers from 1', () => {
    expect(parsePositiveInt('9')).toBe(9)
    expect(parsePositiveInt(' 12 ')).toBe(12)
  })

  it('rejects what is half-typed or not an issue number', () => {
    for (const text of ['', ' ', '0', '-3', '1.5', '1e3', 'abc', '99999999999999999999']) expect(parsePositiveInt(text)).toBeNull()
  })
})

describe('assignFile', () => {
  it('sets the chosen role and keeps the other', () => {
    expect(assignFile({ submission: '', assignment: 'a.pdf' }, 's.pdf', 'submission')).toEqual({ submission: 's.pdf', assignment: 'a.pdf' })
  })

  it('never uses one file for both roles', () => {
    expect(assignFile({ submission: 'x.pdf', assignment: '' }, 'x.pdf', 'assignment')).toEqual({ submission: '', assignment: 'x.pdf' })
    expect(assignFile({ submission: '', assignment: 'x.pdf' }, 'x.pdf', 'submission')).toEqual({ submission: 'x.pdf', assignment: '' })
  })
})

describe('sameRepo', () => {
  it('compares owner, name and ref of GitHub repositories', () => {
    expect(sameRepo({ kind: 'github', owner: 'course', repo: 'physik' }, { kind: 'github', owner: 'course', repo: 'physik' })).toBe(true)
    expect(sameRepo({ kind: 'github', owner: 'course', repo: 'physik' }, { kind: 'github', owner: 'course', repo: 'mathe' })).toBe(false)
    expect(sameRepo({ kind: 'github', owner: 'course', repo: 'physik' }, { kind: 'github', owner: 'course', repo: 'physik', ref: 'w45' })).toBe(false)
  })

  it('tells local paths and GitHub repositories apart', () => {
    expect(sameRepo({ kind: 'local', path: 'D:\\abgaben' }, { kind: 'local', path: 'D:\\abgaben' })).toBe(true)
    expect(sameRepo({ kind: 'local', path: 'course/physik' }, { kind: 'github', owner: 'course', repo: 'physik' })).toBe(false)
    expect(sameRepo(null, null)).toBe(true)
    expect(sameRepo(null, { kind: 'local', path: 'x' })).toBe(false)
  })

  it('treats two upload sources as the same source', () => {
    expect(sameRepo({ kind: 'upload' }, { kind: 'upload' })).toBe(true)
    expect(sameRepo({ kind: 'upload' }, { kind: 'local', path: 'x' })).toBe(false)
    expect(sameRepo({ kind: 'github', owner: 'o', repo: 'r' }, { kind: 'upload' })).toBe(false)
  })
})

describe('uploadPaths', () => {
  it('strips the folder itself from a directory upload', () => {
    expect(
      uploadPaths([
        { name: 'main.py', webkitRelativePath: 'hw3/main.py' },
        { name: 'util.py', webkitRelativePath: 'hw3/src/util.py' },
      ]),
    ).toEqual(['main.py', 'src/util.py'])
  })

  it('keeps plain file names and does not strip unrelated roots', () => {
    expect(uploadPaths([{ name: 'submission.pdf' }, { name: 'notes.txt' }])).toEqual(['submission.pdf', 'notes.txt'])
    expect(
      uploadPaths([
        { name: 'a.py', webkitRelativePath: 'one/a.py' },
        { name: 'b.py', webkitRelativePath: 'two/b.py' },
      ]),
    ).toEqual(['one/a.py', 'two/b.py'])
  })
})

describe('formatBytes', () => {
  it('formats cache sizes for the UI language', () => {
    expect(formatBytes(0, 'en')).toBe('0 B')
    expect(formatBytes(1536, 'en')).toBe('1.5 KB')
    expect(formatBytes(1536, 'de')).toBe('1,5 KB')
    expect(formatBytes(1024 * 1024, 'en')).toBe('1 MB')
  })
})

describe('targetProblem', () => {
  it('requires a title for a new issue', () => {
    expect(targetProblem({ mode: 'issue', action: 'create', title: '  ' })).toBe('mode.titleRequired')
    expect(targetProblem({ mode: 'issue', action: 'create', title: 'Korrektur W45' })).toBeNull()
    expect(targetProblem({ mode: 'gui' })).toBeNull()
    expect(targetProblem({ mode: 'issue', action: 'comment', issue: 9, editExisting: true })).toBeNull()
  })
})

describe('jobRoute', () => {
  it('opens a job where its next step is', () => {
    expect(jobRoute({ id: 'j1', status: 'review' })).toEqual({ name: 'report', id: 'j1' })
    expect(jobRoute({ id: 'j1', status: 'published' })).toEqual({ name: 'publish', id: 'j1' })
    expect(jobRoute({ id: 'j1', status: 'publishing' })).toEqual({ name: 'publish', id: 'j1' })
    for (const status of ['draft', 'running', 'awaiting-input', 'failed', 'cancelled']) expect(jobRoute({ id: 'j1', status })).toEqual({ name: 'run', id: 'j1' })
  })

  it('round-trips through the hash', () => {
    for (const status of ['review', 'published', 'running']) {
      const route = jobRoute({ id: 'j1', status })
      expect(parseRoute(href(route))).toEqual(route)
    }
  })
})

describe('documentTitle', () => {
  it('joins the non-empty parts and names the app', () => {
    expect(documentTitle(['● Needs input', 'Physik W45.pdf', 'Run'])).toBe('● Needs input · Physik W45.pdf · Run — Corrector')
    expect(documentTitle([null, undefined, false, '', 'Jobs'])).toBe('Jobs — Corrector')
    expect(documentTitle([])).toBe('Corrector')
  })
})

describe('rehypeDropComments', () => {
  const render = (markdown: string, plugins: never[] = []) => renderToStaticMarkup(createElement(ReactMarkdown, { rehypePlugins: plugins }, markdown))

  it('hides HTML comments like GitHub does', () => {
    const markdown = 'Korrektur\n\n<!-- corrector-agent job=j1 report=0123456789ab -->'
    // Without the plugin react-markdown prints the marker as text.
    expect(render(markdown)).toContain('corrector-agent')
    const html = render(markdown, [rehypeDropComments as never])
    expect(html).not.toContain('corrector-agent')
    expect(html).toContain('Korrektur')
  })

  it('still shows other raw HTML as text', () => {
    expect(render('a <b>bold</b>', [rehypeDropComments as never])).toContain('&lt;b&gt;')
  })
})
