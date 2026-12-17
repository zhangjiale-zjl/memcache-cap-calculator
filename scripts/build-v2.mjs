import {readFile, writeFile, rename, rm, mkdir} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {resolve, dirname, join} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const templatePath = "src/ui/index.html";
const modules = [
  "src/kv-cache/retention.mjs",
  "src/kv-cache/layout.mjs",
  "src/kv-cache/dataset.mjs",
  "src/metadata/abi.mjs",
  "src/metadata/memcache/budget.mjs",
  "src/metadata/memcache/pool.mjs",
  "src/metadata/ubsio/localfs.mjs",
  "src/metadata/ubsio/wcache.mjs",
  "src/ui/metadata-basis.mjs"
];

// Inline all assets in the page so the calculator can open directly from disk.
export async function assembleV2(root = project, {localFsReportHref = ""} = {}) {
  const read = path => readFile(join(root, path), "utf8");
  const [template, styles, catalog, registry, entry, license, ...sources] = await Promise.all([
    read(templatePath),
    read("src/ui/styles.css"),
    read("src/kv-cache/models.json"),
    import(pathToFileURL(join(root, "src/metadata/index.mjs")).href),
    read("src/ui/calculator.mjs"),
    read("licenses/MulanPSL-2.0.txt"),
    ...modules.map(read)
  ]);
  JSON.parse(catalog);
  const baselines = JSON.stringify({versions: registry.versions, defaultVersionId: registry.defaultVersionId})
    .replaceAll("<", "\\u003c");
  // The bundled modules share a scope, including the ABI helpers.
  const script = sources.map((source, i) => "// " + modules[i] + "\n" +
    source.replace(/^import \{(?:byteCount|applyStorePolicy|storedBlocks)\} from "(?:\.\.\/abi|\.\/retention)\.mjs";\r?\n\r?\n/m, "").trimEnd());
  script.unshift("/* License for included MemCache C++ declarations.\n" + license.trimEnd().replaceAll("*/", "* /") + "\n*/");
  script.push(entry.trimEnd());
  const sections = [
    ["styles", styles.replace(/\r?\n$/, "")],
    ["model-catalog", catalog.trimEnd().replaceAll("<", "\\u003c")],
    ["metadata-versions", baselines],
    ["calculator", script.join("\n\n")]
  ];
  let html = template;
  for (const [name, content] of sections) {
    const marker = "/* @embed " + name + " */";
    if (template.split(marker).length !== 2) throw new Error("Expected one " + marker + " in " + templatePath);
    html = html.replace(marker, () => content);
  }
  if (localFsReportHref) {
    const href = localFsReportHref.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
    html = html.replace('data-report-href=""', () => 'data-report-href="' + href + '"');
  }
  return html;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = resolve(process.argv[2] ?? join(project, "public/memcache-capacity-browser-localfs.html"));
  const html = await assembleV2(project, {localFsReportHref: process.argv[3]});
  const outputDirectory = dirname(output);
  await mkdir(outputDirectory, {recursive: true});
  const temporary = join(outputDirectory, ".v2-" + randomUUID() + ".tmp");
  try {
    await writeFile(temporary, html, {encoding: "utf8", flag: "wx"});
    await rename(temporary, output);
  } finally {
    await rm(temporary, {force: true});
  }
  console.log(output);
}
