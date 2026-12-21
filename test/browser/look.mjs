// Screenshots of the page at both sizes, for looking at: node test/browser/look.mjs
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { browserName, launch, open, out, startServer } from "./harness.mjs";

await mkdir(out, { recursive: true });
const { server, url } = await startServer();
const browser = await launch();
try {
	for (const size of ["phone", "desktop"]) {
		const { context, page, problems } = await open(browser, url, size);
		await page.waitForTimeout(500);
		await page.screenshot({ path: join(out, `look-${browserName}-${size}-empty.png`), fullPage: true });
		await page.fill("#links", "https://news.ycombinator.com/item?id=1\nhttps://blocked.example.com/a\nhttps://broken.example.org/x");
		await page.click("#add-links");
		await page.waitForTimeout(400);
		await page.check('input[value="book-translate"]', { force: true });
		await page.waitForTimeout(300);
		await page.screenshot({ path: join(out, `look-${browserName}-${size}-links.png`), fullPage: true });
		await page.click("#open-settings");
		await page.waitForTimeout(300);
		await page.screenshot({ path: join(out, `look-${browserName}-${size}-settings.png`) });
		console.log(size, problems);
		await context.close();
	}
} finally {
	await browser.close();
	server.close();
}
