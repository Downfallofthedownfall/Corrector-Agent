/** Withdrawing a publish record (docs/06 "撤回"); executed like any plan, after confirmation. */
import type { PublishPlan, PublishRecord } from '@corrector/core'
import { z } from 'zod'
import { execOk, githubRepo, PublishError, type PublishContext } from './context.ts'
import { finishPlan, step } from './plan-util.ts'

const ReviewCommentsSchema = z.array(z.object({ id: z.number() }))

export async function planRevert(record: PublishRecord, ctx: PublishContext): Promise<PublishPlan> {
  if (record.revertedAt) throw new PublishError('this record was already withdrawn', 'NOTHING_TO_REVERT')
  if (record.mode === 'gui') {
    return finishPlan({ mode: 'gui', targetLabel: 'Delete the copy saved on this computer (no external command)', bodyMarkdown: '', steps: [], warnings: [] })
  }
  const { slug } = githubRepo(ctx)
  if (record.mode === 'issue' && record.commentId) {
    return finishPlan({
      mode: 'issue',
      targetLabel: `${slug} comment ${record.commentId}`,
      bodyMarkdown: '',
      steps: [step([...ctx.gh, 'api', '-X', 'DELETE', `repos/${slug}/issues/comments/${record.commentId}`], `Delete comment ${record.commentId}`)],
      warnings: ['deleting a comment cannot be undone'],
    })
  }
  if (record.mode === 'issue' && record.issueNumber) {
    return finishPlan({
      mode: 'issue',
      targetLabel: `${slug}#${record.issueNumber}`,
      bodyMarkdown: '',
      steps: [step([...ctx.gh, 'issue', 'close', String(record.issueNumber), '-R', slug, '--reason', 'not planned'], `Close issue #${record.issueNumber} as not planned`)],
      warnings: [],
    })
  }
  if (record.mode === 'pr' && record.prNumber && record.reviewId) {
    const comments = ReviewCommentsSchema.parse(
      JSON.parse(await execOk(ctx, [...ctx.gh, 'api', `repos/${slug}/pulls/${record.prNumber}/reviews/${record.reviewId}/comments`])),
    )
    return finishPlan({
      mode: 'pr',
      targetLabel: `${slug} PR #${record.prNumber} review ${record.reviewId}`,
      bodyMarkdown: '',
      tempFiles: [{ name: 'withdrawn.json', content: JSON.stringify({ body: '_(withdrawn)_' }) }],
      steps: [
        ...comments.map((c) => step([...ctx.gh, 'api', '-X', 'DELETE', `repos/${slug}/pulls/comments/${c.id}`], `Delete inline comment ${c.id}`)),
        step(
          [...ctx.gh, 'api', '-X', 'PUT', `repos/${slug}/pulls/${record.prNumber}/reviews/${record.reviewId}`, '--input', '<tmp>/withdrawn.json'],
          'Replace the review body (a submitted review cannot be deleted)',
        ),
      ],
      warnings: ['GitHub keeps the review itself; only its comments are deleted and its body replaced'],
    })
  }
  if (record.mode === 'pr' && record.prNumber) {
    return finishPlan({
      mode: 'pr',
      targetLabel: `${slug} PR #${record.prNumber}`,
      bodyMarkdown: '',
      steps: [step([...ctx.gh, 'pr', 'close', String(record.prNumber), '-R', slug, '--delete-branch'], `Close PR #${record.prNumber} and delete its branch`)],
      warnings: [],
    })
  }
  throw new PublishError('the record has nothing that can be withdrawn', 'NOTHING_TO_REVERT')
}
