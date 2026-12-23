import { expect, test, type Page } from "@playwright/test";
import { installPersonalAssistantFixture, type FixtureAudit } from "./fixture";

let audit: FixtureAudit | undefined;

test.beforeEach(async ({ page }) => {
  audit = await installPersonalAssistantFixture(page);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto("/");
  await page.waitForFunction(() => Boolean((window as Window & { __jarvisTest?: { receivedState: number } }).__jarvisTest));
});

test.afterEach(() => {
  expect(audit?.pageErrors ?? []).toEqual([]);
  expect(audit?.externalRequests ?? []).toEqual([]);
  audit = undefined;
});

async function openCockpit(page: Page) {
  const button = page.locator("#cockpitBtn");
  if (await page.locator("#sideCommandsPane").getAttribute("hidden") !== null) {
    if (await page.locator("#menuBtn").isVisible()) await page.locator("#menuBtn").click();
    await page.locator("#sideTabCommands").click();
  }
  const box = await button.boundingBox();
  const viewport = page.viewportSize();
  const inViewport = Boolean(box && viewport && box.x + box.width > 0 && box.x < viewport.width && box.y + box.height > 0);
  if (!inViewport) await page.locator("#menuBtn").click();
  await button.click();
  await expect(page.locator("#cockpitPanel")).toBeVisible();
}

test("cockpit routes activity and IDE to their actual surfaces", async ({ page }) => {
  await page.evaluate(() => {
    (window as any).__jarvisTest.emit({
      t: "sessions",
      runnerId: "local",
      sessions: [{ id: "session-cockpit", runnerId: "local", cwd: "C:\\workspace", title: "Cockpit de projeto", agent: "codex", updatedAt: Date.now() }],
      recentDirs: ["C:\\workspace"],
    });
  });
  await expect(page.locator("#recents")).toContainText("Cockpit de projeto");
  await openCockpit(page);

  await expect(page.locator("#cockpitSessionCount")).toContainText("1 sessão");
  await expect(page.locator("#cockpitNext")).not.toContainText("Próximo contexto");
  await expect(page.locator(".cockpit-satellite")).toHaveCount(3);
  await expect(page.locator('.cockpit-satellite').filter({ hasText: "Caixa de atenção" })).toHaveCount(0);
  await expect(page.locator('#cockpitPanel [data-cockpit-action="notifications"]')).toHaveCount(0);
  await page.locator('.cockpit-satellite[data-cockpit-action="ide"]').click();
  await expect(page.locator("#treePanel")).toBeVisible();
  await expect(page.locator("#termPanel")).toBeHidden();

  await page.locator("#treeClose").click();
  await openCockpit(page);
  await page.locator('.cockpit-satellite[data-cockpit-action="sessions"]').click();
  await expect(page.locator("#cockpitPanel")).toBeHidden();
  await expect(page.locator("#tabRec")).toHaveClass(/active/);

  await openCockpit(page);
  await page.locator('.cockpit-footer-actions [data-cockpit-action="conversation"]').click();
  await expect(page.locator(".conversation-dialog")).toBeVisible();
  await page.getByRole("button", { name: "Fechar", exact: true }).click();

  await openCockpit(page);
  await page.locator('.cockpit-briefing-card[data-cockpit-action="conversation"]').click();
  await expect(page.locator(".conversation-dialog")).toBeVisible();
  await page.getByRole("button", { name: "Fechar", exact: true }).click();

  await openCockpit(page);
  await page.locator('.cockpit-briefing-card[data-cockpit-action="activity"]').click();
  await expect(page.locator("#cockpitPanel")).toBeHidden();
  await expect(page.locator("#workPanel")).toBeVisible();
});

