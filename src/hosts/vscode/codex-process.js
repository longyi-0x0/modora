import { spawn } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, extname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { runtimeError } from "../../core/model-resolver.js";

const verifiedVersions = new Set(["0.173.0-alpha.4.1"]);
const versionChecks = new Map();
const maxOutputBytes = 1024 * 1024;
const executableName = process.platform === "win32" ? "codex.exe" : "codex";
const disabledFeatures = [
  "shell_tool", "unified_exec", "view_image", "apps", "plugins", "hooks", "multi_agent",
  "multi_agent_v2", "code_mode", "browser_use", "computer_use", "image_generation", "goals", "sleep_tool"
];
const overrides = [
  "approval_policy='never'", "web_search='disabled'", "mcp_servers={}", "skills.bundled.enabled=false",
  "skills.include_instructions=false", "project_doc_max_bytes=0", "default_permissions='modora'",
  "permissions.modora.filesystem={':root'='none'}"
];

export async function findCodex(configuredPath) {
  const path = process.env.PATH || "";
  const candidates = configuredPath ? [configuredPath] : path.split(delimiter)
    .filter(isAbsolute).map((entry) => join(entry, executableName));
  let incompatibleVersion;
  for (const executable of candidates) {
    if (!isAbsolute(executable) || (process.platform === "win32" && extname(executable).toLowerCase() !== ".exe")) continue;
    let file;
    try { file = await stat(executable); }
    catch { continue; }
    if (!file.isFile()) continue;
    const stamp = `${file.ino}:${file.size}:${file.mtimeMs}`;
    let check = versionChecks.get(executable);
    if (check?.stamp !== stamp) {
      check = { stamp, version: codexVersion(executable) };
      versionChecks.set(executable, check);
    }
    let version;
    try { version = await check.version; }
    catch {
      if (versionChecks.get(executable) === check) versionChecks.delete(executable);
      continue;
    }
    if (verifiedVersions.has(version)) return executable;
    incompatibleVersion ??= version;
  }
  if (incompatibleVersion) {
    throw runtimeError("PROVIDER_NOT_CONFIGURED", `Codex CLI ${incompatibleVersion} 尚未通过 Modora 的文本模式验证。当前支持 ${[...verifiedVersions].join("、")}。`);
  }
  throw runtimeError("PROVIDER_NOT_CONFIGURED", "找不到 Codex CLI。请在 VS Code 的命令面板选择 Codex 可执行文件。");
}

async function codexVersion(executable) {
  const result = await runProcess(executable, ["--version"], "", tmpdir(), 5000);
  if (result.code === 0) return /^codex-cli (\S+)\s*$/.exec(result.stdout)?.[1];
}

