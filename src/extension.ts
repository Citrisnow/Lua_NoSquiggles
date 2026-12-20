import * as vscode from 'vscode';

/**
 * NoSquiggles
 * -----------
 * 隐藏 lua-language-server 产生的黄色警告(warning)和蓝色提示(info/hint)波浪线。
 *
 * 实现原理：lua-language-server 的 `Lua.diagnostics.severity` 只有
 * Error / Warning / Information / Hint 四个等级，没有 "Off"，所以不能靠它隐藏诊断。
 * 真正能隐藏诊断的是 `Lua.diagnostics.disable`（诊断代码黑名单），
 * 详见 https://luals.github.io/wiki/settings/#diagnosticsdisable
 *
 * 我们使用 LuaLS 官方默认等级表（https://luals.github.io/wiki/settings/#diagnosticsseverity）
 * 选出需要隐藏的代码写入该黑名单；关闭插件时把原始值完整还原，绝不修改用户源码。
 */

/** 本插件的配置段前缀（对应 package.json 中的 nosquiggles.*）。 */
const CONFIG_SECTION = 'nosquiggles';
/** lua-language-server 的诊断黑名单设置项。 */
const LUA_DISABLE_KEY = 'Lua.diagnostics.disable';
/** 切换命令 ID（与 package.json contributes.commands 保持一致）。 */
const COMMAND_TOGGLE = 'nosquiggles.toggle';
/** 在 workspaceState 中保存的状态键（每个工作区独立）。 */
const STATE_KEY = 'nosquiggles.state';

/** 用户可选择的隐藏级别。 */
type Level = 'onlyWarning' | 'onlyHint' | 'both';

/** 需要保存的运行时状态：是否启用 + 首次启用前的原始黑名单。 */
interface StoredState {
  active: boolean;
  /** null 表示用户原本没有设置过 Lua.diagnostics.disable。 */
  originalDisable: string[] | null;
}

/**
 * LuaLS 默认等级为 Warning 的诊断代码（黄色波浪线）。
 * 来源：https://luals.github.io/wiki/settings/#diagnosticsseverity
 */
const WARNING_CODES: readonly string[] = [
  'ambiguity-1',
  'assign-type-mismatch',
  'await-in-sync',
  'cast-local-type',
  'cast-type-mismatch',
  'circle-doc-class',
  'close-non-object',
  'codestyle-check',
  'count-down-loop',
  'deprecated',
  'different-requires',
  'discard-returns',
  'doc-field-no-class',
  'duplicate-doc-alias',
  'duplicate-doc-field',
  'duplicate-doc-param',
  'duplicate-index',
  'duplicate-set-field',
  'global-element',
  'global-in-nil-env',
  'incomplete-signature-doc',
  'inject-field',
  'invisible',
  'missing-fields',
  'missing-global-doc',
  'missing-local-export-doc',
  'missing-parameter',
  'missing-return',
  'missing-return-value',
  'name-style-check',
  'need-check-nil',
  'newfield-call',
  'newline-call',
  'no-unknown',
  'not-yieldable',
  'param-type-mismatch',
  'redundant-parameter',
  'redundant-return-value',
  'redundant-value',
  'return-type-mismatch',
  'unbalanced-assignments',
  'undefined-doc-class',
  'undefined-doc-name',
  'undefined-doc-param',
  'undefined-field',
  'undefined-global',
  'unknown-cast-variable',
  'unknown-diag-code',
  'unknown-operator',
];

/**
 * LuaLS 默认等级为 Information 的诊断代码（蓝色提示）。
 * 来源：https://luals.github.io/wiki/settings/#diagnosticsseverity
 */
const INFORMATION_CODES: readonly string[] = [
  'lowercase-global',
  'spell-check',
  'undefined-env-child',
];

/**
 * LuaLS 默认等级为 Hint 的诊断代码（蓝色/淡化提示）。
 * 来源：https://luals.github.io/wiki/settings/#diagnosticsseverity
 */
