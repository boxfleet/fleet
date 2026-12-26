use std::error::Error;
use std::fs;
use std::io::Write;
use std::process::ExitCode;

use box_policy_simulate::{case, evaluator::Evaluator, report};

const USAGE: &str = "usage: box-policy-simulate --baseline FILE.dw --candidate FILE.dw --cases FILE.jsonl [--output FILE.json]";

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("box-policy-simulate: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), Box<dyn Error>> {
    let [mut baseline, mut candidate, mut cases, mut output] = [const { None }; 4];
    let mut arguments = std::env::args().skip(1);
    while let Some(flag) = arguments.next() {
        let slot = match flag.as_str() {
            "--baseline" => &mut baseline,
            "--candidate" => &mut candidate,
            "--cases" => &mut cases,
            "--output" => &mut output,
            _ => return Err(USAGE.into()),
        };
        *slot = Some(arguments.next().ok_or(USAGE)?);
    }
    let (Some(baseline), Some(candidate), Some(cases)) = (baseline, candidate, cases) else {
        return Err(USAGE.into());
    };
    let cases = case::read(&read(&cases)?)?;
    let report = report::compare(
        Evaluator::load(&baseline, &read(&baseline)?)?,
        Evaluator::load(&candidate, &read(&candidate)?)?,
        cases,
    )?;
    if let Some(output) = output {
        let mut text = serde_json::to_string_pretty(&report)?;
        text.push('\n');
        fs::write(&output, text).map_err(|error| format!("{output}: {error}"))?;
    }
    // A reader such as `head` can close the pipe before the end, which is not a failure.
    let _ = write!(std::io::stdout(), "{report}");
    Ok(())
}

fn read(path: &str) -> Result<String, String> {
    fs::read_to_string(path).map_err(|error| format!("{path}: {error}"))
}
