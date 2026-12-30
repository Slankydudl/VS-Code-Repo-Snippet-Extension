const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const https = require("node:https");
const Module = require("node:module");
const test = require("node:test");
const vm = require("node:vm");

function setup(t, initialSettings = {}) {
  const settings = { ...initialSettings };
  const commands = new Map();
  const storage = new Map();
  const requests = [];
  const messages = [];
  const posted = [];
  const inserted = [];
  let configurationChanged;
  let viewProvider;
  let receiveMessage;
  let webview;
  let signedIn = true;
  let authenticationCalls = 0;
  let openSettingsCalls = 0;
  const disposable = { dispose() {} };
  const vscode = {
    Uri: { joinPath: (base, ...parts) => [base, ...parts].join("/") },
    workspace: {
      getConfiguration: () => ({ get: (name, fallback) => settings[name] ?? fallback }),
      onDidChangeConfiguration: (handler) => {
        configurationChanged = handler;
        return disposable;
      },
      onDidOpenTextDocument: () => disposable
    },
    window: {
      activeTextEditor: {
        document: { languageId: "python" },
        insertSnippet: async (snippet) => inserted.push(snippet.value)
      },
      onDidChangeActiveTextEditor: () => disposable,
      showTextDocument: async () => {},
      createOutputChannel: () => ({ ...disposable, appendLine() {} }),
      registerWebviewViewProvider: (id, provider) => {
        viewProvider = provider;
        return disposable;
      },
      showInformationMessage: async (message) => {
        messages.push(message);
        return "Open Settings";
      },
      showWarningMessage: async (message) => messages.push(message)
    },
    SnippetString: class {
      constructor(value) { this.value = value; }
    },
    commands: {
      registerCommand: (name, handler) => {
        commands.set(name, handler);
        return disposable;
      },
      executeCommand: async (name) => {
        if (name === "workbench.action.openSettings") openSettingsCalls++;
      }
    },
    authentication: {
      getSession: async () => {
        authenticationCalls++;
        if (!signedIn) return undefined;
        return { account: { id: "account" }, accessToken: "token" };
      },
      onDidChangeSessions: () => disposable
    },
    languages: { registerCompletionItemProvider: () => disposable }
  };
  const originalLoad = Module._load;
  const originalGet = https.get;
  Module._load = function (name, ...args) {
    return name === "vscode" ? vscode : originalLoad.call(this, name, ...args);
  };
  https.get = (url, options, callback) => {
    const request = new EventEmitter();
    request.setTimeout = () => {};
    requests.push({
      url,
      respond(body) {
        const response = new EventEmitter();
        response.statusCode = 200;
        response.headers = {};
        callback(response);
        response.emit("data", Buffer.from(body));
        response.emit("end");
      }
    });
    return request;
  };

  const extensionPath = require.resolve("../extension");
  delete require.cache[extensionPath];
  const extension = require(extensionPath);
  Module._load = originalLoad;

  const context = {
    extensionUri: "extension",
    subscriptions: [],
    globalState: {
      get: (key) => storage.get(key),
      update: async (key, value) => {
        if (value === undefined) storage.delete(key);
        else storage.set(key, value);
      }
    }
  };
  extension.activate(context);
  t.after(() => {
    context.subscriptions.forEach((item) => item.dispose());
    https.get = originalGet;
    delete require.cache[extensionPath];
  });
  return {
    commands,
    messages,
    requests,
    settings,
    storage,
    get authenticationCalls() { return authenticationCalls; },
    get openSettingsCalls() { return openSettingsCalls; },
    posted,
    inserted,
    signOut() { signedIn = false; },
    openView() {
      webview = {
        asWebviewUri: (uri) => uri,
        onDidReceiveMessage: (handler) => { receiveMessage = handler; },
        postMessage: async (message) => posted.push(message)
      };
      viewProvider.resolveWebviewView({
        onDidDispose: () => disposable,
        webview
      });
      receiveMessage({ command: "ready" });
    },
    get html() { return webview.html; },
    send(message) { receiveMessage(message); },
    changeConfiguration() {
      configurationChanged({ affectsConfiguration: () => true });
    }
  };
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("first launch activates and offers settings without authenticating", async (t) => {
  const app = setup(t);
  await flush();
  assert.equal(app.authenticationCalls, 0);
  await app.commands.get("RepoSnippets.browse")();
  assert.match(app.messages[0], /GitHub owner and repository/);
  assert.equal(app.openSettingsCalls, 1);
  await app.commands.get("RepoSnippets.refresh")();
  assert.equal(app.openSettingsCalls, 2);
  assert.equal(app.authenticationCalls, 0);
});

test("adding repository settings starts a refresh without reloading", async (t) => {
  const app = setup(t);
  app.settings.githubOwner = "owner";
  app.settings.githubRepository = "repo";
  app.changeConfiguration();
  await flush();
  assert.equal(app.requests.length, 1);
  assert.match(app.requests[0].url, /repos\/owner\/repo\//);
  app.requests[0].respond('{"Example":{"prefix":"ex","body":"hello"}}');
  await flush();
  assert.equal(app.storage.size, 1);
});

test("a settings change discards an in-flight response and refreshes the new repo", async (t) => {
  const app = setup(t, { githubOwner: "owner", githubRepository: "old" });
  await flush();
  assert.equal(app.requests.length, 1);
  app.settings.githubRepository = "new";
  app.changeConfiguration();
  app.requests[0].respond('{"Old":{"prefix":"old","body":"old"}}');
  await flush();
  assert.equal(app.requests.length, 2);
  assert.match(app.requests[1].url, /repos\/owner\/new\//);
  app.requests[1].respond('{"New":{"prefix":"new","body":"new"}}');
  await flush();
  assert.equal(app.storage.size, 1);
  assert.match([...app.storage.values()][0].text, /"New"/);
});

test("the panel lists snippets, inserts on request and hides them after sign-out", async (t) => {
  const app = setup(t, { githubOwner: "owner", githubRepository: "repo" });
  await flush();
  app.openView();
  await flush();
  assert.equal(app.posted.at(-1).message, "Loading snippets…");

  app.requests[0].respond(JSON.stringify({
    Query: { prefix: "q", body: "SELECT 1", scope: "sql" },
    Loop: { prefix: "lp", body: ["for x in y:", "    pass"], scope: "Python, SQL" },
    Common: { prefix: "c", body: "common" }
  }));
  await flush();
  const listed = app.posted.at(-1);
  assert.equal(listed.language, "python");
  assert.deepEqual(
    listed.snippets.map((snippet) => [snippet.name, snippet.scopes]),
    [["Common", []], ["Loop", ["python", "sql"]], ["Query", ["sql"]]]
  );
  assert.deepEqual(
    listed.snippets.map((snippet) => snippet.icons),
    [[], ["_python", "_db"], ["_db"]]
  );

  app.send({ command: "insert", name: "Loop" });
  await flush();
  assert.deepEqual(app.inserted, ["for x in y:\n    pass"]);

  app.signOut();
  app.send({ command: "insert", name: "Loop" });
  await flush();
  assert.equal(app.inserted.length, 1);
  assert.equal(app.posted.at(-1).action, "signIn");
  assert.deepEqual(app.posted.at(-1).snippets, []);
});

test("panel language choices filter scoped and unscoped snippets", async (t) => {
  const app = setup(t);
  app.openView();

  class Element {
    constructor() { this.children = []; this.handlers = {}; this.value = ""; }
    addEventListener(type, handler) { this.handlers[type] = handler; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    trigger(type) { this.handlers[type](); }
  }
  const elements = Object.fromEntries(
    ["filter", "filterSummary", "languageOptions", "currentLanguage", "clearLanguages",
      "search", "message", "action", "list"].map((id) => [id, new Element()])
  );
  const window = new Element();
  let saved;
  const vscode = { getState: () => saved, setState: (value) => { saved = value; }, postMessage() {} };
  const script = app.html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
  vm.runInNewContext(script, {
    document: { getElementById: (id) => elements[id], createElement: () => new Element() },
    window, acquireVsCodeApi: () => vscode
  });
  const update = (language) => window.handlers.message({ data: {
    language,
    snippets: [
      { name: "Python", scopes: ["python"], icons: [], meta: "", detail: "" },
      { name: "SQL", scopes: ["sql"], icons: [], meta: "", detail: "" },
      { name: "Both", scopes: ["python", "sql"], icons: [], meta: "", detail: "" },
      { name: "Common", scopes: [], icons: [], unscoped: true, meta: "", detail: "" }
    ]
  } });
  const names = () => elements.list.children.map((item) => item.children[0].children[0].children.at(-1).textContent);
  const icons = () => elements.list.children.map((item) =>
    item.children[0].children[0].children[0].children.map(
      (icon) => icon.textContent || icon.className.split(" ")[1]
    ));

  update("python");
  assert.deepEqual(names(), ["Python", "Both", "Common"]);
  const sql = elements.languageOptions.children[1].children[0];
  sql.checked = true;
  sql.trigger("change");
  assert.deepEqual(names(), ["SQL", "Both", "Common"]);
  const python = elements.languageOptions.children[0].children[0];
  python.checked = true;
  python.trigger("change");
  assert.deepEqual(names(), ["Python", "SQL", "Both", "Common"]);
  elements.filter.open = true;
  elements.clearLanguages.trigger("click");
  assert.equal(elements.filter.open, false);
  assert.deepEqual(names(), ["Python", "SQL", "Both", "Common"]);
  elements.currentLanguage.trigger("click");
  update("sql");
  assert.deepEqual(names(), ["SQL", "Both", "Common"]);
  update("javascript");
  assert.deepEqual(names(), ["Common"]);
  update(undefined);
  assert.deepEqual(names(), ["Python", "SQL", "Both", "Common"]);
  assert.equal(saved.filter, "current");
  // A card shows up to three language icons then "+", or a globe when unscoped.
  window.handlers.message({ data: { snippets: [
    { name: "Four", scopes: ["python", "sql", "r", "julia"], icons: ["_python", "_db", "_R"], meta: "", detail: "" },
    { name: "Three", scopes: ["python", "sql", "r"], icons: ["_python", "_db", "_R"], meta: "", detail: "" },
    { name: "Common", scopes: [], icons: [], unscoped: true, meta: "", detail: "" }
  ] } });
  assert.deepEqual(icons(), [
    ["seti-_python", "seti-_db", "seti-_R", "+"],
    ["seti-_python", "seti-_db", "seti-_R"],
    ["codicon-globe"]
  ]);
});

