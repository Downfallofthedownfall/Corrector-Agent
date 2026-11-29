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
  await page.getByTestId('wizard-next').click() // subject & language
  await page.getByTestId('pack-select').selectOption('physics')
  await page.getByTestId('wizard-next').click() // feedback
  await page.getByText('Comment on issue').click()
  await page.getByTestId('issue-number').fill('9')
  await page.getByTestId('wizard-next').click() // advanced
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
  await page.getByTestId('report-save').click()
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
})
