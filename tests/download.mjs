import assert from "node:assert/strict";
import test from "node:test";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");

test("preview identifies source, download acceptance and restricted icon", async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("http://files.test/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (!["/index.html","/app.css","/app.js"].includes(path)) return route.abort();
    return route.fulfill({path:decodeURIComponent(new URL("../ui" + path, import.meta.url).pathname)});
  });
  await page.addInitScript(() => {
    const ctx = { node:{name:"Studio"}, client:"mobile", module:{granted_permissions:["backend","downloads"]} };
    window.transfers = 0;
    window.orqella = {
      ready(fn) { fn(ctx); },
      onContext(fn) { window.update = changes => fn({...ctx,...changes}); },
      async call(method, args) {
        if (method === "download.prepare") {
          transfers++;
          return new Promise((resolve,reject) => {
            window.accept = () => resolve({filename:args.filename});
            window.fail = () => reject(Error("Connection lost"));
          });
        }
        if (method !== "backend.request") return null;
        if (args.path.startsWith("/api/roots")) return {roots:[{name:"Home",path:"/home"}]};
        if (args.path.startsWith("/api/list")) return {entries:[{name:"note.txt",path:"/note.txt",kind:"file",size:9}]};
        if (args.path.startsWith("/api/preview")) return {kind:"text",text:"read this"};
        return {};
      },
    };
  });
  await page.goto("http://files.test/index.html");
  await page.getByText("note.txt", {exact:true}).first().dblclick();
  const button = page.getByRole("button",{name:"Download file"});
  await button.click();
  const scope = page.locator(".files-scope");
  assert.match(await scope.innerText(), /From Studio → Downloads on this phone.*Preparing file/);
  await page.evaluate(() => accept());
  await scope.getByText(/Download request accepted/).waitFor();
  await button.click();
  await page.evaluate(() => fail());
  await scope.getByText(/Download unconfirmed.*Connection lost/).waitFor();
  await button.click();
  await page.evaluate(() => update({paused:true}));
  await scope.getByText(/Connection paused/).waitFor();
  assert.ok(await button.isDisabled());
  await page.evaluate(() => { update({paused:false}); accept(); });
  await page.locator("button[title='Download file']:enabled, button[aria-label='Download file']:enabled").first().waitFor();
  assert.match(await scope.innerText(), /Download unconfirmed/);
  await page.evaluate(() => update({standalone:true}));
  await scope.getByText(/regular dashboard.*Studio.*Home/).waitFor();
  assert.equal(await button.count(), 0);
  await page.evaluate(() => update({module:{granted_permissions:[]}}));
  await page.getByText(/Files access is off/).waitFor();
  assert.equal(await page.getByText("read this").count(), 0);
  assert.equal(await page.evaluate(() => transfers), 3);
  assert.deepEqual(errors, []);
});
