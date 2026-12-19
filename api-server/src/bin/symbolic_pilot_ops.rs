//! Operator maintenance and preflight CLI for the Internal Symbolic Expense Pilot.
//!
//! Subcommands:
//! - `preflight`
//! - `verify-pair --row-json <path> --organization-id <u64> --actor <hex> [--run-json <path> --receipt-json <path>]`
//! - `reconcile-orphans --referenced-keys-file <path> --grace-seconds <u64> [--execute | --dry-run] [--now-unix <i64>]`
//! - `delete-pair --artifact-key <key>`

use std::{path::PathBuf, process::ExitCode};

use api_server::reports::pilot_preflight::{
    delete_pair_by_key, load_report_artifact_store_from_env, reconcile_orphans_from_file,
    validate_pilot_preflight, verify_pair_from_files, PilotPreflightInput,
};
use serde::Serialize;

const USAGE: &str = "\
Usage: symbolic_pilot_ops <subcommand> [options]

Subcommands:
  preflight
      Validate Internal Pilot environment prerequisites and print a redacted JSON report.

  verify-pair --row-json <path> --organization-id <u64> --actor <hex> [--run-json <path> --receipt-json <path>]
      Verify both the symbolic PDF object and its .pdf.private.json sidecar in the configured store.

  reconcile-orphans --referenced-keys-file <path> --grace-seconds <u64> [--execute | --dry-run] [--now-unix <i64>]
      Reconcile unreferenced symbolic artifacts against persisted artifact keys (defaults to dry-run).

  delete-pair --artifact-key <key>
      Idempotently delete a symbolic PDF and its .pdf.private.json sidecar.
";

#[derive(Debug, PartialEq, Eq)]
enum Command {
    Help,
    Preflight,
    VerifyPair {
        row_json: PathBuf,
        organization_id: u64,
        actor: String,
        run_json: Option<PathBuf>,
        receipt_json: Option<PathBuf>,
    },
    ReconcileOrphans {
        referenced_keys_file: PathBuf,
        grace_seconds: u64,
        execute: bool,
        now_unix: Option<i64>,
    },
    DeletePair {
        artifact_key: String,
    },
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
enum CliError {
    #[error("missing subcommand; run with --help for usage")]
    MissingSubcommand,
    #[error("unknown subcommand '{0}'; run with --help for usage")]
    UnknownSubcommand(String),
    #[error("unexpected argument '{0}'")]
    UnexpectedArg(String),
    #[error("missing value for flag '{0}'")]
    MissingValue(&'static str),
    #[error("missing required flag '{0}'")]
    MissingRequiredFlag(&'static str),
    #[error("invalid value for '{flag}': {reason}")]
    InvalidValue {
        flag: &'static str,
        reason: &'static str,
    },
    #[error("conflicting flags: {0}")]
    ConflictingFlags(&'static str),
}

#[derive(Serialize)]
struct ErrorEnvelope<'a> {
    ok: bool,
    error: &'a str,
}

fn parse_args(args: &[String]) -> Result<Command, CliError> {
    let Some((subcommand, rest)) = args.split_first() else {
        return Err(CliError::MissingSubcommand);
    };

    match subcommand.as_str() {
        "--help" | "-h" | "help" => Ok(Command::Help),
        "preflight" => {
            if let Some(extra) = rest.first() {
                return Err(CliError::UnexpectedArg(extra.clone()));
            }
            Ok(Command::Preflight)
        }
        "verify-pair" => parse_verify_pair(rest),
        "reconcile-orphans" => parse_reconcile_orphans(rest),
        "delete-pair" => parse_delete_pair(rest),
        other => Err(CliError::UnknownSubcommand(other.to_owned())),
    }
}

fn take_value<'a>(
    flag: &'static str,
    iter: &mut std::slice::Iter<'a, String>,
) -> Result<&'a str, CliError> {
    iter.next()
        .map(String::as_str)
        .ok_or(CliError::MissingValue(flag))
}

fn parse_verify_pair(args: &[String]) -> Result<Command, CliError> {
    let mut row_json: Option<PathBuf> = None;
    let mut organization_id: Option<u64> = None;
    let mut actor: Option<String> = None;
    let mut run_json: Option<PathBuf> = None;
    let mut receipt_json: Option<PathBuf> = None;

    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--row-json" => {
                row_json = Some(PathBuf::from(take_value("--row-json", &mut iter)?));
            }
            "--organization-id" => {
                let raw = take_value("--organization-id", &mut iter)?;
                let parsed = raw.parse::<u64>().map_err(|_| CliError::InvalidValue {
                    flag: "--organization-id",
                    reason: "expected unsigned 64-bit integer",
                })?;
                organization_id = Some(parsed);
            }
            "--actor" => {
                let raw = take_value("--actor", &mut iter)?;
                if raw.trim().is_empty() {
                    return Err(CliError::InvalidValue {
                        flag: "--actor",
                        reason: "expected non-empty hex identity",
                    });
                }
                actor = Some(raw.to_owned());
            }
            "--run-json" => {
                run_json = Some(PathBuf::from(take_value("--run-json", &mut iter)?));
            }
            "--receipt-json" => {
                receipt_json = Some(PathBuf::from(take_value("--receipt-json", &mut iter)?));
            }
            "--help" | "-h" => return Ok(Command::Help),
            other => return Err(CliError::UnexpectedArg(other.to_owned())),
        }
    }

    if run_json.is_some() != receipt_json.is_some() {
        return Err(CliError::ConflictingFlags(
            "--run-json and --receipt-json must be provided together",
        ));
    }

    Ok(Command::VerifyPair {
        row_json: row_json.ok_or(CliError::MissingRequiredFlag("--row-json"))?,
        organization_id: organization_id
            .ok_or(CliError::MissingRequiredFlag("--organization-id"))?,
        actor: actor.ok_or(CliError::MissingRequiredFlag("--actor"))?,
        run_json,
        receipt_json,
    })
}

