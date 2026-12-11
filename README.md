# Babelforge

<img src="assets/readme/banner.png" width="100%" alt="Babelforge in amber, with the Windows home screen and its pixel-art cartridge." />

**Translate game text with AI, review it, and build a Windows installer players can run offline.** Babelforge checks how much of a game it can handle before you start a project.

[Install on Windows](#install-on-windows) · [How to use](#how-to-use) · [Game coverage](#game-coverage) · [Screenshots](#screenshots) · [Build from source](#build-from-source)

## Install on Windows

Babelforge is in early development and targets **Windows 10 and 11, x64**. Use a maintainer-provided setup or sign in to GitHub and download `babelforge-windows-setup` from a successful [Windows packaging run](https://github.com/rfsants001/babelforge/actions/workflows/package-windows.yml). GitHub Actions artifacts expire after 30 days. You can also [build from source](#build-from-source).

1. Extract the downloaded archive if needed.
2. Run the **Babelforge Setup** `.exe`.
3. Open **Babelforge** from the Windows Start menu.

**Babelforge Setup** installs the app. **Export installer** creates a separate `.exe` that applies a translation to a matching version of the game. The player can run that installer offline.

## How to use

1. **Open Babelforge.** On first launch, browse the introduction or select **Skip introduction** to go straight to Home.
2. **Add a game and check coverage.** Select **Add game folder**, then **View report** on the game card. The report shows the engine, the text resources the adapter found, and any blockers. To try the workflow with demo data, select `fixtures/fixture-game-json/game` from a source checkout.
3. **Create a project.** Choose **Brazilian Portuguese**, **Spanish**, or **French** as the target language for English text. An existing translation project keeps its selected language when you reopen it.
4. **Choose an AI and translate.** Select the provider under **This project's AI**. Add preferred terms in **Glossary** if needed. When the project shows **AI is ready**, select **Translate**. The progress card shows ready segments and reported input and output tokens. Restarting a translation reuses completed text and processes pending, changed, or blocked segments.
5. **Review.** Open **Editor** to compare source and target text, fix flagged segments, and save edits.
6. **Export.** Enter the title, credits, and license on **Export installer**. **Generate installer** checks placeholders, line breaks, and the destination file's encoding before it builds the patch. If a segment blocks export, open it from the error list in the Editor. After validation passes, choose the output folder.

Use the menu button next to the Babelforge logo to switch to the compact icon sidebar. To remove a game from the Library, select **×** on its card and choose whether to keep or delete its translation project.

### Connect your translation AI

- **Codex or Claude Code.** Choose the provider under **Translation AI**. Babelforge checks the Windows CLI and its sign-in status. Follow the setup prompts if the CLI or sign-in is missing. Enter a model name to override the CLI default.
- **Local or OpenAI-compatible server.** Enter the server URL and model under **Translation AI**. For a local Ollama setup, use `http://localhost:11434/v1` and the exact model name shown by `ollama list`. Add an API key if your server requires one.

## Game coverage

The project percentage measures detected segments. Check the compatibility report for the formats the adapter can read and the types of content outside its coverage.

| Adapter | Text it can extract and export |
| --- | --- |
| **Skyrim Classic** | Official English `.STRINGS`, `.DLSTRINGS`, and `.ILSTRINGS` tables, plus the separate menu dictionary when present. The adapter handles Windows-1252 game tables and the UTF-16 menu table. Mods that override descriptions, text embedded in Flash UI, scripts, images, and voices are outside this adapter's coverage. |
| **Unity Mono and IL2CPP** | English text in supported localization catalogs and CSV TextAssets. Compatibility depends on the assets used by the game. |
| **Fixture JSON** | The synthetic Fixture Quest game bundled with the source for local testing. |

Close the game and run a newly generated translation installer to update a translation from the same Babelforge project. Select the same game folder. The installer verifies the original backups and the installed files, then replaces the previous translation automatically. If the update fails, it restores the previous translation. If it is interrupted, run the installer again to recover and retry. Windows **Installed apps** can still remove the translation and restore the original game files.

The update requires the same game build and unmodified files from the previous patch. A translation from another Babelforge project has a separate patch ID.

## Screenshots

Captured in the Windows app. The project and editor screens use synthetic Fixture Quest text and a local test provider.

### Introduction

<img src="assets/readme/welcome.png" width="100%" alt="First-run introduction in Brazilian Portuguese, with the animated ASCII cartridge and a Skip introduction button." />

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

Use **PowerShell on Windows x64**. Install Git for Windows, Node.js 24, Rust stable with the MSVC toolchain, the .NET 8 SDK, and Visual Studio Build Tools with **Desktop development with C++**. For translation export and packaging, use an NSIS installation that includes **GenPat**. [Git](https://git-scm.com/install/windows) · [Node.js](https://nodejs.org/en/download) · [Rust](https://rustup.rs/) · [.NET 8 SDK](https://dotnet.microsoft.com/download/dotnet/8.0) · [Visual Studio Build Tools](https://visualstudio.microsoft.com/downloads/#build-tools-for-visual-studio) · [NSIS](https://nsis.sourceforge.io/Download)

### Clone and launch

```powershell
git clone https://github.com/rfsants001/babelforge.git
Set-Location babelforge

npm install --global pnpm@12.23.0
pnpm install --frozen-lockfile
rustup target add x86_64-pc-windows-msvc
cargo build --manifest-path sidecars/Cargo.toml --release --target x86_64-pc-windows-msvc -p bf-patcher
dotnet publish sidecars/bf-unity -c Release -r win-x64 --self-contained -p:PublishSingleFile=true -o apps/desktop/resources/tools/bf-unity
```

Set the tool paths before launching. Replace the NSIS folder below if you installed or extracted it elsewhere.

```powershell
$nsis = 'C:\Program Files (x86)\NSIS'
$env:BF_MAKENSIS = Join-Path $nsis 'makensis.exe'
$env:BF_GENPAT = Join-Path $nsis 'Bin\GenPat.exe'
$env:BF_PATCHER_EXE = (Resolve-Path 'sidecars\target\x86_64-pc-windows-msvc\release\bf-patcher.exe').Path
$env:BF_PATCHER_BIN = $env:BF_PATCHER_EXE
$env:BF_UNITY_BIN = (Resolve-Path 'apps\desktop\resources\tools\bf-unity\bf-unity.exe').Path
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
