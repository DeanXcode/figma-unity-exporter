figma.showUI(__html__, { width: 380, height: 520 });

const DEFAULT_BRIDGE_URL = "http://localhost:17890/export";
const PROJECT_KEY = "unity-project-root";

figma.ui.onmessage = async (message) => {
  if (message.type === "crop-result") {
    const finish = pendingCrops.get(message.id);
    if (finish) {
      pendingCrops.delete(message.id);
      finish(message);
    }
    return;
  }

  if (message.type === "start-bridge") {
    const prefix = message.prefix || "http://localhost:17890/";
    const exePath = message.exePath || "FigmaUnityBridge.exe";
    const command = "& " + quoteArg(exePath) + " --prefix " + quoteArg(prefix);
    const startupCommand = command + " --install-startup";
    figma.ui.postMessage({ type: "copy-command", command, startupCommand });
    return;
  }

  if (message.type === "check-bridge" || message.type === "save-project") {
    await checkBridge(message);
    return;
  }

  if (message.type === "inspect-structure") {
    inspectStructure();
    return;
  }

  if (message.type === "rename-layer") {
    renameSelectedLayers(message.kind || "");
    return;
  }

  if (message.type === "create-menu-template") {
    await createMenuTemplate();
    return;
  }

  if (message.type === "export-prefab") {
    await exportPrefab(message);
  }
};

function projectHeaders(root) {
  return root ? { "X-Unity-Project": encodeURIComponent(root) } : {};
}

async function checkBridge(message) {
  const saving = message.type === "save-project";
  const bridgeUrl = message.bridgeUrl || DEFAULT_BRIDGE_URL;
  let requested = message.projectRoot || "";
  try {
    if (!saving) requested = (await figma.clientStorage.getAsync(PROJECT_KEY)) || "";
    const response = await fetch(bridgeUrl.replace(/\/export$/, "/projects"), {
      headers: projectHeaders(requested),
    });
    if (response.status === 404) {
      throw new Error("请关闭旧版 Bridge，再双击新版 start-bridge.bat。");
    }
    if (!response.ok) throw new Error(await response.text());
    const data = await response.json();
    if (!Array.isArray(data.projects)) throw new Error("请检查 Bridge 地址。");
    if (!data.spriteReferences) throw new Error("当前 Bridge 版本过旧，请先关闭旧窗口并重新启动新版。");
    if (saving && data.projectRoot && !data.pinned) {
      await figma.clientStorage.setAsync(PROJECT_KEY, data.projectRoot);
    }
    figma.ui.postMessage({
      type: "bridge-health",
      projects: data.projects,
      suggested: data.suggested || [],
      projectRoot: data.projectRoot,
      pinned: data.pinned,
      requested,
      saving,
    });
  } catch (error) {
    figma.ui.postMessage({
      type: "bridge-error",
      message: "无法配置工程，请启动 start-bridge.bat 后点击检测。\n" + (error.message || String(error)),
    });
  }
}

