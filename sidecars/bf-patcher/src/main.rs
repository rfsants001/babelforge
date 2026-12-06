use clap::{Parser, Subcommand};
use std::process::ExitCode;

const PROTOCOL: u32 = 1;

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
    Locate,
    Check,
    Apply,
    Uninstall,
    Rollback,
    Status,
}

fn main() -> ExitCode {
    match Cli::parse().command {
        Command::Hello => {
            println!(
                "{{\"event\":\"hello\",\"name\":\"bf-patcher\",\"version\":\"{}\",\"protocol\":{},\"os\":\"{}\"}}",
                env!("CARGO_PKG_VERSION"),
                PROTOCOL,
                std::env::consts::OS
            );
            ExitCode::SUCCESS
        }
        _ => {
            println!("{{\"event\":\"error\",\"code\":\"NOT_IMPLEMENTED\"}}");
            ExitCode::from(2)
        }
    }
}
