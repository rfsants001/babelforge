# Babelforge

<img src="assets/readme/banner.svg" width="100%" alt="Babelforge banner with a neon pixel B and a retro landscape." />

**Translate game text and package it as a standalone Windows installer.** Babelforge checks a game's compatibility, helps you translate and review its text, and builds an `.exe` players can use offline.

[Install on Windows](#install-on-windows) · [How to use](#how-to-use) · [Screenshots](#screenshots) · [Build from source](#build-from-source)

> **MVP status:** Windows 10 and 11, x64. The full workflow has been verified with **Fixture Quest**, a synthetic test game. Commercial games are not supported yet.

## Install on Windows

1. Get the **Babelforge Setup** `.exe` from a build shared by the maintainer, or [build your own](#build-from-source). There are no public release downloads yet.
2. Run the setup and complete the installation.
3. Open **Babelforge** from the Windows Start menu.

The **Babelforge Setup** installs the desktop app. The separate `.exe` created under **Export installer** installs a translation into the matching game version. Players can use that translation installer without Babelforge, AI, or an internet connection.

## How to use

1. **Add a game.** Open **Home** and select **Add game folder**. For this MVP, use the `fixtures/fixture-game-json/game` folder from the source checkout. It contains original test data.
2. **Check compatibility.** Select **View report** and read the support level and any blockers. When available, select **Create project**.
3. **Set names and style.** In **Projects**, open **Glossary** to add terms or approve suggestions. Use **Review and style settings** to enter a style guide or select an AI reviewer.
4. **Translate.** Wait for **AI is ready**, then select **Translate**. Follow progress in the project, with options to pause, resume, or cancel.
5. **Review the text.** Open **Editor** to compare the source and translation, edit rows, and apply any AI review suggestions you want to keep.
6. **Export the installer.** Open **Export installer**, enter the title, credits and license, then select **Generate installer** and choose an output folder.

### Set up local AI

The current Windows app uses an OpenAI-compatible connection and defaults to the local Ollama endpoint. Start Ollama, check the names shown by `ollama list`, then set `BF_OPENAI_MODEL` to an installed model. [Ollama for Windows](https://ollama.com/download/windows)

In PowerShell, save the model name for your Windows user:

```powershell
ollama list
$model = Read-Host 'Enter the exact name of an installed Ollama model'
[Environment]::SetEnvironmentVariable('BF_OPENAI_MODEL', $model, 'User')
```

Close Babelforge and reopen it. If the Start menu still launches it with the old environment, sign out and back in. Use **Projects → Check again** to check readiness after starting Ollama or downloading the model.

## Screenshots

The screenshots were taken on Windows with the English interface and the synthetic Fixture Quest game. The mock AI prefixes text with `[pt-BR]` so the demo can run without a model download.

**Home**

<img src="assets/readme/home.png" width="100%" alt="Babelforge home with Add game folder and five translation steps." />

**Translation editor**

<img src="assets/readme/editor.png" width="100%" alt="Editor with source and target text, protected tokens, and review filters." />

<details>
  <summary>See compatibility, glossary, and installer export</summary>

  <p><strong>Compatibility report</strong></p>
  <img src="assets/readme/compatibility.png" width="100%" alt="Compatibility report for the Fixture Quest test game." />

  <p><strong>Glossary</strong></p>
  <img src="assets/readme/glossary.png" width="100%" alt="Glossary suggestions with separate controls to generate, select, and accept terms." />

  <p><strong>Export installer</strong></p>
  <img src="assets/readme/installer.png" width="100%" alt="Installer export form with title, authors, license, and output folder." />
</details>

## Build from source

Use **PowerShell on Windows x64**. Install Git for Windows, Node.js 24, Rust stable with the MSVC toolchain, and Visual Studio Build Tools with **Desktop development with C++**. For translation export and packaging, use an NSIS installation that includes **GenPat**. [Git](https://git-scm.com/install/windows) · [Node.js](https://nodejs.org/en/download) · [Rust](https://rustup.rs/) · [Visual Studio Build Tools](https://visualstudio.microsoft.com/downloads/#build-tools-for-visual-studio) · [NSIS](https://nsis.sourceforge.io/Download)

### Clone and launch

```powershell
git clone https://github.com/rfsants001/babelforge.git
Set-Location babelforge

npm install --global pnpm@12.23.0
pnpm install --frozen-lockfile
rustup target add x86_64-pc-windows-msvc
cargo build --manifest-path sidecars/Cargo.toml --release --target x86_64-pc-windows-msvc -p bf-patcher
```

Set the tool paths before launching. Replace the NSIS folder below if you installed or extracted it elsewhere.

```powershell
$nsis = 'C:\Program Files (x86)\NSIS'
$env:BF_MAKENSIS = Join-Path $nsis 'makensis.exe'
$env:BF_GENPAT = Join-Path $nsis 'Bin\GenPat.exe'
$env:BF_PATCHER_EXE = (Resolve-Path 'sidecars\target\x86_64-pc-windows-msvc\release\bf-patcher.exe').Path
$env:BF_PATCHER_BIN = $env:BF_PATCHER_EXE
pnpm dev:desktop
```

To try the fixture without Ollama, set `$env:BF_MOCK_PROVIDER = '1'` before running `pnpm dev:desktop`. The mock only works in development builds.

### Build the Windows setup

From the same PowerShell session, copy the NSIS runtime into the desktop package and generate the setup:

```powershell
$tools = 'apps\desktop\resources\tools'
$packagedNsis = Join-Path $tools 'nsis'
New-Item -ItemType Directory -Force -Path $packagedNsis | Out-Null
Copy-Item -Path (Join-Path $nsis '*') -Destination $packagedNsis -Recurse -Force
Copy-Item -LiteralPath $env:BF_GENPAT -Destination (Join-Path $tools 'GenPat.exe') -Force
pnpm --filter '@babelforge/desktop' run pack:win --publish never
```

Run the generated **Babelforge Setup** `.exe` in `apps/desktop/release/`.

### Run checks on Windows

```powershell
pnpm lint
pnpm build
pnpm test
pnpm --filter '@babelforge/desktop-renderer' test
pnpm --filter '@babelforge/desktop' e2e
pnpm e2e:windows
```

The final command uses a disposable copy of the fixture to check patch installation, version checks, rollback, and uninstall.

## License

[MIT](LICENSE). Babelforge ships with a synthetic fixture and does not include commercial game content.
