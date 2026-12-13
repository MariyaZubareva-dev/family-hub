import { expect, test } from './auth-fixture'

test('iPhone PWA enables and disables push using its browser session', async ({page}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', {value: true})
    Object.defineProperty(navigator, 'userAgent', {value: 'iPhone'})
    Object.defineProperty(window, 'PushManager', {value: class {}})
    Object.defineProperty(window, 'Notification', {value: {permission: 'granted'}})
    const endpoint = 'https://web.push.apple.com/mock'
    const pushManager = {
      getSubscription: async () => null,
      subscribe: async () => ({
        toJSON: () => ({endpoint, keys: {auth: 'mock-auth', p256dh: 'mock-key'}}),
        unsubscribe: async () => true,
      }),
    }
    Object.defineProperty(navigator, 'serviceWorker', {value: {ready: Promise.resolve({pushManager})}})
  })

  const mutations: string[] = []
  await page.route('**/api/v1/**', async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path.endsWith('/web-push')) {
      if (req.method() === 'GET') {
        return route.fulfill({json: {public_key: 'BA', subscribed: false}})
      }
      expect(req.headers()['x-family-csrf']).toBe('playwright-test-csrf')
      mutations.push(req.method())
      if (req.method() === 'PUT') {
        expect(req.postDataJSON().endpoint).toBe('https://web.push.apple.com/mock')
      }
      return route.fulfill({json: {subscribed: req.method() === 'PUT'}})
    }
    const data = path.endsWith('/me')
      ? {family: {id: 'f1', role: 'ADMIN', visibility: {calendar: true, finance: true, shopping: true}}}
      : path.endsWith('/family') ? {members: []} : []
    return route.fulfill({json: {data}})
  })

  await page.goto('/?section=calendar')
  const toggle = page.getByRole('switch', {name: 'Уведомления о напоминаниях и встречах'})
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await toggle.press('Space')
  await expect(toggle).not.toBeChecked()
  expect(mutations).toEqual(['PUT', 'DELETE'])
})
