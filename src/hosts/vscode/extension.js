import { readFile } from "node:fs/promises";
import * as vscode from "vscode";
import { createRuntime } from "../../core/runtime.js";
import { connectBrowserTab } from "./browser.js";
import { combineModelSources, createCodexSource } from "./codex-cli.js";
import { createLanguageModelSource } from "./language-model.js";
import { pageAddressPrompt, pageScope } from "./site-scope.js";

const connections = new Map();
const enableBrowser = "请退出 VS Code，再使用 --enable-proposed-api=longyi-0x0.modora-vscode 启动。";

export async function activate(context) {
  const output = vscode.window.createOutputChannel("Modora");
  context.subscriptions.push(output);
  const codex = registerCodex(vscode, context);
  const modelSource = combineModelSources(createLanguageModelSource(vscode, context), codex);
  const runtime = createRuntime({ modelSource, isAuthorized: () => true });
  let browserEnabled = false;
  let pageSource;
  const openBrowser = async (url) => {
    if (!browserEnabled) throw new Error(enableBrowser);
    const address = url ?? await vscode.window.showInputBox({
      title: "Modora · 打开内置浏览器", prompt: "输入网页地址。",
      validateInput: (value) => pageScope(value) ? undefined : pageAddressPrompt
    });
    if (address === undefined) return;
    if (!pageScope(address)) throw new Error(pageAddressPrompt);
    const tab = await vscode.window.openBrowserTab("about:blank");
    const connection = await attach(tab);
    await connection.navigate(new URL(address).href);
    return tab;
  };
  context.subscriptions.push(vscode.commands.registerCommand("modora.openBrowser", async (url) => {
    try { return await openBrowser(url); }
    catch (error) { void vscode.window.showErrorMessage(`Modora · ${error.message}`); }
  }));

  pageSource = await readFile(new URL("../webextension/main-world.js", import.meta.url), "utf8");
  let tabs;
  try {
    tabs = vscode.window.browserTabs;
  } catch {
    output.appendLine(enableBrowser);
    return;
  }
  browserEnabled = true;

  function attach(tab) {
    if (connections.has(tab)) return connections.get(tab);
    const connecting = connectBrowserTab(tab, pageSource, runtime);
    connections.set(tab, connecting);
    const forget = () => {
      if (connections.get(tab) === connecting) connections.delete(tab);
    };
    void connecting.then((connection) => connection.onDidClose(forget), (error) => {
      forget();
      output.appendLine(`内置浏览器连接失败 · ${error.message}`);
    });
    return connecting;
  }

  context.subscriptions.push(vscode.window.onDidOpenBrowserTab(attach));
  context.subscriptions.push(vscode.window.onDidChangeBrowserTabState(attach));
  for (const tab of tabs) attach(tab);
}

function registerCodex(vscode, context) {
  const sitesKey = "codex.authorizedSites";
  const executableKey = "codex.executable";
  const sites = () => context.globalState.get(sitesKey, []);
  const executablePath = () => context.globalState.get(executableKey);
  const source = createCodexSource({
    authorized: (origin) => sites().includes(origin), executablePath,
    modelIds: () => vscode.workspace.getConfiguration("modora.codex").get("models", [])
  });

  function command(name, action) {
    context.subscriptions.push(vscode.commands.registerCommand(`modora.codex.${name}`, async () => {
      try { await action(); }
      catch (error) { void vscode.window.showErrorMessage(`Modora · ${error.message}`); }
    }));
  }

  command("authorizeSite", async () => {
    const tab = vscode.window.activeBrowserTab;
    const origin = pageScope(tab?.url);
    if (!origin) throw new Error("请先在内置浏览器打开要授权的网页。");
    await source.detect(executablePath());
    if (sites().includes(origin)) {
      void vscode.window.showInformationMessage(`Modora · 已允许 ${origin} 使用 Codex CLI。`);
      return;
    }
    const allow = "允许";
    const answer = await vscode.window.showWarningMessage(`允许此页面使用本机的 Codex CLI？`, {
      modal: true, detail: `${origin}\n网页可以使用你已有的 Codex 登录状态发送文本请求，并消耗账户用量。`
    }, allow);
    if (answer !== allow) return;
    if (vscode.window.activeBrowserTab !== tab || pageScope(tab.url) !== origin) {
      throw new Error("页面已切换，请在目标页面重新授权。");
    }
    await context.globalState.update(sitesKey, [...new Set([...sites(), origin])]);
    void vscode.window.showInformationMessage("Modora · 已授权。请刷新网页中的模型列表。");
  });

  command("revokeSite", async () => {
    const available = sites();
    if (!available.length) {
      void vscode.window.showInformationMessage("Modora · 目前没有已授权使用 Codex CLI 的页面。");
      return;
    }
    const origin = await vscode.window.showQuickPick(available, { placeHolder: "选择要撤销 Codex CLI 权限的页面" });
    if (!origin) return;
    await context.globalState.update(sitesKey, sites().filter((site) => site !== origin));
    source.cancel(origin);
    void vscode.window.showInformationMessage(`Modora · 已撤销 ${origin} 的 Codex CLI 权限。`);
  });

  command("selectExecutable", async () => {
    const [file] = await vscode.window.showOpenDialog({ openLabel: "选择 Codex CLI", canSelectMany: false }) || [];
    if (!file || file.scheme !== "file") return;
    const executable = await source.detect(file.fsPath);
    await context.globalState.update(executableKey, executable);
    void vscode.window.showInformationMessage("Modora · 已检测到兼容的 Codex CLI。");
  });

  command("testConnection", async () => {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Modora · 正在测试 Codex CLI" },
      () => source.test());
    void vscode.window.showInformationMessage("Modora · Codex CLI 调用成功。");
  });

  return source;
}

export async function deactivate() {
  await Promise.allSettled(Array.from(connections.values(), async (connecting) => (await connecting).close()));
  connections.clear();
}
