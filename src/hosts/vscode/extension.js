import { readFile } from "node:fs/promises";
import * as vscode from "vscode";
import { createRuntime } from "../../core/runtime.js";
import { connectBrowserTab } from "./browser.js";
import { createSettings, settingsCommands, siteOrigin } from "./settings.js";

const connections = new Map();
const enableBrowser = "请退出 VS Code，再使用 --enable-proposed-api=longyi-0x0.modora-vscode 启动。";

export async function activate(context) {
  const output = vscode.window.createOutputChannel("Modora");
  context.subscriptions.push(output);
  const settings = createSettings(context.secrets);
  const runtime = createRuntime({ ...settings, fetch: (url, options) => fetch(url, options) });
  let browserEnabled = false;
  let pageSource;
  const commands = settingsCommands(vscode.window, settings, () => browserEnabled ? vscode.window.activeBrowserTab?.url : "");
  commands.openBrowser = async (url) => {
    if (!browserEnabled) throw new Error(enableBrowser);
    const address = url ?? await vscode.window.showInputBox({
      title: "Modora · 打开内置浏览器", prompt: "输入网页地址。",
      validateInput: (value) => siteOrigin(value) ? undefined : "请输入 HTTP 或 HTTPS 网站地址。"
    });
    if (address === undefined) return;
    if (!siteOrigin(address)) throw new Error("请输入 HTTP 或 HTTPS 网站地址。");
    const tab = await vscode.window.openBrowserTab("about:blank");
    const connection = await attach(tab);
    await connection.navigate(new URL(address).href);
    return tab;
  };
  for (const [name, run] of Object.entries(commands)) {
    context.subscriptions.push(vscode.commands.registerCommand(`modora.${name}`, async (...args) => {
      try { return await run(...args); }
      catch (error) { void vscode.window.showErrorMessage(`Modora · ${error.message}`); }
    }));
  }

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

export async function deactivate() {
  await Promise.allSettled(Array.from(connections.values(), async (connecting) => (await connecting).close()));
  connections.clear();
}
