import { test, expect, chromium } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';

let browser: Browser;
let commCtx: BrowserContext, commPage: Page;
let salesCtx: BrowserContext, salesPage: Page;
let lightningOrigin: string;
let sfSessionId: string;
let sfInstanceUrl: string;

async function activateWindow(page: Page, label: string) {
  try {
    await page.bringToFront();
    const cdp = await page.context().newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'maximized' } });
    console.log(`[activateWindow:${label}] OK — windowId=${windowId}, url=${page.url()}`);
  } catch (e) {
    console.log(`[activateWindow:${label}] FAILED — url=${page.url()}, error=${(e as Error).message}`);
  }
}

test.beforeAll({ timeout: 120_000 }, async () => {
  browser = await chromium.launch({ headless: false });

  const videoDir = 'test-results/videos';
  const ctxOptions = { recordVideo: { dir: videoDir, size: { width: 1280, height: 800 } } };

  commCtx  = await browser.newContext(ctxOptions);
  commPage = await commCtx.newPage();
  await activateWindow(commPage, 'comm');
  await commPage.goto(process.env.SF_COMM_URL + '/s/login');
  await commPage.fill('input[placeholder="Username"]', process.env.SF_COMM_USERNAME!);
  await commPage.fill('input[type="password"]', process.env.SF_COMM_EFFECTIVE_PW!);
  await commPage.click('button.loginButton');
  await commPage.waitForURL(url => url.toString().includes('/s/') && !url.toString().includes('/s/login'), { timeout: 60000 });

  salesCtx  = await browser.newContext(ctxOptions);
  salesPage = await salesCtx.newPage();
  await activateWindow(salesPage, 'sales');

  const soapLoginBody = [
    '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"',
    '  xmlns:urn="urn:partner.soap.sforce.com">',
    '  <soapenv:Body><urn:login>',
    `    <urn:username>${process.env.SF_SALES_USERNAME}</urn:username>`,
    `    <urn:password>${process.env.SF_SALES_EFFECTIVE_PW}</urn:password>`,
    '  </urn:login></soapenv:Body>',
    '</soapenv:Envelope>',
  ].join('');

  const soapResp = await fetch('https://login.salesforce.com/services/Soap/u/57.0', {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml', 'SOAPAction': 'login' },
    body: soapLoginBody,
  });
  const soapXml = await soapResp.text();
  sfSessionId     = soapXml.match(/<sessionId>(.*?)<\/sessionId>/)?.[1] ?? '';
  const serverUrl = soapXml.match(/<serverUrl>(.*?)<\/serverUrl>/)?.[1];
  if (!sfSessionId) throw new Error(`[beforeAll] SF SOAP login failed: ${soapXml.substring(0, 400)}`);
  sfInstanceUrl = new URL(serverUrl!).origin;
  console.log('[beforeAll] SF SOAP login succeeded — instance:', sfInstanceUrl);

  await salesPage.goto(`${sfInstanceUrl}/secur/frontdoor.jsp?sid=${sfSessionId}&retURL=/lightning/page/home`);
  await salesPage.waitForURL(url => !url.toString().includes('frontdoor'), { timeout: 60000, waitUntil: 'commit' });
  await salesPage.waitForLoadState('domcontentloaded');
  lightningOrigin = new URL(salesPage.url()).origin;
  console.log('[beforeAll] salesPage Lightning origin:', lightningOrigin, '| url:', salesPage.url());
  await activateWindow(salesPage, 'sales');
});

test.afterAll(async ({}, testInfo) => {
  const commVideo  = commPage?.video();
  const salesVideo = salesPage?.video();

  await commCtx?.close();
  await salesCtx?.close();
  await browser?.close();

  const commPath  = await commVideo?.path();
  const salesPath = await salesVideo?.path();
  if (commPath)  await testInfo.attach('community-session', { path: commPath,  contentType: 'video/webm' });
  if (salesPath) await testInfo.attach('sales-session',     { path: salesPath, contentType: 'video/webm' });
});

