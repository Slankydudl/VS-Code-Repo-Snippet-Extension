const vscode = require("vscode");
const https = require("node:https");
const { randomBytes } = require("node:crypto");
const { parse, printParseErrorCode } = require("jsonc-parser");

const SCOPES = ["repo"];

function getSettings() {
  const config = vscode.workspace.getConfiguration('RepoSnippets');
  return {
    owner: config.get('githubOwner', '').trim(),
    repo: config.get('githubRepository', '').trim(),
    branch: config.get('githubBranch', 'main').trim() || 'main',
    path: config.get('githubPath', '.vscode/').trim() + "snippets.code-snippets",
    REFRESH_MS: Math.max(10, config.get('maximumResults', 60)) * 60 * 1000
  };
}

function validateSettings(settings) {
  if (!settings.owner || !settings.repo) {
    throw new Error('Set RepoSnippets.githubOwner and RepoSnippets.githubRepository in VS Code Settings first.');
  }
}

function requestFile(token, etag, settings) {
  validateSettings(settings);

  const path = settings.path
    .split("/")
    .map(encodeURIComponent)
    .join("/");

  const url =
    `https://api.github.com/repos/` +
    `${encodeURIComponent(settings.owner)}/` +
    `${encodeURIComponent(settings.repo)}/contents/${path}` +
    `?ref=${encodeURIComponent(settings.branch)}`;

  return new Promise((resolve, reject) => {
    const headers = {
      Accept: "application/vnd.github.raw+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "RepoSnippets",
      "X-GitHub-Api-Version": "2022-11-28"
    };

    if (etag) headers["If-None-Match"] = etag;

    const req = https.get(url, { headers }, (res) => {
      const chunks = [];
      let size = 0;

      res.on("data", (chunk) => {
        size += chunk.length;

        if (size > 1024 * 1024) {
          res.destroy(new Error("Snippet file exceeds 1 MB."));
          return;
        }

        chunks.push(chunk);
      });

      res.on("error", reject);

      res.on("end", () => {
        resolve({
          status: res.statusCode,
          etag: res.headers.etag,
          text: Buffer.concat(chunks).toString("utf8")
        });
      });
    });

    req.setTimeout(15000, () => {
      req.destroy(new Error("GitHub request timed out."));
    });

    req.on("error", reject);
  });
}

function parseSnippets(text) {
  const errors = [];
  const data = parse(text, errors, {
    allowTrailingComma: true,
    disallowComments: false
  });

  if (errors.length) {
    const first = errors[0];
    throw new Error(
      `Invalid snippet JSON: ${printParseErrorCode(first.error)} ` +
      `at offset ${first.offset}.`
    );
  }

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Snippet file must contain an object of named snippets.");
  }

  return Object.entries(data).map(([name, snippet]) => {
    if (!snippet || typeof snippet !== "object") {
      throw new Error(`Invalid snippet: ${name}`);
    }

    const body = snippet.body;
    const validBody =
      typeof body === "string" ||
      (Array.isArray(body) &&
        body.every((line) => typeof line === "string"));

    if (!validBody) {
      throw new Error(`Snippet "${name}" needs a string or string-array body.`);
    }

    const prefix = snippet.prefix ?? [];
    const prefixes = Array.isArray(prefix) ? prefix : [prefix];

    if (!prefixes.every((value) => typeof value === "string")) {
      throw new Error(`Invalid prefix for "${name}".`);
    }

    if (snippet.scope !== undefined && typeof snippet.scope !== "string") {
      throw new Error(`Invalid scope for "${name}".`);
    }

    return {
      name,
      body: Array.isArray(body) ? body.join("\n") : body,
      prefixes,
      prefix: prefixes.join(", "),
      description: Array.isArray(snippet.description)
        ? snippet.description.join(" ")
        : String(snippet.description ?? ""),
      scope: snippet.scope ?? ""
    };
  });
}

function snippetMatchesLanguage(snippet, languageId) {
  if (!snippet.scope.trim()) {
    return true;
  }

  return snippetScopes(snippet).includes(languageId.toLowerCase());
}

function snippetScopes(snippet) {
  return snippet.scope
    .split(",")
    .map((scope) => scope.trim().toLowerCase())
    .filter(Boolean);
}

