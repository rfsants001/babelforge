# Babelforge

<img src="assets/readme/banner.png" width="100%" alt="Babelforge in amber, with the Windows home screen and its pixel-art cartridge." />

**Translate game text with AI, review it, and build a Windows installer players can run offline.** Babelforge checks how much of a game it can handle before you start a project.

[Install on Windows](#install-on-windows) · [How to use](#how-to-use) · [Screenshots](#screenshots) · [Build from source](#build-from-source)

## Install on Windows

Babelforge is in early development and targets **Windows 10 and 11, x64**. Use a maintainer-provided setup or sign in to GitHub and download `babelforge-windows-setup` from a successful [Windows packaging run](https://github.com/rfsants001/babelforge/actions/workflows/package-windows.yml). GitHub Actions artifacts expire after 30 days. You can also [build from source](#build-from-source).

1. Extract the downloaded archive if needed.
2. Run the **Babelforge Setup** `.exe`.
3. Open **Babelforge** from the Windows Start menu.

**Babelforge Setup** installs the app. **Export installer** creates a separate `.exe` that applies a translation to a matching version of the game. The player can run that installer offline.

## How to use

1. **Add a game.** Select **Add game folder** on Home or in the Library. To try it with original demo data, choose `fixtures/fixture-game-json/game` from a source checkout.
2. **Check compatibility.** Select **View report** on the game card. Read the detected engine, available translation coverage, and any blockers. Select **Create project** when the report allows it.
3. **Choose the translation AI.** Open **Translation AI** from the sidebar. Set a default for new projects or choose an available provider under **This project's AI** in **Projects**.
4. **Translate.** Add preferred terms in **Glossary** if needed. When the project shows **AI is ready**, select **Translate**. The progress card shows completed work and lets you pause, resume, or cancel.
5. **Review.** Open **Editor** to check source and translated text, fix flagged segments, and save edits.
6. **Export.** Open **Export installer**, enter the title, credits and license, then select **Generate installer** and choose an output folder.

Use the menu button next to the Babelforge logo to switch to the compact icon sidebar. To remove a game from the Library, select **×** on its card and choose whether to keep or delete its translation project.

### Connect your translation AI

- **Codex or Claude Code.** Install the CLI on Windows and sign in there, then choose it under **Translation AI**. The app checks whether the CLI is available on the same machine.
- **Local or OpenAI-compatible server.** Enter the server URL and model under **Translation AI**. For a local Ollama setup, use `http://localhost:11434/v1` and the exact model name shown by `ollama list`. Add an API key if your server requires one.

## Screenshots

Captured in the installed Windows app with the English UI. The demo uses synthetic Fixture Quest text and a local test provider.

### Home

<img src="assets/readme/home.png" width="100%" alt="Amber home screen with a pixel-art cartridge, icon sidebar, and Add game folder button." />

### Project and progress

<img src="assets/readme/project.png" width="100%" alt="Translation progress at 100 percent, provider status, and project settings for Fixture Quest." />

### Translation editor

<img src="assets/readme/editor.png" width="100%" alt="The Windows translation editor showing English source text alongside Brazilian Portuguese translations." />

<details>
  <summary>See the Library, compatibility report, removal dialog, and installer export</summary>
  <br />
  <p><strong>Library</strong></p>
  <img src="assets/readme/library.png" width="100%" alt="Fixture Quest in the Library, with the compatibility summary and a visible remove button." />

  <p><strong>Compatibility report</strong></p>
  <img src="assets/readme/compatibility.png" width="100%" alt="Fixture Quest compatibility report showing the detected engine, text count, and Create project button." />

  <p><strong>Remove from library</strong></p>
  <img src="assets/readme/removal.png" width="100%" alt="The removal dialog with separate choices to keep or delete the translation." />

  <p><strong>Export installer</strong></p>
  <img src="assets/readme/installer.png" width="100%" alt="Windows installer export form with title, authors, license, and a Generate installer button." />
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
Copy-Item -LiteralPath (Join-Path $nsis 'Bin\zlib1.dll') -Destination (Join-Path $tools 'zlib1.dll') -Force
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