async function exportPrefab(message) {
  const selection = figma.currentPage.selection;
  if (selection.length === 0) {
    figma.ui.postMessage({ type: "error", message: "请先选中一个 Figma Frame、组件或图层。" });
    return;
  }

  try {
    const bridgeUrl = message.bridgeUrl || DEFAULT_BRIDGE_URL;
    if (!message.projectRoot) throw new Error("请先选择并保存 Unity 工程。");
    const exportTarget = message.exportTarget || "unity";
    const rootName = sanitizeName(message.prefabName || getDefaultRootName(selection));
    const request = await buildPrefabRequest(selection, rootName, message.destinationFolder || "Assets/FigmaUnityExport", {
      exportTarget,
      autoCrop: message.autoCrop !== false,
      fontStrategy: message.fontStrategy || "unity-existing",
      unityFontGuid: message.unityFontGuid || "",
    });
    const imageCount = request.nodes.filter(node => node.dataBase64 || node.spriteSourceId).length;
    const textCount = request.nodes.filter((node) => node.nodeType === "TEXT").length;
    if (imageCount + textCount === 0) {
      throw new Error("选区里没有可导出的可见图片或文本图层。");
    }

    figma.ui.postMessage({
      type: "progress",
      message: `正在写入 ${getExportTargetLabel(exportTarget)}...\n图层：${request.nodes.length}，图片：${imageCount}，文本：${textCount}`,
    });

    const response = await fetch(getPrefabUrl(bridgeUrl), {
      method: "POST",
      headers: Object.assign({ "Content-Type": "application/json" }, projectHeaders(message.projectRoot)),
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      throw new Error(`${response.status} ${await response.text()}`);
    }

    const result = await response.json();
    figma.ui.postMessage({
      type: "prefab-done",
      exportTarget: result.exportTarget,
      mainAssetPath: result.mainAssetPath,
      mainAssetKind: result.mainAssetKind,
      prefabPath: result.prefabPath,
      folderPath: result.folderPath,
      imageCount: result.imageCount,
      nodeCount: result.nodeCount,
      isUpdate: result.isUpdate,
      reportPath: result.reportPath,
      report: result.report,
      cropStats: request.cropStats,
      exportedAt: result.exportedAt,
    });
    figma.notify(`${getExportTargetLabel(result.exportTarget || exportTarget)} exported: ${result.mainAssetPath || result.prefabPath}`);
  } catch (error) {
    figma.ui.postMessage({
      type: "error",
      message: `导出 Prefab 失败：${error && error.message ? error.message : String(error)}`,
    });
  }
}

// All rectangles stay in page coordinates until the bridge computes the Unity anchors.
function intersectBounds(box, clip) {
  if (!clip || (box.x >= clip.x && box.y >= clip.y &&
      box.x + box.width <= clip.x + clip.width && box.y + box.height <= clip.y + clip.height)) return box;
  const x = Math.max(box.x, clip.x);
  const y = Math.max(box.y, clip.y);
  const width = Math.min(box.x + box.width, clip.x + clip.width) - x;
  const height = Math.min(box.y + box.height, clip.y + clip.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function selectionArea(node, enabled) {
  const bounds = getBounds(node);
  if (!bounds) return null;
  let clip = null;
  if (enabled) {
    // When a single group is selected, respect clipping frames outside the selection too.
    for (let p = node.parent; p && p.type !== "PAGE"; p = p.parent) {
      if (!p.clipsContent) continue;
      const frame = getBounds(p);
      if (!frame) continue;
      clip = intersectBounds(frame, clip);
      if (!clip) return null;
    }
    if (node.type === "FRAME" || node.clipsContent) {
      clip = intersectBounds(bounds, clip);
      if (!clip) return null;
    }
  }
  const visible = intersectBounds(bounds, clip);
  return visible && { node, visible, clip };
}

let nextCropId = 0;
const pendingCrops = new Map();

function cropPng(bytes, source, visible) {
  const id = ++nextCropId;
  const left = (visible.x - source.x) / source.width;
  const top = (visible.y - source.y) / source.height;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingCrops.delete(id);
      reject(new Error("裁切图片超时，请重试。"));
    }, 15000);
    pendingCrops.set(id, response => {
      clearTimeout(timeout);
      if (response.error || !response.data) reject(new Error(response.error || "裁切图片失败"));
      else resolve(response.data);
    });
    figma.ui.postMessage({
      type: "crop-png", id, bytes, left, top,
      right: left + visible.width / source.width,
      bottom: top + visible.height / source.height,
    });
  });
}

async function clipSprite(node, bytes, box, clip, settings) {
  const visible = intersectBounds(box, clip);
  const rendered = node.absoluteRenderBounds || box;
  const painted = intersectBounds(rendered, clip);
  if (!painted) return null;
  if (box === visible && painted === rendered) return { bounds: box, data: uint8ToBase64(bytes) };

  // Figma may already have cropped the PNG. Its rendered extent can include a drop shadow.
  const matches = rect => {
    const png = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return rect && Math.abs(rect.width - png.getUint32(16)) < 1 && Math.abs(rect.height - png.getUint32(20)) < 1;
  };
  if (matches(painted)) return { bounds: painted, data: uint8ToBase64(bytes) };
  if (matches(visible)) return { bounds: visible, data: uint8ToBase64(bytes) };
  if (matches(rendered)) return { bounds: painted, data: await cropPng(bytes, rendered, painted) };
  if (!visible) return null;
  if (isSinglePixelPng(bytes)) return { bounds: visible, data: uint8ToBase64(bytes) };
  if (!matches(box)) {
    bytes = await node.exportAsync(Object.assign({}, settings, { useAbsoluteBounds: true }));
    if (matches(painted)) return { bounds: painted, data: uint8ToBase64(bytes) };
    if (matches(visible)) return { bounds: visible, data: uint8ToBase64(bytes) };
    if (!matches(box)) throw new Error("无法确认图片裁切边界，请检查图层或改用保留原始范围：" + node.name);
  }
  return { bounds: visible, data: await cropPng(bytes, box, visible) };
}

