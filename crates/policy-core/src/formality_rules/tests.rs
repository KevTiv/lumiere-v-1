use super::*;
use chrono::DateTime;
use serde_json::json;
const EXAMPLE: &str = include_str!("../../../../docs/schemas/formality-example.json");
fn fixture() -> (Pack, Bindings) {
    let pack = decode(EXAMPLE).unwrap();
    let b: Bindings = strict(
        &json!({
            "calendars":{"fixture/kigali/v1":{"version":"v1","holidays":[]}},
            "facts":{
                "registration.active":[{"since":"2027-01-01","value":true}],
                "registration.cycle":[{"since":"2027-01-01","value":"monthly"}],
                "agreement.autoRenews":[{"since":"2027-01-01","value":true}]
            },
            "events":{"agreement.termEnd":"2028-12-31"}
        })
        .to_string(),
    )
    .unwrap();
    (pack, b)
}
fn preview(pack: &Pack, b: &Bindings, i: usize) -> Plan {
    window(pack, b, &pack.rules[i], 0, None).unwrap().plan
}
fn instant(p: &Plan, i: usize) -> String {
    DateTime::from_timestamp_micros(p.dates[i].due_micros)
        .unwrap()
        .format("%F %R")
        .to_string()
}
#[test]
fn monthly_staggered_holiday_fiscal_and_live_parity() {
    let (mut p, mut b) = fixture();
    let plan = preview(&p, &b, 0);
    assert_eq!(plan.dates.len(), 12);
    assert_eq!(plan.dates[1].end.to_string(), "2028-02-29");
    assert_eq!(instant(&plan, 1), "2028-03-15 15:00");
    assert_eq!(instant(&plan, 2), "2028-04-17 15:00");
    let run = window(&p, &b, &p.rules[0], 0, Some(i64::MAX)).unwrap();
    assert_eq!(plan.dates[..3], run.plan.dates);
    assert_eq!(run.cursor, 3);
    b.calendars
        .values_mut()
        .next()
        .unwrap()
        .holidays
        .insert("2028-04-17".parse().unwrap());
    assert_eq!(instant(&preview(&p, &b, 0), 2), "2028-04-18 15:00");
    let period = p.rules[0].period.as_mut().unwrap();
    period.anchor = "2028-02-01".parse().unwrap();
    period.step = 3;
    let plan = preview(&p, &b, 0);
    assert_eq!(plan.dates[0].end.to_string(), "2028-04-30");
    assert_eq!(plan.dates[1].end.to_string(), "2028-07-31");
    let period = p.rules[0].period.as_mut().unwrap();
    period.unit = PeriodUnit::Fiscal;
    period.step = 1;
    assert_eq!(instant(&preview(&p, &b, 0), 0), "2029-02-15 15:00");
    p.rules[0].period.as_mut().unwrap().unit = PeriodUnit::Once;
    let once = preview(&p, &b, 0);
    assert_eq!(once.dates.len(), 1);
    assert_eq!(instant(&once, 0), "2028-02-16 15:00");
}
#[test]
fn notice_and_unknown_terms() {
    let (mut p, mut b) = fixture();
    let first = preview(&p, &b, 1);
    assert_eq!(instant(&first, 0), "2028-11-01 15:00");
    p.rules[1].due.days = -90;
    let next = preview(&p, &b, 1);
    assert_eq!(instant(&next, 0), "2028-10-02 15:00");
    assert_eq!(first.dates[0].key, next.dates[0].key);
    assert_ne!(first.dates[0].hash, next.dates[0].hash);
    b.events.clear();
    assert!(preview(&p, &b, 1)
        .blockers
        .contains("Fact required: agreement.termEnd"));
    b.facts.remove("registration.active");
    assert!(preview(&p, &b, 0)
        .blockers
        .contains("Fact required: registration.active"));
    b.calendars.clear();
    assert!(preview(&p, &b, 0).blockers.contains("Missing calendar"));
}
#[test]
fn calendar_boundaries_and_wall_clock_policy() {
    let (mut p, mut b) = fixture();
    p.rules[1].due.days = 0;
    p.rules[1].due.zone = "America/Los_Angeles".into();
    assert_eq!(instant(&preview(&p, &b, 1), 0), "2029-01-01 01:00");
    b.events
        .insert("agreement.termEnd".into(), "2028-03-12".parse().unwrap());
    p.rules[1].due.at = "02:15".into();
    assert!(!preview(&p, &b, 1).blockers.is_empty());
    p.rules[1].due.clock_policy = Some(ClockPolicy::NextValid);
    assert_eq!(instant(&preview(&p, &b, 1), 0), "2028-03-12 10:00");
    b.events
        .insert("agreement.termEnd".into(), "2028-11-05".parse().unwrap());
    p.rules[1].due.at = "01:30".into();
    p.rules[1].due.clock_policy = Some(ClockPolicy::Earlier);
    assert_eq!(instant(&preview(&p, &b, 1), 0), "2028-11-05 08:30");
    p.rules[1].due.clock_policy = Some(ClockPolicy::Later);
    assert_eq!(instant(&preview(&p, &b, 1), 0), "2028-11-05 09:30");
}
#[test]
fn roundtrip_and_fail_closed_migration() {
    let (mut p, mut b) = fixture();
    let mut portable = serde_json::to_value(&p).unwrap();
    portable["approvals"] = json!(["yes"]);
    portable["grants"] = json!(["admin"]);
    assert_eq!(decode(&portable.to_string()).unwrap(), p);
    for invalid in [
        EXAMPLE.replace("schemaVersion\": 1", "schemaVersion\": 2"),
        EXAMPLE.replace(
            "schemaVersion\": 1",
            "schemaVersion\": 1,\"schemaVersion\": 1",
        ),
        EXAMPLE.replace("notice-received", "periodic-return"),
        EXAMPLE.replace("all", "call"),
        EXAMPLE.replace("monthly", "javascript:alert(1)"),
        EXAMPLE.replace("monthly", "$ref:foo()"),
    ] {
        assert!(decode(&invalid).is_err());
    }
    let r = &mut p.rules[0];
    b.country.insert(
        r.key.clone(),
        Defaults {
            jurisdiction: "RW".into(),
            version: "v1".into(),
            binding: true,
            due: r.due.clone(),
        },
    );
    r.due.days = 50;
    b.overrides.insert(r.key.clone(), r.due.clone());
    let blocked = preview(&p, &b, 0);
    assert!(!blocked.blockers.is_empty());
    assert_eq!(blocked.effective.due.days, 15);
}
#[test]
fn schema_is_current() {
    for (name, schema) in [
        ("pack", schemars::schema_for!(Pack)),
        ("bindings", schemars::schema_for!(Bindings)),
    ] {
        let path = format!(
            "{}/../../docs/schemas/formality-{name}-v1.json",
            env!("CARGO_MANIFEST_DIR")
        );
        let mut v = serde_json::to_value(schema).unwrap();
        if name == "pack" {
            v["properties"]["schemaVersion"]["const"] = json!(1);
        }
        let generated = serde_json::to_string_pretty(&v).unwrap() + "\n";
        if std::env::var_os("WRITE_RULE_SCHEMA").is_some() {
            std::fs::write(&path, &generated).unwrap()
        }
        assert_eq!(std::fs::read_to_string(path).unwrap(), generated)
    }
}

