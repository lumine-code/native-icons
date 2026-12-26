const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

describe("native-icons", () => {
  let service;

  const iconFor = (filePath, hints = {}) => service.iconFor({ path: filePath, hints });

  async function waitForIcon(filePath) {
    let descriptor;
    await conditionPromise(() => (descriptor = iconFor(filePath)), "the native icon", 8000);
    return descriptor;
  }

  beforeEach(async () => {
    const { mainModule } = await lumine.packages.activatePackage("native-icons");
    service = mainModule.provideIcons();
  });

  it("declares itself above the glyph-font providers", () => {
    assert.equal(service.priority, 100);
    assert.deepEqual(service.handles, ["path"]);
    // Answers arrive from the OS after the fact, so the registry has to be told.
    assert.equal(service.async, true);
    assert.equal(typeof service.onDidChange, "function");
  });

  // Installing this package alongside a glyph set has to change nothing until
  // the user says which files they want it for.
  it("claims nothing while the greenlist is empty", () => {
    assert.deepEqual(lumine.config.get("native-icons.greenlist"), []);
    assert.equal(iconFor(__filename), null);
  });

  describe("with a greenlist", () => {
    beforeEach(() => lumine.config.set("native-icons.greenlist", ["*.js"]));

    it("eventually answers with an image descriptor", async () => {
      // The first ask is a cache miss, so it declines and reports back later.
      assert.equal(iconFor(__filename), null);

      const descriptor = await waitForIcon(__filename);
      assert.equal(descriptor.render, "image");
      assert.ok(descriptor.source.includes("data:image"));
      assert.ok(descriptor.classes.includes("icon-image"));
      assert.equal(Object.isFrozen(descriptor), true);
    });

    it("reports the paths it can now answer for", async (t) => {
      const callback = t.mock.fn();
      service.onDidChange(callback);

      iconFor(__filename);
      await conditionPromise(
        () => callback.mock.callCount() > 0,
        "the native icon change event",
        8000,
      );

      // Scoped to the paths that were declined, so one resolved extension does
      // not repaint an entire tree.
      assert.ok(callback.mock.calls.at(-1).arguments[0].paths.includes(__filename));
    });

    it("leaves files outside the greenlist alone", () => {
      assert.equal(iconFor("/p/notes.txt"), null);
    });

    it("lets the blacklist win", () => {
      lumine.config.set("native-icons.blacklist", ["*.min.js"]);
      assert.equal(iconFor("/p/jquery.min.js"), null);
    });

    it("declines directories so the editor's folder icons answer", () => {
      assert.equal(iconFor(__dirname, { directory: true }), null);
    });

    it("resolves relative paths against the project", async () => {
      lumine.project.setPaths([path.resolve(__dirname, "../..")]);
      const relative = path.join("test", "integration", path.basename(__filename));
      iconFor(relative);
      const descriptor = await waitForIcon(relative);
      assert.equal(descriptor.render, "image");
    });
  });

  describe("with a match-all greenlist", () => {
    beforeEach(() => lumine.config.set("native-icons.greenlist", ["*"]));

    it("claims every file", async () => {
      iconFor("/p/notes.txt");
      const descriptor = await waitForIcon("/p/notes.txt");
      assert.equal(descriptor.render, "image");
    });
  });

  it("ignores patterns it cannot express", (t) => {
    t.mock.method(console, "warn", () => {});
    lumine.config.set("native-icons.greenlist", ["a?b", "we*rd*"]);
    assert.ok(console.warn.mock.callCount() > 0);
    assert.equal(iconFor("/p/axb"), null);
  });

  describe("failed lookups", () => {
    let getFileIcon;

    beforeEach((t) => {
      lumine.config.set("native-icons.greenlist", ["*.js"]);
      getFileIcon = t.mock.method(lumine.application, "getFileIcon", async () => {
        throw new Error("The file icon is temporarily unavailable");
      });
    });

    it("does not keep asking the OS when failure would repaint and ask again", async () => {
      let repaints = 0;
      const subscription = service.onDidChange(() => {
        repaints++;
        // Stand in for the icon registry's repaint, bounded so the old failure
        // feedback loop cannot leave an unending microtask chain in the suite.
        if (repaints < 4) iconFor(__filename);
      });
      try {
        assert.equal(iconFor(__filename), null);
        await flushMicrotasks();

        assert.ok(repaints === 0);
        assert.equal(getFileIcon.mock.callCount(), 1);
      } finally {
        subscription.dispose();
      }
    });

    it("retries an independent request and repaints when the icon becomes available", async (t) => {
      const repaint = t.mock.fn();
      const subscription = service.onDidChange(repaint);
      const image = "data:image/png;base64,ZmFrZQ==";
      try {
        assert.equal(iconFor(__filename), null);
        await flushMicrotasks();
        assert.equal(repaint.mock.callCount(), 0);

        getFileIcon.mock.mockImplementation(async () => image);
        assert.equal(iconFor(__filename), null);
        await flushMicrotasks();

        assert.equal(getFileIcon.mock.callCount(), 2);
        assert.deepEqual(
          repaint.mock.calls.map((call) => call.arguments),
          [[{ paths: [__filename] }]],
        );
        assert.equal(iconFor(__filename).source, image);
        assert.equal(getFileIcon.mock.callCount(), 2);
      } finally {
        subscription.dispose();
      }
    });

    it("does not repaint for an empty icon response", async (t) => {
      getFileIcon.mock.mockImplementation(async () => null);
      const repaint = t.mock.fn();
      const subscription = service.onDidChange(repaint);
      try {
        assert.equal(iconFor(__filename), null);
        await flushMicrotasks();

        assert.equal(repaint.mock.callCount(), 0);
      } finally {
        subscription.dispose();
      }
    });

    it("keeps a replacement resolver's pending paths until its own response arrives", async (t) => {
      let finishOld, finishCurrent;
      getFileIcon.mock.mockImplementation(() => new Promise((resolve) => (finishOld = resolve)));
      iconFor(__filename);
      await lumine.packages.deactivatePackage("native-icons");
      const current = (await lumine.packages.activatePackage("native-icons")).mainModule;
      service = current.provideIcons();
      getFileIcon.mock.mockImplementation(
        () => new Promise((resolve) => (finishCurrent = resolve)),
      );
      const repaint = t.mock.fn();
      const subscription = service.onDidChange(repaint);
      try {
        iconFor(__filename);
        finishOld("data:image/png;base64,b2xk");
        await flushMicrotasks();
        assert.equal(repaint.mock.callCount(), 0);

        finishCurrent("data:image/png;base64,Y3VycmVudA==");
        await flushMicrotasks();
        assert.deepEqual(
          repaint.mock.calls.map((call) => call.arguments),
          [[{ paths: [__filename] }]],
        );
      } finally {
        subscription.dispose();
      }
    });
  });

  // No stylesheet, no generated rules, no class tagging: the descriptor carries
  // the data URL and the editor renders it.
  it("installs no stylesheet of its own", () => {
    assert.equal(document.head.querySelector("style[data-native-icons]"), null);
  });
});
