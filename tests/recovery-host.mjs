import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const kit = process.env.ORQELLA_SHELL_KIT;
test("Files checkpoints through Surface Host and restores without repeating a download", {
  skip: !kit && "requires ORQELLA_SHELL_KIT", timeout: 60000,
}, async t => {
  const { machine } = await import(join(kit, "conformance/fleet.mjs"));
  const { destinationPath } = await import(join(kit, "destinations.js"));
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
  const folder = await mkdtemp(join(tmpdir(), "files-recovery-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, "drafts"));
  await writeFile(join(folder, "drafts/note.txt"), "Retained preview fixture");
  const hub = await machine(t, { machineId: "desk" });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await hub.unlock(page, "/__orqella/recovery");
  const api = hub.origin + "/api/v1", headers = { "X-Orqella": "1" };
  const installed = await page.request.post(api + "/modules/install", {
    headers, data: { path: fileURLToPath(new URL("../", import.meta.url)) },
  });
  assert.equal(installed.status(), 200);
  const inventory = await (await page.request.get(api + "/nodes/local/modules")).json();
  const module = inventory.find(item => item.id === "files");
  const grant = await page.request.post(api + "/nodes/local/modules/files/permissions/reviewed", {
    headers, data: { permission_revision: module.permission_revision,
      permissions: ["backend", "storage", "downloads"], sandbox_acknowledged: true },
  });
  assert.equal(grant.status(), 200);
  assert.ok(!(await grant.json()).sidecar_error);
  for (const [key, value] of [
    ["files.roots.local", [{ name: "Fixture", path: folder }]],
    ["files.prefs.local", { root: folder, path: "/drafts", hidden: true }],
  ]) {
    const response = await page.request.post(api + "/modules/files/rpc", {
      headers, data: { method: "storage.set", params: { key, value } },
    });
    assert.equal((await response.json()).ok, true);
  }
  let downloads = 0;
  await page.route("**/modules/files/rpc", route => {
    if (route.request().postDataJSON()?.method === "download.prepare") {
      downloads++;
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(hub.origin + destinationPath({
    version: 1, hub: "desk", kind: "module", node: "local", machine: "desk", module: "files",
  }));
  const frame = page.frameLocator("main > iframe");
  await frame.getByText("note.txt", { exact: true }).first().dblclick();
  await frame.getByText("Retained preview fixture", { exact: true }).waitFor();
  await frame.getByRole("button", { name: "Download file" }).click();
  await frame.locator(".files-scope").getByText(/Download unconfirmed/).waitFor();
  await page.waitForFunction(async () => {
    const { openRecoveryStore } = await import("/__orqella/view-assets/recovery-store.js");
    const store = openRecoveryStore();
    try { return (await store.list()).some(row => row.state.downloadUncertain && row.state.preview === "/drafts/note.txt"); }
    finally { await store.close(); }
  });
  await page.reload();
  await frame.getByRole("button", { name: "Reopen saved preview" }).waitFor();
  await frame.locator(".files-scope").getByText(/Download unconfirmed/).waitFor();
  assert.equal(downloads, 1);
  assert.equal(await frame.getByText("Retained preview fixture", { exact: true }).count(), 0);
  assert.deepEqual(errors, []);
});
