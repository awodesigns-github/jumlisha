import bwipjs from 'bwip-js/node';
import { expect, test, type Page } from '@playwright/test';

/** Draws a barcode as a picture, the way a camera might see it. */
async function picture(kind: 'ean8' | 'ean13' | 'upca', text: string): Promise<string> {
  const png = await bwipjs.toBuffer({ bcid: kind, text, scale: 3, height: 18, includetext: true, padding: 12, backgroundcolor: 'ffffff' });
  return `data:image/png;base64,${png.toString('base64')}`;
}

/** Puts a picture in front of the page's camera. The page itself is not changed. */
async function showToCamera(page: Page, source: string, { tilt = 0, blur = 0 } = {}): Promise<void> {
  await page.addInitScript(
    ({ source, tilt, blur }) => {
      const camera = async () => {
        const image = new Image();
        image.src = source;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 720;
        const draw = canvas.getContext('2d')!;
        const paint = () => {
          draw.setTransform(1, 0, 0, 1, 0, 0);
          draw.fillStyle = '#b9b4a8';
          draw.fillRect(0, 0, 1280, 720);
          draw.translate(640, 360);
          draw.rotate((tilt * Math.PI) / 180);
          draw.filter = blur ? `blur(${blur}px)` : 'none';
          draw.drawImage(image, -image.width / 2, -image.height / 2);
        };
        paint();
        setInterval(paint, 50);
        return canvas.captureStream(20);
      };
      Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: camera } });
    },
    { source, tilt, blur },
  );
}

async function scan(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Scan' }).click();
  await expect(page.getByText('Reads: 1')).toBeVisible();
  return page.getByLabel('Number read').innerText();
}

const codes = [
  { name: '8 digits', kind: 'ean8', text: '42449553', reads: ['42449553'] },
  // The same stripes stand for both, so a reader may answer with either.
  { name: '12 digits', kind: 'upca', text: '036000291452', reads: ['036000291452', '0036000291452'] },
  { name: '13 digits', kind: 'ean13', text: '4006381333931', reads: ['4006381333931'] },
  { name: 'our own label', kind: 'ean13', text: '2000000000015', reads: ['2000000000015'] },
] as const;

for (const { name, kind, text, reads } of codes) {
  test(`reads ${name}`, async ({ page, baseURL }) => {
    const elsewhere: string[] = [];
    page.on('request', (request) => {
      if (/^https?:/.test(request.url()) && !request.url().startsWith(baseURL!)) elsewhere.push(request.url());
    });
    await showToCamera(page, await picture(kind, text));
    await page.goto('/trial/scan');
    expect(reads).toContain(await scan(page));
    await expect(page.getByText('Correct', { exact: true })).toBeVisible();
    expect(elsewhere).toEqual([]);
  });

  test(`reads ${name}, tilted and a little blurred`, async ({ page }) => {
    await showToCamera(page, await picture(kind, text), { tilt: 12, blur: 1 });
    await page.goto('/trial/scan');
    expect(reads).toContain(await scan(page));
  });
}

test('a second tap reads again without opening the camera again', async ({ page }) => {
  await showToCamera(page, await picture('ean13', '4006381333931'));
  await page.goto('/trial/scan');
  await scan(page);
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('Opened twice'));
  });
  await page.getByRole('button', { name: 'Scan' }).click();
  await expect(page.getByText('Reads: 2')).toBeVisible();
});

test('a refused camera is explained, and Scan can be tapped again', async ({ page }) => {
  await page.addInitScript(() => {
    const refuse = () => Promise.reject(new DOMException('', 'NotAllowedError'));
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: refuse } });
  });
  await page.goto('/trial/scan');
  await page.getByRole('button', { name: 'Scan' }).click();
  await expect(page.getByRole('alert')).toContainText('The camera was refused');
  await expect(page.getByRole('button', { name: 'Scan' })).toBeEnabled();
});

test('scans without internet after the first visit', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'The test tool can cut the network behind a service worker only in Chromium');
  await showToCamera(page, await picture('ean13', '4006381333931'));
  await page.goto('/trial/scan');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.reload();
  expect(await scan(page)).toBe('4006381333931');
});
