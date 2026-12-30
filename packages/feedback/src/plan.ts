/**
 * Step 1 of publishing (docs/06): pure rendering plus read-only queries.
 * Produces the exact commands, bodies and warnings shown in the GUI. Nothing
 * here writes to GitHub.
 */
import {
  type CodeEdit,
  type FeedbackTarget,
  type Finding,
  parseHiddenMarker,
  type PublishPlan,
  type PublishRecord,
  renderReport,
  type Report,
  hiddenMarker,
  sha256Hex,
  t,
  publishableItems,
  oneLine,
} from '@corrector/core'
import { z } from 'zod'
import { codeFixSummary, planCodeFixes } from './code-edits.ts'
import { assertGhAuth, execOk, githubRepo, PublishError, type PublishContext } from './context.ts'
import { commentableLines } from './diff.ts'
import { finishPlan, mentionWarning, reportStem, slugify, step, summaryBody } from './plan-util.ts'

export async function planPublish(report: Report, target: FeedbackTarget, ctx: PublishContext): Promise<PublishPlan> {
  switch (target.mode) {
    case 'gui':
      return planGui(report, ctx)
    case 'issue':
      return target.action === 'comment' ? planIssueComment(report, target, ctx) : planIssueCreate(report, target, ctx)
    case 'pr':
      return target.prNumber ? planPrReview(report, target, target.prNumber, ctx) : planReviewPr(report, target, ctx)
  }
}

const activeRecords = (ctx: PublishContext, mode: PublishRecord['mode']) =>
  ctx.job.publish.filter((r) => r.mode === mode && !r.revertedAt)

// ---- gui ------------------------------------------------------------------------

function planGui(report: Report, ctx: PublishContext): PublishPlan {
  const rendered = renderReport(report, { mode: 'gui', options: ctx.job.input.options })
  return finishPlan({
    mode: 'gui',
    targetLabel: 'Saved on this computer (no external command)',
    bodyMarkdown: rendered.markdown,
    steps: [],
    warnings: mentionWarning(rendered.rewrittenMentions),
  })
}

// ---- issue: comment ---------------------------------------------------------------

const IssueViewSchema = z.object({
  number: z.number(),
  title: z.string(),
  state: z.string(),
  url: z.string(),
  comments: z.array(z.object({ url: z.string().optional(), body: z.string() })).default([]),
})

/** REST id from a comment URL such as …/issues/9#issuecomment-123456. */
export function commentIdFromUrl(url: string | undefined): string | undefined {
  return url ? /#issuecomment-(\d+)/.exec(url)?.[1] : undefined
}

async function planIssueComment(
  report: Report,
  target: Extract<FeedbackTarget, { mode: 'issue'; action: 'comment' }>,
  ctx: PublishContext,
): Promise<PublishPlan> {
  const { slug } = githubRepo(ctx)
  await assertGhAuth(ctx)
  const issue = IssueViewSchema.parse(
    JSON.parse(await execOk(ctx, [...ctx.gh, 'issue', 'view', String(target.issue), '-R', slug, '--json', 'number,title,state,url,comments'])),
  )
  const rendered = renderReport(report, { mode: 'issue', options: ctx.job.input.options })
  const warnings = mentionWarning(rendered.rewrittenMentions)
  if (issue.state.toUpperCase() === 'CLOSED') warnings.push(`issue #${issue.number} is closed`)
  if (rendered.parts.length > 1) warnings.push(`the report is longer than one comment and will be posted as ${rendered.parts.length} comments`)

  // Our earlier comments for this job, by part index.
  const existing = new Map<number, { id: string; hash12: string }>()
  for (const c of issue.comments) {
    const marker = parseHiddenMarker(c.body)
    const id = commentIdFromUrl(c.url)
    if (marker?.jobId === ctx.job.id && id) existing.set(marker.part?.index ?? 1, { id, hash12: marker.hash12 })
  }
  const newHash12 = rendered.bodySha256.slice(0, 12)
  const tempFiles: { name: string; content: string }[] = []
  const steps = []
  for (const [i, body] of rendered.parts.entries()) {
    const part = i + 1
    const prev = target.editExisting ? existing.get(part) : undefined
    if (prev) {
      if (prev.hash12 === newHash12) {
        warnings.push(`comment ${part} is already published unchanged and will be skipped`)
        continue
      }
      tempFiles.push({ name: `payload-${part}.json`, content: JSON.stringify({ body }) })
      steps.push(
        step(
          [...ctx.gh, 'api', '-X', 'PATCH', `repos/${slug}/issues/comments/${prev.id}`, '--input', `<tmp>/payload-${part}.json`],
          `Edit the existing Corrector comment ${prev.id} on ${slug}#${issue.number}${rendered.parts.length > 1 ? ` (part ${part}/${rendered.parts.length})` : ''}`,
          { capture: 'issue-comment-json', part },
        ),
      )
    } else {
      tempFiles.push({ name: `body-${part}.md`, content: body })
      steps.push(
        step(
          [...ctx.gh, 'issue', 'comment', String(issue.number), '-R', slug, '--body-file', `<tmp>/body-${part}.md`],
          `Post a new comment on ${slug}#${issue.number}${rendered.parts.length > 1 ? ` (part ${part}/${rendered.parts.length})` : ''}`,
          { capture: 'issue-comment-url', part },
        ),
      )
    }
  }
  const stale = [...existing.keys()].filter((k) => k > rendered.parts.length)
  if (target.editExisting && stale.length > 0) warnings.push(`earlier comment parts ${stale.join(', ')} will remain; withdraw them if no longer needed`)
  if (!target.editExisting && existing.size > 0) warnings.push('a Corrector comment for this job already exists; a new one will be added')

  const editing = steps.some((s) => s.capture === 'issue-comment-json')
  return finishPlan({
    mode: 'issue',
    targetLabel: `${slug}#${issue.number}${editing ? ` (edit existing comment ${[...existing.values()].map((e) => e.id).join(', ')})` : ''}`,
    bodyMarkdown: rendered.markdown,
    tempFiles,
    steps,
    warnings,
  })
}

