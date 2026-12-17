# Babelforge

<img src="assets/readme/amber-horizon.png" width="100%" alt="Babelforge — Your games. Your language. An amber cartridge above a mountain valley at sunset." />

<p align="center">
  <a href="https://github.com/rfsants001/babelforge/releases/latest/download/Babelforge-Setup-Windows-x64.exe"><img src="assets/readme/download-windows.svg" width="278" height="68" alt="Download the latest Babelforge installer for Windows 10 or 11 (x64 EXE)" /></a>
  <a href="https://github.com/rfsants001/babelforge/releases/latest"><img src="assets/readme/windows-builds.svg" width="220" height="68" alt="Read the latest release notes on GitHub" /></a>
</p>

**Translate game text on Windows, review each line, and share a patch.** Babelforge checks the files it can read before you start. For supported PC games, it builds an offline Windows installer. For supported console games, it exports a patch and a separate copy to open in an emulator.

[Windows demo](#windows-demo) · [Install on Windows](#install-on-windows) · [Translate a PC game](#how-to-use) · [Console games](#console-games) · [Compatibility by engine](#game-coverage) · [Screenshots](#screenshots) · [Build from source](#build-from-source)

## Windows demo

See the library, translation progress and side-by-side editor in this 34-second recording. It uses the Portuguese interface, fictional games and a simulated translation.

https://github.com/user-attachments/assets/0364edda-a234-4756-a7dd-e2ddbf460821

[Download the video (MP4, 4 MB)](https://github.com/rfsants001/babelforge/releases/download/windows-2026.12.16/babelforge-windows-demo.mp4)

## Install on Windows

The **Windows 10 and 11 (x64)** installer is available directly from [GitHub Releases](https://github.com/rfsants001/babelforge/releases/latest). You can install it without a GitHub account, the Microsoft Store or a development environment.

1. [Download Babelforge-Setup-Windows-x64.exe](https://github.com/rfsants001/babelforge/releases/latest/download/Babelforge-Setup-Windows-x64.exe). Choose the `.exe` under **Assets** if you are on the release page.
2. Check the release notes and the SHA-256 checksum below. The current installer is **unsigned**, so Windows may show a SmartScreen or unknown publisher warning.
3. Run the installer, choose the installation folder and open **Babelforge** from the Start menu.

<details>
  <summary>Verify the installer with SHA-256</summary>

Open PowerShell in the folder containing the installer and run the following command.

```powershell
Get-FileHash -Algorithm SHA256 .\Babelforge-Setup-Windows-x64.exe
```

Compare the result with the entry for the installer in [SHA256SUMS.txt](https://github.com/rfsants001/babelforge/releases/latest/download/SHA256SUMS.txt). For an older build, use the checksum file from [the same release](https://github.com/rfsants001/babelforge/releases). If the values differ, do not run the installer.

</details>

**Babelforge Setup** installs the app. **Export installer** creates a separate `.exe` that applies a translation to a matching version of the game. The player can run that installer offline.

To uninstall Babelforge, open **Settings → Apps**, select **Babelforge** and choose **Uninstall**. To undo a translation, restore the game from the Library before uninstalling the app.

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

### Update a PC translation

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

Run `apps/desktop/release/Babelforge-Setup-Windows-x64.exe`.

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

## Code signing policy

Babelforge distributes standalone Windows installers through [GitHub Releases](https://github.com/rfsants001/babelforge/releases). The release notes identify the signing status of each build.

The [Windows workflow](.github/workflows/package-windows.yml) checks the product name, version and signing status before publication. For releases built with this workflow, GitHub also records which commit produced the installer. You can verify it with the [GitHub CLI](https://cli.github.com/) from the download folder.

```powershell
gh attestation verify .\Babelforge-Setup-Windows-x64.exe --repo rfsants001/babelforge
```

This optional check identifies the repository and workflow that built the file. Windows checks the publisher separately. The [December 16 build](https://github.com/rfsants001/babelforge/releases/tag/windows-2026.12.16) predates these attestations. Use its SHA-256 checksum.

## Privacy policy

Babelforge keeps your library, translation projects, progress and logs on your computer. It has no analytics service. Review exported files and diagnostics before sharing them, as they can contain game text or local paths.

When you start a translation, Babelforge sends batches of text and relevant context, such as glossary entries, to the provider you select. Provider checks and sign-in may also contact that service. For remote processing, review the policies of [OpenAI](https://openai.com/policies/privacy-policy/), [Anthropic](https://www.anthropic.com/legal/privacy), [Ollama](https://ollama.com/privacy) or your chosen server operator. For local processing, use a local endpoint with a model that runs on your computer.

## License

[MIT](LICENSE). Babelforge ships with a synthetic fixture and does not include commercial game content.

## Game coverage

In **Library → PC games**, select **View report** before starting a translation. The report checks the files in your installation, including any supported DLC it finds. **100%** means every detected segment has been translated. Text baked into images, audio and unsupported archives can still be in the original language.

These PC adapters are experimental. Games built on the same engine can store their text in different formats. For consoles, open **Library → Retro** and use a text profile that matches your exact game revision.

| Engine or platform | What Babelforge can translate | What to check |
| --- | --- | --- |
| **Unreal Engine 2 and 2.5** | Loose `.int` text, supported `.lbf` and `.ibf` bundles, subtitles and selected menu or map labels | Bundled labels need a compatible localization archive. Keep the game set to the original language after applying the patch. |
| **Unreal Engine 3** | Readable `.int` files and `.srt` subtitles in the base game and installed DLC | Look for a `Localization/INT` folder. Text stored only in cooked packages is outside coverage. |
| **Unity Mono and IL2CPP** | Supported localization catalogs and CSV TextAssets | Check which assets contain English text. Custom or encrypted formats may be unreadable. |
| **Creation Engine** | Official English `.STRINGS`, `.DLSTRINGS` and `.ILSTRINGS` tables and the separate menu dictionary | Limited to the Skyrim Classic layout. Mods can override translated tables. |
| **RPG Maker MV and MZ** | Database entries and event dialogue in readable JSON files | Custom plugin text and scripts are outside coverage. |
| **Ren'Py** | Generated translation entries in UTF-8 `.rpy` scripts | The generated translation files must be present and readable. |
| **NES, SNES, Mega Drive / Genesis, Nintendo 64, Game Boy, GB Color and GBA** | Profile-defined text fields in supported cartridge dumps | Each field has a byte limit and encoding. Export a BPS patch and a playable copy. |
| **PlayStation and PS2** | Profile-defined text in supported disc images | Check the disc layout and revision before exporting an xdelta patch. |
| **PS3** | Profile-defined text in supported images or readable disc folders | Folder exports include patches for the changed files. Test the playable copy in your emulator. |
