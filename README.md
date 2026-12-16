# Babelforge

<img src="assets/readme/amber-horizon.png" width="100%" alt="Babelforge — Your games. Your language. An amber cartridge above a mountain valley at sunset." />

<p align="center">
  <a href="https://nightly.link/rfsants001/babelforge/actions/runs/49717061558/babelforge-windows-setup.zip"><img src="assets/readme/download-windows.svg" width="278" height="68" alt="Download for Windows 10 and 11 (x64, ZIP)" /></a>
  <a href="https://github.com/rfsants001/babelforge/actions/workflows/package-windows.yml"><img src="assets/readme/windows-builds.svg" width="220" height="68" alt="Browse Windows builds on GitHub Actions" /></a>
</p>

**Translate game text on Windows, review each line, and share a patch.** Babelforge checks the files it can read before you start. For supported PC games, it builds an offline Windows installer. For supported console games, it exports a patch and a separate copy to open in an emulator.

[Install on Windows](#install-on-windows) · [Translate a PC game](#how-to-use) · [Console games](#console-games) · [Game coverage](#game-coverage) · [Screenshots](#screenshots) · [Build from source](#build-from-source)

<details>
  <summary><strong>▶ Watch Babelforge on Windows</strong> · 34 seconds</summary>

Follow a sample game from the library to a compatibility check, AI translation and side-by-side review. The recording uses the Portuguese interface, fictional games and a simulated translation.

<img src="assets/readme/babelforge-windows-demo.webp" width="100%" alt="The Windows app compares original and translated dialogue, switches between PC and retro games, translates a sample project and opens the editor." />

[Open the full-resolution video (MP4, 4 MB)](https://raw.githubusercontent.com/rfsants001/babelforge/main/assets/readme/babelforge-windows-demo.mp4)

</details>

## Install on Windows

Babelforge runs on **Windows 10 and 11 (x64)**. The button above downloads an unsigned preview via nightly.link. The [download on GitHub Actions](https://github.com/rfsants001/babelforge/actions/runs/49717061558) expires on January 15, 2027 at 04:21 UTC.

1. Extract `babelforge-windows-setup.zip`.
2. Run the **Babelforge Setup** `.exe`.
3. Open **Babelforge** from the Windows Start menu.

To find a newer preview, sign in to GitHub, open the latest successful [Windows build](https://github.com/rfsants001/babelforge/actions/workflows/package-windows.yml) and download `babelforge-windows-setup` under **Artifacts**. You can also [build from source](#build-from-source).

<details>
  <summary>Verify the preview ZIP with SHA-256</summary>

In PowerShell, run this command in the folder containing the ZIP.

```powershell
Get-FileHash -Algorithm SHA256 .\babelforge-windows-setup.zip
```

For the preview linked above, the hash should match `2F6B3E6FB8AB3EF931FBCF4503E337E0365E4C8F25396981290CB7EE20E76CDA`.

</details>

**Babelforge Setup** installs the app. **Export installer** creates a separate `.exe` that applies a translation to a matching version of the game. The player can run that installer offline.

## How to use

### Translate a PC game

1. **Add a game.** On first launch, finish the introduction or select **Skip introduction**. Use the top-right language selector to switch the interface to English. Choose **Add game folder** and confirm the folder. To try the workflow with synthetic text, use `fixtures/fixture-game-json/game` from this repository.
2. **Check coverage.** In **Library → PC games**, find the game by title or store and select **View report**. Check the detected engine, supported text resources and any blockers.
3. **Create a project.** Choose the translation language separately from the interface language. Brazilian Portuguese, Spanish and French are available for English source text. Existing projects keep their original target.
4. **Choose a provider.** Open **Translation AI** to configure a provider. In **Projects**, check the provider assigned to this project. Use **Glossary** to keep names and recurring terms consistent.
5. **Translate and review.** Select **Translate**. The progress panel shows coverage and token counts when the provider reports them. Resuming reuses completed work. Open **Editor** to compare the source and translation, search by file or text, and review flagged lines.
6. **Build the installer.** On **Export installer**, enter the title, authors and license. Choose **Generate installer**. If placeholders, line breaks or characters incompatible with the destination encoding block the build, follow the issue link to the affected segment. Choose an output folder when validation passes.

### Console games

Open **Library → Retro**. You need your own game dump, a compatible emulator and a text profile for the exact revision of the game. A profile describes the text fields, their offsets, byte limits and encoding. Recognizing a cartridge or disc format alone does not locate its dialogue.

1. Choose a ROM, disc image or readable PS3 disc folder. Select the target language and import the matching profile. **Save profile template** gives profile authors a starting point.
2. Select a translation provider and choose **Translate pending text**. Review the original and translated fields side by side. Save individual edits and resolve any byte-limit, encoding or placeholder warnings.
3. Select **Export patch and playable copy**. Open the copy in your emulator and verify the translated text in context. Keep the original for future revisions and share only the patch.

The Retro workflow recognizes supported formats for NES, Super Nintendo, Mega Drive / Genesis, Nintendo 64, Game Boy, Game Boy Color, Game Boy Advance, PlayStation, PS2 and PS3. Cartridge exports use BPS. Supported disc images use xdelta, and PS3 folders use patches for the changed files. Coverage depends on the profile, the disc layout and the game revision. Babelforge does not include games, firmware or emulators.

### Manage translations and report issues

- Expand **Installed translations** on a PC game card to check an installation, update it or restore the original files. Close the game before making changes.
- Use **Report an issue** in the Editor to link a report to a specific segment. In the Library, open the report to return to the matching project and text when available. Review any attached screenshots before sharing a report.
- Use **×** on a game card to remove it from your Library. You can keep or delete the translation project. Removing a card leaves the game files and installed patch in place.

### Connect your translation AI

- **Codex or Claude Code.** Choose the provider under **Translation AI**. Babelforge checks the Windows CLI and its sign-in status. Follow the setup prompts if the CLI or sign-in is missing. Enter a model name to override the CLI default.
- **Local or OpenAI-compatible server.** Enter the server URL and model under **Translation AI**. For a local Ollama setup, use `http://localhost:11434/v1` and the exact model name shown by `ollama list`. Add an API key if your server requires one.

## Game coverage

The project percentage measures the segments Babelforge detected. A complete project can still leave text in unsupported files or images untranslated. Check the compatibility report for the formats the adapter can read and the types of content outside its coverage.

| Adapter | Text it can extract and export |
| --- | --- |
| **Skyrim Classic** | Official English `.STRINGS`, `.DLSTRINGS`, and `.ILSTRINGS` tables, plus the separate menu dictionary when present. The adapter handles Windows-1252 game tables and the UTF-16 menu table. Mods that override descriptions, text embedded in Flash UI, scripts, images, and voices are outside this adapter's coverage. |
| **Unity Mono and IL2CPP** | English text in supported localization catalogs and CSV TextAssets. Compatibility depends on the assets used by the game. |
| **RPG Maker MV / MZ** | Supported database and event text in readable JSON files. Experimental. |
| **Ren'Py** | Generated translation entries in supported UTF-8 `.rpy` scripts. Experimental. |
| **Fixture JSON** | The synthetic Fixture Quest game bundled with the source for local testing. |

Close the game and run a newly generated translation installer to update a translation from the same Babelforge project. Select the same game folder. The installer verifies the original backups and the installed files, then replaces the previous translation automatically. If the update fails, it restores the previous translation. If it is interrupted, run the installer again to recover and retry. Windows **Installed apps** can still remove the translation and restore the original game files.

The update requires the same game build and unmodified files from the previous patch. A translation from another Babelforge project has a separate patch ID.

## Screenshots

Captured in the Windows Electron app with synthetic games. The project and editor show a 12-line English-to-Brazilian-Portuguese translation from a local test provider. The first-run introduction uses the default Portuguese interface.

### Home

<img src="assets/readme/cartridge-home.png" width="100%" alt="Home with three demo game cards, a pixel-art cartridge and a shortcut to Retro." />

### Console games

<img src="assets/readme/console-workbench.png" width="100%" alt="A Mega Drive demo with its provider selector, progress meter, original menu text and translation field." />

### Project and progress

<img src="assets/readme/translation-complete.png" width="100%" alt="All 12 Fixture Quest segments complete, with input and output token counts and a review button." />

### Translation editor

<img src="assets/readme/dialogue-review.png" width="100%" alt="English dialogue and Brazilian Portuguese translations side by side, with a highlighted player placeholder and review controls." />

<details>
  <summary>First launch and the interactive language comparison</summary>

  <img src="assets/readme/first-launch.png" width="100%" alt="The first slide of the introduction with an ASCII cartridge and a skip button." />

  <img src="assets/readme/language-comparison.png" width="100%" alt="A draggable divider compares English and Brazilian Portuguese dialogue in a fictional scene." />
</details>

<details>
  <summary>PC Library, compatibility, AI setup and export</summary>

  <p><strong>PC Library</strong></p>
  <img src="assets/readme/pc-collection.png" width="100%" alt="Searchable PC game cards with engine detection, support and installed translations." />

  <p><strong>Compatibility report</strong></p>
  <img src="assets/readme/pc-coverage-report.png" width="100%" alt="Fixture Quest compatibility report with 12 text segments and the target-language selector." />

  <p><strong>Translation AI</strong></p>
  <img src="assets/readme/provider-setup.png" width="100%" alt="Automatic setup options for Ollama, Codex and Claude Code in a demonstration profile." />

  <p><strong>Export installer</strong></p>
  <img src="assets/readme/windows-export.png" width="100%" alt="Windows installer export form with a test patch option." />

  <p><strong>Remove from Library</strong></p>
  <img src="assets/readme/keep-or-delete.png" width="100%" alt="Removal confirmation with the option to keep the translation selected." />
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

From the same PowerShell session, copy the NSIS runtime into the desktop package and generate the setup.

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