// ---- issue: create ------------------------------------------------------------------

async function planIssueCreate(
  report: Report,
  target: Extract<FeedbackTarget, { mode: 'issue'; action: 'create' }>,
  ctx: PublishContext,
): Promise<PublishPlan> {
  const { slug } = githubRepo(ctx)
  await assertGhAuth(ctx)
  const rendered = renderReport(report, { mode: 'issue', options: ctx.job.input.options })
  const warnings = mentionWarning(rendered.rewrittenMentions)
  const title = target.title.trim() || t(report.lang, 'issue.title', { stem: reportStem(report), assignment: report.header.assignmentLabel })
  const tempFiles = rendered.parts.map((content, i) => ({ name: `body-${i + 1}.md`, content }))
  const previous = activeRecords(ctx, 'issue').find((r) => r.issueNumber && !r.commentId)
  const steps = []
  let label: string
  if (previous?.issueNumber) {
    // Publishing again: edit the issue created earlier instead of opening another one.
    label = `${slug}#${previous.issueNumber} (edit the issue created earlier)`
    steps.push(
      step([...ctx.gh, 'issue', 'edit', String(previous.issueNumber), '-R', slug, '--title', title, '--body-file', '<tmp>/body-1.md'], `Update issue ${slug}#${previous.issueNumber}`, {
        capture: 'issue-edit',
        part: 1,
      }),
    )
    if (rendered.parts.length > 1) warnings.push('the report is split; later parts are posted as new comments')
  } else {
    label = `${slug} (new issue "${title}")`
    const argv = [...ctx.gh, 'issue', 'create', '-R', slug, '--title', title, '--body-file', '<tmp>/body-1.md']
    for (const a of target.assignees ?? []) argv.push('--assignee', a)
    for (const l of target.labels ?? []) argv.push('--label', l)
    steps.push(step(argv, `Create a new issue in ${slug}`, { capture: 'issue-url', part: 1 }))
    if ((target.assignees ?? []).length > 0) warnings.push(`assignees will be notified: ${target.assignees!.join(', ')}`)
  }
  const issueRef = previous?.issueNumber ? String(previous.issueNumber) : '<created-issue>'
  for (let part = 2; part <= rendered.parts.length; part++) {
    steps.push(
      step([...ctx.gh, 'issue', 'comment', issueRef, '-R', slug, '--body-file', `<tmp>/body-${part}.md`], `Post part ${part}/${rendered.parts.length} as a comment`, {
        capture: 'issue-comment-url',
        part,
      }),
    )
  }
  return finishPlan({ mode: 'issue', targetLabel: label, bodyMarkdown: rendered.markdown, tempFiles, steps, warnings })
}

// ---- pr: new review PR (3a) ----------------------------------------------------------

const RepoViewSchema = z.object({
  defaultBranchRef: z.object({ name: z.string() }).nullable(),
  visibility: z.string().optional(),
  isPrivate: z.boolean().optional(),
})
const PrListSchema = z.array(z.object({ number: z.number(), body: z.string(), state: z.string(), url: z.string().optional() }))