async function buildPrefabRequest(selection, rootName, destinationFolder, options) {
  const areas = selection.map(node => selectionArea(node, options.autoCrop !== false)).filter(Boolean);
  const rootBounds = unionBounds(areas.map(area => area.visible));
  if (!rootBounds) throw new Error("选区完全在裁切范围外，或无法读取选区尺寸。");
  const cropStats = { enabled: options.autoCrop !== false, cropped: 0, skipped: selection.length - areas.length };

  const nodes = [{
    id: "figma-root",
    parentId: "",
    name: rootName,
    x: rootBounds.x,
    y: rootBounds.y,
    width: rootBounds.width,
    height: rootBounds.height,
    nodeType: "FRAME",
    visible: true,
    constraintH: "CENTER",
    constraintV: "CENTER",
    dataBase64: "",
  }];

  for (const { node: selected, clip } of areas) {
    if (selected.visible === false) continue;
    if (selection.length === 1 && hasVisibleChildren(selected)) {
      for (const child of selected.children) {
        await addPrefabNode(child, "figma-root", nodes, false, clip, cropStats);
      }
    } else {
      await addPrefabNode(selected, "figma-root", nodes, false, clip, cropStats);
    }
  }

  // Reuse only byte-identical renders. Instance overrides can change the same component.
  const sources = new Map();
  for (const node of nodes) {
    if (!node.dataBase64) continue;
    if (sources.has(node.dataBase64)) {
      node.spriteSourceId = sources.get(node.dataBase64);
      node.dataBase64 = "";
    } else {
      sources.set(node.dataBase64, node.id);
    }
  }

  return {
    rootName,
    cropStats,
    destinationFolder,
    sourceNodeId: selection.length === 1 ? String(selection[0].id) : "",
    exportTarget: options.exportTarget || "unity",
    sourceFileKey: figma.fileKey || "",
    sourceFileName: figma.root && figma.root.name ? figma.root.name : "",
    sourcePageId: figma.currentPage ? figma.currentPage.id : "",
    sourcePageName: figma.currentPage ? figma.currentPage.name : "",
    fontStrategy: options.fontStrategy,
    unityFontGuid: options.unityFontGuid,
    nodes,
  };
}

function getExportTargetLabel(exportTarget) {
  switch ((exportTarget || "unity").toLowerCase()) {
    case "unity":
    case "unity-prefab":
    case "prefab":
      return "Unity Prefab";
    default:
      return exportTarget;
  }
}

async function addPrefabNode(node, parentId, nodes, includeHidden, clip, stats) {
  const forceInclude = includeHidden || isStateLayerName(node.name);
  if (node.visible === false && !forceInclude) return;
  const bounds = getBounds(node);
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;

  const visible = intersectBounds(bounds, clip);
  if (!visible) {
    stats.skipped++;
    return;
  }
  if (hasExportableChildren(node, forceInclude)) {
    const id = stableNodeId(node);
    nodes.push({
      id,
      parentId,
      name: node.name || "Group",
      x: visible.x,
      y: visible.y,
      width: visible.width,
      height: visible.height,
      nodeType: node.type || "FRAME",
      visible: node.visible !== false,
      constraintH: getConstraint(node, "horizontal"),
      constraintV: getConstraint(node, "vertical"),
      dataBase64: "",
    });

    for (const child of node.children) {
      await addPrefabNode(child, id, nodes, forceInclude, node.clipsContent && stats.enabled ? visible : clip, stats);
    }
    return;
  }

  await addImageNode(node, parentId, nodes, bounds, clip, stats);
}

