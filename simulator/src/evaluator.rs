//! Asks the policy engine of Box for a verdict, and says when a recorded case cannot give one.

use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::net::IpAddr;
use std::path::PathBuf;

use cedar_policy::Effect;
use dogwood_language::{ActionConstraint, ParsedPolicySet, PolicySchema, ServiceSchema};
use policy::{Decision, DenyReason, GovernedBox, Operator, Policy, PolicyEngine, Principal, Request};
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tempfile::TempDir;

use crate::case::{Action, Case, Verdict};

/// One rule after macro expansion, which is the form that two policies are compared in.
struct Rule {
    source: String,
    /// The authored `@id`, or empty.
    id: String,
    position: usize,
    forbids: bool,
    temporal: bool,
    /// The action names in the head, or `None` when the rule covers every action.
    actions: Option<BTreeSet<String>>,
    reads: Reads,
    cedar: Value,
}

/// Above this many comparisons with an unknown result, a rule counts as one that could match.
const MOST_COMPARISONS: usize = 6;

/// The `context.input` attributes that a rule reads.
#[derive(Default)]
struct Reads {
    attributes: BTreeSet<String>,
    whole: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub verdict: Verdict,
    pub cause: &'static str,
    pub rules: Vec<String>,
}

pub enum Outcome {
    Known(Answer),
    Unknown(String),
}

struct Engine {
    engine: PolicyEngine,
    // The engine keeps its history in this directory, so it must live as long as the engine.
    _history: TempDir,
}

pub struct Evaluator {
    pub digest: String,
    pub warnings: Vec<String>,
    rules: Vec<Rule>,
    /// One engine for each set of rules that some case had to leave out.
    engines: BTreeMap<Vec<usize>, Engine>,
    /// One engine for each way that a rule could turn out, by rule and missing inputs.
    variants: BTreeMap<(usize, Vec<String>), Vec<Engine>>,
}

impl Evaluator {
    pub fn load(name: &str, text: &str) -> Result<Self, Box<dyn Error>> {
        let check = PolicyEngine::check(&Operator::unanchored(), &[source(name, text)], true);
        if !check.errors().is_empty() {
            let problems: Vec<String> = check
                .errors()
                .iter()
                .map(|finding| {
                    let place = finding
                        .location()
                        .map(|at| format!(":{}:{}", at.line(), at.column()))
                        .unwrap_or_default();
                    let help = finding.help().map(|help| format!(" ({help})")).unwrap_or_default();
                    format!("{name}{place}: {}{help}", finding.message())
                })
                .collect();
            return Err(format!("Box refuses this policy\n{}", problems.join("\n")).into());
        }
        let digest = Sha256::digest(text.as_bytes());
        Ok(Self {
            digest: format!("sha256:{digest:x}"),
            warnings: check.warnings().iter().map(|finding| finding.message().to_string()).collect(),
            rules: rules_of(text)?,
            engines: BTreeMap::new(),
            variants: BTreeMap::new(),
        })
    }

    fn holds(&self, rule: &Rule) -> bool {
        self.rules.iter().any(|own| own.source == rule.source)
    }

    /// Decide `case` as Box does. Box asks about a connection two times, by name and then with the
    /// address that the name gave, and both must be permitted.
    pub fn decide(&mut self, case: &Case, recorded: Option<&Evaluator>) -> Result<Outcome, Box<dyn Error>> {
        if case.action == Action::Connect {
            let by_name = self.decide_once(case, None, &[], recorded)?;
            if !matches!(&by_name, Outcome::Known(answer) if answer.verdict == Verdict::Permit) {
                return Ok(by_name);
            }
        }
        self.decide_once(case, case.input.ip, &case.missing(), recorded)
    }

