//! The recorded cases, one JSON object on each line.

use std::collections::BTreeSet;
use std::fmt;
use std::net::IpAddr;

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Action {
    #[serde(rename = "net:connect")]
    Connect,
    #[serde(rename = "http:request")]
    Request,
}

impl Action {
    pub fn name(self) -> &'static str {
        match self {
            Self::Connect => "net:connect",
            Self::Request => "http:request",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Verdict {
    Permit,
    Deny,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Case {
    pub case_id: String,
    pub action: Action,
    pub input: Input,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub observed: Option<Observed>,
    /// How many recorded decisions this case stands for.
    #[serde(default = "one")]
    pub count: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub boxes: Vec<String>,
}

/// What the engine reads as `context.input`. An absent field is unknown and never gets a default.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Input {
    pub host: String,
    pub port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ip: Option<IpAddr>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body_bytes: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub intercepted: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Observed {
    pub verdict: Verdict,
    #[serde(default)]
    pub rule: String,
}

fn one() -> u64 {
    1
}

impl fmt::Display for Case {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        let input = &self.input;
        let method = input.method.as_deref().unwrap_or("CONNECT");
        let path = input.path.as_deref().unwrap_or_default();
        write!(out, "{:>6}  {method} {}:{}{path}", self.count, input.host, input.port)
    }
}

impl Case {
    /// The policy attributes that this case gives no value for.
    pub fn missing(&self) -> Vec<&'static str> {
        let input = &self.input;
        let fields = match self.action {
            Action::Connect => vec![("ip4", input.ip.is_some()), ("ip6", input.ip.is_some())],
            Action::Request => vec![
                ("method", input.method.is_some()),
                ("path", input.path.is_some()),
                ("body_bytes", input.body_bytes.is_some()),
                ("intercepted", input.intercepted.is_some()),
            ],
        };
        fields.into_iter().filter(|(_, given)| !given).map(|(name, _)| name).collect()
    }

    pub fn was_permitted(&self) -> bool {
        self.observed.as_ref().is_some_and(|observed| observed.verdict == Verdict::Permit)
    }

    pub fn was_denied_by(&self, rule: &str) -> bool {
        !rule.is_empty()
            && self
                .observed
                .as_ref()
                .is_some_and(|observed| observed.verdict == Verdict::Deny && observed.rule == rule)
    }
}

pub fn read(text: &str) -> Result<Vec<Case>, String> {
    let mut cases = Vec::new();
    for (index, line) in text.lines().enumerate().filter(|(_, line)| !line.trim().is_empty()) {
        cases.push(serde_json::from_str(line).map_err(|error| format!("case line {}: {error}", index + 1))?);
    }
    check(&cases)?;
    Ok(cases)
}

pub fn check(cases: &[Case]) -> Result<(), String> {
    let mut ids = BTreeSet::new();
    for case in cases {
        let at = |problem: String| format!("case {:?}: {problem}", case.case_id);
        if case.input.host.is_empty() || case.input.host != case.input.host.to_lowercase() {
            return Err(at(format!("{:?} is not a host as Box spells it", case.input.host)));
        }
        if !ids.insert(&case.case_id) {
            return Err(at("an earlier case has this ID".to_string()));
        }
    }
    if cases.is_empty() {
        return Err("there are no cases".to_string());
    }
    Ok(())
}
