/**
 * M3 acceptance (docs/09): new job → run → approval dialog → allow → report
 * ready → edit a finding → publish plan → confirm → result link. dsh and gh
 * are stubbed (scripted harness, fake gh backed by a local git remote).
 */
import { expect, test } from '@playwright/test'

test('grades, reviews and publishes a job through the GUI', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('combobox', { name: 'Language' }).selectOption('en')
  await page.getByRole('button', { name: 'Understood' }).click()

  // 1. New job wizard.
  await page.getByTestId('new-job').click()
  await page.getByTestId('repo-input').fill('course/physik')
  await page.getByTestId('repo-load').click()
  await expect(page.getByText(/Latest commit:/)).toBeVisible()
  await page.getByTestId('wizard-next').click()

  const browser = page.getByTestId('file-browser')
  await browser.getByRole('button', { name: 'anna', exact: true }).click()
  await browser.getByRole('button', { name: 'Physik', exact: true }).click()
  await page.getByTestId('pick-submission-Physik W45.pdf').click()
  await expect(page.getByTestId('selected-submission')).toContainText('anna/Physik/Physik W45.pdf')
  await page.getByTestId('crumb-root').click()
  await browser.getByRole('button', { name: 'Ubungen', exact: true }).click()
  await browser.getByRole('button', { name: 'Physik', exact: true }).click()
  await page.getByTestId('pick-assignment-Blatt03.pdf').click()
  await expect(page.getByTestId('selected-assignment')).toContainText('Ubungen/Physik/Blatt03.pdf')
  await page.getByTestId('wizard-next').click() // prior review
  await page.getByText('From an issue').click()
  // A number field can be cleared and retyped (it used to snap back to 1, giving "19").
  const prior = page.getByTestId('prior-issue')
  await prior.fill('')
  await prior.pressSequentially('9')
  await expect(prior).toHaveValue('9')
  await expect(page.getByText('#9 Korrektur W45')).toBeVisible()
  await page.getByTestId('wizard-next').click() // subject & language
  await page.getByTestId('pack-select').selectOption('physics')
  await page.getByTestId('wizard-next').click() // feedback
  await page.getByText('Comment on issue').click()
  // The issue that holds the prior review is the default target.
  await expect(page.getByTestId('issue-number')).toHaveValue('9')
  await page.getByTestId('wizard-next').click() // advanced
  await expect(page.getByTestId('review-feedback')).toHaveText('Comment on issue · #9')
  await page.getByTestId('wizard-create').click()

  // 2. Run with an approval request.
  await page.getByTestId('run-start').click()
  const approval = page.getByTestId('approval-dialog')
  await expect(approval).toBeVisible()
  await expect(approval).toContainText('bash')
  await page.getByTestId('approval-allow').click()
  await expect(approval).toBeHidden()
  await expect(page.getByTestId('agent-text')).toContainText('Approval: allowed-once')

  // 3. Report ready → edit a finding.
  await page.getByTestId('to-report').click()
  await expect(page.getByTestId('summary')).toContainText('Demo run without a model')
  await page.getByTestId('edit-f-001').click()
  await page.getByTestId('edit-title').fill('Kraft um Faktor 10 falsch')
  await page.getByTestId('edit-f-001').click()
  await expect(page.getByTestId('save-state')).toHaveText('Unsaved changes')
  // Leaving with unsaved edits asks first; staying keeps them.
  const dialogs: string[] = []
  page.once('dialog', (d) => {
    dialogs.push(d.message())
    void d.dismiss()
  })
  await page.getByRole('link', { name: 'Publish', exact: true }).click()
  await expect.poll(() => dialogs.length).toBe(1)
  expect(dialogs[0]).toContain('unsaved changes')
  await expect(page).toHaveURL(/\/report$/)
  await expect(page.getByTestId('save-state')).toHaveText('Unsaved changes')
  await page.keyboard.press('Control+s')
  await expect(page.getByTestId('save-state')).toHaveText('Saved')

  // 4. Publish plan → confirm → result link.
  await page.getByTestId('to-publish').click()
  await page.getByTestId('make-plan').click()
  const plan = page.getByTestId('plan')
  await expect(plan).toContainText('course/physik#9')
  await expect(page.getByTestId('plan-commands')).toContainText('issue comment 9 -R course/physik --body-file <tmp>/body-1.md')
  await expect(plan).toContainText('Kraft um Faktor 10 falsch')
  await page.getByTestId('publish-confirm').click()
  await expect(page.getByTestId('publish-final')).toBeDisabled()
  await page.getByTestId('publish-check').check()
  await page.getByTestId('publish-final').click()
  await expect(page.getByTestId('record-link')).toHaveAttribute('href', /issues\/9#issuecomment-\d+/)

  const status = page.getByTestId('job-status')
  await expect(status).toHaveText('Published')

  // 5. GUI mode: no download — save on this computer, read it rendered in the app, delete it.
  await page.getByText('GUI only', { exact: true }).click()
  await expect(page.getByTestId('make-plan')).toBeHidden()
  await page.getByTestId('save-local').click()
  const saved = page.getByTestId('export-view')
  await expect(saved).toContainText('Kraft um Faktor 10 falsch')
  await expect(saved.locator('.katex').first()).toBeVisible()
  await page.getByTestId('export-toggle').click()
  await expect(saved).toBeHidden()
  await page.getByTestId('export-toggle').click()
  await expect(saved).toBeVisible()
  // The issue comment is still live, so the job stays published.
  await expect(status).toHaveText('Published')

  // 6. Withdraw the issue comment: only the local copy is left, which is not "published".
  await page.getByRole('button', { name: 'Withdraw', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Withdraw', exact: true }).click()
  await expect(status).toHaveText('Saved locally')
  await expect(page.getByTestId('records')).toContainText('withdrawn')
  // Nothing left this computer: the job can still be graded again.
  const jobTabs = page.getByRole('navigation', { name: 'Job' })
  await jobTabs.getByRole('link', { name: 'Run', exact: true }).click()
  await expect(page.getByTestId('run-start')).toBeVisible()
  await jobTabs.getByRole('link', { name: 'Publish', exact: true }).click()

  // 7. Deleting the local copy leaves nothing published: back to review.
  await page.getByTestId('export-delete').click()
  await page.getByTestId('export-delete-final').click()
  await expect(saved).toBeHidden()
  await expect(page.getByTestId('export-toggle')).toBeHidden()
  await expect(page.getByTestId('records')).toContainText('deleted')
  await expect(status).toHaveText('Ready for review')
})