// Snippet content is untrusted: the webview script only renders it with textContent.
function getViewHtml(cspSource, codiconsUri) {
  const nonce = randomBytes(16).toString("base64");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; font-src ${cspSource}; script-src 'nonce-${nonce}';">
  <link rel="stylesheet" href="${codiconsUri}">
  <style nonce="${nonce}">
    body { margin: 0; padding: 0; }
    [hidden] { display: none !important; }
    input, button {
      box-sizing: border-box;
      font: inherit;
    }
    button { cursor: pointer; border: none; }
    input[type="search"]:focus, button:focus-visible, summary:focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: -1px;
    }
    summary {
      display: flex;
      align-items: center;
      gap: 6px;
      height: 22px;
      cursor: pointer;
      white-space: nowrap;
    }
    .codicon { flex: none; }
    details[open] > summary > .codicon-chevron-right { transform: rotate(90deg); }
    #filter {
      margin: 6px 12px 0;
      color: var(--vscode-input-foreground);
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128, 128, 128, 0.35)));
      border-radius: 4px;
    }
    #filter > summary { padding: 0 4px; height: 24px; }
    #filter[open] > summary {
      border-bottom: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35));
    }
    summary span {
      overflow: hidden;
      text-overflow: ellipsis;
    }
    #languageOptions { max-height: 12em; overflow-y: auto; }
    #filter label {
      display: flex;
      align-items: center;
      gap: 6px;
      height: 22px;
      padding: 0 8px;
      cursor: pointer;
    }
    #filter label:hover { background: var(--vscode-list-hoverBackground); }
    #filter input {
      margin: 0;
      accent-color: var(--vscode-button-background);
    }
    #currentLanguage, #clearLanguages {
      display: block;
      padding: 2px 8px 4px;
      color: var(--vscode-textLink-foreground);
      background: transparent;
    }
    /* The margin keeps the divider clear of the sides. */
    .search {
      margin: 0 12px;
      padding: 6px 0 8px;
      border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, rgba(128, 128, 128, 0.35));
    }
    input[type="search"] {
      width: 100%;
      padding: 3px 6px;
      color: var(--vscode-input-foreground);
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 4px;
    }
    #message {
      margin: 6px 12px;
      color: var(--vscode-descriptionForeground);
    }
    #message:empty { display: none; }
    .primary {
      display: block;
      width: calc(100% - 24px);
      margin: 6px 12px;
      padding: 4px 8px;
      border-radius: 4px;
      color: var(--vscode-button-foreground);
      background: var(--vscode-button-background);
    }
    .primary:hover { background: var(--vscode-button-hoverBackground); }
    ul { list-style: none; margin: 0; padding: 0; }
    #list { margin-top: 8px; }
    li button {
      display: block;
      width: calc(100% - 24px);
      margin: 0 12px 6px;
      padding: 4px 8px;
      line-height: 22px;
      text-align: left;
      color: var(--vscode-foreground);
      background: transparent;
      border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35));
      border-radius: 4px;
    }
    li button:hover { background: var(--vscode-list-hoverBackground); }
    li button span {
      display: block;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .title { display: flex; align-items: center; gap: 6px; }
    .icons { display: flex; flex: none; align-items: center; gap: 3px; }
    .more { color: var(--vscode-descriptionForeground); }
    .name { font-weight: 600; }
    .meta, .detail {
      color: var(--vscode-descriptionForeground);
      line-height: 18px;
    }
    .blue { color: var(--vscode-charts-blue); }
    .green { color: var(--vscode-charts-green); }
    .orange { color: var(--vscode-charts-orange); }
    .purple { color: var(--vscode-charts-purple); }
    .red { color: var(--vscode-charts-red); }
    .yellow { color: var(--vscode-charts-yellow); }
  </style>
</head>
<body>
  <details id="filter">
    <summary>
      <span class="codicon codicon-chevron-right" aria-hidden="true"></span>
      <span id="filterSummary">Current file language</span>
    </summary>
    <div id="languageOptions"></div>
    <button id="currentLanguage">Current file language</button>
    <button id="clearLanguages">Show all languages</button>
  </details>
  <div class="search">
    <input id="search" type="search" placeholder="Search snippets" aria-label="Search snippets">
  </div>
  <p id="message" role="status"></p>
  <button id="action" class="primary" hidden></button>
  <ul id="list"></ul>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const filter = document.getElementById("filter");
    const filterSummary = document.getElementById("filterSummary");
    const languageOptions = document.getElementById("languageOptions");
    const currentLanguage = document.getElementById("currentLanguage");
    const search = document.getElementById("search");
    const message = document.getElementById("message");
    const action = document.getElementById("action");
    const list = document.getElementById("list");
    let state = { message: "Loading snippets…", snippets: [] };

    const saved = vscode.getState() || {};
    let filterMode = saved.filter === "all" || saved.filter === "selected"
      ? "selected" : "current";
    const selected = new Set(saved.languages || []);
    search.value = saved.search || "";

    // The same codicon and colour for each language as the Repo Search tree.
    const fileIcons = {
      css: ["symbol-color", "blue"],
      csv: ["table", "green"],
      html: ["code", "orange"],
      ini: ["gear", "purple"],
      javascript: ["file-code", "yellow"],
      json: ["json", "yellow"],
      jsonc: ["json", "yellow"],
      julia: ["file-code", "purple"],
      markdown: ["markdown", "blue"],
      plaintext: ["file", ""],
      powershell: ["terminal-powershell", "blue"],
      properties: ["gear", "purple"],
      python: ["python", "blue"],
      r: ["graph", "blue"],
      sas: ["graph", "orange"],
      scss: ["symbol-color", "purple"],
      shellscript: ["terminal", "green"],
      sql: ["database", "red"],
      toml: ["gear", "purple"],
      typescript: ["file-code", "blue"],
      xml: ["code", "orange"],
      yaml: ["gear", "purple"]
    };

    function codicon(name, color) {
      const icon = document.createElement("span");
      icon.className = "codicon codicon-" + name + " " + color;
      icon.ariaHidden = "true";
      return icon;
    }

    // Icons for the first three languages, then "+"; a globe means unscoped.
    function snippetIcons(snippet) {
      if (!snippet.scopes.length) return [codicon("globe", "")];

      // Scopes come from the repository, so ignore inherited names such as "constructor".
      const icons = snippet.scopes.slice(0, 3).map((language) => codicon(
        ...(Object.hasOwn(fileIcons, language) ? fileIcons[language] : ["file-code", ""])
      ));
      if (snippet.scopes.length > 3) {
        const more = document.createElement("span");
        more.className = "more";
        more.textContent = "+";
        icons.push(more);
      }
      return icons;
    }

    function renderLanguages() {
      const available = [...new Set(state.snippets.flatMap((snippet) => snippet.scopes))].sort();
      languageOptions.replaceChildren(...available.map((language) => {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = filterMode === "selected" && selected.has(language);
        box.addEventListener("change", () => {
          filterMode = "selected";
          if (box.checked) selected.add(language);
          else selected.delete(language);
          onControlChange();
        });
        const label = document.createElement("label");
        label.append(box, " " + language);
        return label;
      }));
    }

    function toItem(snippet) {
      const button = document.createElement("button");
      button.title = snippet.body;

      const icons = document.createElement("span");
      icons.className = "icons";
      icons.append(...snippetIcons(snippet));
      const title = document.createElement("span");
      title.className = "title";
      title.append(icons);
      button.append(title);

      for (const [parent, className, text] of [
        [title, "name", snippet.name],
        [button, "meta", snippet.meta],
        [button, "detail", snippet.detail]
      ]) {
        const line = document.createElement("span");
        line.className = className;
        line.textContent = text;
        parent.append(line);
      }

      button.addEventListener("click", () => {
        vscode.postMessage({ command: "insert", name: snippet.name });
      });

      const item = document.createElement("li");
      item.append(button);
      return item;
    }

    function render() {
      currentLanguage.textContent =
        "Current file language: " + (state.language || "no file open");
      const available = new Set(state.snippets.flatMap((snippet) => snippet.scopes));
      const active = filterMode === "current"
        ? (state.language ? [state.language.toLowerCase()] : [])
        : [...selected].filter((language) => available.has(language));
      filterSummary.textContent = filterMode === "current"
        ? currentLanguage.textContent
        : "Languages: " + (active.length ? active.join(", ") : "all");

      const query = search.value.trim().toLowerCase();
      const visible = state.snippets.filter((snippet) =>
        (!active.length || snippet.unscoped ||
          snippet.scopes.some((scope) => active.includes(scope))) &&
        [snippet.name, snippet.meta, snippet.detail]
          .join(" ")
          .toLowerCase()
          .includes(query)
      );

      list.replaceChildren(...visible.map(toItem));
      message.textContent =
        state.message || (visible.length ? "" : "No Repo Snippets found.");
      action.hidden = !state.action;
      action.textContent =
        state.action === "signIn" ? "Sign in to GitHub" : "Open Settings";
    }

    function onControlChange() {
      vscode.setState({
        filter: filterMode,
        languages: [...selected],
        search: search.value
      });
      render();
    }

    currentLanguage.addEventListener("click", () => {
      filterMode = "current";
      selected.clear();
      renderLanguages();
      onControlChange();
      filter.open = false;
    });
    document.getElementById("clearLanguages").addEventListener("click", () => {
      filterMode = "selected";
      selected.clear();
      renderLanguages();
      onControlChange();
      filter.open = false;
    });
    search.addEventListener("input", onControlChange);
    action.addEventListener("click", () => {
      vscode.postMessage({ command: state.action });
    });
    window.addEventListener("message", (event) => {
      state = event.data;
      renderLanguages();
      render();
    });

    render();
    vscode.postMessage({ command: "ready" });
  </script>
</body>
</html>`;
}

function activate(context) {
  const output = vscode.window.createOutputChannel("Repo Snippets");

  let settings = getSettings();
  let cacheKey = `snippets:${JSON.stringify(settings)}`;
  let settingsVersion = 0;

  let cache = context.globalState.get(cacheKey);
  let inFlight;
  let inFlightVersion;
  let disposed = false;
  let view;
  let viewVersion = 0;
  let lastError;

  async function ensureConfigured(interactive) {
    if (settings.owner && settings.repo) return true;

    if (interactive) {
      const action = await vscode.window.showInformationMessage(
        "Repo Snippets: Set a GitHub owner and repository to get started.",
        "Open Settings"
      );
      if (action === "Open Settings") {
        await vscode.commands.executeCommand(
          "workbench.action.openSettings",
          "RepoSnippets.github"
        );
      }
    }
    return false;
  }

  async function refresh(interactive = false) {
    // Serialize refreshes. Interactive requests retry after a background refresh.
    while (inFlight) {
      const waitingVersion = inFlightVersion;
      await inFlight;
      if (!interactive && waitingVersion === settingsVersion) return;
    }

    if (!settings.owner || !settings.repo) {
      await ensureConfigured(interactive);
      return;
    }

    const refreshSettings = settings;
    const refreshKey = cacheKey;
    const refreshVersion = settingsVersion;
    const isCurrent = () => !disposed && refreshVersion === settingsVersion;

    inFlightVersion = refreshVersion;
    lastError = undefined;
    inFlight = (async () => {
      try {
        const session = await vscode.authentication.getSession(
          "github",
          SCOPES,
          interactive ? { createIfNone: true } : { silent: true }
        );

        if (!session || !isCurrent()) return;

        // Do not reuse another signed-in account's cache.
        if (cache && cache.accountId !== session.account.id) {
          cache = undefined;
          await context.globalState.update(refreshKey, undefined);
          if (!isCurrent()) return;
        }

        const result = await requestFile(
          session.accessToken,
          cache?.etag,
          refreshSettings
        );

        if (!isCurrent()) return;

        if (result.status === 304 && cache) return;

        if (result.status !== 200) {
          // Explicit permission failures must not fall back to private content.
          if ([401, 403, 404].includes(result.status)) {
            cache = undefined;
            await context.globalState.update(refreshKey, undefined);
            if (!isCurrent()) return;
          }

          throw new Error(
            `GitHub returned HTTP ${result.status}. ` +
            "Check repository access and the file path."
          );
        }

        // Validate before replacing the last-known-good cache.
        parseSnippets(result.text);

        cache = {
          text: result.text,
          etag: result.etag,
          accountId: session.account.id,
          updatedAt: new Date().toISOString()
        };

        const path = refreshSettings.path
          .split("/")
          .map(encodeURIComponent)
          .join("/");

        const updatedCache = cache;
        await context.globalState.update(refreshKey, updatedCache);
        if (isCurrent()) {
          output.appendLine(`Updated ${path} at ${updatedCache.updatedAt}`);
        }
      } catch (error) {
        if (!isCurrent()) return;
        const message = error instanceof Error ? error.message : String(error);
        output.appendLine(message);
        lastError = message;
        // Don't leave the panel waiting for the warning below to be dismissed.
        void updateView();

        if (interactive) {
          await vscode.window.showWarningMessage(
            `Repo Snippets: ${message}` +
            (cache ? " Using the last successfully downloaded version." : "")
          );
        }
      }
    })();

    try {
      await inFlight;
    } finally {
      inFlight = undefined;
      void updateView();
    }
  }

  // Require an available authorised session even when using cached content.
  function getGitHubSession() {
    return vscode.authentication.getSession("github", SCOPES, { silent: true });
  }

  async function getViewState() {
    const language = vscode.window.activeTextEditor?.document.languageId;
    const state = { language, snippets: [] };

    if (!settings.owner || !settings.repo) {
      return {
        ...state,
        message: "Set a GitHub owner and repository to get started.",
        action: "settings"
      };
    }

    const session = await getGitHubSession();

    if (!session) {
      return {
        ...state,
        message: lastError || "Sign in to GitHub to see snippets.",
        action: "signIn"
      };
    }

    if (!cache || cache.accountId !== session.account.id) {
      return {
        ...state,
        message: lastError ||
          (inFlight ? "Loading snippets…" : "No snippets downloaded yet.")
      };
    }

    return {
      language,
      message: lastError
        ? `${lastError} Using the last successfully downloaded version.`
        : "",
      snippets: parseSnippets(cache.text)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((snippet) => ({
          name: snippet.name,
          body: snippet.body,
          meta: [snippet.prefix, snippet.scope || "all languages"]
            .filter(Boolean)
            .join(" • "),
          detail: snippet.description || snippet.body.slice(0, 180),
          scopes: snippetScopes(snippet),
          unscoped: !snippet.scope.trim()
        }))
    };
  }

  async function updateView() {
    if (!view || disposed) return;

    const version = ++viewVersion;

    try {
      const state = await getViewState();
      // A newer update supersedes this one.
      if (version !== viewVersion || !view || disposed) return;
      await view.webview.postMessage(state);
    } catch (error) {
      output.appendLine(
        `Could not update the snippets panel: ${error instanceof Error ? error.message : error}`
      );
    }
  }

  async function insertSnippet(editor, snippet) {
    await vscode.window.showTextDocument(
      editor.document,
      editor.viewColumn
    );

    await editor.insertSnippet(
      new vscode.SnippetString(snippet.body)
    );
  }

  async function insertFromView(name) {
    const editor = vscode.window.activeTextEditor;

    if (!editor) {
      await vscode.window.showInformationMessage(
        "Open a file before inserting a snippet."
      );
      return;
    }

    const session = await getGitHubSession();

    if (!session || !cache || cache.accountId !== session.account.id) {
      await updateView();
      return;
    }

    const snippet = parseSnippets(cache.text)
      .find((candidate) => candidate.name === name);

    if (snippet) await insertSnippet(editor, snippet);
  }

  async function onViewMessage(message) {
    if (message.command === "ready") {
      // Start the refresh first so the panel can report that it is loading.
      const refreshing = refresh(false);
      await updateView();
      await refreshing;
    } else if (message.command === "signIn") {
      await refresh(true);
    } else if (message.command === "insert") {
      await insertFromView(message.name);
    } else if (message.command === "settings") {
      await vscode.commands.executeCommand(
        "workbench.action.openSettings",
        "RepoSnippets.github"
      );
    }
  }

  async function reportErrors(action) {
    try {
      await action();
    } catch (error) {
      await vscode.window.showErrorMessage(
        `Repo Snippets: ${error instanceof Error ? error.message : error}`
      );
    }
  }

  const snippetsViewProvider = {
    resolveWebviewView(webviewView) {
      view = webviewView;
      const codicons = vscode.Uri.joinPath(
        context.extensionUri,
        "node_modules", "@vscode", "codicons", "dist"
      );
      webviewView.webview.options = {
        enableScripts: true,
        localResourceRoots: [codicons]
      };
      webviewView.webview.onDidReceiveMessage(
        (message) => void reportErrors(() => onViewMessage(message))
      );
      webviewView.onDidDispose(() => {
        view = undefined;
      });
      webviewView.webview.html = getViewHtml(
        webviewView.webview.cspSource,
        webviewView.webview.asWebviewUri(
          vscode.Uri.joinPath(codicons, "codicon.css")
        )
      );
    }
  };

  async function browse() {
    if (!await ensureConfigured(true)) return;

    // Capture the editor before opening the picker.
    const editor = vscode.window.activeTextEditor;

    if (!editor) {
      await vscode.window.showInformationMessage(
        "Open a file before inserting a snippet."
      );
      return;
    }

    await refresh(true);

    const session = await getGitHubSession();

    if (!session || !cache || cache.accountId !== session.account.id) return;

    const snippets = parseSnippets(cache.text);
    const language = editor.document.languageId;

    const filter = await vscode.window.showQuickPick(
      [
        {
          label: `Current file language: ${language}`,
          value: "current"
        },
        {
          label: "All file language types",
          value: "all"
        }
      ],
      {
        title: "Filter Repo Snippets",
        placeHolder: "Choose which snippets to show"
      }
    );

    if (!filter) return;

    const items = snippets
      .filter((snippet) =>
        filter.value === "all" ||
        snippetMatchesLanguage(snippet, language)
      )
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((snippet) => ({
        label: snippet.name,
        description: [
          snippet.prefix,
          snippet.scope || "all languages"
        ]
          .filter(Boolean)
          .join(" • "),
        detail: snippet.description || snippet.body.slice(0, 180),
        snippet
      }));

    if (!items.length) {
      await vscode.window.showInformationMessage("No Repo Snippets found.");
      return;
    }

    const selected = await vscode.window.showQuickPick(items, {
      title: `Repo Snippets · ${settings.branch}`,
      placeHolder: "Search names, prefixes, descriptions, or languages",
      matchOnDescription: true,
      matchOnDetail: true
    });

    if (!selected || editor.document.isClosed) return;

    await insertSnippet(editor, selected.snippet);
  }

  const completionProvider =
    vscode.languages.registerCompletionItemProvider(
      [
      { language: "sql" },
      { language: "r" },
      { language: "python" },
      { language: "julia" },
      { language: "*" }
      ],
      {
        provideCompletionItems(document, position) {
          output.appendLine(
            `Completion provider called: language=${document.languageId}, ` +
            `file=${document.fileName}, ` +
            `position=${position.line}:${position.character}`
          );

          if (!cache?.text) {
            return [];
          }

          let snippets;

          try {
            snippets = parseSnippets(cache.text);
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);

            output.appendLine(
              `Could not provide snippet completions: ${message}`
            );

            return [];
          }

          const languageId = document.languageId;
          const wordRange = document.getWordRangeAtPosition(position);
          const completionItems = [];

          output.appendLine(
            `Current word: ${
              wordRange ? JSON.stringify(document.getText(wordRange)) : "<none>"
            }`
          );

          for (const snippet of snippets) {
            if (!snippetMatchesLanguage(snippet, languageId)) {
              continue;
            }

            for (const prefix of snippet.prefixes) {
              if (!prefix.trim()) {
                continue;
              }

              const item = new vscode.CompletionItem(
                {
                  label: prefix,
                  description: snippet.name
                },
                vscode.CompletionItemKind.Snippet
              );

              item.insertText = new vscode.SnippetString(snippet.body);
              item.filterText = prefix;
              item.sortText = `0-${prefix}-${snippet.name}`;
              item.detail = `Repo Snippet: ${snippet.name}`;

              item.documentation = new vscode.MarkdownString(
                snippet.description ||
                `Insert the shared snippet "${snippet.name}".`
              );

              if (wordRange) {
                item.range = wordRange;
              }

              completionItems.push(item);
            }
          }
          output.appendLine(
            `Returning ${completionItems.length} completion items for ${languageId}.`
          );
          return completionItems;
        }
      }
    );

  context.subscriptions.push(
    output,
    completionProvider,
    vscode.window.registerWebviewViewProvider(
      "RepoSnippets.snippetsView",
      snippetsViewProvider
    ),
    vscode.window.onDidChangeActiveTextEditor(() => void updateView()),
    // Changing a file's language mode reopens its document.
    vscode.workspace.onDidOpenTextDocument(() => void updateView()),
    vscode.commands.registerCommand("RepoSnippets.browse", () =>
      reportErrors(browse)
    ),
    vscode.commands.registerCommand("RepoSnippets.openSettings", () =>
      vscode.commands.executeCommand(
        "workbench.action.openSettings",
        `@ext:${context.extension.id}`
      )
    ),
    vscode.commands.registerCommand("RepoSnippets.refresh", async () => {
      await refresh(true);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("RepoSnippets")) return;

      const newSettings = getSettings();
      const newKey = `snippets:${JSON.stringify(newSettings)}`;
      if (newKey === cacheKey) return;

      settings = newSettings;
      cacheKey = newKey;
      settingsVersion++;
      cache = context.globalState.get(cacheKey);
      lastError = undefined;
      void refresh(false);
      void updateView();
    }),
    vscode.authentication.onDidChangeSessions((event) => {
      if (event.provider.id === "github") {
        void refresh(false);
      }
    })
  );

  const timer = setInterval(() => void refresh(false), settings.REFRESH_MS);

  context.subscriptions.push({
    dispose() {
      disposed = true;
      clearInterval(timer);
    }
  });

  void refresh(false);
}

module.exports = { activate };