    /// A rule that reads an input in `missing` stays out of the evaluation, and the verdict stands
    /// only when that rule could not change it.
    ///
    /// `recorded` is the policy that made the recorded decision, or `None` when that is this one. When
    /// it permitted the case, none of its forbids matched. When it names the forbid that denied the
    /// case, that one matched. The same rule in this policy gives the same answer.
    fn decide_once(
        &mut self,
        case: &Case,
        ip: Option<IpAddr>,
        missing: &[&str],
        recorded: Option<&Evaluator>,
    ) -> Result<Outcome, Box<dyn Error>> {
        let left_out: Vec<usize> = (0..self.rules.len())
            .filter(|&index| self.rules[index].needs(case.action, missing))
            .collect();
        let mut open = Vec::new();
        for &index in &left_out {
            let rule = &self.rules[index];
            if rule.forbids && !rule.temporal && recorded.is_none_or(|recorded| recorded.holds(rule)) {
                if case.was_permitted() {
                    continue;
                }
                if case.was_denied_by(&rule.id) {
                    return Ok(Outcome::Known(Answer {
                        verdict: Verdict::Deny,
                        cause: "forbidden",
                        rules: vec![rule.id.clone()],
                    }));
                }
            }
            if self.could_match(index, case, missing)? {
                open.push(index);
            }
        }
        let reason = |forbids: bool| {
            open.iter()
                .map(|&index| &self.rules[index])
                .find(|rule| rule.forbids == forbids)
                .map(|rule| rule.reason(missing))
        };
        let (open_forbid, open_permit) = (reason(true), reason(false));

        let decision = self.engine_without(&left_out)?.decide(case, ip);
        Ok(match decision {
            Decision::Deny { reason: DenyReason::InternalFault | DenyReason::PolicyPending, .. } => {
                Outcome::Unknown("the engine could not evaluate the case".to_string())
            }
            Decision::Deny { reason: DenyReason::Forbidden, .. } => {
                Outcome::Known(answer(Verdict::Deny, "forbidden", &decision))
            }
            Decision::Deny { reason: DenyReason::NoMatch, .. } => match open_permit {
                Some(reason) => Outcome::Unknown(reason),
                None => Outcome::Known(answer(Verdict::Deny, "no_match", &decision)),
            },
            Decision::Allow { .. } => match open_forbid {
                Some(reason) => Outcome::Unknown(reason),
                None => Outcome::Known(answer(Verdict::Permit, "permitted", &decision)),
            },
        })
    }

    /// Whether the rule at `index` matches `case` for some result of the comparisons that read a
    /// missing input.
    fn could_match(&mut self, index: usize, case: &Case, missing: &[&str]) -> Result<bool, Box<dyn Error>> {
        let rule = &self.rules[index];
        if rule.temporal || rule.reads.whole {
            return Ok(true);
        }
        let key = (index, missing.iter().map(|name| (*name).to_string()).collect());
        if !self.variants.contains_key(&key) {
            let Some(texts) = rule.variants(missing)? else { return Ok(true) };
            let engines = texts.iter().map(|text| Engine::open(text)).collect::<Result<_, _>>()?;
            self.variants.insert(key.clone(), engines);
        }
        let matched = if rule.forbids { Verdict::Deny } else { Verdict::Permit };
        Ok(self.variants[&key].iter().any(|engine| {
            let permitted = engine.decide(case, None).is_allow();
            permitted == (matched == Verdict::Permit)
        }))
    }

    fn engine_without(&mut self, left_out: &[usize]) -> Result<&Engine, Box<dyn Error>> {
        if !self.engines.contains_key(left_out) {
            let text: Vec<&str> = self
                .rules
                .iter()
                .enumerate()
                .filter(|(index, _)| !left_out.contains(index))
                .map(|(_, rule)| rule.source.as_str())
                .collect();
            let engine = Engine::open(&text.join("\n\n"))?;
            self.engines.insert(left_out.to_vec(), engine);
        }
        Ok(&self.engines[left_out])
    }
}

impl Engine {
    fn open(text: &str) -> Result<Self, Box<dyn Error>> {
        let history = tempfile::tempdir()?;
        let engine = PolicyEngine::open(vec![source("policy.dw", text)], &history.path().join("history"))?;
        Ok(Self { engine, _history: history })
    }

    /// The engine never sees a rule that reads a missing input, so the values that stand in for
    /// one cannot reach a verdict.
    fn decide(&self, case: &Case, ip: Option<IpAddr>) -> Decision {
        let input = &case.input;
        let request = match case.action {
            Action::Connect => Request::Connect { host: &input.host, ip, port: input.port },
            Action::Request => Request::Http {
                host: &input.host,
                port: input.port,
                method: input.method.as_deref().unwrap_or_default(),
                path: input.path.as_deref().unwrap_or("/"),
                body_bytes: input.body_bytes.unwrap_or_default(),
                intercepted: input.intercepted.unwrap_or_default(),
                websocket: false,
            },
        };
        self.engine.decide(&GovernedBox::assigned("simulation"), &Principal::agent(), &request).0
    }
}

impl Rule {
    fn needs(&self, action: Action, missing: &[&str]) -> bool {
        let covers = self.actions.as_ref().is_none_or(|actions| actions.contains(action.name()));
        covers
            && (self.temporal
                || !missing.is_empty() && self.reads.whole
                || missing.iter().any(|name| self.reads.attributes.contains(*name)))
    }

    /// This rule alone, one time for each combination of results of the comparisons that read a
    /// missing input. A forbid comes with a permit for everything, so its match shows as a denial.
    fn variants(&self, missing: &[&str]) -> Result<Option<Vec<String>>, Box<dyn Error>> {
        let mut count = 0;
        fill(&mut self.cedar.clone()["conditions"], missing, &mut |_| {
            count += 1;
            true
        });
        if count > MOST_COMPARISONS {
            return Ok(None);
        }
        let everything = if self.forbids { "permit (principal, action, resource);\n" } else { "" };
        (0..1_u32 << count)
            .map(|results| {
                let mut cedar = self.cedar.clone();
                fill(&mut cedar["conditions"], missing, &mut |position| results >> position & 1 == 1);
                let rule = cedar_policy::Policy::from_json(None, cedar)?;
                Ok(format!("{everything}{rule}"))
            })
            .collect::<Result<_, _>>()
            .map(Some)
    }

