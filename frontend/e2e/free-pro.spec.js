import { test, expect } from './browser-fixture.js'
import { login, register, vi } from './practice-harness.js'

// Free/Pro against the real plan API (the release server turns it on). The
// plan lives in the database; the payment is simulated: only the public test
// card passes, nothing is charged, and card details never leave the browser.
const plan = vi.ui.plan
const SERVER = 'http://127.0.0.1:8100'
const TEST_CARD = '4242 4242 4242 4242'
const cardLike = /4242|4000 ?0000 ?0000 ?0002|12\/39/
// Plan requests carry a random request_id (UUID); its hex digits can contain
// "4242" by chance, so ids are masked before looking for card data.
const withoutIds = (text) =>
  text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
const fill = (template, values) =>
  template.replace(/\{\{(\w+)\}\}/g, (_, key) => String(values[key]))
const proLine = fill(plan.proPlan, { price: '99.000', days: 30 })
// backend/tests/release_server.py raises the Free allowance (production: 10).
const FREE_LIMIT = 1000
const freeLine = fill(plan.freePlan, { limit: FREE_LIMIT })

async function bearer(page) {
  const token = await page.evaluate(() => localStorage.getItem('dbcas_token'))
  return { Authorization: `Bearer ${token}` }
}

// Nothing about the plan is kept in the browser.
const storedPlanKeys = (page) =>
  page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('dbcas_plan')))

// Records a Pro purchase ending in `days` days through the release server's
// test hook, so renewal and expiry need no waiting.
async function proEndingIn(page, days) {
  const response = await page.request.post(`${SERVER}/__test/plan-pro?days_left=${days}`, {
    headers: await bearer(page),
  })
  expect(response.ok(), await response.text()).toBe(true)
}

async function fillCard(dialog, number = TEST_CARD) {
  await dialog.getByLabel(plan.cardNumber, { exact: true }).fill(number)
  await dialog.getByLabel(plan.cardExpiry, { exact: true }).fill('12/39')
  await dialog.getByLabel(plan.cardCvc, { exact: true }).fill('123')
}

async function signOut(page) {
  await page.getByRole('button', { name: vi.nav.accountMenu, exact: true }).click()
  await page.getByRole('button', { name: vi.nav.logout, exact: true }).click()
}

const modeTwo = (page) => page.locator('input[name="assessment-style"][value="ADAPTIVE"]')

