import assert from "node:assert/strict";
import test from "node:test";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");

async function open(t, { missing = false, visual = false } = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("http://files.test/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (!["/index.html", "/app.css", "/app.js"].includes(path)) return route.abort();
    return route.fulfill({ path: decodeURIComponent(new URL("../ui" + path, import.meta.url).pathname) });
  });
  await page.addInitScript(({ missing, visual }) => {
    const context = { node: { name: "Studio" }, view_state: 1, client: "mobile",
      module: { granted_permissions: ["backend", "downloads"] } };
    window.calls = [];
    window.checkpoints = [];
    window.orqella = {
      ready(fn) { fn(context); },
      onContext(fn) { window.update = changes => fn({ ...context, ...changes }); },
      async viewState({ restore }) {
        const saved = JSON.parse(sessionStorage.saved || "null") || {
          root: "/original", path: "/drafts", hidden: true,
          preview: "/drafts/note.txt", downloadUncertain: true,
          ...(visual ? { selection: ["/drafts/file020.txt", "/drafts/removed.txt"], scroll: 880, view: "list" } : {}),
        };
        if (!await restore(saved)) throw Error("Restore rejected");
        return { async save(value) {
          checkpoints.push(value);
          sessionStorage.saved = JSON.stringify(value);
          if (window.holdSave) await new Promise(resolve => { window.finishSave = resolve; });
        } };
      },
      async call(method, args) {
        calls.push({ method, args });
        if (method === "download.prepare") return new Promise(() => {});
        if (method !== "backend.request") return null;
        if (args.path.startsWith("/api/roots")) return { roots: [{ name: "New default", path: "/other" }] };
        if (args.path.startsWith("/api/list")) {
          if (missing) throw Error("Original folder is unavailable");
          return { path: "/drafts", entries: [
            { name: "note.txt", path: "/drafts/note.txt", kind: "file", size: 9 },
            ...(visual ? Array.from({ length: 120 }, (_, index) => {
              const name = `file${String(index).padStart(3, "0")}.txt`;
              return { name, path: "/drafts/" + name, kind: "file", size: 9 };
            }) : []),
          ] };
        }
        if (args.path.startsWith("/api/preview")) return { kind: "text", text: "read this" };
        return {};
      },
    };
  }, { missing, visual });
  await page.goto("http://files.test/index.html");
  return { page, errors };
}

test("Files restores its exact location and keeps preview/download resumption explicit across reloads", async t => {
  const { page, errors } = await open(t);
  await page.getByRole("button", { name: "Reopen saved preview" }).waitFor();
  const reads = await page.evaluate(() => calls.filter(call => call.args?.path?.startsWith("/api/list")));
  assert.equal(new URL(reads[0].args.path, "http://test").searchParams.get("root"), "/original");
  assert.equal(new URL(reads[0].args.path, "http://test").searchParams.get("path"), "/drafts");
  assert.equal(await page.evaluate(() => calls.some(call =>
    call.method === "download.prepare" || call.args?.path?.startsWith("/api/preview"))), false);
  await page.getByRole("button", { name: "Reopen saved preview" }).click();
  await page.getByText("read this", { exact: true }).waitFor();
  await page.evaluate(() => { window.holdSave = true; });
  await page.getByRole("button", { name: "Download file" }).click();
  await page.waitForFunction(() => typeof finishSave === "function");
  assert.equal(await page.evaluate(() => calls.filter(call => call.method === "download.prepare").length), 0);
  await page.evaluate(() => { holdSave = false; finishSave(); });
  await page.waitForFunction(() => calls.some(call => call.method === "download.prepare"));
  await page.reload();
  await page.getByRole("button", { name: "Reopen saved preview" }).waitFor();
  await page.locator(".files-scope").getByText(/Download unconfirmed/).waitFor();
  assert.equal(await page.evaluate(() => calls.some(call => call.method === "download.prepare")), false);
  await page.getByRole("button", { name: "I've checked Downloads" }).click();
  await page.waitForFunction(() => checkpoints.at(-1)?.downloadUncertain === false);
  assert.deepEqual(errors, []);
});

test("missing saved folders retain their exact retry target without loading a different root", async t => {
  const { page, errors } = await open(t, { missing: true });
  await page.getByRole("button", { name: "Retry", exact: true }).waitFor();
  const paths = await page.evaluate(() => calls.filter(call => call.args?.path?.startsWith("/api/list")).map(call => call.args.path));
  assert.equal(paths.length, 1);
  assert.equal(new URL(paths[0], "http://test").searchParams.get("root"), "/original");
  assert.equal(new URL(paths[0], "http://test").searchParams.get("path"), "/drafts");
  assert.deepEqual(await page.evaluate(() => checkpoints), []);
  assert.deepEqual(errors, []);
});

test("Files restores selection and virtual-list position across consecutive reloads without opening files", async t => {
  const { page, errors } = await open(t, { visual: true });
  for (let index = 0; index < 2; index++) {
    if (index) await page.reload();
    await page.waitForFunction(() => document.querySelector(".chonky-listContainer")?.scrollTop === 880);
    await page.waitForFunction(() => checkpoints.at(-1)?.selection?.includes("/drafts/file020.txt"));
    assert.deepEqual(await page.evaluate(() => checkpoints.at(-1).selection), ["/drafts/file020.txt"]);
    assert.equal(await page.evaluate(() => checkpoints.at(-1).scroll), 880);
    assert.equal(await page.evaluate(() => calls.some(call =>
      call.method === "download.prepare" || call.args?.path?.startsWith("/api/preview"))), false);
  }
  const list = page.locator(".chonky-listContainer");
  await list.evaluate(element => { element.scrollTop = 0; });
  await page.waitForFunction(() => checkpoints.at(-1)?.scroll === 0);
  await page.getByText("file001.txt", { exact: true }).click();
  await page.waitForFunction(() => checkpoints.at(-1)?.selection?.includes("/drafts/file001.txt"));
  await page.reload();
  await page.locator(".chonky-selected", { hasText: "file001.txt" }).waitFor();
  await page.getByRole("combobox", { name: "Root folder" }).selectOption("/other");
  await page.waitForFunction(() => checkpoints.at(-1)?.root === "/other");
  assert.deepEqual(await page.evaluate(() => checkpoints.at(-1).selection), []);
  assert.equal(await page.evaluate(() => checkpoints.at(-1).scroll), 0);
  assert.deepEqual(errors, []);
});