#[test]
fn unit_checked_thresholds_use_the_fact_as_of_each_period() {
    let (mut p, mut b) = fixture();
    p.rules[0].when=strict(&json!({"any":[{"fact":"sales","unit":"RWF","min":100,"max":1000},{"fact":"registration.active","eq":false}]}).to_string()).unwrap();
    b.facts.insert(
        "sales".into(),
        strict(
            &json!([
                {"since":"2027-01-01","value":99,"unit":"RWF"},
                {"since":"2028-02-29","value":100,"unit":"RWF"},
                {"since":"2028-04-01","value":1001,"unit":"RWF"}
            ])
            .to_string(),
        )
        .unwrap(),
    );
    let plan = preview(&p, &b, 0);
    assert_eq!(plan.dates.len(), 2);
    assert_eq!(plan.dates[0].end.to_string(), "2028-02-29");
    b.facts.get_mut("sales").unwrap()[0].unit = Some("EUR".into());
    assert!(preview(&p, &b, 0).blockers.contains("Fact required: sales"));
}
#[test]
fn explicit_dates_adjustments_and_horizon_cursors() {
    let (mut p, b) = fixture();
    let r = &mut p.rules[0];
    r.period = None;
    r.dates = strict(r#"["2028-02-29","2028-03-31","2028-04-30","2028-05-31"]"#).unwrap();
    r.due.roll = Roll::PriorWorkingDay;
    r.due
        .exceptions
        .insert("2028-03-15".parse().unwrap(), "2028-03-20".parse().unwrap());
    r.due.extension_days = 1;
    let plan = preview(&p, &b, 0);
    assert_eq!(instant(&plan, 0), "2028-03-21 15:00");
    assert_eq!(instant(&plan, 1), "2028-04-14 15:00");
    let early = window(&p, &b, &p.rules[0], 0, Some(0)).unwrap();
    assert_eq!(early.cursor, 0);
    let live = window(&p, &b, &p.rules[0], early.cursor, early.next_micros).unwrap();
    assert_eq!(live.plan.dates, plan.dates[..1]);
    let rest = window(&p, &b, &p.rules[0], live.cursor, Some(i64::MAX)).unwrap();
    assert_eq!(rest.plan.dates, plan.dates[1..]);
    let done = window(&p, &b, &p.rules[0], rest.cursor, Some(i64::MAX)).unwrap();
    assert_eq!(done.next_micros, None);
}
#[test]
fn reject_ambiguous_intervals_operators_and_cyclic_or_unbounded_input() {
    let (mut p, _) = fixture();
    p.rules.push(p.rules[0].clone());
    assert!(decode(&serde_json::to_string(&p).unwrap()).is_err());
    let mut bad: serde_json::Value = serde_json::from_str(EXAMPLE).unwrap();
    for invalid in [
        json!({"ref":"periodic-return"}),
        json!({"fact":"active","execute":"sum"}),
        json!({"all":[]}),
    ] {
        bad["rules"][0]["when"] = invalid;
        assert!(decode(&bad.to_string()).is_err());
    }
    let mut condition = json!({"fact":"active","eq":true});
    for _ in 0..10 {
        condition = json!({"all":[condition]})
    }
    bad["rules"][0]["when"] = condition;
    assert!(decode(&bad.to_string()).is_err());
    assert!(strict::<Bindings>(r#"{"roles":{"a":"first","a":"second"}}"#).is_err());
}