const HINT_CODES: readonly string[] = [
  'code-after-break',
  'empty-block',
  'redefined-local',
  'redundant-return',
  'trailing-space',
  'unreachable-code',
  'unused-function',
  'unused-label',
  'unused-local',
  'unused-vararg',
];

/** 当前是否处于"已隐藏"状态。 */
let active = false;
/** 状态栏项，显示当前状态并可点击切换。 */
let statusBarItem: vscode.StatusBarItem | undefined;
/** 保存 ExtensionContext，供 deactivate 还原设置使用。 */
let extensionContext: vscode.ExtensionContext | undefined;

/** 读取 nosquiggles.level 配置。 */
function getLevel(): Level {
  const value = vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .get<Level>('level', 'both');
  return value === 'onlyWarning' || value === 'onlyHint' || value === 'both'
    ? value
    : 'both';
}

/** 根据级别返回需要加入黑名单的诊断代码。 */
function codesForLevel(level: Level): string[] {
  switch (level) {
    case 'onlyWarning':
      return [...WARNING_CODES];
    case 'onlyHint':
      return [...INFORMATION_CODES, ...HINT_CODES];
    case 'both':
      return [...WARNING_CODES, ...INFORMATION_CODES, ...HINT_CODES];
  }
}

/**
 * 决定写用户级(settings.json User)还是工作区级(.vscode/settings.json)。
 * 有工作区时写工作区，避免污染全局设置；单文件模式写全局。
 * 文档：https://code.visualstudio.com/api/references/vscode-api#ConfigurationTarget
 */
function getConfigurationTarget(): vscode.ConfigurationTarget {
  const folders = vscode.workspace.workspaceFolders;
  return folders && folders.length > 0
    ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global;
}

/**
 * 读取我们即将写入的那个作用域的原始值，用于之后精确还原。
 * inspect 文档：https://code.visualstudio.com/api/references/vscode-api#WorkspaceConfiguration.inspect
 */
function readOriginalAtTarget(target: vscode.ConfigurationTarget): string[] | null {
  const inspected = vscode.workspace
    .getConfiguration()
    .inspect<string[]>(LUA_DISABLE_KEY);
  if (!inspected) {
    return null;
  }
  const raw =
    target === vscode.ConfigurationTarget.Global
      ? inspected.globalValue
      : inspected.workspaceValue;
  return Array.isArray(raw) ? [...raw] : null;
}

/**
 * 写入 Lua.diagnostics.disable。
 * update(key, undefined, target) 表示删除该作用域的设置值，用于干净还原。
 * 文档：https://code.visualstudio.com/api/references/vscode-api#WorkspaceConfiguration.update
 */
function writeDisable(
  value: string[] | undefined,
  target: vscode.ConfigurationTarget,
): Thenable<void> {
  return vscode.workspace.getConfiguration().update(LUA_DISABLE_KEY, value, target);
}

/** 刷新状态栏显示。日志点击查看：https://code.visualstudio.com/api/references/vscode-api#window.createStatusBarItem */
function refreshStatusBar(): void {
  if (!statusBarItem) {
    return;
  }
  const show = vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .get<boolean>('showStatusBar', true);

  statusBarItem.text = active
    ? '$(eye-closed) NoSquiggles 已启用'
    : '$(eye) NoSquiggles 已禁用';
  statusBarItem.tooltip = active
    ? '正在隐藏 Lua 警告/提示波浪线，点击切换'
    : '当前未生效，点击切换';
  statusBarItem.command = COMMAND_TOGGLE;

  if (show) {
    statusBarItem.show();
  } else {
    statusBarItem.hide();
  }
}

/**
 * 提示用户重新加载窗口。语言服务器一般会响应配置变更，但重载可保证完全生效。
 * 文档：https://code.visualstudio.com/api/references/vscode-api#window.showInformationMessage
 */
