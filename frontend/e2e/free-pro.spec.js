import { test, expect } from './browser-fixture.js'
import { login, register, vi } from './practice-harness.js'

// Free/Pro against the real plan API (the release server turns it on). The
// payment is simulated: only the public test card passes, nothing is charged,
// and card details never leave the browser.
const plan = vi.ui.plan
const SERVER = 'http://127.0.0.1:8100'
const TEST_CARD = '4242 4242 4242 4242'
const cardLike = /4242|4000 ?0000 ?0000 ?0002|12\/39/
const fill = (template, values) =>
  template.replace(/\{\{(\w+)\}\}/g, (_, key) => String(values[key]))
const proLine = fill(plan.proPlan, { price: '99.000', days: 30 })

async function bearer(page) {
  const token = await page.evaluate(() => localStorage.getItem('dbcas_token'))
  return { Authorization: `Bearer ${token}` }
}

async function accountId(page) {
  const response = await page.request.get(`${SERVER}/api/v1/auth/me`, {
    headers: await bearer(page),
  })
  expect(response.ok()).toBe(true)
  return (await response.json()).account_id
}

const storedPlan = (page, id) =>
  page.evaluate((key) => localStorage.getItem(key), `dbcas_plan:${id}`)

// Stores a Pro plan ending in `days` days, signed by the release server's
// test hook, so renewal and expiry need no waiting.
async function proEndingIn(page, id, days) {
  const response = await page.request.post(`${SERVER}/__test/plan-token?days_left=${days}`, {
    headers: await bearer(page),
  })
  expect(response.ok(), await response.text()).toBe(true)
  const { plan_token: token } = await response.json()
  await page.evaluate(
    ([key, value]) => localStorage.setItem(key, value),
    [`dbcas_plan:${id}`, token],
  )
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
    if (cardLike.test(request.url() + (request.postData() || ''))) leaks.push(request.url())
    if (request.method() === 'POST' && request.url().endsWith('/api/v1/plan/purchase'))
      purchases.push(request.postDataJSON())
  })
  page.on('console', (message) => {
    if (cardLike.test(message.text())) leaks.push('console')
  })

  // Free: unlimited sessions, Mode 2 locked, plain Free/Pro wording.
  const email = await register(page, 'free-pro')
  const id = await accountId(page)
  const panel = page.getByTestId('plan-panel')
  await expect(panel.getByText(plan.freePlan, { exact: true })).toBeVisible()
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
  const signed = await storedPlan(page, id)
  expect(signed).toBeTruthy()
  const storage = await page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
  )
  expect(storage).not.toMatch(cardLike)

  // Confirming the same request again changes nothing.
  const replay = await page.request.post(`${SERVER}/api/v1/plan/purchase`, {
    data: purchases[0],
    headers: { ...(await bearer(page)), 'X-Plan-Token': signed },
  })
  expect(replay.ok()).toBe(true)
  const replayed = await replay.json()
  expect(replayed.history).toHaveLength(1)
  expect(replayed.plan_token).toBe(signed)

  await receipt.getByRole('button', { name: plan.done, exact: true }).click()
  await expect(modeTwo(page)).toHaveCount(1)
  await expect(page.getByRole('status').filter({ hasText: plan.proUnlocked })).toBeVisible()

  // Signing out keeps the plan in this browser; signing back in restores it.
  await signOut(page)
  await expect(page).toHaveURL(/\/login$/)
  expect(await storedPlan(page, id)).toBe(signed)
  await login(page, email)
  await expect(panel.getByText(proLine, { exact: true })).toBeVisible()

  // A reopened browser with the same storage still shows Pro.
  const reopened = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    storageState: await page.context().storageState(),
  })
  const again = await reopened.newPage()
  await again.goto('/dashboard')
  await expect(again.getByTestId('plan-panel').getByText(proLine, { exact: true })).toBeVisible()
  await reopened.close()

  // Renewal opens in the last 7 days and adds 30 days to the current end.
  await proEndingIn(page, id, 10)
  await page.goto('/upgrade')
  await expect(page.getByText(/^Có thể gia hạn từ ngày /)).toBeVisible()
  await expect(page.getByRole('button', { name: plan.renew, exact: true })).toHaveCount(0)
  await proEndingIn(page, id, 3)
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
  await proEndingIn(page, id, -1)
  await page.reload()
  await expect(page.getByText(/^Gói Pro đã hết hạn ngày /)).toBeVisible()
  await page.goto('/assessments')
  await expect(page.locator('input[name="assessment-style"][value="FIXED"]')).toBeChecked()
  await expect(modeTwo(page)).toHaveCount(0)

  // Switching back to Free ends Pro at once.
  await proEndingIn(page, id, 20)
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
  await expect(panel.getByText(plan.freePlan, { exact: true })).toBeVisible()
  expect(await storedPlan(page, id)).toBeTruthy()
  expect(await storedPlan(page, await accountId(page))).toBeNull()
  expect(leaks).toEqual([])
})

test('administrators have no plan menu, plan API or cost page', async ({ page }) => {
  await login(page, 'release-admin@test.dev', 'ReleaseTest123!')
  await expect(page.locator('a[href="/upgrade"], a[href="/admin/costs"]')).toHaveCount(0)
  const response = await page.request.get(`${SERVER}/api/v1/plan`, { headers: await bearer(page) })
  expect(response.status()).toBe(403)
  await page.goto('/admin/costs')
  await expect(page.getByText(/99\.000|chi phí AI/i)).toHaveCount(0)
})