fn parse_reconcile_orphans(args: &[String]) -> Result<Command, CliError> {
    let mut referenced_keys_file: Option<PathBuf> = None;
    let mut grace_seconds: Option<u64> = None;
    let mut execute = false;
    let mut explicit_dry_run = false;
    let mut now_unix: Option<i64> = None;

    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--referenced-keys-file" => {
                referenced_keys_file = Some(PathBuf::from(take_value(
                    "--referenced-keys-file",
                    &mut iter,
                )?));
            }
            "--grace-seconds" => {
                let raw = take_value("--grace-seconds", &mut iter)?;
                let parsed = raw.parse::<u64>().map_err(|_| CliError::InvalidValue {
                    flag: "--grace-seconds",
                    reason: "expected unsigned 64-bit integer",
                })?;
                grace_seconds = Some(parsed);
            }
            "--execute" => {
                execute = true;
            }
            "--dry-run" => {
                explicit_dry_run = true;
            }
            "--now-unix" => {
                let raw = take_value("--now-unix", &mut iter)?;
                let parsed = raw.parse::<i64>().map_err(|_| CliError::InvalidValue {
                    flag: "--now-unix",
                    reason: "expected signed 64-bit unix timestamp",
                })?;
                now_unix = Some(parsed);
            }
            "--help" | "-h" => return Ok(Command::Help),
            other => return Err(CliError::UnexpectedArg(other.to_owned())),
        }
    }

    if execute && explicit_dry_run {
        return Err(CliError::ConflictingFlags(
            "--execute and --dry-run cannot be combined",
        ));
    }

    Ok(Command::ReconcileOrphans {
        referenced_keys_file: referenced_keys_file
            .ok_or(CliError::MissingRequiredFlag("--referenced-keys-file"))?,
        grace_seconds: grace_seconds.ok_or(CliError::MissingRequiredFlag("--grace-seconds"))?,
        execute,
        now_unix,
    })
}

fn parse_delete_pair(args: &[String]) -> Result<Command, CliError> {
    let mut artifact_key: Option<String> = None;

    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--artifact-key" => {
                let raw = take_value("--artifact-key", &mut iter)?;
                if raw.trim().is_empty() {
                    return Err(CliError::InvalidValue {
                        flag: "--artifact-key",
                        reason: "expected non-empty artifact key",
                    });
                }
                artifact_key = Some(raw.to_owned());
            }
            "--help" | "-h" => return Ok(Command::Help),
            other => return Err(CliError::UnexpectedArg(other.to_owned())),
        }
    }

    Ok(Command::DeletePair {
        artifact_key: artifact_key.ok_or(CliError::MissingRequiredFlag("--artifact-key"))?,
    })
}

fn print_json<T: Serialize>(value: &T) -> bool {
    match serde_json::to_string_pretty(value) {
        Ok(encoded) => {
            println!("{encoded}");
            true
        }
        Err(error) => {
            eprintln!("failed to serialize JSON output: {error}");
            false
        }
    }
}

fn print_error(message: &str) -> ExitCode {
    let envelope = ErrorEnvelope {
        ok: false,
        error: message,
    };
    if !print_json(&envelope) {
        eprintln!("{message}");
    }
    ExitCode::FAILURE
}

