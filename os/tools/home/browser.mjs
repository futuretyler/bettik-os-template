// Pass the caller's Playwright browser type. Playwright owns the temporary profile.
export async function withBrowserContext(browserType, check) {
    const browser = await browserType.launch();
    try {
        const context = await browser.newContext();
        try {
            return await check(context);
        } finally {
            await context.close();
        }
    } finally {
        await browser.close();
    }
}
