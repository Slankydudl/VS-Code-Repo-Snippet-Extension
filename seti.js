// Icons from Seti, VS Code's default file icon theme (see media/seti).
const theme = require("./media/seti/vs-seti-icon-theme.json");

const own = (map, key) => Object.hasOwn(map, key) ? map[key] : undefined;

// Same precedence as VS Code: file name, then longest extension, then language.
function fileIcon(filePath, language) {
  const name = filePath.split("/").pop().toLowerCase();
  const parts = name.split(".");
  let icon = own(theme.fileNames, name);

  for (let index = 1; !icon && index < parts.length; index++) {
    icon = own(theme.fileExtensions, parts.slice(index).join("."));
  }

  return icon || own(theme.languageIds, language) || theme.file;
}

function languageIcon(language) {
  return own(theme.languageIds, language) ||
    own(theme.fileExtensions, language) ||
    theme.file;
}

// An icon is shown with the classes "seti seti-<id>"; light themes use its "_light" colour.
function iconStyles(fontUri) {
  const definitions = theme.iconDefinitions;
  const rules = Object.entries(definitions)
    .filter(([id]) => !id.endsWith("_light"))
    .map(([id, { fontCharacter, fontColor = "inherit" }]) => {
      const light = definitions[`${id}_light`]?.fontColor ?? fontColor;
      return `.seti-${id}::before { content: "${fontCharacter}"; color: ${fontColor}; }\n` +
        `:is(.vscode-light, .vscode-high-contrast-light) .seti-${id}::before { color: ${light}; }`;
    });

  return `@font-face { font-family: seti; src: url("${fontUri}") format("woff"); }
.seti {
  display: inline-block;
  flex: none;
  width: 16px;
  font-family: seti;
  font-size: 150%;
  line-height: 1;
  text-align: center;
  -webkit-font-smoothing: antialiased;
}
${rules.join("\n")}`;
}

module.exports = { fileIcon, languageIcon, iconStyles };
