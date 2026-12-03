import { access, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

const root = resolve(".");
const output = resolve("dist/modora");
const zipPath = resolve("dist/modora.zip");

await rm(output, { recursive: true, force: true });
await rm(zipPath, { force: true });
await mkdir(output, { recursive: true });

for (const entry of [
  "manifest.json",
  "background",
  "content",
  "injection",
  "runtime",
  "adapters",
  "storage",
  "options"
]) {
  await cp(resolve(root, entry), resolve(output, entry), { recursive: true });
}

const manifest = JSON.parse(await readFile(resolve(output, "manifest.json"), "utf8"));
await writeFile(resolve("dist/VERSION.txt"), `${manifest.name}\nversion=${manifest.version}\n`, "utf8");

try {
  execFileSync(
    "powershell",
    ["-NoProfile", "-Command", `Compress-Archive -Path '${output}' -DestinationPath '${zipPath}' -Force`],
    { stdio: "inherit" }
  );
} catch {
  console.warn("Zip packaging skipped. Folder package is ready.");
}

console.log(`Packaged ${output}`);
try {
  await access(zipPath);
  console.log(`Zip ${zipPath}`);
} catch {
  // optional
}