async function addImageNode(node, parentId, nodes, bounds, clip, stats) {
  if (typeof node.exportAsync !== "function") return;

  if (node.type === "TEXT") {
    nodes.push({
      id: stableNodeId(node),
      parentId,
      name: node.name || "Text",
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      nodeType: "TEXT",
      visible: node.visible !== false,
      constraintH: getConstraint(node, "horizontal"),
      constraintV: getConstraint(node, "vertical"),
      text: node.characters || "",
      fontSize: normalizeNumber(node.fontSize, 24),
      fontName: getFontName(node),
      color: getSolidFillColor(node),
      gradient: getTextGradient(node),
      strokeColor: getSolidStrokeColor(node),
      strokeWeight: getStrokeWeight(node),
      shadow: getDropShadow(node),
      textAlignH: node.textAlignHorizontal || "CENTER",
      textAlignV: node.textAlignVertical || "CENTER",
      wordWrap: shouldEnableWordWrap(node),
      dataBase64: "",
    });
    return;
  }

  figma.ui.postMessage({ type: "progress", message: `正在导出图层...\n${node.name}` });
  const settings = { format: "PNG", constraint: { type: "SCALE", value: 1 } };
  let bytes = await node.exportAsync(settings);
  let imageWarning = "";
  if ((bounds.width > 1 || bounds.height > 1) && isSinglePixelPng(bytes)) {
    imageWarning = "首次导出为 1×1，已按完整边界重试，请检查透明度或裁剪。";
    try {
      const retry = await node.exportAsync(Object.assign({}, settings, { useAbsoluteBounds: true }));
      if (retry.length > 0 && !isSinglePixelPng(retry)) bytes = retry;
    } catch (error) {
      imageWarning = "完整边界重试失败，仍为 1×1。请检查该图层。";
    }
  }

  const sprite = clip
    ? await clipSprite(node, bytes, bounds, clip, settings)
    : { bounds, data: uint8ToBase64(bytes) };
  if (!sprite) {
    stats.skipped++;
    return;
  }
  if (sprite.bounds !== bounds) stats.cropped++;
  nodes.push({
    id: stableNodeId(node),
    parentId,
    name: node.name || "Image",
    x: sprite.bounds.x,
    y: sprite.bounds.y,
    width: sprite.bounds.width,
    height: sprite.bounds.height,
    nodeType: node.type || "IMAGE",
    visible: node.visible !== false,
    constraintH: getConstraint(node, "horizontal"),
    constraintV: getConstraint(node, "vertical"),
    imageWarning,
    dataBase64: sprite.data,
  });
}

function isSinglePixelPng(bytes) {
  if (bytes.length < 24 || bytes[0] !== 137 || bytes[1] !== 80) return false;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return header.getUint32(16) === 1 && header.getUint32(20) === 1;
}

function getConstraint(node, axis) {
  if (node.constraints && node.constraints[axis]) {
    return node.constraints[axis];
  }

  return axis === "horizontal" ? "CENTER" : "CENTER";
}

