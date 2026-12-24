import { expect, test, type Page } from '@playwright/test';

const profile = {
  profile: {
    name: 'E2E User',
    email: 'e2e@example.test',
    cityName: 'Bengaluru',
    defaultBudgetPaise: 50_000,
    diet: 'VEG',
    allergens: [],
    maxSpiceLevel: null,
  },
  addresses: [],
};

async function openSignedInApp(page: Page) {
  await page.route('**/api/session', (route) => route.fulfill({ json: profile }));
  await page.route('**/api/genie/action', (route) =>
    route.fulfill({
      json: {
        items: [],
        pricing: { subtotalPaise: 0, totalPaise: 0 },
        totalPaise: 0,
      },
    }),
  );
  await page.route('**/api/backend/api/orders', (route) => route.fulfill({ json: { orders: [] } }));
  await page.goto('/');
  await expect(page.getByLabel('Message Genie')).toBeVisible();
}

async function mockPreview(page: Page, totalPaise: number) {
  await page.route('**/api/genie/chat', (route) => {
    const events = [
      { type: 'tool', name: 'preview_order', status: 'running' },
      { type: 'tool', name: 'preview_order', status: 'done' },
      { type: 'conversation', id: 'conversation-e2e' },
      {
        type: 'preview',
        preview: {
          previewId: 'preview-e2e',
          requiresHighValueApproval: totalPaise > 200_000,
          totalPaise,
          etaMinutes: 25,
          expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
          snapshot: {
            restaurant: { name: 'Test Kitchen', cuisine: 'South Indian', cityName: 'Bengaluru' },
            items: [{ name: 'Masala Dosa', quantity: 1, lineTotalPaise: totalPaise }],
            pricing: { subtotalPaise: totalPaise, totalPaise },
          },
        },
      },
      { type: 'done' },
    ];
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
    });
  });
}

test('does not place an order until the user explicitly confirms the preview', async ({ page }) => {
  await openSignedInApp(page);
  await mockPreview(page, 18_500);
  await page.getByLabel('Message Genie').fill('Please preview my order.');
  await page.getByRole('button', { name: 'Send message' }).click();

  const preview = page.getByRole('region', { name: 'Order preview' });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('Nothing has been placed.');

  const calls: Array<{ step: string }> = [];
  await page.route('**/api/genie/confirm', async (route) => {
    calls.push(route.request().postDataJSON() as { step: string });
    await route.fulfill({ json: { ok: true } });
  });
  await expect(page.getByRole('button', { name: /Confirm and place order/ })).toBeEnabled();
  expect(calls).toHaveLength(0);
  await page.getByRole('button', { name: /Confirm and place order/ }).click();
  await expect.poll(() => calls.map((call) => call.step)).toEqual(['place']);
});

test('requires the extra high-value approval action before placement', async ({ page }) => {
  await openSignedInApp(page);
  await mockPreview(page, 250_000);
  await page.getByLabel('Message Genie').fill('Please preview my high-value order.');
  await page.getByRole('button', { name: 'Send message' }).click();

  const place = page.getByRole('button', { name: /Confirm and place order/ });
  await expect(place).toBeDisabled();
  await expect(page.getByRole('button', { name: /Approve high-value order/ })).toBeVisible();

  const calls: Array<{ step: string }> = [];
  await page.route('**/api/genie/confirm', async (route) => {
    calls.push(route.request().postDataJSON() as { step: string });
    await route.fulfill({ json: { ok: true } });
  });
  await page.getByRole('button', { name: /Approve high-value order/ }).click();
  await expect(place).toBeEnabled();
  await place.click();
  await expect.poll(() => calls.map((call) => call.step)).toEqual(['approve', 'place']);
});
