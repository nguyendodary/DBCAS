import { test, expect } from './browser-fixture.js'
import { login, register, vi } from './practice-harness.js'

const demo = vi.ui.demo
const fill = (template, values) =>
  template.replace(/\{\{(\w+)\}\}/g, (_, key) => String(values[key]))

// Runs only when the frontend is built with VITE_DEMO_FREE_PRO=true.
test('demo Free/Pro checkout, plans page and admin cost report', async ({ page, browser }) => {
  test.skip(process.env.DBCAS_DEMO_FREE_PRO !== '1', 'requires DBCAS_DEMO_PROFILE=free-pro')
  test.setTimeout(120_000)
  await register(page, 'demo-free-pro')
  const panel = page.getByTestId('demo-plan-panel')
  await expect(panel).toBeVisible()
  await expect(panel.getByText(fill(demo.freePlan, { count: 5 }))).toBeVisible()
  await expect(panel.getByText('DEMO', { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: demo.upgrade, exact: true }).click()
  const checkout = page.getByRole('dialog', { name: demo.checkoutTitle })
  await expect(checkout.getByText(demo.noCharge)).toBeVisible()
  await expect(checkout.getByRole('textbox')).toHaveCount(0)
  await checkout.getByRole('button', { name: /^Xác nhận nâng cấp/ }).click()
  const receipt = page.getByRole('dialog', { name: demo.successTitle })
  await expect(receipt.getByTestId('demo-receipt')).toContainText(/DEMO-\d{6}-/)
  await receipt.getByRole('button', { name: demo.done, exact: true }).click()
  await expect(panel.getByText(/^Pro \(Demo\) · 99\.000 VND \/ 30 ngày/)).toBeVisible()

  await panel.getByRole('link', { name: demo.viewPlans, exact: true }).click()
  await expect(page).toHaveURL(/\/upgrade$/)
  await page
    .getByRole('region', { name: 'Free', exact: true })
    .getByRole('button', { name: demo.switchToFree, exact: true })
    .click()
  await expect(page.getByRole('status').filter({ hasText: demo.switchedToFree })).toBeVisible()

  const adminContext = await browser.newContext({ baseURL: test.info().project.use.baseURL })
  await adminContext.addInitScript(() => localStorage.setItem('dbcas_locale', 'vi'))
  const admin = await adminContext.newPage()
  try {
    // The E2E release server seeds this test-only administrator.
    await login(admin, 'release-admin@test.dev', 'ReleaseTest123!')
    const costs = admin.getByTestId('demo-costs-panel')
    await expect(costs).toBeVisible()
    await costs.getByRole('link', { name: demo.openReport, exact: true }).click()
    await expect(admin.getByRole('heading', { level: 1, name: demo.adminTitle })).toBeVisible()
    await expect(admin.getByText(demo.feature.grading, { exact: true })).toBeVisible()
  } finally {
    await adminContext.close()
  }
})