function normalizeNumber(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function getSolidFillColor(node) {
  if (!node.fills || node.fills === figma.mixed || node.fills.length === 0) {
    return { r: 1, g: 1, b: 1, a: 1 };
  }

  const fill = node.fills.find((item) => item.type === "SOLID" && item.visible !== false);
  if (!fill) {
    return { r: 1, g: 1, b: 1, a: 1 };
  }

  return {
    r: fill.color.r,
    g: fill.color.g,
    b: fill.color.b,
    a: typeof fill.opacity === "number" ? fill.opacity : 1,
  };
}

function getTextGradient(node) {
  if (!node.fills || node.fills === figma.mixed || node.fills.length === 0) {
    return null;
  }

  const fill = node.fills.find((item) =>
    item.visible !== false &&
    (item.type === "GRADIENT_LINEAR" || item.type === "GRADIENT_RADIAL" || item.type === "GRADIENT_ANGULAR" || item.type === "GRADIENT_DIAMOND") &&
    item.gradientStops &&
    item.gradientStops.length > 0
  );
  if (!fill) {
    return null;
  }

  const stops = fill.gradientStops.slice().sort((a, b) => a.position - b.position);
  const first = gradientStopToColor(stops[0], fill.opacity);
  const last = gradientStopToColor(stops[stops.length - 1], fill.opacity);
  const direction = getGradientDirection(fill);

  if (direction === "horizontal") {
    return { topLeft: first, bottomLeft: first, topRight: last, bottomRight: last };
  }

  if (direction === "diagonal-down") {
    return { topLeft: first, topRight: first, bottomLeft: first, bottomRight: last };
  }

  if (direction === "diagonal-up") {
    return { bottomLeft: first, topLeft: first, bottomRight: last, topRight: last };
  }

  return { topLeft: first, topRight: first, bottomLeft: last, bottomRight: last };
}

function getGradientDirection(fill) {
  const handles = fill.gradientHandlePositions;
  if (handles && handles.length >= 2) {
    const dx = handles[1].x - handles[0].x;
    const dy = handles[1].y - handles[0].y;
    if (Math.abs(dx) > Math.abs(dy) * 1.2) return "horizontal";
    if (Math.abs(dx) > Math.abs(dy) * 0.6) return dy >= 0 ? "diagonal-down" : "diagonal-up";
  }

  return "vertical";
}

function gradientStopToColor(stop, paintOpacity) {
  const opacity = typeof paintOpacity === "number" ? paintOpacity : 1;
  return {
    r: stop.color.r,
    g: stop.color.g,
    b: stop.color.b,
    a: stop.color.a * opacity,
  };
}

function getSolidStrokeColor(node) {
  if (!node.strokes || node.strokes === figma.mixed || node.strokes.length === 0) {
    return null;
  }

  const stroke = node.strokes.find((item) => item.type === "SOLID" && item.visible !== false);
  if (!stroke) {
    return null;
  }

  return {
    r: stroke.color.r,
    g: stroke.color.g,
    b: stroke.color.b,
    a: typeof stroke.opacity === "number" ? stroke.opacity : 1,
  };
}

function getStrokeWeight(node) {
  const value = node.strokeWeight;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function getDropShadow(node) {
  if (!node.effects || node.effects === figma.mixed || node.effects.length === 0) {
    return null;
  }

  const effect = node.effects.find((item) => item.type === "DROP_SHADOW" && item.visible !== false);
  if (!effect) {
    return null;
  }

  return {
    color: {
      r: effect.color.r,
      g: effect.color.g,
      b: effect.color.b,
      a: effect.color.a,
    },
    offsetX: normalizeNumber(effect.offset && effect.offset.x, 0),
    offsetY: normalizeNumber(effect.offset && effect.offset.y, 0),
    blur: normalizeNumber(effect.radius, 0),
  };
}

function shouldEnableWordWrap(node) {
  // Figma auto-width text should stay single-line in Unity. Fixed-width text boxes
  // are the only case where TMP word wrapping should be enabled.
  if (node.characters && String(node.characters).includes("\n")) {
    return true;
  }

  return node.textAutoResize === "HEIGHT";
}

function getFontName(node) {
  if (!node.fontName || node.fontName === figma.mixed) {
    return "";
  }

  const family = node.fontName.family || "";
  const style = node.fontName.style || "";
  return `${family} ${style}`.trim();
}

function hasVisibleChildren(node) {
  return hasExportableChildren(node, false);
}

function hasExportableChildren(node, includeHidden) {
  // Boolean operands are construction geometry. Export the rendered result as one sprite.
  if (node.type === "BOOLEAN_OPERATION") return false;
  return "children" in node && node.children.some((child) => (includeHidden || child.visible !== false || isStateLayerName(child.name)) && getBounds(child));
}

function isStateLayerName(name) {
  return hasLayerPrefix(name, "state");
}

function hasLayerPrefix(name, prefix) {
  const normalized = String(name || "").trim().toLowerCase();
  return normalized === prefix ||
    normalized.startsWith(`${prefix}_`) ||
    normalized.startsWith(`${prefix}-`) ||
    normalized.startsWith(`${prefix}/`);
}

function inspectStructure() {
  const selection = figma.currentPage.selection;
  if (selection.length === 0) {
    figma.ui.postMessage({ type: "error", message: "请先选中一个 Frame、组件或图层。" });
    return;
  }

  const nodes = [];
  for (const selected of selection) {
    collectStructureNodes(selected, nodes);
  }

  const menus = nodes.filter((node) => hasLayerPrefix(node.name, "menu"));
  const tabs = nodes.filter((node) => hasLayerPrefix(node.name, "tab"));
  const states = nodes.filter((node) => hasLayerPrefix(node.name, "state"));
  const buttons = nodes.filter((node) => hasLayerPrefix(node.name, "btn"));
  const hiddenStates = states.filter((node) => node.visible === false);
  const warnings = [];
  const menuDetails = [];

  for (const menu of menus) {
    const menuTabs = getDirectChildren(menu).filter((child) => hasLayerPrefix(child.name, "tab"));
    if (menuTabs.length === 0) {
      warnings.push(`${menu.name} 下面没有 tab_ 子项`);
    }

    menuDetails.push({
      name: menu.name,
      tabCount: menuTabs.length,
    });
  }

  for (const tab of tabs) {
    const children = getDirectChildren(tab);
    const normal = children.find((child) => stateKey(child.name) === "normal");
    const selected = children.find((child) => stateKey(child.name) === "selected");
    if (!normal) {
      warnings.push(`${tab.name} 缺少 state_normal`);
    }
    if (!selected) {
      warnings.push(`${tab.name} 缺少 state_selected`);
    }

    const parent = findParentInSelection(selection, tab);
    if (parent && !hasLayerPrefix(parent.name, "menu")) {
      warnings.push(`${tab.name} 不在 menu_ 下面，会按普通按钮导出`);
    }
  }

  figma.ui.postMessage({
    type: "structure-report",
    summary: {
      menuCount: menus.length,
      tabCount: tabs.length,
      stateCount: states.length,
      hiddenStateCount: hiddenStates.length,
      buttonCount: buttons.length,
      warningCount: warnings.length,
    },
    warnings,
    menus: menuDetails,
  });
}

function renameSelectedLayers(kind) {
  const selection = figma.currentPage.selection;
  if (selection.length === 0) {
    figma.ui.postMessage({ type: "error", message: "请先选中要命名的图层。" });
    return;
  }

  let changed = 0;
  for (const node of selection) {
    const base = layerKeyFromName(node.name);
    if (kind === "menu") {
      node.name = `menu_${base}`;
    } else if (kind === "tab") {
      node.name = `tab_${base}`;
    } else if (kind === "btn") {
      node.name = `btn_${base}`;
    } else if (kind === "state-normal") {
      node.name = "state_normal";
    } else if (kind === "state-selected") {
      node.name = "state_selected";
    } else {
      continue;
    }
    changed++;
  }

  figma.notify(`已重命名 ${changed} 个图层`);
  figma.ui.postMessage({
    type: "rename-done",
    message: `已重命名 ${changed} 个图层。`,
  });
}

async function createMenuTemplate() {
  await figma.loadFontAsync({ family: "Inter", style: "Regular" });
  await figma.loadFontAsync({ family: "Inter", style: "Bold" });

  const labels = ["home", "shop", "pet", "rank", "event"];
  const frame = figma.createFrame();
  frame.name = "menu_main";
  frame.resize(360, 82);
  frame.fills = [{ type: "SOLID", color: { r: 0.18, g: 0.14, b: 0.31 } }];
  frame.x = figma.viewport.center.x - frame.width / 2;
  frame.y = figma.viewport.center.y - frame.height / 2;

  const tabWidth = frame.width / labels.length;
  labels.forEach((key, index) => {
    const tab = figma.createFrame();
    tab.name = `tab_${key}`;
    tab.resize(tabWidth, 82);
    tab.x = index * tabWidth;
    tab.y = 0;
    tab.fills = [];
    frame.appendChild(tab);

    const normal = createTemplateState("state_normal", tabWidth, 82, false, key, index !== 0);
    const selected = createTemplateState("state_selected", tabWidth, 82, true, key, index === 0);
    tab.appendChild(normal);
    tab.appendChild(selected);
  });

  figma.currentPage.appendChild(frame);
  figma.currentPage.selection = [frame];
  figma.viewport.scrollAndZoomIntoView([frame]);
  figma.notify("已生成 menu_main 模板");
  figma.ui.postMessage({
    type: "rename-done",
    message: "已生成标准 menu_/tab_/state_ 模板。",
  });
}

function createTemplateState(name, width, height, selected, key, visible) {
  const state = figma.createFrame();
  state.name = name;
  state.resize(width, height);
  state.visible = visible;
  state.fills = [];

  const bg = figma.createRectangle();
  bg.name = selected ? "selected_bg" : "normal_bg";
  bg.resize(width - 8, height - 10);
  bg.x = 4;
  bg.y = selected ? 4 : 10;
  bg.cornerRadius = selected ? 14 : 8;
  bg.fills = [{
    type: "SOLID",
    color: selected ? { r: 1, g: 0.78, b: 0.16 } : { r: 0.46, g: 0.29, b: 0.9 },
  }];
  state.appendChild(bg);

  const icon = figma.createEllipse();
  icon.name = "icon";
  icon.resize(28, 28);
  icon.x = (width - 28) / 2;
  icon.y = selected ? 14 : 18;
  icon.fills = [{
    type: "SOLID",
    color: selected ? { r: 1, g: 0.55, b: 0.05 } : { r: 1, g: 0.72, b: 0.12 },
  }];
  state.appendChild(icon);

  const label = figma.createText();
  label.name = "label";
  label.fontName = { family: "Inter", style: selected ? "Bold" : "Regular" };
  label.characters = key[0].toUpperCase() + key.slice(1);
  label.fontSize = 13;
  label.textAlignHorizontal = "CENTER";
  label.resize(width, 20);
  label.x = 0;
  label.y = selected ? 48 : 52;
  label.fills = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }];
  state.appendChild(label);

  return state;
}

