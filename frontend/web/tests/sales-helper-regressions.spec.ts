import { expect, test } from '@playwright/test';
import { chooseSelectOptionByLabel, chooseSelectOptionByValue, expectRowActionsOffered, fillField, selectEntityRowById, selectModuleTab, submitForm } from './e2e/helpers';

test('row-action helper selects a report without opening its record', async ({ page }) => {
  await page.goto('/helper-regressions');
  await expect(page.getByTestId('helper-fixture')).toHaveAttribute('data-hydrated', 'true');
  await expectRowActionsOffered(page, ['submit-sheets']);
  await expect(page.getByTestId('entity-select-row-report-1')).toBeChecked();
  await expect(page.getByTestId('entity-action-submit-sheets')).toBeVisible();
  await expect(page.getByTestId('opened-report')).toHaveText('');
  await expectRowActionsOffered(page, ['submit-sheets']);
  await expect(page.getByTestId('entity-select-row-report-1')).toBeChecked();
});

test('exact row selection keeps one report selected across repeated and changed targets', async ({ page }) => {
  await page.goto('/helper-regressions');
  await expect(page.getByTestId('helper-fixture')).toHaveAttribute('data-hydrated', 'true');
  const clippedReport = page.getByRole('button', { name: /long synthetic expense report/ });
  await expect(clippedReport).toBeVisible();
  await selectEntityRowById(page, 'report-1');
  await selectEntityRowById(page, 'report-1');
  await expect(page.getByTestId('entity-select-row-report-1')).toBeChecked();

  await selectEntityRowById(page, 'report-0');
  await expect(page.getByTestId('entity-select-row-report-1')).not.toBeChecked();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('opened-report')).toHaveText('');
  await page.getByTestId('entity-action-submit-sheets').click();
  await expect(page.getByTestId('submitted-reports')).toHaveText('report-0');
});

for (const width of [390, 1280]) {
  test(`wrapped table headings and sorting return after clearing an empty search at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/helper-regressions');
    await expect(page.getByTestId('helper-fixture')).toHaveAttribute('data-hydrated', 'true');

    const sortableLabel = 'International expense report reference';
    const plainLabel = 'Customer reference for reimbursement';
    const records = page.getByRole('region', { name: 'Records' });
    const sortableHeader = records.getByRole('columnheader', { name: sortableLabel });
    const plainHeader = records.getByRole('columnheader', { name: plainLabel });
    const sort = sortableHeader.getByRole('button', { name: sortableLabel });

    for (const label of [sortableLabel, plainLabel]) {
      const text = page.getByTitle(label);
      await expect(text).toHaveCSS('white-space', 'normal');
      expect(await text.evaluate((element) => ({
        wraps: element.clientHeight > parseFloat(getComputedStyle(element).lineHeight),
        cut: element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
      }))).toEqual({ wraps: true, cut: false });
    }
    await expect(sort.locator('svg')).toBeVisible();
    await sort.focus();
    await sort.press('Enter');
    await expect(sortableHeader).toHaveAttribute('aria-sort', 'ascending');

    const search = page.getByRole('textbox', { name: 'Search records' });
    await search.fill('no matching report');
    const empty = page.getByTestId('entity-empty-no-results');
    await expect(empty).toBeVisible();
    await expect(records).toHaveCount(0);
    await expect(page.getByRole('columnheader')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    await empty.getByRole('button', { name: 'Clear filters' }).click();
    await expect(search).toHaveValue('');
    await expect(empty).toHaveCount(0);
    await expect(sortableHeader).toHaveAttribute('aria-sort', 'ascending');
    await expect(sortableHeader).toHaveCSS('white-space', 'nowrap');
    await expect(plainHeader).toHaveCSS('white-space', 'nowrap');
    await expect(records).toHaveAttribute('tabindex', '0');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('confirmed discard opens a fresh form when the same dialog is reopened', async ({ page }) => {
  await page.goto('/helper-regressions');
  await expect(page.getByTestId('helper-fixture')).toHaveAttribute('data-hydrated', 'true');
  const openMessage = page.getByRole('button', { name: 'Message', exact: true });
  await openMessage.click();
  await page.getByTestId('form-field-body').fill('Discarded message');
  await expect(page.locator('textarea[name="body"]')).toHaveValue('Discarded message');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByTestId('discard-changes-confirm').click();
  await openMessage.click();
  await expect(page.locator('textarea[name="body"]')).toHaveValue('');
  await expect(page.getByTestId('saved-fixture')).toHaveText('');
});

test('Dashboard navigation is explicit when Sales defaults to Orders and preserves company scope', async ({ page }) => {
  await page.goto('/sales?module=sales&defaultTab=orders&company=7&filter=id:12&highlight=12');
  await expect(page.getByTestId('navigation-disclosure')).toHaveAttribute('data-hydrated', 'true');
  await expect(page.getByTestId('module-panel-sales-orders')).toBeVisible();
  await selectModuleTab(page, 'sales', 'dashboard');
  await expect(page).toHaveURL((url) => url.searchParams.get('tab') === 'dashboard' && url.searchParams.get('company') === '7' && !url.searchParams.has('filter') && !url.searchParams.has('highlight'));
  await expect(page.getByTestId('module-panel-sales-dashboard')).toBeVisible();
});

test('quotation customer selection uses the exact ID even with duplicate display names', async ({ page }) => {
  await page.goto('/helper-regressions');
  await expect(page.getByTestId('helper-fixture')).toHaveAttribute('data-hydrated', 'true');
  await page.getByRole('button', { name: 'Quotation', exact: true }).click();
  await chooseSelectOptionByValue(page, 'partnerId', '223');
  await chooseSelectOptionByValue(page, 'pricelistId', '1');
  await chooseSelectOptionByValue(page, 'warehouseId', '1');
  await submitForm(page, 'new-sale-order');
  await expect(page.getByTestId('saved-fixture')).toContainText('"partnerId":"223"');
});

for (const height of [600, 900]) test(`posting account selection works through the actual form at ${height}px height`, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height });
  await page.goto('/helper-regressions');
  await expect(page.getByTestId('helper-fixture')).toHaveAttribute('data-hydrated', 'true');
  await page.getByRole('button', { name: 'Post expense report', exact: true }).click();
  await fillField(page, 'accountingDate', '2026-10-28');
  await chooseSelectOptionByLabel(page, 'journalId', 'Purchase journal');
  await chooseSelectOptionByLabel(page, 'defaultExpenseAccountId', 'Expense account 20');
  await chooseSelectOptionByLabel(page, 'payableAccountId', '2000 — Accounts Payable');
  await submitForm(page, 'post-expense-report');
  await expect(page.getByTestId('saved-fixture')).toContainText('"payableAccountId":"1168"');
});

test('message custom record fields are available after choosing advanced reference', async ({ page }) => {
  await page.goto('/helper-regressions');
  await expect(page.getByTestId('helper-fixture')).toHaveAttribute('data-hydrated', 'true');
  await page.getByRole('button', { name: 'Message', exact: true }).click();
  await expect(page.getByTestId('form-field-model')).toBeHidden();
  await chooseSelectOptionByValue(page, 'recordLinkMode', 'custom');
  await page.getByTestId('form-field-model').fill('cov19_record');
  await page.getByTestId('form-field-resId').fill('190019');
  await fillField(page, 'body', 'Synthetic message');
  await submitForm(page, 'new-mail-message');
  await expect(page.getByTestId('saved-fixture')).toContainText('cov19_record');
});