    fn name(&self) -> String {
        if self.id.is_empty() { format!("number {}", self.position) } else { format!("\"{}\"", self.id) }
    }

    fn reason(&self, missing: &[&str]) -> String {
        let verdict = if self.forbids { "permits" } else { "denies" };
        if self.temporal {
            return format!("{verdict} unless rule {} matches, which depends on earlier events", self.name());
        }
        let read: Vec<&str> = missing
            .iter()
            .copied()
            .filter(|name| self.reads.whole || self.reads.attributes.contains(*name))
            .collect();
        format!(
            "{verdict} unless rule {} matches, which reads {} and the case does not give it",
            self.name(),
            read.join(" and ")
        )
    }
}

fn rules_of(text: &str) -> Result<Vec<Rule>, Box<dyn Error>> {
    let actions = PolicySchema::from_cedarschema_str(&policy::compose_action_schema(&[])?)?;
    let events = ServiceSchema::builder().event_schema_str(policy::event_schema_source()).build()?;
    let parsed = ParsedPolicySet::parse(text, &events)?;
    parsed
        .policies()
        .map(|rule| {
            let source = rule.expanded_source();
            let lowered = ParsedPolicySet::parse(&source, &events)?.lower(&actions)?;
            let cedar = lowered.as_cedar().policies().next().ok_or("a rule has no Cedar form")?;
            let mut reads = Reads::default();
            let json = cedar.to_json()?;
            reads.collect(&json["conditions"]);
            Ok(Rule {
                id: cedar.annotation("id").unwrap_or_default().to_string(),
                position: rule.index() + 1,
                forbids: cedar.effect() == Effect::Forbid,
                temporal: rule.uses_temporal(),
                actions: match rule.scope().action() {
                    ActionConstraint::Any => None,
                    ActionConstraint::Eq(action) => Some([action.id().unescaped().to_string()].into()),
                    ActionConstraint::In(actions) => {
                        Some(actions.iter().map(|action| action.id().unescaped().to_string()).collect())
                    }
                },
                reads,
                source,
                cedar: json,
            })
        })
        .collect()
}

impl Reads {
    /// Walk Cedar's JSON form. A read of `context` that is not a plain attribute of `input` counts
    /// as a read of everything.
    fn collect(&mut self, node: &Value) {
        match node {
            Value::Object(fields) => {
                if fields.get("Var").is_some_and(|name| name == "context") {
                    self.whole = true;
                    return;
                }
                for operator in [".", "has"] {
                    if let Some(access) = fields.get(operator)
                        && is_input(&access["left"])
                        && let Some(name) = access["attr"].as_str()
                    {
                        self.attributes.insert(name.to_string());
                        return;
                    }
                }
                fields.values().for_each(|value| self.collect(value));
            }
            Value::Array(items) => items.iter().for_each(|value| self.collect(value)),
            _ => {}
        }
    }
}

/// Replace each comparison that reads a missing input with the result that `result` gives for its
/// position.
fn fill(conditions: &mut Value, missing: &[&str], result: &mut impl FnMut(usize) -> bool) {
    let mut position = 0;
    let bodies = conditions.as_array_mut().into_iter().flatten().map(|condition| &mut condition["body"]);
    let mut open: Vec<&mut Value> = bodies.collect();
    while let Some(node) = open.pop() {
        let logical = ["&&", "||", "!", "if-then-else"].into_iter().find(|name| node.get(name).is_some());
        if let Some(name) = logical {
            open.extend(node[name].as_object_mut().into_iter().flat_map(|parts| parts.values_mut()));
            continue;
        }
        let mut reads = Reads::default();
        reads.collect(node);
        if missing.iter().any(|name| reads.attributes.contains(*name)) {
            *node = json!({ "Value": result(position) });
            position += 1;
        }
    }
}

fn is_input(node: &Value) -> bool {
    node["."]["attr"] == "input" && node["."]["left"]["Var"] == "context"
}

fn answer(verdict: Verdict, cause: &'static str, decision: &Decision) -> Answer {
    let rules = decision
        .attribution()
        .iter()
        .map(|rule| match &rule.annotation_id {
            Some(id) if !id.is_empty() => id.clone(),
            _ => rule.rule.as_str().to_string(),
        })
        .collect();
    Answer { verdict, cause, rules }
}

fn source(name: &str, text: &str) -> Policy {
    Policy { origin: PathBuf::from(name), text: text.to_string() }
}