#[tokio::main]
async fn main() -> ExitCode {
    let raw_args: Vec<String> = std::env::args().skip(1).collect();
    let command = match parse_args(&raw_args) {
        Ok(cmd) => cmd,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::FAILURE;
        }
    };

    match command {
        Command::Help => {
            print!("{USAGE}");
            ExitCode::SUCCESS
        }
        Command::Preflight => {
            let input = PilotPreflightInput::from_env();
            let report = validate_pilot_preflight(&input);
            if !print_json(&report) {
                return ExitCode::FAILURE;
            }
            if report.ok {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        Command::VerifyPair {
            row_json,
            organization_id,
            actor,
            run_json,
            receipt_json,
        } => {
            let store = match load_report_artifact_store_from_env() {
                Ok(store) => store,
                Err(error) => return print_error(&error.to_string()),
            };
            let program_paths = match (run_json.as_deref(), receipt_json.as_deref()) {
                (Some(run), Some(receipt)) => Some((run, receipt)),
                _ => None,
            };
            match verify_pair_from_files(&store, &row_json, organization_id, &actor, program_paths)
                .await
            {
                Ok(outcome) => {
                    if print_json(&outcome) {
                        ExitCode::SUCCESS
                    } else {
                        ExitCode::FAILURE
                    }
                }
                Err(error) => print_error(&error.to_string()),
            }
        }
        Command::ReconcileOrphans {
            referenced_keys_file,
            grace_seconds,
            execute,
            now_unix,
        } => {
            let store = match load_report_artifact_store_from_env() {
                Ok(store) => store,
                Err(error) => return print_error(&error.to_string()),
            };
            let now = now_unix.unwrap_or_else(|| chrono::Utc::now().timestamp());
            match reconcile_orphans_from_file(
                &store,
                &referenced_keys_file,
                now,
                grace_seconds,
                execute,
            )
            .await
            {
                Ok(report) => {
                    if print_json(&report) {
                        ExitCode::SUCCESS
                    } else {
                        ExitCode::FAILURE
                    }
                }
                Err(error) => print_error(&error.to_string()),
            }
        }
        Command::DeletePair { artifact_key } => {
            let store = match load_report_artifact_store_from_env() {
                Ok(store) => store,
                Err(error) => return print_error(&error.to_string()),
            };
            match delete_pair_by_key(&store, &artifact_key).await {
                Ok(outcome) => {
                    if print_json(&outcome) {
                        ExitCode::SUCCESS
                    } else {
                        ExitCode::FAILURE
                    }
                }
                Err(error) => print_error(&error.to_string()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vec_args(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| (*item).to_owned()).collect()
    }

    #[test]
    fn parses_preflight_and_help() {
        assert_eq!(
            parse_args(&vec_args(&["preflight"])),
            Ok(Command::Preflight)
        );
        assert_eq!(parse_args(&vec_args(&["--help"])), Ok(Command::Help));
        assert!(parse_args(&vec_args(&["preflight", "--extra"])).is_err());
        assert!(parse_args(&vec_args(&[])).is_err());
    }

    #[test]
    fn parses_verify_pair_with_and_without_program_files() {
        let parsed = parse_args(&vec_args(&[
            "verify-pair",
            "--row-json",
            "row.json",
            "--organization-id",
            "7",
            "--actor",
            "aaaa",
        ]));
        assert_eq!(
            parsed,
            Ok(Command::VerifyPair {
                row_json: PathBuf::from("row.json"),
                organization_id: 7,
                actor: "aaaa".into(),
                run_json: None,
                receipt_json: None,
            })
        );

        let partial_program = parse_args(&vec_args(&[
            "verify-pair",
            "--row-json",
            "row.json",
            "--organization-id",
            "7",
            "--actor",
            "aaaa",
            "--run-json",
            "run.json",
        ]));
        assert!(partial_program.is_err());
    }

    #[test]
    fn reconcile_orphans_defaults_to_dry_run_and_rejects_conflicting_modes() {
        let default_mode = parse_args(&vec_args(&[
            "reconcile-orphans",
            "--referenced-keys-file",
            "refs.json",
            "--grace-seconds",
            "600",
        ]));
        assert_eq!(
            default_mode,
            Ok(Command::ReconcileOrphans {
                referenced_keys_file: PathBuf::from("refs.json"),
                grace_seconds: 600,
                execute: false,
                now_unix: None,
            })
        );

        let execute_mode = parse_args(&vec_args(&[
            "reconcile-orphans",
            "--referenced-keys-file",
            "refs.json",
            "--grace-seconds",
            "600",
            "--execute",
        ]));
        assert_eq!(
            execute_mode,
            Ok(Command::ReconcileOrphans {
                referenced_keys_file: PathBuf::from("refs.json"),
                grace_seconds: 600,
                execute: true,
                now_unix: None,
            })
        );

        let conflict = parse_args(&vec_args(&[
            "reconcile-orphans",
            "--referenced-keys-file",
            "refs.json",
            "--grace-seconds",
            "600",
            "--dry-run",
            "--execute",
        ]));
        assert!(conflict.is_err());
    }

    #[test]
    fn parses_delete_pair() {
        let parsed = parse_args(&vec_args(&[
            "delete-pair",
            "--artifact-key",
            "expense-review-a-b.pdf",
        ]));
        assert_eq!(
            parsed,
            Ok(Command::DeletePair {
                artifact_key: "expense-review-a-b.pdf".into(),
            })
        );
        assert!(parse_args(&vec_args(&["delete-pair"])).is_err());
    }
}
