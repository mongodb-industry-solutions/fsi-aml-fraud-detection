import { test, expect } from '@playwright/test';
import { EnvironmentHelper } from './utils/environment-helper.js';

/**
 * ThreatSight 360 (fsi-aml-fraud-detection) E2E UI tests.
 *
 * Next.js 16 / React 18 frontend (LeafyGreen) fronting two FastAPI backends
 * (fraud :8000, AML) backed by MongoDB Atlas + AWS Bedrock. The UI is
 * role-gated: everyone lands as Risk Analyst by default (no login modal); the
 * Risk Manager persona is reached from the UserMenu dropdown. ClientLayout
 * redirects a user away from any route their current role can't access.
 *
 * FS-TS-01..05 are frontend-only smoke checks (page shells render, role
 * switch works) and pass with no backend. FS-TS-06 drives the real "wow" flow —
 * Evaluate a transaction — which needs the fraud backend; it's gated on a
 * /api/fraud/customers probe and skipped when that backend is down. AI output is
 * non-deterministic, so FS-TS-06 asserts only the "Evaluating..." processing
 * signal, never the risk score text (QA rule 4).
 *
 * Locators: the header H1 is "ThreatSight360" (no space) and the homepage hero H1
 * is "ThreatSight 360" (with space) — assert H2s/cards instead to avoid the
 * collision. Nav links and homepage capability cards share labels (e.g.
 * "Transaction Simulator"); use `{ exact: true }` on nav links, or navigate by
 * URL. The role switch is via the "Switch user" IconButton (aria-label) → a
 * `menuitem` "Risk Manager". The capability cards are LeafyGreen <Card as={Link}>
 * (an <a>) — role="link", matched by their H3 title.
 */

const APP_KEY = 'threat-sight';