export function defaultReportPath(report: Report): string {
  const sub = report.header.submissionPath.replace(/\\/g, '/')
  const dir = sub.includes('/') ? sub.slice(0, sub.lastIndexOf('/')) : ''
  return ['reviews', dir, `${reportStem(report)}.${report.lang}.md`].filter(Boolean).join('/')
}

function defaultBranch(report: Report, ctx: PublishContext): string {
  const d = (ctx.now?.() ?? new Date()).toISOString().slice(0, 10).replace(/-/g, '')
  return `corrector/${slugify(reportStem(report))}-${d}-${ctx.job.id.slice(0, 6).toLowerCase()}`
}

/**
 * Whether the remote branch tip is a commit of this job (an earlier attempt pushed it and then
 * failed before the PR was opened). Fetches the branch into the cache; nothing is written to GitHub.
 */
async function pushedByJob(ctx: PublishContext, repoDir: string, branch: string, sha: string): Promise<boolean> {
  await execOk(ctx, [...ctx.git, '-C', repoDir, 'fetch', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`])
  const message = await execOk(ctx, [...ctx.git, '-C', repoDir, 'log', '-1', '--format=%B', sha, '--'])
  return message.split(/\r?\n/).some((line) => line.trim() === `Corrector-Agent job ${ctx.job.id}`)
}

/** Tip of a remote branch, or undefined when git does not report it. */
async function remoteHead(ctx: PublishContext, repoDir: string, branch: string): Promise<string | undefined> {
  const remote = await execOk(ctx, [...ctx.git, '-C', repoDir, 'ls-remote', 'origin', `refs/heads/${branch}`])
  return remote
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .find(([sha, ref]) => /^[0-9a-f]{40}$/.test(sha ?? '') && ref === `refs/heads/${branch}`)?.[0]
}

const SAFE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[\w .()\-/]+$/

async function planReviewPr(
  report: Report,
  target: Extract<FeedbackTarget, { mode: 'pr' }>,
  ctx: PublishContext,
): Promise<PublishPlan> {
  const { slug } = githubRepo(ctx)
  if (!ctx.repoDir) throw new PublishError('the repository cache is required for PR mode', 'NO_REPO_CACHE')
  await assertGhAuth(ctx)
  const repoInfo = RepoViewSchema.parse(JSON.parse(await execOk(ctx, [...ctx.gh, 'repo', 'view', slug, '--json', 'defaultBranchRef,visibility,isPrivate'])))
  const defaultBranchName = repoInfo.defaultBranchRef?.name ?? 'main'
  const base = target.base ?? defaultBranchName
  const warnings: string[] = []
  if (repoInfo.isPrivate === false || repoInfo.visibility?.toUpperCase() === 'PUBLIC') {
    warnings.push('the repository is public: the review file and PR will be visible to everyone')
  }

  const previous = activeRecords(ctx, 'pr').find((r) => r.prNumber && r.branch && !r.reviewId)
  const branch = previous?.branch ?? target.branch ?? defaultBranch(report, ctx)
  let prNumber = previous?.prNumber
  if (branch === defaultBranchName || branch === base) throw new PublishError(`refusing to push to '${branch}'`, 'UNSAFE_BRANCH')
  if (!/^[\w./-]+$/.test(branch) || branch.includes('..') || branch.startsWith('-')) {
    throw new PublishError(`invalid branch name '${branch}'`, 'UNSAFE_BRANCH')
  }
  const marker = `corrector-agent job=${ctx.job.id}`
  /** The review branch already exists on origin (our PR, or a push whose PR was never opened). */
  let branchExists = Boolean(prNumber)
  if (!prNumber) {
    const remote = await execOk(ctx, [...ctx.git, '-C', ctx.repoDir, 'ls-remote', '--heads', 'origin', branch])
    const remoteSha = remote
      .split('\n')
      .map((line) => line.trim().split(/\s+/))
      .find(([sha, ref]) => /^[0-9a-f]{40}$/.test(sha ?? '') && ref === `refs/heads/${branch}`)?.[0]
    if (remote.trim()) {
      const prs = PrListSchema.parse(JSON.parse(await execOk(ctx, [...ctx.gh, 'pr', 'list', '-R', slug, '--head', branch, '--state', 'all', '--json', 'number,body,state,url'])))
      const ours = prs.find((p) => p.body.includes(marker))
      if (ours) prNumber = ours.number
      else if (!remoteSha || !(await pushedByJob(ctx, ctx.repoDir, branch, remoteSha))) {
        throw new PublishError(`branch '${branch}' already exists and was not created by this job`, 'BRANCH_EXISTS')
      }
      branchExists = true
    }
  }

  const reportPath = target.reportPath ?? defaultReportPath(report)
  if (!SAFE_PATH.test(reportPath)) throw new PublishError(`unsafe report path '${reportPath}'`, 'UNSAFE_BRANCH')
  if (ctx.job.snapshot.files.some((f) => f.path.replace(/\\/g, '/') === reportPath)) {
    throw new PublishError(`report path '${reportPath}' is an input file: choose another path`, 'UNSAFE_BRANCH')
  }
  const rendered = renderReport(report, { mode: 'pr', options: ctx.job.input.options, maxLength: Number.MAX_SAFE_INTEGER })
  warnings.push(...mentionWarning(rendered.rewrittenMentions))

  // Programming submissions can carry the exact fixes as a real commit. The patch is computed
  // against the reviewed snapshot, so a base branch that moved since intake must be re-reviewed
  // rather than silently reverted (docs/06).
  const codeFixes = await planCodeFixes(ctx.job, report, ctx.job.input.options)
  if (codeFixes.length > 0) {
    const tip = await remoteHead(ctx, ctx.repoDir, base)
    if (tip && ctx.job.snapshot.commitSha && tip !== ctx.job.snapshot.commitSha) {
      throw new PublishError(
        `base branch '${base}' moved since intake (reviewed ${ctx.job.snapshot.commitSha.slice(0, 7)}, now ${tip.slice(0, 7)}): ` +
          'run the grading again on the current commit before publishing code edits',
        'BASE_MOVED',
      )
    }
    warnings.push(
      `the pull request also commits suggested code fixes to ${codeFixes.length} submission file${codeFixes.length === 1 ? '' : 's'}: review every diff before confirming`,
    )
  }
  const codeSection =
    codeFixes.length > 0
      ? [`### ${t(report.lang, 'pr.codeChanges')}`, '', ...codeFixSummary(codeFixes).map((line) => `- ${line}`)].join('\n')
      : ''
  const link = `https://github.com/${slug}/blob/${branch}/${reportPath.split('/').map(encodeURIComponent).join('/')}`
  const prBody = `${summaryBody(report, ctx.job.input.options, link, codeSection ? [codeSection] : [])}\n${hiddenMarker(ctx.job.id, rendered.bodySha256.slice(0, 12))}\n`
  const title = t(report.lang, codeFixes.length > 0 ? 'pr.titleCode' : 'pr.title', { stem: reportStem(report), assignment: report.header.assignmentLabel })
  const wt = '<tmp>/pr-worktree'
  const repoDir = ctx.repoDir
  // No --depth (it would turn the shared repository cache into a shallow clone) and no local
  // branch (a failed attempt would leave it behind and block the retry): the commit is made on a
  // detached HEAD and pushed to refs/heads/<branch>.
  const startRef = branchExists ? branch : base
  const codePaths = codeFixes.map((fix) => fix.file)
  const steps = [
    step([...ctx.git, '-C', repoDir, 'fetch', 'origin', `+refs/heads/${startRef}:refs/remotes/origin/${startRef}`], `Fetch ${startRef} from origin`, { mutates: false }),
    step(
      [...ctx.git, '-C', repoDir, 'worktree', 'add', '--detach', wt, `origin/${startRef}`],
      branchExists ? `Check out the review branch ${branch} in a temporary worktree` : `Start the review branch ${branch} from origin/${base} in a temporary worktree`,
      { mutates: false },
    ),
    // The code fixes are their own commit, clearly separated from the review file.
    ...(codeFixes.length > 0
      ? [
          step([...ctx.git, '-C', wt, 'add', '--', ...codePaths], `Write and stage the suggested code fixes (${codePaths.length} file${codePaths.length === 1 ? '' : 's'})`, {
            mutates: false,
            writeFilesTo: wt,
          }),
          step(
            [...ctx.git, '-C', wt, 'commit', '-m', `fix: ${reportStem(report)} (${report.header.assignmentLabel})`, '-m', `Corrector-Agent job ${ctx.job.id}`],
            'Commit the suggested code fixes',
            { mutates: false },
          ),
        ]
      : []),
    step([...ctx.git, '-C', wt, 'add', '--', reportPath], `Write and stage ${reportPath}`, { mutates: false, writeFilesTo: wt }),
    step(
      [...ctx.git, '-C', wt, 'commit', '-m', `review: ${reportStem(report)} (${report.header.assignmentLabel})`, '-m', `Corrector-Agent job ${ctx.job.id}`],
      'Commit the review file',
      { mutates: false },
    ),
    step([...ctx.git, '-C', wt, 'push', '-u', 'origin', `HEAD:refs/heads/${branch}`], `Push branch ${branch} (never the default branch)`),
    prNumber
      ? step([...ctx.gh, 'pr', 'edit', String(prNumber), '-R', slug, '--body-file', '<tmp>/pr-body.md'], `Update the description of PR #${prNumber}`, { capture: 'pr-edit' })
      : step(
          [...ctx.gh, 'pr', 'create', '-R', slug, '--base', base, '--head', branch, '--title', title, '--body-file', '<tmp>/pr-body.md', ...(target.draft ? ['--draft'] : [])],
          `Open a ${target.draft ? 'draft ' : ''}pull request into ${base}`,
          { capture: 'pr-url' },
        ),
    step([...ctx.git, '-C', repoDir, 'worktree', 'remove', '--force', wt], 'Remove the temporary worktree', { mutates: false, always: true }),
  ]
  if (prNumber) warnings.push(`PR #${prNumber} already exists for this job: a new commit is added and its description updated`)
  else if (branchExists) warnings.push(`branch ${branch} was pushed by an earlier attempt of this job: a new commit is added and the PR opened`)
  return finishPlan({
    mode: 'pr',
    targetLabel: prNumber ? `${slug} PR #${prNumber} (branch ${branch})` : `${slug}: new PR ${branch} → ${base}`,
    bodyMarkdown: prBody,
    extraFiles: [
      ...codeFixes.map((fix) => ({ path: fix.file, content: fix.content, kind: 'code' as const, preview: fix.preview })),
      { path: reportPath, content: rendered.markdown, kind: 'markdown' as const },
    ],
    tempFiles: [{ name: 'pr-body.md', content: prBody }],
    steps,
    warnings,
  })
}

// ---- pr: inline review of an existing PR (3b) ------------------------------------------

const PrViewSchema = z.object({ number: z.number(), state: z.string(), url: z.string(), headRefName: z.string() })
const PrFilesSchema = z.array(z.object({ filename: z.string(), patch: z.string().optional(), status: z.string().optional() }))

function findingComment(f: Finding, lang: Report['lang'], suggestion?: string): string {
  const icon = f.severity === 'error' ? '🔴' : f.severity === 'notation' ? '🟡' : f.severity === 'typo' ? '✏️' : '⚠️'
  const parts = [`${icon} **${f.title}**`]
  if (f.detail.trim()) parts.push(f.detail.trim())
  if (f.fix?.trim()) parts.push(`**${t(lang, 'finding.fix')}${t(lang, 'colon')}** ${f.fix.trim()}`)
  if (suggestion !== undefined) {
    const fence = suggestion.includes('```') ? '````' : '```'
    parts.push(`${fence}suggestion\n${suggestion.replace(/\s+$/, '')}\n${fence}`)
  }
  return parts.join('\n\n')
}

/** A fenced code block for a code edit that cannot be attached to a diff line. */
function codeEditBlock(edit: CodeEdit, lang: Report['lang']): string {
  const where = edit.cell !== undefined ? `${edit.file} (cell ${edit.cell})` : `${edit.file}:${edit.startLine}-${edit.endLine}`
  const fence = edit.replacement.includes('```') ? '````' : '```'
  return `**${t(lang, 'review.suggestion')}** \`${where}\`\n\n${fence}\n${edit.replacement.replace(/\s+$/, '')}\n${fence}`
}

async function planPrReview(
  report: Report,
  target: Extract<FeedbackTarget, { mode: 'pr' }>,
  prNumber: number,
  ctx: PublishContext,
): Promise<PublishPlan> {
  const { slug } = githubRepo(ctx)
  await assertGhAuth(ctx)
  const pr = PrViewSchema.parse(JSON.parse(await execOk(ctx, [...ctx.gh, 'pr', 'view', String(prNumber), '-R', slug, '--json', 'number,state,url,headRefName'])))
  const filesRaw = await execOk(ctx, [...ctx.gh, 'api', '--paginate', '--slurp', `repos/${slug}/pulls/${prNumber}/files`])
  const files = PrFilesSchema.parse((JSON.parse(filesRaw) as unknown[]).flat())
  const lines = new Map(files.map((f) => [f.filename, commentableLines(f.patch)]))
  const warnings: string[] = []
  if (pr.state.toUpperCase() !== 'OPEN') warnings.push(`PR #${prNumber} is ${pr.state.toLowerCase()}`)
  if (activeRecords(ctx, 'pr').some((r) => r.reviewId)) warnings.push('an earlier review of this job exists; a new review is added')

  const submissionFiles = ctx.job.snapshot.files.filter((f) => f.role === 'submission').map((f) => f.path.replace(/\\/g, '/'))
  const options = ctx.job.input.options
  const items = publishableItems(report, options)
  const findings = [...items.formal, ...items.errors, ...items.notation, ...items.typos]
  type ReviewComment = { path: string; line: number; side: 'RIGHT'; start_line?: number; start_side?: 'RIGHT'; body: string }
  const comments: ReviewComment[] = []
  const unmapped: Finding[] = []
  const resolvePath = (path: string): string => (path === 'submission' && submissionFiles.length === 1 ? submissionFiles[0]! : path.replace(/\\/g, '/'))
  for (const f of findings) {
    const locations = target.inlineComments ? f.locations.filter((l) => l.line !== undefined) : []
    let placed = false
    for (const loc of locations) {
      const path = resolvePath(loc.file)
      if (!lines.get(path)?.has(loc.line!)) continue
      // A line-based code edit on this line becomes a GitHub suggestion block; the comment
      // covers the whole replaced range so the suggestion applies cleanly (docs/06 3b).
      const edit = (f.codeEdits ?? []).find(
        (e) => e.cell === undefined && e.startLine !== undefined && e.endLine !== undefined && resolvePath(e.file) === path && e.startLine <= loc.line! && e.endLine >= loc.line!,
      )
      if (edit) {
        const start = Math.min(edit.startLine!, loc.line!)
        const end = Math.max(edit.endLine!, loc.line!)
        if (lines.get(path)?.has(start) && lines.get(path)?.has(end)) {
          comments.push({ path, line: end, side: 'RIGHT', ...(start !== end ? { start_line: start, start_side: 'RIGHT' as const } : {}), body: findingComment(f, report.lang, edit.replacement) })
        } else {
          // The range crosses a hunk boundary: keep the finding inline but show the code as a block.
          comments.push({ path, line: loc.line!, side: 'RIGHT', body: `${findingComment(f, report.lang)}\n\n${codeEditBlock(edit, report.lang)}` })
        }
        placed = true
        break
      }
      comments.push({ path, line: loc.line!, side: 'RIGHT', body: findingComment(f, report.lang) })
      placed = true
      break
    }
    if (!placed) unmapped.push(f)
  }
  const rendered = renderReport(report, { mode: 'pr', options })
  const bodyParts = [summaryBody(report, options)]
  if (unmapped.length > 0) {
    bodyParts.push(`### ${t(report.lang, 'review.unmapped')}`)
    const unmappedLines = unmapped.map((f) => {
      const head = `- ${f.taskId ? `**${f.taskId})** ` : ''}${f.title}${f.detail.trim() ? `${t(report.lang, 'colon.sp')}${oneLine(f.detail, 300)}` : ''}`
      const blocks = (f.codeEdits ?? []).map((edit) => codeEditBlock(edit, report.lang))
      return [head, ...blocks].join('\n\n')
    })
    bodyParts.push(unmappedLines.join('\n\n'))
  }
  const body = `${bodyParts.join('\n\n')}\n${hiddenMarker(ctx.job.id, rendered.bodySha256.slice(0, 12))}\n`
  // event is always COMMENT: never APPROVE or REQUEST_CHANGES (docs/06).
  const review = { event: 'COMMENT', body, comments }
  if (!target.inlineComments) warnings.push('inline comments are off: every finding goes into the review body')
  return finishPlan({
    mode: 'pr',
    targetLabel: `${slug} PR #${prNumber} (review with ${comments.length} inline comment${comments.length === 1 ? '' : 's'})`,
    bodyMarkdown: body,
    tempFiles: [{ name: 'review.json', content: JSON.stringify(review) }],
    steps: [
      step([...ctx.gh, 'api', '-X', 'POST', `repos/${slug}/pulls/${prNumber}/reviews`, '--input', '<tmp>/review.json'], `Submit a COMMENT review on PR #${prNumber}`, {
        capture: 'review-json',
      }),
    ],
    warnings,
  })
}

export function bodySha(text: string): string {
  return sha256Hex(text)
}
