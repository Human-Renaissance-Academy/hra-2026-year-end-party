const { test, expect } = require('@playwright/test');
const fs = require('node:fs');

test.use({
  permissions: ['camera'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

// 1초 대기만 빠르게 돌려 10초 간격 여덟 컷을 짧게 검사합니다.
const fast = (page) => page.addInitScript(() => {
  const wait = window.setTimeout;
  window.setTimeout = (fn, ms, ...rest) => wait(fn, ms >= 900 ? ms / 20 : ms, ...rest);
});
const toCamera = async (page) => {
  await page.goto('photobooth/');
  await page.click('#enter');
  await page.click('#toShoot');
  await expect(page.locator('#shoot')).toBeVisible();
};
const toPick = async (page) => {
  await toCamera(page);
  await page.click('#go');
  await expect(page.locator('#eight button')).toHaveCount(8, { timeout: 40_000 });
};

test('프레임 선택부터 저장까지 부스 순서대로 진행한다', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await fast(page);
  await page.goto('photobooth/');
  await page.click('#enter');
  await page.getByRole('button', { name: '2×2' }).click();
  await page.click('#toShoot');
  await page.click('#go');
  await expect(page.locator('#eight button')).toHaveCount(8, { timeout: 40_000 });
  await expect(page.locator('#toDeco')).toBeDisabled();
  for (const i of [6, 0, 3, 5]) await page.locator('#eight button').nth(i).click();
  await page.locator('#eight button').nth(1).click();
  await expect(page.locator('#picked')).toContainText('이미 네 장');
  await expect(page.locator('#eight [aria-pressed=true]')).toHaveCount(4);
  await expect(page.locator('#eight button').nth(6)).toHaveText('1');
  await page.click('#toDeco');
  await page.getByRole('button', { name: '크리스마스 빨강' }).click();
  await page.click('#toDone');
  await expect(page.locator('#done')).toBeVisible({ timeout: 90_000 });
  const size = await page.locator('#final').evaluate((i) => [i.naturalWidth, i.naturalHeight]);
  expect(size[0] / size[1]).toBeGreaterThan(0.9);
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  expect(fs.statSync(await file.path()).size).toBeGreaterThan(10_000);
  await page.click('#next');
  await expect(page.locator('#home')).toBeVisible();
  await page.click('#box');
  await expect(page.locator('#shelf img')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('시간이 지나면 사진을 채워 완성하고 첫 화면으로 돌아간다', async ({ page }) => {
  test.setTimeout(180_000);
  await fast(page);
  await page.addInitScript(() => {
    const every = window.setInterval;
    window.setInterval = (fn, ms, ...rest) => every(fn, ms === 1000 ? 40 : ms, ...rest);
  });
  await toPick(page);
  await expect(page.locator('#deco')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#done')).toBeVisible({ timeout: 90_000 });
  await expect(page.locator('#home')).toBeVisible({ timeout: 30_000 });
});

test('스티커를 붙이고 옮기면 완성 사진에 그대로 들어간다', async ({ page }) => {
  test.setTimeout(180_000);
  await fast(page);
  await toPick(page);
  for (const i of [0, 1, 2, 3]) await page.locator('#eight button').nth(i).click();
  await page.click('#toDeco');
  await page.getByRole('button', { name: '별 붙이기' }).click();
  await page.getByRole('button', { name: '하트 붙이기' }).click();
  await expect(page.locator('.st')).toHaveCount(2);
  const heart = page.locator('.st').nth(1);
  const box = await heart.boundingBox();
  const paper = await page.locator('#stk').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(paper.x + paper.width / 2, paper.y + paper.height * 0.7, { steps: 5 });
  await page.mouse.up();
  await page.getByRole('button', { name: '크게' }).click();
  await page.locator('.st').first().click();
  await page.getByRole('button', { name: '지우기', exact: true }).click();
  await expect(page.locator('.st')).toHaveCount(1);
  await page.click('#toDone');
  await expect(page.locator('#done')).toBeVisible({ timeout: 90_000 });
  const [red, green] = await page.locator('#final').evaluate((img) => {
    const c = document.createElement('canvas'); c.width = 1; c.height = 1;
    const x = c.getContext('2d');
    x.drawImage(img, img.naturalWidth * 0.5, img.naturalHeight * 0.7, 1, 1, 0, 0, 1, 1);
    return x.getImageData(0, 0, 1, 1).data;
  });
  expect(red).toBeGreaterThan(green + 100);
});

test('배경 지우기 모델을 불러온다', async ({ page }) => {
  await page.goto('photobooth/');
  await expect(page.locator('#ai')).toHaveText('배경 지우기 준비 완료', { timeout: 30_000 });
  await toCamera(page);
  await expect(page.locator('#live')).toBeVisible({ timeout: 30_000 });
});

test('메일 버튼은 완성 사진을 첨부해 공유 창을 연다', async ({ page }) => {
  test.setTimeout(180_000);
  await fast(page);
  await page.addInitScript(() => {
    navigator.canShare = () => true;
    navigator.share = async (d) => { window.shared = [d.files[0].type, d.files[0].size]; };
  });
  await toPick(page);
  for (const i of [0, 1, 2, 3]) await page.locator('#eight button').nth(i).click();
  await page.click('#toDeco');
  await page.click('#toDone');
  await expect(page.locator('#done')).toBeVisible({ timeout: 90_000 });
  await expect(page.locator('#to')).toBeHidden();
  // 좁은 화면에서도 완성 사진이 단계 막대에 가려지지 않아야 합니다.
  await page.setViewportSize({ width: 390, height: 780 });
  const gap = await page.evaluate(() => document.querySelector('#out').getBoundingClientRect().top
    - document.querySelector('#bar').getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(0);
  await page.getByRole('button', { name: '메일 앱으로 보내기' }).click();
  await expect(page.locator('#mailmsg')).toContainText('메일 앱에서 보내기까지');
  const [type, size] = await page.evaluate(() => window.shared);
  expect(type).toBe('image/jpeg');
  expect(size).toBeGreaterThan(10_000);
});

for (const [width, height] of [[360, 740], [844, 390], [820, 1180], [1180, 820]]) {
  test(`${width}×${height}에서 화면이 넘치지 않는다`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('photobooth/');
    await page.click('#enter');
    await expect(page.locator('#toShoot')).toBeInViewport({ ratio: 1 });
    await page.click('#toShoot');
    await expect(page.locator('#go')).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