test.describe('ThreatSight 360 - E2E User Workflows', () => {
  let frontendUrl;
  let backendReady = false;

  test.beforeAll(async () => {
    const appName = process.env.APP_NAME || APP_KEY;
    const envName = process.env.ENV_NAME || 'local';
    frontendUrl = EnvironmentHelper.getFrontendUrl(appName, envName);

    // Probe the fraud backend through the frontend proxy. The Evaluate flow
    // (FS-TS-06) needs it; still failing after 60s => skip that test.
    // Retried because the pod counts as rolled out before the backend is listening.
    test.setTimeout(90_000);
    const deadline = Date.now() + 60_000;
    do {
      try {
        const res = await fetch(
          `${frontendUrl.replace(/\/$/, '')}/api/fraud/customers/`,
          { signal: AbortSignal.timeout(5000) }
        );
        backendReady = res.ok;
      } catch {
        backendReady = false;
      }
      if (!backendReady) await new Promise(resolve => setTimeout(resolve, 3000));
    } while (!backendReady && Date.now() < deadline);
  });

  test.beforeEach(async ({ page, context }) => {
    await context.clearCookies();
    await page.goto(frontendUrl);
    await page.waitForLoadState('networkidle');
  });

  test.afterEach(async ({ page, context }) => {
    try {
      const pages = context.pages();
      await Promise.all(
        pages
          .filter(p => p !== page && !p.isClosed())
          .map(p => p.close())
      );
      await Promise.all([context.clearCookies(), context.clearPermissions()]);
      if (!page.isClosed() && /^https?:/.test(page.url())) {
        await page.evaluate(() => {
          localStorage.clear();
          sessionStorage.clear();
        });
      }
    } catch (error) {
      console.warn('Cleanup error in afterEach:', error.message);
    }
  });

  const url = path => `${frontendUrl.replace(/\/$/, '')}${path}`;

  test('FS-TS-01: Landing Page Renders Core Capabilities', async ({ page }) => {
    // Default role is Risk Analyst (no login modal). Assert the capabilities
    // section + a couple of the persona-tagged capability cards.
    await expect(page.getByRole('heading', { name: 'Core Capabilities', level: 2 })).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Transaction Simulator', level: 3 })
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Agentic Investigation', level: 3 })
    ).toBeVisible();
    // Risk Models card is present but gated to Risk Manager.
    await expect(
      page.getByRole('heading', { name: 'Risk Models', level: 3 })
    ).toBeVisible();
  });

  test('FS-TS-02: Transaction Simulator Page Renders the Assessment Form', async ({ page }) => {
    await page.goto(url('/transaction-simulator'));
    await page.waitForLoadState('networkidle');

    await expect(
      page.getByRole('heading', { name: 'Transaction Simulator', level: 2 })
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Scenario Selection', level: 3 })).toBeVisible();

    // Evaluate control renders (disabled until a customer is selected, which
    // is backend-dependent — assert visibility only).
    await expect(page.getByRole('button', { name: 'Evaluate Transaction' })).toBeVisible();
  });

  test('FS-TS-03: Agentic Investigations Page Renders', async ({ page }) => {
    await page.goto(url('/investigations'));
    await page.waitForLoadState('networkidle');

    await expect(
      page.getByRole('heading', { name: 'Agentic Investigations', level: 2 })
    ).toBeVisible();
  });

  test('FS-TS-04: Entity Resolution Page Renders', async ({ page }) => {
    await page.goto(url('/entity-resolution/enhanced'));
    await page.waitForLoadState('networkidle');

    await expect(
      page.getByRole('heading', { name: 'Entity Resolution/KYC', level: 1 })
    ).toBeVisible();
  });

  test('FS-TS-05: Switching to Risk Manager Unlocks the Risk Models Page', async ({ page }) => {
    // Act — open the UserMenu and switch role to Risk Manager.
    await page.getByRole('button', { name: 'Switch user' }).click();
    await page.getByRole('menuitem', { name: 'Risk Manager' }).click();

    // Navigate via a client-side click on the now-unlocked "Risk Models" nav
    // link — NOT a full page.goto. A full reload remounts UserContext with its
    // initial state (role='risk_analyst') and ClientLayout's redirect effect
    // fires before the sessionStorage restore, bouncing back to '/'. By the time
    // this link is clickable the role is already 'risk_manager' in context, so
    // the route guard passes.
    //
    // Substring (not exact) because LeafyGreen Icon glyphs emit a <title> that
    // joins the link's accessible name (e.g. "Settings Risk Models"). Scoped to
    // <header> so the homepage "Risk Models" capability card in <main> can't
    // collide on the same substring.
    await page.locator('header').getByRole('link', { name: /Risk Models/ }).click();
    await expect(page).toHaveURL(url('/risk-models'));

    // Assert — the Risk Model Management shell renders.
    await expect(
      page.getByRole('heading', { name: 'Risk Model Management', level: 2 })
    ).toBeVisible();
  });

  test('FS-TS-06: Evaluating a Transaction Starts the AI Assessment', async ({ page }) => {
    test.skip(!backendReady, 'Fraud backend not reachable — FS-TS-06 needs the fraud service (:8000) + Atlas + Bedrock.');
    test.setTimeout(90_000);

    await page.goto(url('/transaction-simulator'));
    await page.waitForLoadState('networkidle');

    // On a live backend the first customer is auto-selected, which enables
    // Evaluate. Wait for that before clicking.
    const evaluate = page.getByRole('button', { name: 'Evaluate Transaction' });
    await expect(evaluate).toBeEnabled({ timeout: 20_000 });

    // Act — run the assessment with the default (NORMAL) scenario.
    await evaluate.click();

    // Assert — processing engaged: the button flips to "Evaluating..." (three
    // ASCII periods — the source renders `loading ? 'Evaluating...' : ...`, NOT
    // a Unicode ellipsis). Non-deterministic-safe: asserts the assessment
    // started, never the risk score / verdict text (QA rule 4).
    await expect(page.getByRole('button', { name: 'Evaluating...' })).toBeVisible({ timeout: 20_000 });
  });
});
