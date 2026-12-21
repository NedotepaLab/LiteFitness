const { test, expect } = require('@playwright/test');
test('home, theme and workout navigation', async ({ page }) => {
  await page.goto('/');
  const start = page.getByRole('button', { name: /Начать тренировку/ });
  await expect(start).toBeVisible();
  const html = page.locator('html');
  const theme = await html.getAttribute('data-theme');
  await page.getByRole('button', { name: 'Сменить тему' }).click();
  await expect(html).toHaveAttribute('data-theme', theme === 'dark' ? 'light' : 'dark');
  await start.click();
  await expect(page.locator('#rest-chip')).toBeVisible();
  await expect(page.locator('#next-exercise-btn')).toBeVisible();
});
