use bf_patcher::error::Error;
use bf_patcher::events::Events;
use bf_patcher::{locate, ops};
use clap::{Parser, Subcommand};
use std::path::PathBuf;
use std::process::ExitCode;

const PROTOCOL: u32 = 1;

/// Exit codes: 0 ok, 10 incompatible (nothing touched), 20 failed (game folder unchanged or
/// rolled back), 30 rollback/uninstall failed (restore manually from the reported backup dir).
/// Usage errors from the argument parser exit with 2.
#[derive(Parser)]
#[command(name = "bf-patcher", version, about = "Babelforge patcher")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Print a handshake line (version/protocol/os)
    Hello,
    /// Find candidate game folders (currently: validates --game against the manifest anchors)
    Locate {
        #[arg(long)]
        manifest: PathBuf,
        #[arg(long)]
        game: Option<PathBuf>,
    },
    /// Verify anchors and source hashes without touching anything
    Check {
        #[arg(long)]
        manifest: PathBuf,
        #[arg(long)]
        game: PathBuf,
        /// Check the verified originals when this project is already installed
        #[arg(long)]
        update: bool,
    },
    /// Transactional install (backup + journal + atomic writes + receipt)
    Apply {
        #[arg(long)]
        manifest: PathBuf,
        #[arg(long)]
        game: PathBuf,
        #[arg(long)]
        payload: PathBuf,
        /// Update an installed patch from the same project
        #[arg(long)]
        update: bool,
    },
    /// Restore the originals of an installed patch (requires its install receipt)
    Uninstall {
        #[arg(long)]
        game: PathBuf,
        #[arg(long = "patch-id")]
        patch_id: String,
        /// Check every target and original backup before restoring
        #[arg(long)]
        strict: bool,
    },
    /// Undo an interrupted install from its journal (idempotent)
    Rollback {
        #[arg(long)]
        game: PathBuf,
        #[arg(long = "patch-id")]
        patch_id: String,
    },
    /// List installed patches (receipts) and interrupted transactions
    Status {
        #[arg(long)]
        game: PathBuf,
        /// Verify the installed files and backed-up originals against the receipt
        #[arg(long)]
        verify: bool,
    },
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let mut stdout = std::io::stdout().lock();
    let mut ev = Events::new(&mut stdout);
    let res: Result<(), Error> = match cli.command {
        Command::Hello => {
            println!(
                "{{\"event\":\"hello\",\"name\":\"bf-patcher\",\"version\":\"{}\",\"protocol\":{},\"os\":\"{}\"}}",
                env!("CARGO_PKG_VERSION"),
                PROTOCOL,
                std::env::consts::OS
            );
            Ok(())
        }
        Command::Locate { manifest, game } => locate::locate(&manifest, game.as_deref(), &mut ev),
        Command::Check {
            manifest,
            game,
            update,
        } => {
            let check = if update {
                ops::check_update
            } else {
                ops::check
            };
            check(&manifest, &game, &mut ev)
        }
        Command::Apply {
            manifest,
            game,
            payload,
            update,
        } => {
            let apply = if update {
                ops::apply_update
            } else {
                ops::apply
            };
            apply(
                &manifest,
                &game,
                &payload,
                &mut ev,
                ops::ApplyOptions::default(),
            )
        }
        Command::Uninstall { game, patch_id, strict } => {
            let uninstall = if strict { ops::uninstall_strict } else { ops::uninstall };
            uninstall(&game, &patch_id, &mut ev)
        }
        Command::Rollback { game, patch_id } => ops::rollback(&game, &patch_id, &mut ev),
        Command::Status { game, verify } => ops::status_with_integrity(&game, &mut ev, verify),
    };
    match res {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            ev.emit(e.to_json());
            ExitCode::from(e.exit_code())
        }
    }
}
