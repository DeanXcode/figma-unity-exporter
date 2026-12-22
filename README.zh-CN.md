# Codex Figma Unity 导出工具

将 Figma 中选中的 UI 图层导出为 Unity UI Prefab。Windows Bridge 会把资源直接写入 Unity 工程；Figma 插件还会为可视叶子图层生成 PNG Sprite，并支持 TextMeshPro 文本、锚点、菜单/状态切换辅助组件和导出报告。

[English usage guide](README.md)

## 环境要求

- Windows（随附的 Bridge 和发布包面向 `win-x64`）。
- 从源码构建 Bridge 需要 .NET 8 SDK；也可以使用发布包内的 Bridge 可执行文件。
- Unity 工程应包含 `Packages/manifest.json` 和 `Assets/` 目录。
- 导出文本需要在 Unity 工程中安装/启用 TextMeshPro。
- Figma 桌面版或网页版，并允许导入开发插件。

## 安装

### 从源码构建 Bridge

在仓库根目录运行：

```powershell
dotnet publish .\bridge\FigmaUnityBridge.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o .\bridge\publish-self-contained
```

也可以生成发布压缩包（脚本会发布 Bridge 并打包插件和 Unity 脚本）：

```powershell
.\scripts\package-release.ps1 -Version v0.1.0
```

压缩包位于 `artifacts/`，解压后按下列步骤安装。

### 导入 Figma 插件

1. 打开 Figma，选择 **Plugins → Development → Import plugin from manifest**（插件 → 开发 → 从 manifest 导入插件）。
2. 选择本仓库或已解压发布包中的 `figma-plugin/manifest.json`。
3. 在 Figma 的开发插件中运行 **Codex Unity Exporter**。

### 安装 Unity 辅助脚本

将下面两个目录复制到 Unity 工程根目录，并保留随附的 `.meta` 文件：

```text
unity/Assets/Editor
unity/Assets/FigmaUnityExport
```

Unity 刷新资源后会导入脚本。导出文本前，请先在工程中安装/启用 TextMeshPro 并解决缺失依赖。

## 启动本地 Bridge

双击仓库或解压目录中的 `start-bridge.bat`，也可以直接双击发布好的 `FigmaUnityBridge.exe`。启动时无需输入路径，导出期间请保持 Bridge 运行。

1. 打开 Figma 插件。Bridge 会从 Unity 编辑器日志、Unity Hub 工程列表和启动工作目录中查找工程。有 Unity 锁文件的工程会标为「推荐」，同名工程请核对完整路径。
2. 在插件首页的 **Unity 工程** 中选择工程，或粘贴本机工程根目录的绝对路径。目录中需有 `Assets/`，还需有 `ProjectSettings/ProjectVersion.txt` 或 `Packages/manifest.json`。点击**保存**，验证通过后插件会在本机记住路径。
3. 切换工程时，重新选择并保存即可。若先开了插件再启动 Bridge，或刚打开新的 Unity 工程，点击**重新检测**。已保存的路径失效时需重新选择。

默认地址为 `http://localhost:17890/export`。插件从 `GET /projects` 获取候选列表，验证和导出时通过 `X-Unity-Project` 请求头传入 URL 编码的绝对路径。每次请求独立指定工程。未配置工程时仍可通过 `GET /health` 检测连接。

如需固定工程，可以运行 `start-bridge.bat "D:\Projects\MyUnityGame"` 或 `FigmaUnityBridge.exe --project "D:\Projects\MyUnityGame"`。不带路径重启即可恢复插件内选择。

可选的 Windows 登录自启任务（插件内选择工程）：

```powershell
.\bridge\FigmaUnityBridge.exe --install-startup
.\bridge\FigmaUnityBridge.exe --uninstall-startup
```

从源码发布时，请使用 `bridge/publish-self-contained/` 下的可执行文件。

## 导出 UI Prefab

1. 在 Figma 中选择 Frame、组件或图层。要导出整个界面，请选择顶层 Frame。
2. 如需自定义 Prefab 名称、导出目录、字体策略、TMP 字体 GUID 或 Bridge 地址，先打开**高级设置**。
3. 点击**导出选中内容**。插件会把选中节点层级发送到本机 Bridge。
4. 等待 Unity 刷新资源。导出内容写入指定目录（默认 `Assets/FigmaUnityExport`）下按 Prefab 名称和源标识创建的文件夹，其中包含 `.prefab`、`Sprites/` 以及导出报告/清单。