test("desktop Explorer divides the screen with chat and has adjustable width", async ({ page }) => {
  const viewport = page.viewportSize();
  test.skip((viewport?.width ?? 0) < 821, "desktop-only Explorer dock regression");
  if (!viewport) throw new Error("Viewport is required for the Explorer dock test");

  await page.locator("#treeBtn").click();
  const panel = page.locator("#treePanel");
  await expect(panel).toBeVisible();

  const initial = await panel.boundingBox();
  if (!initial) throw new Error("Explorer panel did not have a bounding box");
  expect(initial.x).toBeGreaterThan(0);
  expect(initial.x + initial.width).toBeGreaterThan(viewport.width - 3);
  expect(initial.width).toBeLessThan(viewport.width * 0.7);
  const center = await page.locator("#center").boundingBox();
  if (!center) throw new Error("Chat area did not have a bounding box");
  expect(center.width).toBeGreaterThan(0);
  expect(center.x + center.width).toBeLessThanOrEqual(initial.x + 1);

  const resize = page.locator("#treeResize");
  await expect(resize).toBeVisible();
  const resizeBox = await resize.boundingBox();
  if (!resizeBox) throw new Error("Explorer resize handle did not have a bounding box");
  await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(resizeBox.x - 120, resizeBox.y + resizeBox.height / 2, { steps: 5 });
  await page.mouse.up();

  await expect.poll(async () => (await panel.boundingBox())?.width ?? 0).toBeGreaterThan(initial.width + 80);
  const resized = await panel.boundingBox();
  if (!resized) throw new Error("Resized Explorer panel did not have a bounding box");
  expect(resized.x + resized.width).toBeGreaterThan(viewport.width - 3);

  await page.locator("#treeMax").click();
  await expect(panel).toHaveClass(/explorer-maximized/);
  await expect.poll(async () => (await panel.boundingBox())?.width ?? 0).toBeGreaterThan(viewport.width - 3);

  await page.locator("#treeMax").click();
  await expect(panel).not.toHaveClass(/explorer-maximized/);
  await expect.poll(async () => (await panel.boundingBox())?.width ?? 0).toBeGreaterThan(resized.width - 3);
  await expect.poll(async () => (await panel.boundingBox())?.width ?? 0).toBeLessThan(resized.width + 3);

  await page.locator("#treeClose").click();
  await page.locator("#treeBtn").click();
  await expect(panel).toBeVisible();
  await expect.poll(async () => (await panel.boundingBox())?.width ?? 0).toBeGreaterThan(resized.width - 3);
  await page.locator("#treeClose").click();
});

test("terminal workspace uses the selected machine tab for a new terminal", async ({ page }) => {
  await page.waitForFunction(() => typeof (window as any).__jarvisTest?.emit === "function");
  await page.evaluate(() => {
    const fixture = (window as any).__jarvisTest;
    fixture.sent.length = 0;
    fixture.emit({
      t: "machines",
      machines: [
        { id: "local", label: "Servidor", online: true },
        { id: "notebook", label: "Notebook", online: true },
      ],
    });
  });

  if (await page.locator("#termBtn").isVisible()) {
    await page.locator("#termBtn").click();
  } else {
    await page.locator("#menuBtn").click();
    await page.locator("#sideTabCommands").click();
    await page.locator("#termMenuBtn").click();
  }
  await expect(page.locator("#termPanel")).toBeVisible();
  await expect(page.locator("#termMachines [role=tab]")).toHaveCount(2);
  await expect(page.locator('#termMachines [role="tab"][aria-selected="true"]')).toHaveAttribute("data-runner", "local");

  await page.locator('#termMachines [data-runner="notebook"]').click();
  await expect(page.locator('#termMachines [role="tab"][aria-selected="true"]')).toHaveAttribute("data-runner", "notebook");
  await expect.poll(async () => page.evaluate(() => {
    const sent = (window as any).__jarvisTest.sent as Array<Record<string, unknown>>;
    return [...sent].reverse().find(frame => frame.t === "terminal_list")?.runnerId;
  })).toBe("notebook");

  await page.locator("#termNew").click();
  await expect.poll(async () => page.evaluate(() => {
    const sent = (window as any).__jarvisTest.sent as Array<Record<string, unknown>>;
    return [...sent].reverse().find(frame => frame.t === "terminal_open")?.runnerId;
  })).toBe("notebook");
  await expect.poll(async () => page.evaluate(() => {
    const sent = (window as any).__jarvisTest.sent as Array<Record<string, unknown>>;
    return [...sent].reverse().find(frame => frame.t === "terminal_open")?.cwd;
  })).toBe("");
});

test("mobile terminal action takes precedence over the folder explorer", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) > 760, "mobile-only regression");

  await page.locator("#treeBtn").click();
  await expect(page.locator("#treePanel")).toBeVisible();
  await expect(page.locator("#treeMax")).toBeHidden();

  // The Explorer is intentionally above the header on mobile, so exercise the
  // same button handler without depending on an impossible pointer path.
  await page.evaluate(() => (document.getElementById("termMenuBtn") as HTMLButtonElement).click());

  await expect(page.locator("#treePanel")).toBeHidden();
  await expect(page.locator("#termPanel")).toBeVisible();
});