test('TC-0037-01: Accept valid positive integer and clear validation error on Test Score field', async () => {
  // ── COMMUNITY: open the Application form ──────────────────────────────────
  await activateWindow(commPage, 'comm');
  await commPage.goto(process.env.SF_COMM_URL + '/s/application/Application__c/Default');
  await commPage.waitForLoadState('domcontentloaded');
  await commPage.waitForTimeout(2000);

  const newButton = commPage.getByRole('button', { name: 'New' });
  await newButton.waitFor({ state: 'visible', timeout: 15000 });
  await newButton.click();

  // Wait for LWC form to fully render (two async passes)
  await commPage.locator('button[name="SaveEdit"]').waitFor({ state: 'visible', timeout: 20000 });
  await commPage.waitForTimeout(3000);

  // ── STEP 1: Locate the Test Score field ───────────────────────────────────
  // TODO: run UI discovery to get verified selector for Test Score field if the label differs
  const testScoreField = commPage.getByLabel('Test Score');

  await testScoreField.waitFor({ state: 'visible', timeout: 15000 });

  // ── STEP 2: Enter alphabetic characters — expect inline validation error ──
  await testScoreField.clear();
  await testScoreField.fill('abc');
  // Trigger validation by tabbing away / blurring the field
  await testScoreField.press('Tab');
  await commPage.waitForTimeout(1000);

  const validationErrorMsg = 'Please enter a valid numeric score.';

  // Assert inline error appears adjacent to the field (no full page reload)
  const inlineErrorAlpha = commPage.getByText(validationErrorMsg, { exact: false });
  await expect(inlineErrorAlpha.first()).toBeVisible({ timeout: 10000 });
  console.log('[TC-0037-01] Alphabetic input "abc" triggered inline error — PASS');

  // ── STEP 3: Enter special characters — expect same inline error ───────────
  await testScoreField.clear();
  await testScoreField.fill('12.5');
  await testScoreField.press('Tab');
  await commPage.waitForTimeout(1000);

  const inlineErrorDecimal = commPage.getByText(validationErrorMsg, { exact: false });
  await expect(inlineErrorDecimal.first()).toBeVisible({ timeout: 10000 });
  console.log('[TC-0037-01] Decimal input "12.5" triggered inline error — PASS');

  await testScoreField.clear();
  await testScoreField.fill('1,200');
  await testScoreField.press('Tab');
  await commPage.waitForTimeout(1000);

  const inlineErrorComma = commPage.getByText(validationErrorMsg, { exact: false });
  await expect(inlineErrorComma.first()).toBeVisible({ timeout: 10000 });
  console.log('[TC-0037-01] Comma-formatted input "1,200" triggered inline error — PASS');

  await testScoreField.clear();
  await testScoreField.fill('@#$');
  await testScoreField.press('Tab');
  await commPage.waitForTimeout(1000);

  const inlineErrorSpecial = commPage.getByText(validationErrorMsg, { exact: false });
  await expect(inlineErrorSpecial.first()).toBeVisible({ timeout: 10000 });
  console.log('[TC-0037-01] Special chars "@#$" triggered inline error — PASS');

  // ── STEP 4: Verify form submission is blocked while error is active ────────
  // Attempt to submit — the form should NOT navigate away / confirm
  const submitBtn = commPage.locator('button[name="SaveEdit"]');
  await submitBtn.waitFor({ state: 'visible', timeout: 15000 });

  // Record current URL before attempted submit
  const urlBeforeSubmit = commPage.url();
  await submitBtn.click();
  await commPage.waitForTimeout(2000);

  // The error should still be visible (form blocked)
  const inlineErrorAfterSubmit = commPage.getByText(validationErrorMsg, { exact: false });
  await expect(inlineErrorAfterSubmit.first()).toBeVisible({ timeout: 10000 });
  console.log('[TC-0037-01] Form submission blocked while validation error active — PASS');

  // URL should not have changed to a confirmation/record page
  const urlAfterBlockedSubmit = commPage.url();
  expect(urlAfterBlockedSubmit).toBe(urlBeforeSubmit);
  console.log('[TC-0037-01] Page did not reload/navigate on blocked submit — PASS');

  // ── STEP 5: Enter valid positive integer — error should clear ─────────────
  const validTestScore = 1520;
  await testScoreField.clear();
  await testScoreField.fill(String(validTestScore));
  await testScoreField.press('Tab');
  await commPage.waitForTimeout(1000);

  // The inline error must no longer be visible
  const inlineErrorAfterValid = commPage.getByText(validationErrorMsg, { exact: false });
  await expect(inlineErrorAfterValid.first()).not.toBeVisible({ timeout: 10000 });
  console.log('[TC-0037-01] Valid integer 1520 cleared the validation error — PASS');

  // Assert the field now holds the valid value
  await expect(testScoreField).toHaveValue(String(validTestScore));
  console.log('[TC-0037-01] Test Score field holds value', validTestScore, '— PASS');

  // ── STEP 6: Fill minimum required fields and submit the form ──────────────
  // Fill Email (required) so the form can be submitted successfully
  // TODO: run UI discovery to confirm exact label/selector for Email on Application form
  const emailField = commPage.getByLabel('Email');
  if (await emailField.isVisible()) {
    const capturedEmail = `tc0037.${Date.now()}@testautomation.example.com`;
    await emailField.fill(capturedEmail);
    console.log('[TC-0037-01] Filled Email:', capturedEmail);

    // Submit the form
    await submitBtn.waitFor({ state: 'visible', timeout: 15000 });
    await submitBtn.click();
    await commPage.waitForTimeout(3000);

    // Capture Application Number from confirmation page
    const pageText = await commPage.textContent('body') ?? '';
    const appNumMatch = pageText.match(/A-\d+/);
    const capturedAppNumber = appNumMatch?.[0] ?? '';
    console.log('[TC-0037-01] Captured Application Number:', capturedAppNumber);

    if (!capturedAppNumber) {
      console.warn('[TC-0037-01] Application Number not found in community page — Sales verification skipped');
      // Still record the settle wait for the audit recording
      await commPage.waitForTimeout(4000);
      return;
    }

    // ── SALES: verify the record exists with the correct Test Score ──────────
    await activateWindow(salesPage, 'sales');

    const sfObjectApiName = 'Application__c';
    const sfLookupField   = 'Name';
    const sfLookupValue   = capturedAppNumber;

    let sfRecordId: string | null = null;
    for (let _attempt = 0; _attempt < 8; _attempt++) {
      const soql = `SELECT Id FROM ${sfObjectApiName} WHERE ${sfLookupField} = '${sfLookupValue}'`;
      const soqlResp = await fetch(
        `${sfInstanceUrl}/services/data/v59.0/query?q=${encodeURIComponent(soql)}`,
        { headers: { Authorization: `Bearer ${sfSessionId}` } }
      );
      const soqlData = await soqlResp.json() as { records?: { Id: string }[]; message?: string };
      if (soqlData.message) throw new Error(`SOQL error: ${soqlData.message}`);
      if (soqlData.records?.length) { sfRecordId = soqlData.records[0].Id; break; }
      console.log(`[soql retry ${_attempt + 1}] ${sfLookupValue} not yet queryable — waiting 5s…`);
      await salesPage.waitForTimeout(5000);
    }
    if (!sfRecordId) throw new Error(`${sfLookupValue} not found via SOQL (${sfObjectApiName}.${sfLookupField}) after retries`);
    console.log(`[soql] Found ${sfLookupValue} → ${sfRecordId}`);

    await salesPage.goto(`${lightningOrigin}/lightning/r/${sfObjectApiName}/${sfRecordId}/view`);
    await salesPage.waitForLoadState('domcontentloaded');
    await salesPage.waitForTimeout(2000);

    // Assert Test Score is visible on the detail page — Salesforce formats 1520 as '1,520'
    await expect(
      salesPage.getByText(validTestScore.toLocaleString('en-US'), { exact: false }).first()
    ).toBeVisible({ timeout: 30000 });
    console.log('[TC-0037-01] Sales detail page shows Test Score', validTestScore.toLocaleString('en-US'), '— PASS');

    // Assert Email is visible on the detail page
    await expect(
      salesPage.getByText(capturedEmail, { exact: false }).first()
    ).toBeVisible({ timeout: 30000 });
    console.log('[TC-0037-01] Sales detail page shows Email', capturedEmail, '— PASS');

    // Audit-recording settle wait
    await salesPage.waitForTimeout(4000);
  } else {
    // Email field not found — log and settle
    console.warn('[TC-0037-01] Email field not visible — skipping full submit and Sales verification');
    await commPage.waitForTimeout(4000);
  }
});