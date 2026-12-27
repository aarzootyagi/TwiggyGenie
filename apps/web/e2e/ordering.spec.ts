import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const password = 'Twiggy-Phase6-Test-Password!';

async function signUp(
  page: Page,
  options: { diet?: string; allergens?: string; budget?: number } = {},
) {
  const email = `phase6-${crypto.randomUUID()}@example.test`;
  await page.goto('/');
  await page.getByLabel('Your name').fill('Phase Six Tester');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Password' }).fill(password);
  await page.getByRole('combobox', { name: 'Diet' }).selectOption(options.diet ?? 'veg');
  await page.getByRole('combobox', { name: 'City' }).selectOption('Bengaluru');
  await page.getByLabel('Budget (₹)').fill(String(options.budget ?? 500));
  if (options.allergens) await page.getByLabel('Allergies').fill(options.allergens);
  await page.getByRole('button', { name: 'Create my account' }).click();
  await expect(page.getByLabel('Message Genie')).toBeVisible();
  return email;
}

async function sendMessage(page: Page, message: string) {
  await page.getByLabel('Message Genie').fill(message);
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByLabel('Message Genie')).toBeEnabled();
}

test('password visibility toggles accessibly on sign-up and sign-in', async ({ page }) => {
  await page.goto('/');
  const passwordInput = page.getByRole('textbox', { name: 'Password' });
  await expect(passwordInput).toHaveAttribute('type', 'password');

  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(passwordInput).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide password' }).click();
  await expect(passwordInput).toHaveAttribute('type', 'password');

  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(passwordInput).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(passwordInput).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide password' }).click();
  await expect(passwordInput).toHaveAttribute('type', 'password');
});

test('signs up, searches, browses menu, edits and swaps the cart, previews, places, tracks and cancels', async ({
  page,
}) => {
  const email = await signUp(page);
  await expect(page.getByText('No recent orders.')).toBeVisible();

  await sendMessage(page, 'Find a South Indian restaurant and show me its menu.');
  await expect(page.getByText('Synthetic Kitchen 7')).toBeVisible();
  await expect(page.getByText('Synthetic Dish 151')).toBeVisible();
  await page.getByRole('button', { name: 'Add +' }).first().click();
  await expect(page.getByRole('heading', { name: 'Cart' })).toContainText('1');

  await sendMessage(page, 'Make it two.');
  await expect(page.getByLabel('Add one Synthetic Dish 151')).toBeVisible();
  await expect(page.locator('.cart-line')).toContainText('2');

  await sendMessage(page, 'Swap that dish for another option.');
  await expect(page.locator('.cart-line')).toContainText('Synthetic Dish 154');
  await expect(page.locator('.cart-line')).toContainText('2');

  await page.getByRole('button', { name: /Review order/ }).click();
  const preview = page.getByRole('region', { name: 'Order preview' });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('Nothing has been placed.');
  await expect(page.getByText('No recent orders.')).toBeVisible();
  await page.getByRole('button', { name: /Confirm and place order/ }).click();

  const orders = page.getByRole('region', { name: 'Order tracking' });
  await expect(orders).toContainText('PLACED');
  const recentOrders = page.getByRole('region', { name: 'RECENT ORDERS' });
  await expect(recentOrders.getByRole('list', { name: /Status history for order/ })).toContainText(
    'PLACED',
  );
  await recentOrders.getByRole('button', { name: 'Cancel order' }).click();
  await expect(recentOrders).toContainText('CANCELLED');

  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Password' }).fill(password);
  await page.getByRole('button', { name: 'Sign in securely' }).click();
  await expect(page.getByLabel('Message Genie')).toBeVisible();
  await expect(page.getByRole('region', { name: 'RECENT ORDERS' })).toContainText('CANCELLED');
});

test('enforces vegetarian, peanut-allergy and budget restrictions through search and cart UI', async ({
  page,
}) => {
  await signUp(page, { diet: 'veg', allergens: 'peanuts', budget: 100 });
  await sendMessage(page, 'Find South Indian options and show me the menu.');
  await expect(page.getByText('Synthetic Kitchen 7')).toBeVisible();
  await expect(page.getByText('Synthetic Dish 152')).toHaveCount(0);
  await expect(page.getByText('Synthetic Dish 153')).toHaveCount(0);

  await page.getByRole('button', { name: 'Add +' }).first().click();
  await expect(page.locator('.cart-line')).toContainText('Synthetic Dish 151');
  await page.getByRole('button', { name: 'Add one Synthetic Dish 151' }).click();
  await expect(page.locator('.inline-error')).toContainText(/budget/i);
  await expect(page.locator('.cart-line')).toContainText('1');
});

test('requires trusted extra approval for a high-value order before placing it', async ({
  page,
}) => {
  await signUp(page, { diet: 'nonveg', budget: 5_000 });
  await sendMessage(page, 'Add a high-value order.');
  await expect(page.locator('.cart-line')).toContainText('Synthetic Dish 50');
  await page.getByRole('button', { name: /Review order/ }).click();

  const place = page.getByRole('button', { name: /Confirm and place order/ });
  await expect(place).toBeDisabled();
  await page.getByRole('button', { name: /Approve high-value order/ }).click();
  await expect(place).toBeEnabled();
  await place.click();
  await expect(page.getByRole('region', { name: 'Order tracking' })).toContainText('PLACED');
});

test('profile dialog supports keyboard focus, Escape, labels and accessible semantics', async ({
  page,
}) => {
  await signUp(page);
  const opener = page.getByRole('button', { name: /Open profile for/ });
  await opener.focus();
  await page.keyboard.press('Enter');

  const dialog = page.getByRole('dialog', { name: 'Make it yours.' });
  await expect(dialog).toBeVisible();
  const close = dialog.getByRole('button', { name: 'Close profile' });
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Save preferences' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(dialog).toBeVisible();

  const accessibility = await new AxeBuilder({ page })
    .include('.profile-modal')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(accessibility.violations).toEqual([]);
});

test('announces the session loading state and falls back to signed-out UI on expiry', async ({
  page,
}) => {
  let releaseSession!: () => void;
  const waiting = new Promise<void>((resolve) => {
    releaseSession = resolve;
  });
  await page.route('**/api/session', async (route) => {
    await waiting;
    await route.fulfill({ status: 401, json: { error: 'Session expired.' } });
  });
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('Loading your secure session');
  releaseSession();
  await expect(page.getByLabel('Your name')).toBeVisible();
});
