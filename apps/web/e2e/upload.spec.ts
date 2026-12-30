import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const fixture = (name: string) => fileURLToPath(new URL(`../../../fixtures/synthetic/synthetic-writing/${name}`, import.meta.url))

test('grades uploaded local files without a repository', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('combobox', { name: 'Language' }).selectOption('en')
  await page.getByRole('button', { name: 'Understood' }).click()

  await page.getByTestId('new-job').click()
  await page.getByText('Upload files', { exact: true }).click()
  await page.getByTestId('wizard-next').click()
  await expect(page.getByTestId('upload-panel')).toBeVisible()

  await page.getByTestId('upload-assignment').setInputFiles(fixture('assignment.md'))
  await page.getByTestId('upload-submission').setInputFiles(fixture('submission.md'))
  await expect(page.getByTestId('upload-selected-submission')).toContainText('1 selected')
  await expect(page.getByTestId('upload-selected-assignment')).toContainText('assignment.md')
  await page.getByTestId('wizard-next').click() // prior review
  await page.getByTestId('wizard-next').click() // subject & language
  await page.getByTestId('wizard-next').click() // feedback
  await expect(page.getByTestId('mode-gui')).toBeVisible()
  await expect(page.getByTestId('mode-issueComment')).toHaveCount(0)
  await page.getByTestId('wizard-next').click() // advanced
  await expect(page.getByTestId('review-feedback')).toHaveText('GUI only')
  await page.getByTestId('wizard-create').click()
  await expect(page).toHaveURL(/#\/jobs\/[0-9A-Z]{26}$/)

  await page.getByTestId('run-start').click()
  const approval = page.getByTestId('approval-dialog')
  await expect(approval).toBeVisible()
  await page.getByTestId('approval-allow').click()
  await expect(page.getByTestId('to-report')).toBeVisible()
  await page.getByTestId('to-report').click()
  await expect(page.getByTestId('summary')).toContainText('Demo run without a model')
})