export async function runCodex(executable, input, modelId, timeoutMs, signal) {
  const directory = await mkdtemp(join(tmpdir(), "modora-codex-"));
  try {
    const connection = await readConnection(executable, directory, signal);
    const args = ["exec", "--json", "--ephemeral", "--ignore-user-config", "--ignore-rules",
      "--skip-git-repo-check", "--strict-config"];
    for (const feature of disabledFeatures) args.push("--disable", feature);
    for (const value of [...overrides, ...connection.overrides]) args.push("-c", value);
    const model = modelId === "default" ? connection.model : modelId;
    if (model) args.push("--model", model);
    args.push("-");
    const result = await runProcess(executable, args, input, directory, timeoutMs, signal, { env: connection.env });
    return parseCodexOutput(result);
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

async function readConnection(executable, cwd, signal) {
  const input = [
    { method: "initialize", id: 1, params: { clientInfo: { name: "modora", version: "0.1.0" } } },
    { method: "initialized" },
    { method: "config/read", id: 2, params: { includeLayers: false } }
  ].map((message) => JSON.stringify(message)).join("\n") + "\n";
  const { stdout } = await runProcess(executable, ["app-server", "--listen", "stdio://"], input, cwd, 5000, signal, {
    stopAfterLine: (line) => readJson(line)?.id === 2
  });
  const config = stdout.split(/\r?\n/).map(readJson).find((message) => message?.id === 2)?.result?.config;
  if (!config) throw runtimeError("PROVIDER_NOT_CONFIGURED", "无法读取 Codex 的连接设置。请检查 Codex 配置。");
  return connectionSettings(config);
}

function readJson(line) {
  try { return JSON.parse(line); }
  catch { return undefined; }
}

export function connectionSettings(config) {
  const overrides = [];
  const env = { ...process.env };
  for (const key of ["openai_base_url", "chatgpt_base_url", "cli_auth_credentials_store"]) {
    if (typeof config[key] === "string") overrides.push(`${key}=${JSON.stringify(config[key])}`);
  }
  const provider = config.model_providers?.[config.model_provider];
  if (provider) {
    if (provider.auth || provider.gateway_oauth || provider.aws || provider.credential_file) {
      throw runtimeError("PROVIDER_NOT_CONFIGURED", "Modora 暂不支持当前 Codex 自定义服务的凭据方式。");
    }
    const settings = {};
    for (const key of ["name", "base_url", "env_key", "wire_api", "requires_openai_auth", "query_params", "env_http_headers"]) {
      if (provider[key] != null) settings[key] = provider[key];
    }
    if (provider.experimental_bearer_token && !settings.env_key) {
      settings.env_key = "MODORA_CODEX_PROVIDER_TOKEN";
      env[settings.env_key] = provider.experimental_bearer_token;
    }
    if (provider.http_headers && Object.keys(provider.http_headers).length) {
      settings.env_http_headers = { ...settings.env_http_headers };
      for (const [index, [header, value]] of Object.entries(provider.http_headers).entries()) {
        const variable = `MODORA_CODEX_PROVIDER_HEADER_${index}`;
        settings.env_http_headers[header] ??= variable;
        env[variable] = value;
      }
    }
    overrides.push("model_provider='modora'", `model_providers.modora=${tomlValue(settings)}`);
  } else if (typeof config.model_provider === "string") {
    overrides.push(`model_provider=${JSON.stringify(config.model_provider)}`);
  }
  return { model: config.model, env, overrides };
}

function tomlValue(value) {
  if (typeof value !== "object") return JSON.stringify(value);
  return `{${Object.entries(value).map(([key, part]) => `${JSON.stringify(key)}=${tomlValue(part)}`).join(",")}}`;
}

function runProcess(executable, args, input, cwd, timeoutMs, signal, { env, stopAfterLine } = {}) {
  if (signal?.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const stdout = [];
    const stderr = [];
    let bytes = 0;
    let failure;
    const timer = setTimeout(() => stop(runtimeError("REQUEST_TIMEOUT", "Codex 请求超时。", true)), timeoutMs);
    const abort = () => stop(cancelled());
    signal?.addEventListener("abort", abort, { once: true });

    function stop(error) {
      if (failure) return;
      failure = error;
      child.kill();
    }

    function collect(chunks, chunk) {
      if (failure) return;
      bytes += chunk.length;
      if (bytes > maxOutputBytes) stop(runtimeError("PROVIDER_ERROR", "Codex 输出超出大小限制。"));
      else chunks.push(chunk);
    }

    child.stdout.on("data", (chunk) => collect(stdout, chunk));
    child.stderr.on("data", (chunk) => collect(stderr, chunk));
    child.stdin.on("error", () => {});
    child.on("error", () => {
      failure ??= runtimeError("PROVIDER_NOT_CONFIGURED", "无法启动 Codex CLI。请检查可执行文件。", true);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (failure) reject(failure);
      else resolve({ code, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
    });
    if (stopAfterLine) {
      const lines = createInterface({ input: child.stdout });
      lines.on("line", (line) => {
        if (stopAfterLine(line)) child.stdin.end();
      });
      child.stdin.write(input, "utf8");
    } else child.stdin.end(input, "utf8");
  });
}

function cancelled() {
  return runtimeError("REQUEST_CANCELLED", "Codex 请求已取消。", true);
}

export function parseCodexOutput({ code, stdout, stderr }) {
  let content;
  let completed = false;
  let failed = false;
  let usage;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); }
    catch { throw runtimeError("PROVIDER_ERROR", "无法读取 Codex 的响应。", true); }
    if (event?.type === "item.completed" && event.item?.type === "agent_message") content = event.item.text;
    if (event?.type === "turn.completed") {
      completed = true;
      usage = event.usage;
    }
    if (event?.type === "turn.failed") failed = true;
  }
  if (code !== 0 || failed) {
    if (/\b401\b|not logged in|authentication failed|missing (?:environment variable|api key)|unauthorized|token.+expired/i.test(`${stdout}\n${stderr}`)) {
      throw runtimeError("PROVIDER_AUTH_FAILED", "Codex 登录或凭据不可用。请检查 Codex 的登录状态后重试。");
    }
    throw runtimeError("PROVIDER_ERROR", "Codex 请求失败。请检查账户额度和服务状态。", true);
  }
  if (!completed || typeof content !== "string") throw runtimeError("PROVIDER_ERROR", "Codex 没有返回完整回答。", true);
  return { content, usage };
}