function collectStructureNodes(node, nodes) {
  nodes.push(node);
  if (!("children" in node)) return;
  for (const child of node.children) {
    collectStructureNodes(child, nodes);
  }
}

function getDirectChildren(node) {
  return "children" in node ? Array.from(node.children) : [];
}

function findParentInSelection(selection, target) {
  for (const root of selection) {
    const parent = findParentRecursive(root, target);
    if (parent) return parent;
  }
  return null;
}

function findParentRecursive(parent, target) {
  if (!("children" in parent)) return null;
  for (const child of parent.children) {
    if (child.id === target.id) return parent;
    const found = findParentRecursive(child, target);
    if (found) return found;
  }
  return null;
}

function stateKey(name) {
  return hasLayerPrefix(name, "state") ? keyFromPrefixedName(name, "state") : "";
}

function layerKeyFromName(name) {
  let value = String(name || "item").trim();
  for (const prefix of ["menu", "tab", "state", "btn"]) {
    if (hasLayerPrefix(value, prefix)) {
      value = keyFromPrefixedName(value, prefix);
      break;
    }
  }

  return sanitizeLayerKey(value);
}

function keyFromPrefixedName(name, prefix) {
  const value = String(name || "").trim();
  for (const marker of [`${prefix}_`, `${prefix}-`, `${prefix}/`]) {
    if (value.toLowerCase().startsWith(marker)) {
      return sanitizeLayerKey(value.slice(marker.length));
    }
  }
  return sanitizeLayerKey(value);
}

