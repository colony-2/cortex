import { expect, type Locator } from '@playwright/test';

export async function expectEditorFooter(pane: Locator, beforeTools: Locator, afterTools?: Locator) {
  const formatting = pane.getByRole('button', { name: 'Formatting options', exact: true });
  const mode = pane.getByRole('button', { name: 'Markdown source', exact: true });
  await expect(formatting).toBeVisible();
  await expect(mode).toBeVisible();
  await expect.poll(async () => {
    const [before, tools, source, bounds, after] = await Promise.all([
      beforeTools.boundingBox(), formatting.boundingBox(), mode.boundingBox(), pane.boundingBox(), afterTools?.boundingBox(),
    ]);
    return !!before && !!tools && !!source && !!bounds &&
      tools.x >= before.x + before.width - 1 &&
      source.x >= tools.x + tools.width - 1 &&
      Math.abs(before.y + before.height / 2 - tools.y - tools.height / 2) <= 2 &&
      Math.abs(source.y - tools.y) <= 2 &&
      source.x + source.width <= bounds.x + bounds.width + 1 &&
      (!afterTools || !!after && after.x >= source.x + source.width - 1 &&
        Math.abs(after.y + after.height / 2 - source.y - source.height / 2) <= 2 &&
        after.x + after.width <= bounds.x + bounds.width + 1);
  }).toBe(true);
}
