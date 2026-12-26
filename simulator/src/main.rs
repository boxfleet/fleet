use std::error::Error;
use std::fs;
use std::io::Write;
use std::process::ExitCode;

use box_policy_simulate::case::{self, Case};
use box_policy_simulate::evaluator::Evaluator;
use box_policy_simulate::report::{self, Report};
use serde::Deserialize;

const USAGE: &str = "usage: box-policy-simulate --baseline FILE.dw --candidate FILE.dw --cases FILE.jsonl [--output FILE.json]
       box-policy-simulate --stdin";

/// The exit code for a policy, a case or an argument that a person must correct.
const REFUSED: u8 = 2;

/// What a program sends with `--stdin`. The report goes to standard output as JSON.
#[derive(Deserialize)]
struct Job {
    baseline: String,
    candidate: String,
    cases: Vec<Case>,
}

enum Failure {
    Refused(String),
    Internal(Box<dyn Error>),
}

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let result = if arguments == ["--stdin"] { from_stdin() } else { from_files(arguments) };
    let (message, code) = match result {
        Ok(()) => return ExitCode::SUCCESS,
        Err(Failure::Refused(message)) => (message, ExitCode::from(REFUSED)),
        Err(Failure::Internal(error)) => (error.to_string(), ExitCode::FAILURE),
    };
    eprintln!("box-policy-simulate: {message}");
    code
}

fn from_stdin() -> Result<(), Failure> {
    let job: Job = serde_json::from_reader(std::io::stdin().lock()).map_err(refused)?;
    case::check(&job.cases).map_err(refused)?;
    let report = compare(("current policy", &job.baseline), ("draft", &job.candidate), job.cases)?;
    serde_json::to_writer(std::io::stdout().lock(), &report).map_err(internal)
}

fn from_files(arguments: Vec<String>) -> Result<(), Failure> {
    let [mut baseline, mut candidate, mut cases, mut output] = [const { None }; 4];
    let mut arguments = arguments.into_iter();
    while let Some(flag) = arguments.next() {
        let slot = match flag.as_str() {
            "--baseline" => &mut baseline,
            "--candidate" => &mut candidate,
            "--cases" => &mut cases,
            "--output" => &mut output,
            _ => return Err(refused(USAGE)),
        };
        *slot = Some(arguments.next().ok_or_else(|| refused(USAGE))?);
    }
    let (Some(baseline), Some(candidate), Some(cases)) = (baseline, candidate, cases) else {
        return Err(refused(USAGE));
    };
    let cases = case::read(&read(&cases)?).map_err(refused)?;
    let report = compare((&baseline, &read(&baseline)?), (&candidate, &read(&candidate)?), cases)?;
    if let Some(output) = output {
        let mut text = serde_json::to_string_pretty(&report).map_err(internal)?;
        text.push('\n');
        fs::write(&output, text).map_err(|error| refused(format!("{output}: {error}")))?;
    }
    // A reader such as `head` can close the pipe before the end, which is not a failure.
    let _ = write!(std::io::stdout(), "{report}");
    Ok(())
}

fn compare(baseline: (&str, &str), candidate: (&str, &str), cases: Vec<Case>) -> Result<Report, Failure> {
    let load = |(name, text): (&str, &str)| Evaluator::load(name, text).map_err(refused);
    report::compare(load(baseline)?, load(candidate)?, cases).map_err(Failure::Internal)
}

fn read(path: &str) -> Result<String, Failure> {
    fs::read_to_string(path).map_err(|error| refused(format!("{path}: {error}")))
}

fn refused(problem: impl ToString) -> Failure {
    Failure::Refused(problem.to_string())
}

fn internal(error: impl Error + 'static) -> Failure {
    Failure::Internal(Box::new(error))
}