再次导出同一 Frame 会更新原文件夹。同页同名的不同 Frame 按节点 ID 区分。旧版清单未记录 ID，升级后第一次导出会沿用旧目录，请先选择原 Frame。导出时会重写 Prefab 和报告，图片有变化时也会替换 `Sprites/`，请先备份手动修改的内容。

- 默认按选中 Frame 的矩形边界和启用了「剪裁内容」的父级范围裁切越界图片，跳过完全在范围外的节点。普通分组保留层级，部分越界的文本保留可编辑的 TMP 布局。需要保留画板外素材时，选择 **高级设置 → 越界资源 → 保留原始范围**。
- 同一 Prefab 内，PNG 字节完全相同的图层只传输和保存一份图片，各自的层级、位置和尺寸独立。同名但内容不同的图片分别保留。再次导出时按内容沿用已有 Sprite 的 GUID。
- 布尔运算（如 Union）按合成结果导出。图层意外导出为 1×1 时，插件按完整边界重试并在报告中标出图层名和 ID。

## Figma 命名与交互辅助功能

- `btn_...` 图层会添加 Unity UGUI `Button` 组件。
- 带有直接 `tab_...` 子节点的 `menu_...` 节点会作为菜单切换器的宿主。
- `tab_...` 图层会添加 Button；当它直接位于 `menu_...` 下时，也会被菜单切换器识别。
- `state_...` 是状态图层。某节点有直接状态子节点时，会在该节点上生成 `FigmaStateSwitcher`。
- Tab 可包含直接子节点 `state_normal` 和 `state_selected`。默认选中初始可见的 `state_selected`；如果没有，则选择第一个 Tab。
- 使用插件中的命名按钮为选中图层添加前缀。**生成菜单模板**会创建示例菜单/Tab 结构。
- **检查结构**会报告命名及菜单/状态结构问题，不会修改当前选区。

运行时可调用 `FigmaMenuSwitcher.SetSelected(key)` 选中 Tab 并切换普通/选中图层；`FigmaStateSwitcher.SetOnly(key)` 只激活一个状态，`SetVisible(key, visible)` 切换单个状态。Key 取自前缀后的名称，例如 `tab_settings` 对应 `settings`。

## 导出行为与字体

- 文本图层导出为 `TextMeshProUGUI`；Figma 水平/垂直对齐和布局约束会映射到 Unity 对应字段。
- 自动宽度文本会关闭 TMP 自动换行；固定宽度自动高度文本及包含显式换行的文本会启用换行。
- 可视叶子图层会栅格化为 PNG Sprite 和 Unity `Image`。含有可导出子节点的容器会保留为层级节点。
- 默认字体策略使用配置的 TMP FontAsset GUID（默认 `ea525a267c9e3a042837ad4847a1ea09`）。如有需要，请改为 Unity 工程中的字体资源 GUID。
- **按 Figma 字体匹配/生成**会优先复用匹配的 `*SDF.asset`，然后搜索工程/系统字体文件，并为随附的 Unity Editor 辅助工具创建字体生成任务。请查看导出报告中的字体警告和任务。
- 相同文本样式可复用生成的 TMP 描边/阴影材质预设。

## 常见问题

- **Bridge 未连接：**双击新版启动脚本，确认插件地址与 Bridge 监听地址一致。默认端口为 `17890`。
- **Prefab 导出失败：**检查 Unity 工程路径是否正确且可写，并确认导出目录位于 `Assets/` 内。
- **文本缺少字体：**安装/启用 TextMeshPro 并填写有效 TMP FontAsset GUID；也可选择 Figma 字体策略，并在 Unity 中处理生成任务。
- **菜单没有 Tab：**确认 `tab_` 节点是 `menu_` 的直接子节点。使用**检查结构**并查看生成的报告。
- **Unity 无法解析生成的辅助组件：**导入 Prefab 前，先复制 Unity 辅助脚本目录及其 `.meta` 文件。

## 当前限制

- 目前只实现 Unity UI Prefab 导出。存在导出器抽象不代表 Godot 或 Unreal 导出已实现。
- 可视叶子图层会栅格化为 PNG，不会还原为可编辑的 Unity 原生矢量图形。
- 九宫格元数据、粒子、Spine、复杂脚本绑定和动态加载资源仍需按项目定制映射。

## 仓库目录

- `figma-plugin/`：Figma 插件源码和 manifest。
- `bridge/`：本地 .NET HTTP Bridge 和 Unity Prefab 导出器。
- `unity/Assets/`：运行时/编辑器辅助脚本及稳定的 `.meta` GUID。
- `scripts/package-release.ps1`：Windows 发布打包脚本。
