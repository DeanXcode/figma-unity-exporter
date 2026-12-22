// Run with Node 18+ on Windows after publishing bridge/publish-self-contained.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: wait } = require("node:timers/promises");

const repo = path.resolve(__dirname, "..");
const exe = process.argv[2] || path.join(repo, "bridge/publish-self-contained/FigmaUnityBridge.exe");
const plugin = fs.readFileSync(path.join(repo, "figma-plugin/code.js"), "utf8");
const base = "http://localhost:27892";
let saved;

async function withBridge(args, test) {
  const bridge = spawn(exe, ["--prefix", base + "/", ...args], { windowsHide: true, stdio: "inherit" });
  await once(bridge, "spawn");
  try {
    for (let i = 0; i < 50; i++) {
      await wait(100);
      assert.equal(bridge.exitCode, null, "Test bridge exited");
      if (await fetch(base + "/health").catch(() => null)) return await test();
    }
    throw new Error("Test bridge did not start");
  } finally {
    if (bridge.exitCode === null) {
      const exited = once(bridge, "exit");
      bridge.kill();
      await exited;
    }
  }
}

function openPlugin(selection, request = fetch) {
  let last;
  const figma = {
    showUI() {}, notify() {},
    ui: { postMessage(message) { last = message; } },
    clientStorage: {
      async getAsync() { return saved; },
      async setAsync(key, value) { saved = value; },
    },
    currentPage: { selection: selection || [{
      id: "1:1", name: "ProjectTest", type: "RECTANGLE",
      absoluteBoundingBox: { x: 0, y: 0, width: 1, height: 1 },
      exportAsync: async () => Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
    }] },
  };
  vm.runInNewContext(plugin, { figma, __html__: "", fetch: request, btoa });
  return async (type, projectRoot) => {
    last = undefined;
    await figma.ui.onmessage({ type, projectRoot, bridgeUrl: base + "/export" });
    assert.ok(last && !last.type.includes("error"), last && last.message);
    return last;
  };
}

