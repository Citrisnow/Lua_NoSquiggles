# NoSquiggles

隐藏 `lua-language-server` 在编辑器中产生的黄色警告波浪线（warning）和蓝色提示线（information / hint），让 Lua 代码编辑界面干净无干扰。

- 兼容 VS Code 1.80+
- 只修改 Lua 诊断设置，不改动任何用户源码
- 关闭插件时精确还原用户原有设置

## 工作原理

LuaLS 的 `Lua.diagnostics.severity` 只接受 `Error` / `Warning` / `Information` / `Hint`（可带 `!`），**没有 `Off`**，见 [settings 文档](https://luals.github.io/wiki/settings/#diagnosticsseverity)。因此真正能隐藏诊断的是 [`Lua.diagnostics.disable`](https://luals.github.io/wiki/settings/#diagnosticsdisable) 诊断黑名单。

本插件按 LuaLS 官方默认等级表，把对应等级的诊断代码写入 `Lua.diagnostics.disable`：

| 级别 | 隐藏内容 | 代码数量 |
| --- | --- | --- |
| `onlyWarning` | 黄色 warning 波浪线 | 49 |
| `onlyHint` | 蓝色 info / hint 提示线 | 13 |
| `both` | 以上全部 | 62 |

LuaLS 默认等级表中没有任何诊断是 `Error`，语法错误（syntax error）也不受 `diagnostics.disable` 影响，所以红色错误提示会保留。

配置写入位置：

- 打开工作区时 → 写入工作区 `.vscode/settings.json`（`ConfigurationTarget.Workspace`）
- 未打开工作区时 → 写入用户 `settings.json`（`ConfigurationTarget.Global`）

首次启用前会把原始 `Lua.diagnostics.disable` 保存到 `workspaceState`，执行 `Toggle` 关闭或停用插件时原样还原（原本没有该设置则删除）。

## 配置项

| 配置 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `nosquiggles.autoEnable` | boolean | `true` | 插件激活时自动应用过滤 |
| `nosquiggles.level` | `onlyWarning` / `onlyHint` / `both` | `both` | 要隐藏的诊断级别 |
| `nosquiggles.showStatusBar` | boolean | `true` | 状态栏显示当前启用状态 |

在 `settings.json` 中的示例：

```json
{
  "nosquiggles.autoEnable": true,
  "nosquiggles.level": "both",
  "nosquiggles.showStatusBar": true
}
```

## 命令

命令面板（`Ctrl+Shift+P` / `Cmd+Shift+P`）输入 **`NoSquiggles: Toggle`**，可在启用 / 禁用之间切换。状态栏项也可点击切换。

每次切换或修改配置后会询问是否重新加载窗口；语言服务器通常会自动响应 `didChangeConfiguration`，重载只是保证完全生效的可选操作。

## 项目结构

```text
NoSquiggles/
├── .vscode/
│   ├── launch.json          # F5 启动 Extension Development Host
│   └── tasks.json           # 编译监视任务
├── .vscodeignore            # 打包时排除的文件
├── package.json             # 插件清单、命令、配置项
├── tsconfig.json
├── README.md
└── src/
    └── extension.ts         # 激活逻辑、配置读写、Toggle、状态栏
```

## 本地调试（F5）

1. 安装依赖：

   ```bash
   npm install
   ```

2. 确保已安装 Node.js（建议 18+）与 VS Code 1.80+。

3. 在 VS Code 中打开本项目根目录，按 `F5`（或运行菜单 **Run → Start Debugging**，配置名为 `Run Extension`）。

4. 会启动一个 **Extension Development Host** 窗口，并在启动前自动执行 `npm run watch` 编译 TypeScript。

5. 在调试窗口中打开任意含 Lua 文件的项目，观察波浪线是否消失；命令面板执行 `NoSquiggles: Toggle` 测试切换。

6. 修改 `src/extension.ts` 后，`watch` 任务会自动重新编译；在调试窗口按 `Ctrl+R`（`Cmd+R`）重新加载扩展宿主即可看到新代码。

调试配置见 `.vscode/launch.json`，编译任务见 `.vscode/tasks.json`。

## 打包与发布

打包前先编译：

```bash
npm run compile
```

生成 `.vsix`：

```bash
npm run package
# 等价于 npx vsce package
```

发布到 Visual Studio Marketplace：

```bash
npm run publish
# 等价于 npx vsce publish
```

发布前需要：

1. 在 [Azure DevOps](https://dev.azure.com/) 创建 Personal Access Token，并使用 `vsce login <publisher>` 登录。
2. 把 `package.json` 中的 `publisher` 改成你自己的 Marketplace 发布者 ID。
3. 首次发布建议先 `npm run package` 本地安装 `.vsix` 验证。

本地安装测试：

```bash
code --install-extension nosquiggles-0.1.0.vsix
```

## 参考文档

- [VS Code Extension API](https://code.visualstudio.com/api)
- [workspace.getConfiguration](https://code.visualstudio.com/api/references/vscode-api#workspace.getConfiguration)
- [WorkspaceConfiguration.update](https://code.visualstudio.com/api/references/vscode-api#WorkspaceConfiguration.update)
- [commands.registerCommand](https://code.visualstudio.com/api/references/vscode-api#commands.registerCommand)
- [window.createStatusBarItem](https://code.visualstudio.com/api/references/vscode-api#window.createStatusBarItem)
- [LuaLS Settings](https://luals.github.io/wiki/settings/)
