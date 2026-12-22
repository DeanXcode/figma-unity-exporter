# Codex Figma Unity Exporter

Export selected Figma UI layers to Unity UI prefabs. The Windows bridge writes assets directly into a Unity project; the Figma plugin also creates a PNG sprite for each exported visual leaf and supports TextMeshPro text, anchors, menu/state helpers, and export reports.

[中文使用说明](README.zh-CN.md)

## Requirements

- Windows (the included bridge and release package target `win-x64`).
- .NET 8 SDK to build the bridge from source, or use the packaged bridge executable.
- A Unity project with a `Packages/manifest.json` and `Assets/` folder.
- TextMeshPro available in the Unity project for exported text.
- Figma desktop or web with permission to import a development plugin.

## Install

### Build the bridge from source

From the repository root, publish a self-contained Windows executable:

```powershell
dotnet publish .\bridge\FigmaUnityBridge.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o .\bridge\publish-self-contained
```

Alternatively, create a release zip (it publishes the bridge and stages the plugin and Unity scripts):

```powershell
.\scripts\package-release.ps1 -Version v0.1.0
```

The zip is written under `artifacts/`. Extract it before following the steps below.

### Import the Figma plugin

1. Open Figma and choose **Plugins → Development → Import plugin from manifest**.
2. Select `figma-plugin/manifest.json` from this repository or extracted release.
3. Run **Codex Unity Exporter** from Figma's development plugins.

### Install Unity helper scripts

Copy both folders into the root of the Unity project and keep their `.meta` files:

```text
unity/Assets/Editor
unity/Assets/FigmaUnityExport
```

Unity imports the scripts when it next refreshes. Resolve any missing TextMeshPro dependency in the project before exporting text.

## Start the local bridge

Double-click `start-bridge.bat` in the repository or release folder, or launch the published `FigmaUnityBridge.exe` without arguments. Keep it running during export.

1. Open the Figma plugin. It checks Unity Editor logs, Unity Hub's project list and the bridge working directory for recent projects. A Unity lock file marks a suggested project. Check the full path, especially for projects with identical names.
2. Select the project or paste its absolute local path into **Unity 工程**. The root must contain `Assets/` and either `ProjectSettings/ProjectVersion.txt` or `Packages/manifest.json`. Click **保存** to validate and remember it in Figma on this device.
3. To switch projects, select another path and save again. Click **重新检测** after starting the bridge or opening a new project. A missing saved path requires a new selection.

The default address is `http://localhost:17890/export`. In plugin mode, `GET /projects` lists candidates. The plugin sends the URL-encoded absolute path in the `X-Unity-Project` header for validation and export. Each request uses its own path. `GET /health` checks connectivity even before selection.

To pin a project for other clients, use `start-bridge.bat "D:\Projects\MyUnityGame"` or `FigmaUnityBridge.exe --project "D:\Projects\MyUnityGame"`. Restart without a path to enable selection in Figma.

Optional Windows logon task for plugin mode:

```powershell
.\bridge\FigmaUnityBridge.exe --install-startup
.\bridge\FigmaUnityBridge.exe --uninstall-startup
```

For a source build, use the executable under `bridge/publish-self-contained/`.

## Export a UI prefab

1. Select a Frame, component, or layer in Figma. For a whole screen, select its top-level Frame.
2. Open **Advanced settings** if you want to change the prefab name, destination folder, font strategy, TMP font GUID, or bridge URL.
3. Click **Export selected content**. The plugin sends the selected hierarchy to the local bridge.
4. In Unity, wait for assets to refresh. The output is placed under the selected destination (default `Assets/FigmaUnityExport`) in a folder named from the prefab plus a source identifier. The folder contains the `.prefab`, `Sprites/`, and export report/manifest files.

Re-exporting the same frame updates its folder. Single frames with the same name on one page are distinguished by node ID. Older manifests have no ID, so export the original frame first after upgrading. Back up manual edits before exporting. The bridge rewrites the prefab and report and replaces the generated sprite folder when images change.

