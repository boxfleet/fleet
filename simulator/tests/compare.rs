use std::collections::BTreeSet;
use std::fs;

use box_policy_simulate::case::{self, Case, Verdict};
use box_policy_simulate::evaluator::Evaluator;
use box_policy_simulate::report::{Change, Report, Totals, compare};

const OPEN: &str = r#"
@id("connect")
permit (principal, action == Box::Action::"net:connect", resource);
@id("requests")
permit (principal, action == Box::Action::"http:request", resource);
"#;

const GET: &str = r#"{"caseId":"get","action":"http:request","input":{"host":"docs.test","port":443,"method":"GET","path":"/a"}}"#;

fn load(text: &str) -> Evaluator {
    Evaluator::load("policy.dw", text).expect("the policy loads")
}

fn run(baseline: &str, candidate: &str, cases: &str) -> Report {
    let cases = case::read(cases).expect("the cases are valid");
    compare(load(baseline), load(candidate), cases).expect("the comparison runs")
}

/// The change and the reason of the only case.
fn only(baseline: &str, candidate: &str, case: &str) -> (Change, String) {
    let mut report = run(baseline, candidate, case);
    assert_eq!(report.cases.len(), 1);
    let compared = report.cases.remove(0);
    (compared.change, compared.unknown_because.unwrap_or_default())
}

fn with(policy: &str, rule: &str) -> String {
    format!("{policy}\n{rule}")
}

fn parity_policy(name: &str) -> String {
    fs::read_to_string(format!("parity/{name}.dw")).expect("the policy exists")
}

fn parity_cases(name: &str) -> String {
    fs::read_to_string(format!("../tests/fixtures/parity-cases-{name}.jsonl")).expect("the cases exist")
}

fn asked(case: &Case) -> String {
    format!("{} {}", case.action.name(), serde_json::to_string(&case.input).expect("the input is JSON"))
}

/// What a real Box decided for the same input. One input can have two verdicts, when they depend on
/// something that Box does not record.
fn recorded(policy: &str, input: &str) -> BTreeSet<String> {
    case::read(&parity_cases(policy))
        .expect("the cases are valid")
        .iter()
        .filter(|case| asked(case) == input)
        .map(|case| format!("{:?}", case.observed.as_ref().expect("a recorded verdict").verdict))
        .collect()
}

#[test]
fn predicts_what_a_real_box_decided() {
    for (candidate, expected, unknown) in [
        (
            "candidate",
            Totals {
                decisions: 21, evaluated: 18, newly_denied: 4, newly_permitted: 1,
                still_permitted: 11, still_denied: 2, unknown: 3,
            },
            vec!["PUT api.test".to_string(), "CONNECT new.test".to_string()],
        ),
        (
            "draft",
            Totals {
                decisions: 21, evaluated: 21, newly_denied: 2, newly_permitted: 0,
                still_permitted: 15, still_denied: 4, unknown: 0,
            },
            vec![],
        ),
    ] {
        let report = run(&parity_policy("baseline"), &parity_policy(candidate), &parity_cases("baseline"));

        let mut left_unknown = Vec::new();
        for compared in &report.cases {
            let input = asked(&compared.case);
            let Some(predicted) = compared.candidate.as_ref().filter(|_| compared.change != Change::Unknown) else {
                let input = &compared.case.input;
                left_unknown.push(format!("{} {}", input.method.as_deref().unwrap_or("CONNECT"), input.host));
                continue;
            };
            let real = recorded(candidate, &input);
            if real.is_empty() {
                assert!(input.contains("old.test"), "{candidate}: Box did not see {input}");
                continue;
            }
            assert_eq!(real, [format!("{:?}", predicted.verdict)].into(), "{candidate}: {input}");
        }
        assert_eq!(left_unknown, unknown, "{candidate}");
        assert_eq!(report.totals, expected, "{candidate}");
    }
}