test('a learner buys, keeps, renews, loses and drops Pro through the plan API', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000)
  const leaks = []
  const purchases = []
  page.on('request', (request) => {
    if (cardLike.test(withoutIds(request.url() + (request.postData() || ''))))
      leaks.push(request.url())
    if (request.method() === 'POST' && request.url().endsWith('/api/v1/plan/purchase'))
      purchases.push(request.postDataJSON())
  })
  page.on('console', (message) => {
    if (cardLike.test(withoutIds(message.text()))) leaks.push('console')
  })

  // Free: a monthly allowance, Mode 2 locked, plain Free/Pro wording.
  const email = await register(page, 'free-pro')
  const panel = page.getByTestId('plan-panel')
  await expect(panel.getByText(freeLine, { exact: true })).toBeVisible()
  await expect(panel.getByText(fill(plan.freeNotice, { used: 0, limit: FREE_LIMIT }))).toBeVisible()
  await expect(page.locator('#root')).not.toContainText(/DEMO|mô phỏng/i)
  await page.goto('/assessments')
  await expect(page.locator('input[name="assessment-style"][value="FIXED"]')).toBeChecked()
  await expect(modeTwo(page)).toHaveCount(0)

  // A declined card never reaches the API; the test card pays exactly once,
  // even when confirmed twice.
  await page.getByRole('button', { name: plan.upgrade, exact: true }).click()
  const checkout = page.getByRole('dialog', { name: plan.checkoutTitle })
  await expect(checkout).toContainText('99.000')
  await expect(checkout).not.toContainText(/demo|mô phỏng/i)
  await fillCard(checkout, '4000 0000 0000 0002')
  const confirm = checkout.getByRole('button', { name: /^Xác nhận nâng cấp/ })
  await confirm.click()
  await expect(checkout.getByText(plan.cardDeclined, { exact: true })).toBeVisible()
  expect(purchases).toHaveLength(0)
  await checkout.getByLabel(plan.cardNumber, { exact: true }).fill(TEST_CARD)
  await confirm.dblclick()
  const receipt = page.getByRole('dialog', { name: plan.successTitle })
  await expect(receipt.getByTestId('plan-receipt')).toContainText('99.000')
  await expect(receipt.getByTestId('plan-receipt')).not.toContainText(cardLike)
  expect(purchases).toHaveLength(1)
  expect(await storedPlanKeys(page)).toEqual([])
  const storage = await page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
  )
  expect(storage).not.toMatch(cardLike)

  // Confirming the same request again changes nothing.
  const replay = await page.request.post(`${SERVER}/api/v1/plan/purchase`, {
    data: purchases[0],
    headers: await bearer(page),
  })
  expect(replay.ok()).toBe(true)
  const replayed = await replay.json()
  expect(replayed.history).toHaveLength(1)
  expect(replayed).not.toHaveProperty('plan_token')

  await receipt.getByRole('button', { name: plan.done, exact: true }).click()
  await expect(modeTwo(page)).toHaveCount(1)
  await expect(page.getByRole('status').filter({ hasText: plan.proUnlocked })).toBeVisible()

  // The plan belongs to the account: signing back in, or signing in from a
  // fresh browser, shows Pro.
  await signOut(page)
  await expect(page).toHaveURL(/\/login$/)
  await login(page, email)
  await expect(panel.getByText(proLine, { exact: true })).toBeVisible()
  const fresh = await browser.newContext({ baseURL: test.info().project.use.baseURL })
  const again = await fresh.newPage()
  await login(again, email)
  await expect(again.getByTestId('plan-panel').getByText(proLine, { exact: true })).toBeVisible()
  await fresh.close()

  // Renewal opens in the last 7 days and adds 30 days to the current end.
  await proEndingIn(page, 10)
  await page.goto('/upgrade')
  await expect(page.getByText(/^Có thể gia hạn từ ngày /)).toBeVisible()
  await expect(page.getByRole('button', { name: plan.renew, exact: true })).toHaveCount(0)
  await proEndingIn(page, 3)
  await page.reload()
  await expect(page.getByText(fill(plan.daysLeft_other, { count: 3 }))).toBeVisible()
  await page.getByRole('button', { name: plan.renew, exact: true }).click()
  const renewal = page.getByRole('dialog', { name: plan.renewTitle })
  await fillCard(renewal)
  await renewal.getByRole('button', { name: /^Xác nhận gia hạn/ }).click()
  const renewed = page.getByRole('dialog', { name: plan.renewedTitle })
  await expect(renewed.getByTestId('plan-receipt')).toBeVisible()
  await renewed.getByRole('button', { name: plan.done, exact: true }).click()
  await expect(page.getByText(fill(plan.daysLeft_other, { count: 33 }))).toBeVisible()
  await expect(page.getByRole('cell', { name: plan.kind.renewal, exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: plan.renew, exact: true })).toHaveCount(0)

  // An ended plan falls back to Free and locks Mode 2 again.
  await proEndingIn(page, -1)
  await page.reload()
  await expect(page.getByText(/^Gói Pro đã hết hạn ngày /)).toBeVisible()
  await page.goto('/assessments')
  await expect(page.locator('input[name="assessment-style"][value="FIXED"]')).toBeChecked()
  await expect(modeTwo(page)).toHaveCount(0)

  // Switching back to Free ends Pro at once.
  await proEndingIn(page, 20)
  await page.goto('/upgrade')
  await page
    .getByRole('region', { name: 'Free', exact: true })
    .getByRole('button', { name: plan.switchToFree, exact: true })
    .click()
  const downgrade = page.getByRole('dialog', { name: plan.switchConfirmTitle })
  await downgrade.getByRole('button', { name: plan.switchToFree, exact: true }).click()
  await expect(page.getByText(plan.switchedToFree, { exact: true })).toBeVisible()
  await expect(page.getByRole('cell', { name: plan.kind.cancel, exact: true })).toBeVisible()
  await page.goto('/assessments')
  await expect(page.locator('input[name="assessment-style"][value="FIXED"]')).toBeChecked()
  await expect(modeTwo(page)).toHaveCount(0)

  // Another learner in the same browser starts on Free with their own plan.
  await signOut(page)
  await expect(page).toHaveURL(/\/login$/)
  await register(page, 'free-pro-second')
  await expect(panel.getByText(freeLine, { exact: true })).toBeVisible()
  expect(await storedPlanKeys(page)).toEqual([])
  expect(leaks).toEqual([])
})

test('administrators have the cost report but no plan menu or plan API', async ({ page }) => {
  await login(page, 'release-admin@test.dev', 'ReleaseTest123!')
  await expect(page.locator('a[href="/upgrade"]')).toHaveCount(0)
  await expect(page.locator('.app-sidebar nav a[href="/admin/costs"]')).toHaveCount(1)
  const response = await page.request.get(`${SERVER}/api/v1/plan`, { headers: await bearer(page) })
  expect(response.status()).toBe(403)
  await page.goto('/admin/costs')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  const report = await page.request.get(`${SERVER}/api/v1/admin/financial-report?month=2026-12`, {
    headers: await bearer(page),
  })
  expect(report.ok()).toBe(true)
  expect((await report.json()).currency).toBe('VND')
})
