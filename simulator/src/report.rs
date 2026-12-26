//! Compares the verdicts of two policies on the same cases.

use std::collections::BTreeMap;
use std::error::Error;
use std::fmt;

use serde::Serialize;

use crate::case::{Case, Verdict};
use crate::evaluator::{Answer, Evaluator, Outcome};

/// The Box release that Cargo.toml takes the engine from.
const BOX_VERSION: &str = "0.4.1";

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    NewlyDenied,
    NewlyPermitted,
    StillPermitted,
    StillDenied,
    Unknown,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Compared {
    #[serde(flatten)]
    pub case: Case,
    pub change: Change,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub baseline: Option<Answer>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub candidate: Option<Answer>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unknown_because: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Side {
    pub digest: String,
    pub warnings: Vec<String>,
}

#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub decisions: u64,
    pub evaluated: u64,
    pub newly_denied: u64,
    pub newly_permitted: u64,
    pub still_permitted: u64,
    pub still_denied: u64,
    pub unknown: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub box_version: &'static str,
    pub engine: &'static str,
    pub baseline: Side,
    pub candidate: Side,
    pub totals: Totals,
    /// How many decisions each reason leaves unknown.
    pub unknown_because: BTreeMap<String, u64>,
    pub cases: Vec<Compared>,
    pub limits: [&'static str; 4],
}

const LIMITS: [&str; 4] = [
    "The result covers the recorded cases only, and not what an agent does next.",
    "The records do not say which policy made each decision. A case whose recorded verdict differs from the baseline counts as unknown.",
    "A permit does not mean that the operation works, because Box has other checks after the policy.",
    "Only net:connect and http:request are compared.",
];

pub fn compare(mut baseline: Evaluator, mut candidate: Evaluator, cases: Vec<Case>) -> Result<Report, Box<dyn Error>> {
    let mut totals = Totals::default();
    let mut unknown_because = BTreeMap::new();
    let mut compared = Vec::with_capacity(cases.len());
    for case in cases {
        let before = baseline.decide(&case, None)?;
        let after = candidate.decide(&case, Some(&baseline))?;
        let result = judge(case, before, after);
        let count = result.case.count;
        totals.decisions += count;
        *match result.change {
            Change::NewlyDenied => &mut totals.newly_denied,
            Change::NewlyPermitted => &mut totals.newly_permitted,
            Change::StillPermitted => &mut totals.still_permitted,
            Change::StillDenied => &mut totals.still_denied,
            Change::Unknown => &mut totals.unknown,
        } += count;
        if let Some(reason) = &result.unknown_because {
            *unknown_because.entry(reason.clone()).or_default() += count;
        }
        compared.push(result);
    }
    totals.evaluated = totals.decisions - totals.unknown;
    Ok(Report {
        box_version: BOX_VERSION,
        engine: policy::ENGINE_ID,
        baseline: Side { digest: baseline.digest, warnings: baseline.warnings },
        candidate: Side { digest: candidate.digest, warnings: candidate.warnings },
        totals,
        unknown_because,
        cases: compared,
        limits: LIMITS,
    })
}

fn judge(case: Case, before: Outcome, after: Outcome) -> Compared {
    let (baseline, before_unknown) = split(before);
    let (candidate, after_unknown) = split(after);
    let mismatch = match (&case.observed, &baseline) {
        (Some(observed), Some(answer)) if observed.verdict != answer.verdict => {
            Some("the baseline does not give the recorded verdict".to_string())
        }
        _ => None,
    };
    let unknown_because = mismatch
        .or(before_unknown.map(|reason| format!("the baseline {reason}")))
        .or(after_unknown.map(|reason| format!("the candidate {reason}")));
    let change = match (&unknown_because, &baseline, &candidate) {
        (None, Some(before), Some(after)) => match (before.verdict, after.verdict) {
            (Verdict::Permit, Verdict::Deny) => Change::NewlyDenied,
            (Verdict::Deny, Verdict::Permit) => Change::NewlyPermitted,
            (Verdict::Permit, Verdict::Permit) => Change::StillPermitted,
            (Verdict::Deny, Verdict::Deny) => Change::StillDenied,
        },
        _ => Change::Unknown,
    };
    Compared { case, change, baseline, candidate, unknown_because }
}

fn split(outcome: Outcome) -> (Option<Answer>, Option<String>) {
    match outcome {
        Outcome::Known(answer) => (Some(answer), None),
        Outcome::Unknown(reason) => (None, Some(reason)),
    }
}

impl fmt::Display for Report {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        let t = &self.totals;
        writeln!(out, "Evaluated {} of {} recorded decisions with the engine of Box {}", t.evaluated, t.decisions, self.box_version)?;
        writeln!(out, "  newly denied    {}", t.newly_denied)?;
        writeln!(out, "  newly permitted {}", t.newly_permitted)?;
        writeln!(out, "  unchanged       {} ({} permitted, {} denied)", t.still_permitted + t.still_denied, t.still_permitted, t.still_denied)?;
        writeln!(out, "  unknown         {}", t.unknown)?;
        for (title, change) in [("NEWLY DENIED", Change::NewlyDenied), ("NEWLY PERMITTED", Change::NewlyPermitted)] {
            let changed: Vec<&Compared> = self.cases.iter().filter(|case| case.change == change).collect();
            if changed.is_empty() {
                continue;
            }
            writeln!(out, "\n{title}")?;
            for case in changed {
                let rules = case.candidate.as_ref().map(|answer| answer.rules.join(", ")).unwrap_or_default();
                let rule = if rules.is_empty() { "no permit".to_string() } else { rules };
                writeln!(out, "  {}  {rule}", case.case)?;
            }
        }
        if !self.unknown_because.is_empty() {
            writeln!(out, "\nUNKNOWN")?;
        }
        for (reason, count) in &self.unknown_because {
            writeln!(out, "  {count:>6}  {reason}")?;
            for case in self.cases.iter().filter(|case| case.unknown_because.as_ref() == Some(reason)) {
                writeln!(out, "          {}", case.case)?;
            }
        }
        writeln!(out, "\n{}", self.limits.join("\n"))
    }
}
