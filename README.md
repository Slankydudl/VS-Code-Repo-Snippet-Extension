# Repo Snippets

Browse and insert shared repository snippets within VS Code

## Usage

1. Set **Repo Snippets: Github Owner** and **Repo Snippets: Github Repository** in VS Code Settings.
2. Open a file and select its language type.
3. Click Repo Snippets in the Activity Bar.
4. Click **Sign in to GitHub** in the panel.
5. Choose a language filter, search if needed, then click a snippet to insert it.

In the language dropdown, tick one or more available languages, choose
**Current file language**, or choose **Show all languages**. Unscoped snippets
are shown for every language. If no file is open, the current-file filter shows
all snippets.

Each snippet shows icons for its first three languages, followed by **+** if it
has more. A globe marks an unscoped snippet. Language icons are from Seti, VS
Code's default file icon theme. See [Credits](#credits).

Use the **Refresh** icon at the top of the sidebar to update the snippets, or
the **gear** icon beside it to open the extension's settings.

You can also press Ctrl + Alt + S, or right-click in the editor, to use a pop-up picker instead.

Snippets refresh from main on startup, every five minutes,
and when the panel or picker opens.

Repository access is required.

## How to install

1. Ctrl + SHift + P > Extensions: install from VSIX > Repo-Snippets.vsix

## How to build yourself

1. Requires Node.js to be installed
2. From the project directory in a terminal: npm install --include=dev
3. From the project directory in a terminal: npm run package
4. say 'y' when prompted about LICENCE not found
5. Ctrl + SHift + P > Extensions: install from VSIX > Repo-Snippets.vsix

## How to release on GitHub

any change merged into main that affects either the package.json or extension.js will
automatically trigger a github action that will build and release the new version to
note: make sure to increase the version number in package.json or the release will fail.
Nothing is published if `npm test` fails.

To update the language icons to those of another VS Code release, run
`npm run update-seti -- <version>` (for example `1.151.1`), then `npm test`.
`media/seti/VERSION.txt` records the release in use.

## Credits

- Language icons: [Seti UI](https://github.com/jesseweed/seti-ui) by Jesse Weed,
  as packaged with VS Code. MIT License; see the
  [notices](media/seti/ThirdPartyNotices.txt).
- Interface icons: [Codicons](https://github.com/microsoft/vscode-codicons) by
  Microsoft, used unmodified under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).