function sanitizeLayerKey(value) {
  const text = String(value || "item").trim().toLowerCase();
  return text.replace(/[^0-9a-z\u4e00-\u9fa5]+/g, "_").replace(/^_+|_+$/g, "") || "item";
}

function getBounds(node) {
  const box = node.absoluteBoundingBox;
  if (box && box.width > 0 && box.height > 0) return box;
  // Horizontal/vertical strokes can have a zero-size geometric axis.
  const rendered = node.absoluteRenderBounds;
  if (rendered && rendered.width > 0 && rendered.height > 0) return rendered;

  if ("absoluteTransform" in node && "width" in node && "height" in node) {
    return {
      x: node.absoluteTransform[0][2],
      y: node.absoluteTransform[1][2],
      width: node.width,
      height: node.height,
    };
  }

  return null;
}

function unionBounds(boundsList) {
  if (boundsList.length === 0) return null;
  const minX = Math.min(...boundsList.map((bounds) => bounds.x));
  const minY = Math.min(...boundsList.map((bounds) => bounds.y));
  const maxX = Math.max(...boundsList.map((bounds) => bounds.x + bounds.width));
  const maxY = Math.max(...boundsList.map((bounds) => bounds.y + bounds.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function getDefaultRootName(selection) {
  return selection.length === 1 ? selection[0].name : "FigmaSelection";
}

function stableNodeId(node) {
  return String(node.id);
}

function getPrefabUrl(bridgeUrl) {
  return bridgeUrl.replace(/\/export$/, "/prefab");
}

function quoteArg(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

function sanitizeName(value) {
  const text = String(value || "FigmaPrefab").trim();
  return text.replace(/[\\/:*?"<>|\[\]]/g, "_") || "FigmaPrefab";
}

function uint8ToBase64(bytes) {
  if (typeof figma.base64Encode === "function") return figma.base64Encode(bytes);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }

  return btoa(binary);
}