async function promptReload(): Promise<void> {
  const answer = await vscode.window.showInformationMessage(
    'NoSquiggles 已更新 Lua 诊断设置，重新加载窗口可确保完全生效。',
    '重新加载',
    '稍后',
  );
  if (answer === '重新加载') {
    await vscode.commands.executeCommand('workbench.action.reloadWindow');
  }
}

/**
 * 应用过滤：把选中级别的代码合并进原始黑名单。
 * 注意始终基于 originalDisable 计算，因此切换 level 时会移除上一级别的旧代码。
 */
async function applyFilter(
  context: vscode.ExtensionContext,
  level: Level,
  notify: boolean,
): Promise<void> {
  const target = getConfigurationTarget();
  let state = context.workspaceState.get<StoredState>(STATE_KEY);
  if (!state) {
    state = { active: false, originalDisable: readOriginalAtTarget(target) };
  }

  const merged = Array.from(
    new Set([...(state.originalDisable ?? []), ...codesForLevel(level)]),
  );
  await writeDisable(merged, target);
  await context.workspaceState.update(STATE_KEY, {
    active: true,
    originalDisable: state.originalDisable,
  } satisfies StoredState);

  active = true;
  refreshStatusBar();
  if (notify) {
    await promptReload();
  }
}

/** 关闭过滤：把 Lua.diagnostics.disable 还原成启用插件前的样子。 */
async function restoreFilter(
  context: vscode.ExtensionContext,
  notify: boolean,
): Promise<void> {
  const state = context.workspaceState.get<StoredState>(STATE_KEY);
  if (state) {
    await writeDisable(state.originalDisable ?? undefined, getConfigurationTarget());
    await context.workspaceState.update(STATE_KEY, undefined);
  }

  active = false;
  refreshStatusBar();
  if (notify && state) {
    await promptReload();
  }
}

/**
 * 插件入口。
 * 文档：https://code.visualstudio.com/api/references/vscode-api#ExtensionContext
 */
export async function activate(context: vscode.ExtensionContext): Promise<void> {
  extensionContext = context;

  statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Right,
    100,
  );
  context.subscriptions.push(statusBarItem);

  // 命令面板注册：https://code.visualstudio.com/api/references/vscode-api#commands.registerCommand
  context.subscriptions.push(
    vscode.commands.registerCommand(COMMAND_TOGGLE, async () => {
      if (active) {
        await restoreFilter(context, true);
      } else {
        await applyFilter(context, getLevel(), true);
      }
    }),
  );

  // 配置变更监听：https://code.visualstudio.com/api/references/vscode-api#workspace.onDidChangeConfiguration
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(async (event) => {
      if (event.affectsConfiguration(`${CONFIG_SECTION}.showStatusBar`)) {
        refreshStatusBar();
      }
      if (event.affectsConfiguration(`${CONFIG_SECTION}.level`) && active) {
        await applyFilter(context, getLevel(), true);
      }
      if (event.affectsConfiguration(`${CONFIG_SECTION}.autoEnable`)) {
        const autoEnable = vscode.workspace
          .getConfiguration(CONFIG_SECTION)
          .get<boolean>('autoEnable', true);
        if (autoEnable && !active) {
          await applyFilter(context, getLevel(), true);
        } else if (!autoEnable && active) {
          await restoreFilter(context, true);
        }
      }
    }),
  );

  // 激活时按 autoEnable 自动应用；不弹窗，避免每次启动都打扰用户。
  const autoEnable = vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .get<boolean>('autoEnable', true);
  active = context.workspaceState.get<StoredState>(STATE_KEY)?.active ?? false;

  if (autoEnable && !active) {
    await applyFilter(context, getLevel(), false);
  } else if (!autoEnable && active) {
    await restoreFilter(context, false);
  }
  refreshStatusBar();
}

/** 插件停用时还原设置，避免禁用/卸载插件后波浪线仍然消失。 */
export async function deactivate(): Promise<void> {
  if (active && extensionContext) {
    await restoreFilter(extensionContext, false);
  }
}