test("cockpit keeps the session surface usable on narrow screens", async ({ page }) => {
  await page.evaluate(() => {
    (window as any).__jarvisTest.emit({
      t: "sessions",
      runnerId: "local",
      sessions: Array.from({ length: 8 }, (_, i) => ({
        id: `session-${i}`,
        runnerId: "local",
        cwd: "C:\\workspace",
        title: `Sessão de projeto ${i + 1}`,
        agent: "codex",
        updatedAt: Date.now() - i,
      })),
    });
  });
  await expect(page.locator("#recents .item").first()).toBeVisible();
  await expect(page.locator("#recents")).toContainText("Sessão de projeto 1");
  await openCockpit(page);
  const metrics = await page.locator("#cockpitPanel").evaluate((panel) => {
    const sessions = panel.querySelector("#cockpitSessions") as HTMLElement | null;
    const rect = sessions?.getBoundingClientRect();
    return {
      width: panel.clientWidth,
      scrollWidth: panel.scrollWidth,
      sessionWidth: rect?.width ?? 0,
      sessionVisible: Boolean(rect && rect.width > 0 && rect.height > 0),
    };
  });
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.width + 1);
  expect(metrics.sessionVisible).toBe(true);
  expect(metrics.sessionWidth).toBeGreaterThan(0);
  await expect(page.locator('#railFocus')).toHaveCount(0);
  await expect(page.locator('#cockpitPanel .cockpit-focus-card')).toHaveCount(0);
  await expect(page.locator('#cockpitPanel #cockpitSessionLabel')).toHaveCount(0);
  const briefingColumns = await page.locator('#cockpitPanel .cockpit-briefing-card').evaluateAll((cards) => {
    const rects = cards.map((card) => (card as HTMLElement).getBoundingClientRect());
    return rects.length >= 2 && rects[1].top <= rects[0].bottom && rects[1].left > rects[0].left;
  });
  expect(briefingColumns).toBe(true);
});

test("work count badge stays fully inside its sidebar action", async ({ page }) => {
  if (await page.locator("#menuBtn").isVisible()) await page.locator("#menuBtn").click();
  await page.locator("#sideTabCommands").click();
  await page.evaluate(() => {
    (window as any).__jarvisTest.emit({
      t: "executions_snapshot",
      scope: "all",
      nodes: [1, 2, 3].map((id) => ({ executionId: `work-${id}`, runnerId: "local", state: "running", title: `Trabalho ${id}` })),
    });
  });
  const metrics = await page.locator("#workBtn").evaluate((button) => {
    const badge = button.querySelector("#workBadge") as HTMLElement;
    const buttonRect = button.getBoundingClientRect();
    const badgeRect = badge.getBoundingClientRect();
    return {
      badgeText: badge.textContent,
      inside: badgeRect.left >= buttonRect.left && badgeRect.right <= buttonRect.right && badgeRect.top >= buttonRect.top && badgeRect.bottom <= buttonRect.bottom,
    };
  });
  expect(metrics.badgeText).toBe("3");
  expect(metrics.inside).toBe(true);
});

test("settings action renders one icon and one label", async ({ page }) => {
  const settings = page.locator("#settingsBtn");
  await expect(settings.locator(".rail-icon")).toHaveCount(1);
  await expect(settings.locator(".rail-text")).toHaveText("Configurações");
  await expect(settings.locator(".rail-text")).not.toContainText("⚙");
});