#[test]
fn repeats_each_verdict_of_a_real_box_with_the_policy_that_gave_it() {
    for name in ["baseline", "candidate", "draft"] {
        let policy = parity_policy(name);
        let report = run(&policy, &policy, &parity_cases(name));
        assert_eq!(report.unknown_because, Default::default(), "{name}");
        assert_eq!((report.totals.newly_denied, report.totals.newly_permitted), (0, 0), "{name}");
    }
}

#[test]
fn names_each_kind_of_change() {
    let read_only = r#"
        permit (principal, action == Box::Action::"net:connect", resource);
        permit (principal, action == Box::Action::"http:request", resource)
        when { context.input.method == "GET" };
    "#;
    let post = GET.replace("GET", "POST");
    assert_eq!(only(OPEN, read_only, &post).0, Change::NewlyDenied);
    assert_eq!(only(read_only, OPEN, &post).0, Change::NewlyPermitted);
    assert_eq!(only(OPEN, read_only, GET).0, Change::StillPermitted);
    assert_eq!(only(read_only, read_only, &post).0, Change::StillDenied);
}

#[test]
fn a_forbid_wins_over_a_permit() {
    let candidate = with(OPEN, r#"@id("no") forbid (principal, action == Box::Action::"http:request", resource);"#);
    let report = run(OPEN, &candidate, GET);
    let answer = report.cases[0].candidate.as_ref().expect("a verdict");
    assert_eq!((answer.verdict, answer.cause, &answer.rules), (Verdict::Deny, "forbidden", &vec!["no".to_string()]));
}

#[test]
fn an_input_that_was_not_recorded_is_never_guessed() {
    let large = r#"@id("large") forbid (principal, action == Box::Action::"http:request", resource)
        when { context.input.body_bytes > 10 };"#;
    let candidate = with(OPEN, large);
    let unknown = (
        Change::Unknown,
        "the candidate permits unless rule \"large\" matches, which reads body_bytes and the case does not give it".to_string(),
    );
    assert_eq!(only(OPEN, &candidate, GET), unknown);

    let permitted = GET.replace(r#""input""#, r#""observed":{"verdict":"permit"},"input""#);
    assert_eq!(only(OPEN, &candidate, &permitted), unknown, "the baseline did not hold the rule");
    assert_eq!(only(&candidate, &candidate, &permitted).0, Change::StillPermitted, "the baseline held it");

    let given = GET.replace(r#""path""#, r#""bodyBytes":11,"path""#);
    assert_eq!(only(OPEN, &candidate, &given).0, Change::NewlyDenied);

    let denied_anyway = with(&candidate, r#"forbid (principal, action == Box::Action::"http:request", resource);"#);
    assert_eq!(only(OPEN, &denied_anyway, GET).0, Change::NewlyDenied);
}

#[test]
fn a_rule_that_cannot_match_leaves_nothing_unknown() {
    for (condition, change) in [
        (r#"context.input.method == "PUT" && context.input.body_bytes > 10"#, Change::StillPermitted),
        (r#"context.input.body_bytes > 10 && context.input.method == "PUT""#, Change::StillPermitted),
        (r#"context.input.method == "GET" && context.input.body_bytes > 10"#, Change::Unknown),
        (r#"context.input.method == "PUT" || context.input.body_bytes > 10"#, Change::Unknown),
        (r#"!(context.input.method == "GET" || context.input.body_bytes > 10)"#, Change::StillPermitted),
        (r#"!(context.input.method == "PUT" || context.input.body_bytes > 10)"#, Change::Unknown),
        (r#"if context.input.intercepted then context.input.method == "PUT" else context.input.port == 80"#, Change::StillPermitted),
        (r#"if context.input.intercepted then context.input.method == "GET" else context.input.port == 80"#, Change::Unknown),
    ] {
        let forbid = format!(r#"forbid (principal, action == Box::Action::"http:request", resource) when {{ {condition} }};"#);
        assert_eq!(only(OPEN, &with(OPEN, &forbid), GET).0, change, "{condition}");
    }
}

#[test]
fn a_permit_that_reads_an_unknown_input_does_not_count() {
    let small_only = r#"@id("small") permit (principal, action == Box::Action::"http:request", resource)
        when { context.input.body_bytes < 10 };"#;
    assert_eq!(
        only(OPEN, small_only, GET),
        (Change::Unknown, "the candidate denies unless rule \"small\" matches, which reads body_bytes and the case does not give it".to_string()),
    );
}

#[test]
fn a_connection_needs_a_permit_by_name_and_by_address() {
    let connect = |ip: &str| format!(r#"{{"caseId":"c","action":"net:connect","input":{{"host":"docs.test","port":443{ip}}}}}"#);
    let metadata = with(
        OPEN,
        r#"@id("metadata") forbid (principal, action == Box::Action::"net:connect", resource)
        when { context.input has ip4 && context.input.ip4 like "169.254.*" };"#,
    );
    assert_eq!(only(OPEN, &metadata, &connect("")).0, Change::Unknown);
    assert_eq!(only(OPEN, &metadata, &connect(r#","ip":"169.254.169.254""#)).0, Change::NewlyDenied);
    assert_eq!(only(OPEN, &metadata, &connect(r#","ip":"192.0.2.1""#)).0, Change::StillPermitted);

    let address_only = r#"permit (principal, action == Box::Action::"net:connect", resource)
        when { context.input has ip4 && context.input.ip4 == "192.0.2.1" };"#;
    assert_eq!(only(OPEN, address_only, &connect(r#","ip":"192.0.2.1""#)).0, Change::NewlyDenied);
}

#[test]
fn a_rule_about_earlier_events_stays_unknown() {
    let budget = with(
        OPEN,
        r#"@id("budget") forbid (principal, action == Box::Action::"http:request", resource)
        when temporal { formerly within 1h ( Box::Action::"http:request"::request{ input.host: "docs.test" } ) };"#,
    );
    let expected = (Change::Unknown, "the candidate permits unless rule \"budget\" matches, which depends on earlier events".to_string());
    assert_eq!(only(OPEN, &budget, GET), expected);
    let permitted = GET.replace(r#""input""#, r#""observed":{"verdict":"permit"},"input""#);
    assert_eq!(only(&budget, &budget, &permitted).0, Change::Unknown);
}

#[test]
fn a_recorded_verdict_that_the_baseline_does_not_give_is_not_compared() {
    let denied = GET.replace(r#""input""#, r#""observed":{"verdict":"deny"},"count":3,"input""#);
    let report = run(OPEN, OPEN, &denied);
    assert_eq!(report.totals, Totals { decisions: 3, unknown: 3, ..Totals::default() });
    assert_eq!(report.unknown_because, [("the baseline does not give the recorded verdict".to_string(), 3)].into());
}

#[test]
fn a_policy_that_box_refuses_stops_the_run() {
    let Err(error) = Evaluator::load("candidate.dw", "permit (principal, action == Box::Action::\"http:requst\", resource);") else {
        panic!("a misspelled action must not load");
    };
    let message = error.to_string();
    assert!(message.starts_with("Box refuses this policy\ncandidate.dw"), "{message}");
    assert!(message.contains("http:requst"), "{message}");
}

#[test]
fn a_case_that_is_not_understood_stops_the_run() {
    for (line, problem) in [
        (GET.replace("path", "pathname"), "unknown field `pathname`"),
        (GET.replace("docs.test", "Docs.test"), "not a host as Box spells it"),
        (GET.replace("http:request", "fs:read"), "unknown variant `fs:read`"),
        (format!("{GET}\n{GET}"), "case line 2: \"get\" is the ID of an earlier case"),
        (String::new(), "there are no cases"),
    ] {
        let error = case::read(&line).expect_err(problem);
        assert!(error.contains(problem), "{error}");
    }
}
