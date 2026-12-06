import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = resolve(root, "src");
const dist = resolve(root, "dist");
const targets = {
  chrome: "modora",
  edge: "modora-edge",
  safari: "modora-safari",
  vscode: "modora-vscode",
  ignis: "modora-ignis"
};
const requestedTargets = process.argv.slice(2);
const selectedTargets = new Set(requestedTargets.length ? requestedTargets : ["chrome", "edge", "safari"]);
for (const target of selectedTargets) {
  if (!Object.hasOwn(targets, target)) throw new Error(`Unknown package target: ${target}`);
}

const manifest = JSON.parse(await readFile(resolve(source, "manifest.json"), "utf8"));
const resources = ["core", "hosts/webextension"];
await mkdir(dist, { recursive: true });

for (const target of selectedTargets) {
  const output = resolve(dist, targets[target]);
  if (dirname(output) !== dist) throw new Error(`Invalid package path: ${output}`);
  await rm(output, { recursive: true, force: true });
  await mkdir(output);
  if (target === "vscode") {
    await packageVSCode(output);
    continue;
  }
  if (target === "ignis") {
    await cp(resolve(source, "core"), resolve(output, "core"), { recursive: true });
    await cp(resolve(source, "hosts/ignis"), resolve(output, "hosts/ignis"), { recursive: true });
    await writeFile(resolve(output, "package.json"), '{"type":"commonjs"}\n', "utf8");
    await writeFile(resolve(output, "core/package.json"), '{"type":"module"}\n', "utf8");
    await writeFile(resolve(output, "index.js"), 'module.exports = require("./hosts/ignis/index.cjs");\n', "utf8");
    const companion = resolve(output, "hosts/ignis/obsidian");
    await mkdir(resolve(companion, "dist"));
    await cp(resolve(companion, "modora-llm.cjs"), resolve(companion, "dist/modora-llm.js"));
    await writeFile(resolve(companion, "dist/modora-llm.css"), "", "utf8");
    console.log(`Packaged ignis: ${output}`);
    continue;
  }

  const zipPath = `${output}.zip`;
  await rm(zipPath, { force: true });
  for (const resource of resources) {
    await cp(resolve(source, resource), resolve(output, resource), { recursive: true });
  }

  const targetManifest = { ...manifest };
  if (target === "safari") {
    delete targetManifest.minimum_chrome_version;
    targetManifest.background = {
      scripts: [manifest.background.service_worker],
      type: "module"
    };
  }
  await writeFile(resolve(output, "manifest.json"), `${JSON.stringify(targetManifest, null, 2)}\n`, "utf8");

  const entries = ["manifest.json", "core", "hosts"];
  const windows = process.platform === "win32";
  const archive = windows ? "tar.exe" : "zip";
  const args = windows ? ["-a", "-cf", zipPath, ...entries] : ["-q", "-r", zipPath, ...entries];
  execFileSync(archive, args, { cwd: output, stdio: "inherit" });
  console.log(`Packaged ${target}: ${output} and ${zipPath}`);
}

await writeFile(resolve(dist, "VERSION.txt"), `${manifest.name}\nversion=${manifest.version}\n`, "utf8");

async function packageVSCode(output) {
  const host = resolve(source, "hosts/vscode");
  const hostManifest = resolve(host, "package.json");
  const extension = JSON.parse(await readFile(hostManifest, "utf8"));
  extension.version = manifest.version;
  await writeFile(resolve(output, "package.json"), `${JSON.stringify(extension, null, 2)}\n`, "utf8");
  await cp(host, resolve(output, "hosts/vscode"), { recursive: true, filter: (path) => path !== hostManifest });
  await cp(resolve(source, "core"), resolve(output, "core"), { recursive: true });
  await cp(resolve(source, "hosts/webextension/main-world.js"), resolve(output, "hosts/webextension/main-world.js"));
  await cp(resolve(root, "skills/modora-usage"), resolve(output, "skills/modora-usage"), { recursive: true });
  await cp(resolve(root, "README.md"), resolve(output, "README.md"));

  const vsix = `${output}.vsix`;
  const args = ["exec", "--yes", "--package=@vscode/vsce@4.1.0", "--", "vsce", "package", "--out", vsix,
    "--no-dependencies", "--skip-license"];
  const npmCli = process.env.npm_execpath ?? (process.platform === "win32"
    ? resolve(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js") : null);
  await rm(vsix, { force: true });
  execFileSync(npmCli ? process.execPath : "npm", npmCli ? [npmCli, ...args] : args, { cwd: output, stdio: "inherit" });
  console.log(`Packaged vscode: ${output} and ${vsix}`);
}