async function testSprites(project) {
  const black = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEElEQVR4nGNgYGD4D8UQBgAd9AP9yOH2qAAAAABJRU5ErkJggg==", "base64");
  const red = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII=", "base64");
  function layer(id, name, bytes) {
    return { id, name, type: "RECTANGLE", absoluteBoundingBox: { x: 0, y: 0, width: 2, height: 2 },
      exportAsync: async () => bytes };
  }
  const union = layer("2:3", "Union", black);
  union.type = "BOOLEAN_OPERATION";
  union.children = [{ ...layer("3:1", "operand", red), exportAsync: () => assert.fail("Exported an operand") }];
  const line = layer("2:4", "line", black);
  line.absoluteRenderBounds = line.absoluteBoundingBox;
  line.absoluteBoundingBox = { ...line.absoluteBoundingBox, height: 0 };
  const retry = layer("2:5", "clipped", red);
  retry.exportAsync = async settings => settings.useAbsoluteBounds ? red :
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const frame = { ...layer("1:1", "Frame", red), type: "FRAME", children: [
    layer("2:1", "Same", black), layer("2_1", "Same", red), union, line, retry,
  ] };
  let payload;
  const send = openPlugin([frame], (url, options) => {
    if (url.endsWith("/prefab")) payload = JSON.parse(options.body);
    return fetch(url, options);
  });
  await send("check-bridge");
  const result = await send("export-prefab", project);
  assert.equal(payload.nodes.filter(n => n.dataBase64).length, 2);
  assert.equal(payload.nodes.filter(n => n.spriteSourceId).length, 3);
  assert.equal(result.report.imageCount, 5);
  assert.equal(result.report.uniqueSpriteCount, 2);
  assert.equal(result.report.nodeCount, 6);
  assert.match(result.report.warnings.join(" "), /clipped/);
  const folder = path.join(project, result.folderPath, "Sprites");
  const files = fs.readdirSync(folder).filter(f => f.endsWith(".png"));
  assert.equal(files.length, 2);
  const guids = files.map(f => fs.readFileSync(path.join(folder, f + ".meta"), "utf8").match(/guid: (\w+)/)[1]);
  const refs = () => [...fs.readFileSync(path.join(project, result.prefabPath), "utf8")
    .matchAll(/m_Sprite: \{fileID: 21300000, guid: (\w+)/g)].map(m => m[1]);
  assert.notEqual(guids[0], guids[1]);
  const expected = [guids[0], guids[1], guids[0], guids[0], guids[1]];
  assert.deepEqual(refs(), expected);
  const timestamp = fs.statSync(path.join(folder, files[0])).mtimeMs;
  assert.equal((await send("export-prefab", project)).isUpdate, true);
  assert.deepEqual(refs(), expected);
  assert.equal(fs.statSync(path.join(folder, files[0])).mtimeMs, timestamp);
  frame.id = "1:2";
  const second = await send("export-prefab", project);
  assert.notEqual(second.folderPath, result.folderPath);
  assert.equal((await send("export-prefab", project)).folderPath, second.folderPath);
  frame.id = "1:1";
  assert.equal((await send("export-prefab", project)).folderPath, result.folderPath);
  const text = { ...layer("4:1", "Text", black), type: "TEXT", characters: "Hello" };
  const textResult = await openPlugin([text])("export-prefab", project);
  assert.equal(textResult.report.textCount, 1);
  assert.equal(textResult.report.imageCount, 0);
  console.log("Sprite reuse, boolean export, text, retry and same-name frames passed.");
}

async function testClipping(project) {
  // The sprite covers only the two visible pixels of a four-pixel-wide group.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEElEQVR4nGNgYGD4D8UQBgAd9AP9yOH2qAAAAABJRU5ErkJggg==", "base64");
  const box = (x, y, width, height) => ({ x, y, width, height });
  const sprite = {
    type: "RECTANGLE", id: "r", name: "BG", absoluteBoundingBox: box(8, 10, 4, 2),
    exportAsync: async () => png,
  };
  const label = { ...sprite, id: "t", name: "Label", type: "TEXT", characters: "6", absoluteBoundingBox: box(10, 10, 1, 1) };
  const outside = { ...sprite, id: "x", absoluteBoundingBox: box(8, 10, 2, 2), exportAsync: () => assert.fail("Offscreen node rendered") };
  const group = { ...sprite, type: "GROUP", id: "g", children: [sprite, label] };
  const frame = { type: "FRAME", id: "f", name: "Clip", clipsContent: true, absoluteBoundingBox: box(10, 10, 100, 100), children: [group, outside] };
  group.parent = frame;
  let payload;
  const send = openPlugin([frame], (url, options) => {
    payload = JSON.parse(options.body);
    return fetch(url, options);
  });
  const result = await send("export-prefab", project);
  assert.equal(result.cropStats.skipped, 1);
  assert.equal(result.cropStats.cropped, 1);
  assert.equal(payload.nodes.length, 4);
  assert.deepEqual(payload.nodes.slice(1).map(n => [n.x, n.width]), [[10, 2], [10, 2], [10, 1]]);
  assert.equal(payload.nodes[2].dataBase64, png.toString("base64"));
  assert.equal(result.report.textCount, 1);
  const env = { figma: { showUI() {}, ui: { postMessage() {} } }, __html__: "", btoa };
  vm.runInNewContext(plugin, env);
  const single = await env.buildPrefabRequest([group], "Clip", "Assets/Test", {});
  assert.equal(single.nodes[0].width, 2);
  const off = await env.buildPrefabRequest([group], "Clip", "Assets/Test", { autoCrop: false });
  assert.equal(off.nodes[0].width, 4);
  console.log("Frame clipping, original bounds and editable text passed.");
}

async function main() {
  const artifacts = path.join(repo, "artifacts");
  fs.mkdirSync(artifacts, { recursive: true });
  const temp = fs.mkdtempSync(path.join(artifacts, "projects-"));
  const a = path.join(temp, "测试 Game A");
  const b = path.join(temp, "Game B");
  const invalid = path.join(temp, "missing");
  for (const root of [a, b]) {
    fs.mkdirSync(path.join(root, "Assets"), { recursive: true });
    fs.mkdirSync(path.join(root, "Packages"));
    fs.writeFileSync(path.join(root, "Packages/manifest.json"), "{}");
  }
  await withBridge([], async () => {
    let send = openPlugin();
    assert.equal((await send("check-bridge")).projectRoot, "");
    assert.equal((await fetch(base + "/prefab", { method: "POST" })).status, 409);
    assert.equal((await send("save-project", '"' + a + '"')).projectRoot, a);
    assert.equal((await send("save-project", invalid)).projectRoot, "");
    assert.equal(fs.existsSync(invalid), false);
    send = openPlugin();
    assert.equal((await send("check-bridge")).projectRoot, a);
    await testSprites(a);
    await testClipping(a);
    const result = await send("export-prefab", a);
    assert.equal(result.type, "prefab-done");
    assert.ok(fs.existsSync(path.join(a, result.prefabPath)));
    assert.ok(!fs.existsSync(path.join(b, result.prefabPath)));
    assert.equal((await send("save-project", b)).projectRoot, b);
    assert.equal((await send("export-prefab", b)).type, "prefab-done");
    assert.ok(fs.existsSync(path.join(b, result.prefabPath)));
    fs.renameSync(path.join(b, "Assets"), path.join(b, "MovedAssets"));
    assert.equal((await send("check-bridge")).projectRoot, "");
    assert.equal((await fetch(base + "/export", {
      method: "POST", headers: { "X-Unity-Project": encodeURIComponent(b) },
    })).status, 409);
    assert.ok(!fs.existsSync(path.join(b, "Assets")));
  });
  await withBridge(["--project", a], async () => {
    const state = await openPlugin()("check-bridge");
    assert.ok(state.pinned);
    assert.equal(state.projectRoot, a);
    assert.equal((await fetch(base + "/assets", {
      headers: { "X-Unity-Project": encodeURIComponent(b) },
    })).status, 409);
  });
  console.log("Project selection and prefab export passed.");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
