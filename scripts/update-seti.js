// Refreshes media/seti from a VS Code release: npm run update-seti -- 1.151.1
const fs = require("node:fs");
const path = require("node:path");

const THEME = "extensions/theme-seti";
const FILES = {
  "seti.woff": `${THEME}/icons/seti.woff`,
  "vs-seti-icon-theme.json": `${THEME}/icons/vs-seti-icon-theme.json`,
  "ThirdPartyNotices.txt": `${THEME}/ThirdPartyNotices.txt`,
  "LICENSE-vscode.txt": "LICENSE.txt"
};

async function download(version, file) {
  const url = `https://raw.githubusercontent.com/microsoft/vscode/${version}/${file}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

async function main(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
    throw new Error("Give a VS Code version, for example: npm run update-seti -- 1.151.1");
  }

  // Fetch and check everything before replacing any file.
  const files = await Promise.all(Object.entries(FILES)
    .map(async ([name, source]) => [name, await download(version, source)]));
  const contents = Object.fromEntries(files);
  const theme = JSON.parse(contents["vs-seti-icon-theme.json"]);

  if (!theme.iconDefinitions?.[theme.file] || !theme.languageIds || !theme.fileExtensions ||
      !theme.fileNames || contents["seti.woff"].toString("latin1", 0, 4) !== "wOFF") {
    throw new Error("The Seti theme format has changed; check seti.js before updating.");
  }

  const target = path.join(__dirname, "../media/seti");
  fs.mkdirSync(target, { recursive: true });
  for (const [name, content] of files) fs.writeFileSync(path.join(target, name), content);
  fs.writeFileSync(
    path.join(target, "VERSION.txt"),
    `VS Code ${version}\nhttps://github.com/microsoft/vscode/tree/${version}/${THEME}\n`
  );
  console.log(`Updated media/seti from VS Code ${version}. Run npm test before committing.`);
}

main(process.argv[2]).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
