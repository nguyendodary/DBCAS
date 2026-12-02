import { test, expect } from './browser-fixture.js'
import { login, register } from './practice-harness.js'

// Runs only when the frontend is built with VITE_DEMO_FREE_PRO=true.
test('demo Free/Pro checkout, plans page and admin cost report', async ({ page, browser }) => {
  test.skip(process.env.DBCAS_DEMO_FREE_PRO !== '1', 'requires DBCAS_DEMO_PROFILE=free-pro')
  test.setTimeout(120_000)
  await register(page, 'demo-free-pro')
  const panel = page.getByTestId('demo-plan-panel')
  await expect(panel).toBeVisible()
  await expect(panel.getByText(/Free · 5 sessions per day/)).toBeVisible()
  await expect(panel.getByText('DEMO')).toBeVisible()
  await panel.getByRole('button', { name: 'Upgrade to Pro (Demo)' }).click()
  const checkout = page.getByRole('dialog', { name: 'Upgrade to Pro (Demo)' })
  await expect(checkout.getByText(/no charge, no API call/)).toBeVisible()
  await checkout.getByRole('button', { name: /Confirm upgrade/ }).click()
  const receipt = page.getByRole('dialog', { name: 'Pro (Demo) is active' })
  await expect(receipt.getByTestId('demo-receipt')).toContainText(/DEMO-\d{6}-/)
  await receipt.getByRole('button', { name: 'Done' }).click()
  await expect(panel.getByText(/Pro \(Demo\) · 99,000 VND \/ 30 days/)).toBeVisible()

  await page.getByRole('link', { name: 'Compare plans' }).click()
  await expect(page).toHaveURL(/\/upgrade$/)
  await page
    .getByRole('region', { name: 'Free' })
    .getByRole('button', { name: 'Switch to Free' })
    .click()
  await expect(page.getByRole('status')).toContainText('Switched back to Free (Demo)')

  const adminContext = await browser.newContext({ baseURL: test.info().project.use.baseURL })
  const admin = await adminContext.newPage()
  try {
    await login(admin, 'admin@dbcas.local')
    await expect(admin.getByTestId('demo-costs-panel')).toBeVisible()
    await expect(admin.getByText(/Sample data only/)).toBeVisible()
    await admin.getByRole('link', { name: 'Open the cost report' }).click()
    await expect(admin.getByRole('heading', { name: 'Costs and plans' })).toBeVisible()
    await expect(admin.getByText('Essay and SQL grading')).toBeVisible()
  } finally {
    await adminContext.close()
  }
})
