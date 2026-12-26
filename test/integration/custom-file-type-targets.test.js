const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

describe("Native Icons Core custom file types", () => {
  let scratch, getFileIcon, application, element, projectPaths;

  beforeEach(async (t) => {
    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"]) {
      t.mock.method(lumine.shell, method, async () => {});
    }
    t.mock.method(lumine.application, "openWindow", async () => {});
    getFileIcon = t.mock.method(lumine.application, "getFileIcon");
    projectPaths = lumine.project.getPaths();
    scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "native-types-")));
    globalThis.attachToDOM(lumine.workspace.getElement());
    lumine.config.set("native-icons.greenlist", ["*"]);
    await lumine.packages.activatePackage("language-python");
    await lumine.packages.activatePackage("language-javascript");
    await lumine.packages.activatePackage("native-icons");
    getFileIcon.mock.resetCalls();
  });

  afterEach(async () => {
    application?.dispose();
    element?.remove();
    application = element = null;
    for (const editor of lumine.workspace.getTextEditors()) editor.destroy();
    for (const name of ["native-icons", "language-python", "language-javascript"]) {
      if (lumine.packages.isPackageActive(name)) await lumine.packages.deactivatePackage(name);
      if (lumine.packages.getLoadedPackage(name)) await lumine.packages.unloadPackage(name);
    }
    lumine.project.setPaths(projectPaths);
    await lumine.fileWatchClient.settlePendingTeardown();
    const relative = path.relative(
      fs.realpathSync.native(os.tmpdir()),
      fs.realpathSync.native(scratch),
    );
    if (
      !relative ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error("Owned scratch escaped the private temporary root");
    }
    await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  async function expectPythonIcon(relativePath, customTypes) {
    lumine.config.set("core.customFileTypes", customTypes);
    const file = path.join(scratch, relativePath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "value = 1\n");
    const editor = await lumine.workspace.open(file);
    assert.equal(editor.getGrammar().scopeName, "source.python");
    element = document.createElement("span");
    globalThis.attachToDOM(element);
    application = lumine.icons.applyTo(element, { path: editor.getPath() });
    const rendered = element;
    await waitForFrames(() => Boolean(rendered.style.getPropertyValue("--icon-image")));
    assert.ok(rendered.style.getPropertyValue("--icon-image").includes("data:image"));
    const targets = getFileIcon.mock.calls.map((call) => call.arguments).map(([target]) => target);
    assert.deepEqual(
      targets.map((target) => path.basename(target)),
      ["probe.py"],
    );
    const probe = fs.realpathSync.native(targets[0]);
    const relative = path.relative(fs.realpathSync.native(os.tmpdir()), probe);
    assert.equal(relative.startsWith(`lumine-native-icons${path.sep}`), true);
    assert.ok(fs.statSync(probe).size === 0);
  }

  it("uses a compound extension accepted by the Core grammar registry", async () => {
    await expectPythonIcon("sample.foo.bar", { "source.python": ["foo.bar"] });
  });

  it("uses a configured path suffix accepted by the Core grammar registry", async () => {
    await expectPythonIcon(path.join("nested", "marker.foo"), {
      "source.python": ["nested/marker.foo"],
    });
  });

  it("uses the more specific mapping instead of the first scope's short extension", async () => {
    await expectPythonIcon("sample.foo.bar", {
      "source.js": ["bar"],
      "source.python": ["foo.bar"],
    });
  });

  it("preserves a simple extension mapping", async () => {
    await expectPythonIcon("sample.ipy", { "source.python": ["ipy"] });
  });
});
