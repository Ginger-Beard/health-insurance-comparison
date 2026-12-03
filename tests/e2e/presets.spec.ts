import { expect, gotoApp, openCare, personPills, test, tierButton } from './helpers';
import { householdPresets } from '../../lib/householdPresets';
import { blockById } from '../../lib/riskBlocks';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

const TIER_LABEL = { employee: 'Employee Only', employeeSpouse: 'Employee + Spouse', employeeChildren: 'Employee + Child(ren)', family: 'Employee + Family' } as const;

for (const preset of householdPresets) {
  test(`sample scenario "${preset.name}" loads with the right tier and people`, async ({ page }) => {
    await gotoApp(page);
    await openCare(page);
    await page.getByLabel('Load a Sample Scenario').selectOption(preset.id);

    const adults = preset.tier === 'employee' || preset.tier === 'employeeChildren' ? 1 : 2;
    const kids = preset.tier === 'employeeChildren' || preset.tier === 'family' ? preset.numChildren : 0;
    await expect(tierButton(page, TIER_LABEL[preset.tier])).toHaveAttribute('aria-pressed', 'true');
    await expect(personPills(page)).toHaveCount(adults + kids);
    await expect(page.getByText(preset.description)).toBeVisible();
    if (kids > 0) await expect(page.getByLabel('Number of Children')).toHaveValue(String(kids));

    // The scenario's care patterns are ticked on the right person.
    const first = preset.people[0];
    if (first.blocks?.length) {
      for (const id of first.blocks) {
        const b = blockById(id)!;
        await expect(page.getByRole('checkbox', { name: b.label })).toBeChecked();
      }
    }
    // Totals are rendered (no NaN anywhere).
    await expect(page.locator('main')).not.toContainText('NaN');
    await expect(page.getByTestId('figures-row')).toHaveCount(4);
  });
}