- By default, images are cropped to the selected frame and any clipping ancestors. Fully outside nodes are skipped. Groups retain their hierarchy and partially visible text keeps its editable TMP layout. To keep off-canvas assets, choose **高级设置 → 越界资源 → 保留原始范围**.
- Within one prefab, layers with identical PNG bytes share one transfer, file and sprite GUID. Layers keep their own transforms. Different images with the same name stay separate. Unchanged images retain their existing GUIDs.
- Boolean operations export as rendered shapes. Unexpected 1×1 exports are retried with full bounds and flagged by name and ID in the report.

## Figma naming and interaction helpers

- `btn_...` layers receive a Unity UGUI `Button` component.
- `menu_...` nodes are treated as menu switcher owners when they contain direct `tab_...` children.
- `tab_...` layers receive a Button and are included in a parent menu when directly nested under `menu_...`.
- `state_...` children are state layers. A `FigmaStateSwitcher` is generated on their parent when it has direct state children.
- A tab can have direct `state_normal` and `state_selected` children. The selected visual is chosen from the initially visible `state_selected`, or the first tab if none is visible.
- Use the plugin's naming buttons to add prefixes to the selected Figma layer. **Generate menu template** creates a sample menu/tab structure.
- **Inspect structure** reports naming and menu/state issues before export; it does not change the selection.

At runtime, `FigmaMenuSwitcher.SetSelected(key)` selects a tab and toggles its normal/selected layers. `FigmaStateSwitcher.SetOnly(key)` activates one state, and `SetVisible(key, visible)` changes an individual state. Keys are derived from names after the prefix (for example, `tab_settings` becomes `settings`).

## Export behavior and fonts

- Text layers become `TextMeshProUGUI`; Figma horizontal/vertical alignment and layout constraints are mapped to Unity fields.
- Auto-width text disables TMP word wrapping. Fixed-width auto-height text and explicit line breaks enable wrapping.
- Visual leaf layers export as PNG sprites and Unity `Image` components. Containers with exportable children remain hierarchy nodes.
- The default font strategy uses the configured TMP FontAsset GUID (the plugin's default GUID is `ea525a267c9e3a042837ad4847a1ea09`). Set this to a font asset in your Unity project if needed.
- **Match/generate from Figma fonts** reuses matching `*SDF.asset` files when available, searches project/system font files, and creates font generation tasks for the included Unity editor helper. Inspect the export report for font warnings/tasks.
- Repeated text styles can reuse generated TMP outline/shadow material presets.

## Troubleshooting

- **Bridge not connected:** start the updated executable and check that the plugin URL matches the bridge prefix. Default port is `17890`.
- **Prefab export fails:** confirm the Unity project path is correct and writable, and that the destination is inside `Assets/`.
- **Text has a missing font:** install/enable TextMeshPro and use a valid TMP FontAsset GUID, or choose the Figma font strategy and process generated font tasks in Unity.
- **Menu has no tabs:** make sure `tab_` nodes are direct children of a `menu_` node. Use **Inspect structure** and read the generated report.
- **Unity cannot resolve generated helper components:** copy the Unity helper folders with their `.meta` files before importing the prefab.

## Current limits

- Unity UI Prefab is the only implemented export target. The exporter abstraction does not mean Godot or Unreal export is available.
- Visual leaf layers are rasterized to PNG; editable vector shapes are not recreated as native Unity graphics.
- Nine-slice metadata, particles, Spine, complex script bindings, and dynamically loaded resources need project-specific mapping.

## Repository layout

- `figma-plugin/`: Figma plugin source and manifest.
- `bridge/`: local .NET HTTP bridge and Unity prefab exporter.
- `unity/Assets/`: runtime/editor helper scripts and stable `.meta` GUIDs.
- `scripts/package-release.ps1`: Windows release packaging script.
