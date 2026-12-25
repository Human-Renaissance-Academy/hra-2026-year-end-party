const { test, expect } = require('@playwright/test');
const fs = require('node:fs');

test.use({
  permissions: ['camera'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

// 1초 대기만 빠르게 돌려 10초 간격 네 컷을 짧게 검사합니다.
const fast = (page) => page.addInitScript(() => {
  const wait = window.setTimeout;
  window.setTimeout = (fn, ms, ...rest) => wait(fn, ms >= 900 ? ms / 20 : ms, ...rest);
});

test('네 컷을 찍어 저장하고 보관함에 남긴다', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await fast(page);
  await page.goto('photobooth/');
  await page.click('#enter');
  await expect(page.locator('#shoot')).toBeVisible();
  await page.click('#go');
  await expect(page.locator('#done')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#save')).toBeEnabled({ timeout: 40_000 });
  await page.getByRole('button', { name: '2×2' }).click();
  await expect(page.locator('#save')).toBeEnabled();
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  expect(fs.statSync(await file.path()).size).toBeGreaterThan(10_000);
  await page.click('#next');
  await page.click('#box');
  await expect(page.locator('#shelf img')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('배경 지우기 모델을 불러온다', async ({ page }) => {
  await page.goto('photobooth/');
  await page.click('#enter');
  await expect(page.locator('#live')).toBeVisible({ timeout: 30_000 });
});

test('메일 버튼은 완성 사진을 첨부해 공유 창을 연다', async ({ page }) => {
  await fast(page);
  await page.addInitScript(() => {
    navigator.canShare = () => true;
    navigator.share = async (d) => { window.shared = [d.files[0].type, d.files[0].size]; };
  });
  await page.goto('photobooth/');
  await page.click('#enter');
  await page.click('#go');
  await expect(page.locator('#save')).toBeEnabled({ timeout: 60_000 });
  await expect(page.locator('#to')).toBeHidden();
  await page.getByRole('button', { name: '메일 앱으로 보내기' }).click();
  await expect(page.locator('#mailmsg')).toContainText('메일 앱에서 보내기까지');
  const [type, size] = await page.evaluate(() => window.shared);
  expect(type).toBe('image/jpeg');
  expect(size).toBeGreaterThan(10_000);
});

for (const [width, height] of [[360, 740], [844, 390], [820, 1180], [1180, 820]]) {
  test(`${width}×${height}에서 가로로 넘치지 않는다`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('photobooth/');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.click('#enter');
    await expect(page.locator('#go')).toBeInViewport({ ratio: 1 });
  });
}