test("cockpit preferences open, apply and persist without a fullscreen action", async ({ page }) => {
  await openCockpit(page);
  await expect(page.locator("#cockpitFullBtn")).toHaveCount(0);
  await expect(page.locator("#cockpitPrefs")).toBeHidden();

  await page.locator("#cockpitPrefsBtn").click();
  await expect(page.locator("#cockpitPrefs")).toBeVisible();
  await expect(page.locator("#cockpitPrefsBtn")).toHaveAttribute("aria-expanded", "true");
  const prefsBox = await page.locator("#cockpitPrefs").boundingBox();
  const viewport = page.viewportSize();
  expect(prefsBox?.width ?? 0).toBeGreaterThan(0);
  expect(prefsBox?.height ?? 0).toBeGreaterThan(0);
  expect((prefsBox?.x ?? Number.POSITIVE_INFINITY) + (prefsBox?.width ?? 0)).toBeLessThanOrEqual((viewport?.width ?? 0) + 1);
  expect(prefsBox?.y ?? -1).toBeGreaterThanOrEqual(0);

  await page.locator('[data-cockpit-pref="scale"][data-value="large"]').click();
  await page.locator('[data-cockpit-pref="density"][data-value="compact"]').click();
  await page.locator('[data-cockpit-pref="motion"][data-value="reduced"]').click();
  await page.locator('[data-cockpit-pref="rail"][data-value="compact"]').click();

  await expect(page.locator("#cockpitPanel")).toHaveAttribute("data-scale", "large");
  await expect(page.locator("#cockpitPanel")).toHaveAttribute("data-density", "compact");
  await expect(page.locator("#cockpitPanel")).toHaveAttribute("data-motion", "reduced");
  await expect(page.locator("#app")).toHaveClass(/cockpit-rail-compact/);
  await expect(page.locator('[data-cockpit-pref="rail"][data-value="compact"]')).toHaveClass(/active/);
  await page.locator("#cockpitClose").click();
  if (await page.locator("#menuBtn").isVisible()) await page.locator("#menuBtn").click();
  await page.locator("#sideTabHistory").click();
  const compactRail = await page.evaluate(() => {
    const side = document.getElementById("side") as HTMLElement | null;
    const quickRow = document.getElementById("quickRow") as HTMLElement | null;
    const newSession = document.getElementById("newSess") as HTMLElement | null;
    const historyPane = document.getElementById("sideHistoryPane") as HTMLElement | null;
    const actions = [...(quickRow?.querySelectorAll<HTMLElement>(".link") ?? [])]
      .filter((action) => getComputedStyle(action).display !== "none");
    const rects = actions.map((action) => action.getBoundingClientRect());
    const first = rects[0];
    return {
      sideWidth: side?.getBoundingClientRect().width ?? 0,
      quickDisplay: quickRow ? getComputedStyle(quickRow).display : "",
      quickDirection: quickRow ? getComputedStyle(quickRow).flexDirection : "",
      actionsAligned: Boolean(first) && rects.every((rect) => Math.abs(rect.x - first.x) < 0.5 && Math.abs(rect.width - first.width) < 0.5),
      actionLabelsVisible: actions.every((action) => getComputedStyle(action.querySelector<HTMLElement>(".qtx") as HTMLElement).display !== "none"),
      historyVisible: Boolean(historyPane && !historyPane.hidden && historyPane.getBoundingClientRect().height > 0),
      newSessionHeight: newSession?.getBoundingClientRect().height ?? 0,
      newSessionFontSize: newSession ? getComputedStyle(newSession).fontSize : "",
      newSessionLabel: newSession?.getAttribute("aria-label") ?? "",
      settingsBottomGap: newSession ? Math.round(window.innerHeight - (document.getElementById("settingsBtn")?.getBoundingClientRect().bottom ?? 0)) : 0,
    };
  });
  expect(compactRail.sideWidth).toBeGreaterThan(250);
  expect(compactRail.quickDisplay).toBe("flex");
  expect(compactRail.quickDirection).toBe("column");
  expect(compactRail.actionsAligned).toBe(true);
  expect(compactRail.actionLabelsVisible).toBe(true);
  expect(compactRail.historyVisible).toBe(true);
  expect(compactRail.newSessionHeight).toBeLessThanOrEqual(46);
  expect(compactRail.newSessionFontSize).not.toBe("0px");
  expect(compactRail.newSessionLabel).toContain("Nova sessão");
  expect(compactRail.settingsBottomGap).toBeLessThanOrEqual(20);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("jarvis_cockpit_preferences_v1") || "{}"))).toMatchObject({
    scale: "large",
    density: "compact",
    motion: "reduced",
    rail: "compact",
  });

  await page.keyboard.press("Escape");
  await expect(page.locator("#cockpitPrefs")).toBeHidden();
  await expect(page.locator("#cockpitPrefsBtn")).toHaveAttribute("aria-expanded", "false");
});
