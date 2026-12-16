use super::*;
use serde::de::{DeserializeOwned, Error, MapAccess, SeqAccess, Visitor};
use std::fmt;

// Reject duplicates before serde collapses arbitrary fact/label maps.
struct Unique;
impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        d.deserialize_any(Unique)
    }
}
impl<'de> Visitor<'de> for Unique {
    type Value = Self;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("declarative JSON")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self, A::Error> {
        let mut keys = Set::new();
        while let Some(k) = map.next_key::<String>()? {
            if !keys.insert(k) {
                return Err(A::Error::custom("Duplicate key"));
            }
            map.next_value::<Unique>()?;
        }
        Ok(self)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self, A::Error> {
        while seq.next_element::<Unique>()?.is_some() {}
        Ok(self)
    }
    fn visit_str<E: Error>(self, s: &str) -> Result<Self, E> {
        let lower = s.to_ascii_lowercase();
        if s.len() > 512
            || [
                "javascript:",
                "=>",
                "<script",
                "\u{24}{",
                "eval(",
                "function ",
                "{{",
                "data:text",
                ";",
                "(",
                ")",
                "<",
                ">",
                "\u{0}",
            ]
            .iter()
            .any(|t| lower.contains(t))
        {
            return Err(E::custom("Only declarative values are allowed"));
        }
        Ok(self)
    }
    fn visit_bool<E: Error>(self, _: bool) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_i64<E: Error>(self, _: i64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_u64<E: Error>(self, _: u64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_unit<E: Error>(self) -> Result<Self, E> {
        Ok(self)
    }
}
pub fn strict<T: DeserializeOwned>(raw: &str) -> Result<T, String> {
    if raw.len() > 65536 {
        return Err("Configuration exceeds 64 KiB".into());
    }
    serde_json::from_str::<Unique>(raw).map_err(|_| "Invalid, duplicate or unsafe value")?;
    serde_json::from_str(raw).map_err(|_| "Unsupported rule or binding".into())
}
pub fn identifier(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 96
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-/".contains(&c))
}
fn valid(condition: &Condition, depth: u8, left: &mut u16) -> bool {
    if depth > 8 || *left == 0 {
        return false;
    }
    *left -= 1;
    match condition {
        Condition::Any { any: items } | Condition::All { all: items } => {
            !items.is_empty() && items.iter().all(|c| valid(c, depth + 1, left))
        }
        Condition::Equal { fact, .. } => identifier(fact),
        Condition::Range {
            fact,
            unit,
            min,
            max,
        } => {
            identifier(fact)
                && identifier(unit)
                && (min.is_some() || max.is_some())
                && min.zip(*max).is_none_or(|(a, b)| a <= b)
        }
    }
}

pub fn decode(raw: &str) -> Result<Pack, String> {
    let mut value: serde_json::Value = strict(raw)?;
    if let Some(obj) = value.as_object_mut() {
        for key in ["grants", "approvals", "bindings"] {
            obj.remove(key);
        }
    }
    let pack: Pack = serde_json::from_value(value).map_err(|_| "Incompatible proposal")?;
    if pack.schema_version != 1 || !(1..=16).contains(&pack.rules.len()) {
        return Err("Expected schemaVersion 1 and 1–16 rules".into());
    }
    let mut keys = Set::new();
    for r in &pack.rules {
        let mut offsets = Set::new();
        if !keys.insert(&r.key)
            || ![&r.key, &r.source, &r.owner, &r.reviewer]
                .iter()
                .all(|v| identifier(v))
            || r.owner == r.reviewer
            || r.proof.is_empty()
            || !r.proof.iter().all(|v| identifier(v))
            || r.event.as_ref().is_some_and(|s| !identifier(s))
            || r.backup.as_ref().is_some_and(|s| !identifier(s))
            || r.period.is_some() as u8 + r.event.is_some() as u8 + (!r.dates.is_empty()) as u8 != 1
            || (r.event.is_some() != (r.due.from == Basis::EventDate))
            || r.dates.len() > 120
            || r.dates.windows(2).any(|p| p[0] >= p[1])
            || r.period
                .as_ref()
                .is_some_and(|p| !(1..=120).contains(&p.step))
            || r.until.is_some_and(|d| d < r.effective_from)
            || r.reminders.len() > 12
            || r.reminders
                .iter()
                .any(|m| m.days_before > 3650 || !offsets.insert(m.days_before))
            || !valid(&r.when, 0, &mut 128)
        {
            return Err("Invalid or overlapping rule, reference, expression or period".into());
        }
    }
    Ok(pack)
}

pub fn resolve(pack: &Pack, bindings: &Bindings, rule: &Rule) -> Result<Plan, String> {
    let mut settings = Map::new();
    let mut blockers = Set::new();
    let mut effective = rule.clone();
    let mut origin = "tenant template".to_string();
    let country = bindings.country.get(&rule.key);
    if let Some(c) = country {
        if !identifier(&c.jurisdiction) || !identifier(&c.version) {
            return Err("Invalid country reference".into());
        }
        effective.due = c.due.clone();
        origin = format!("{} {}", c.jurisdiction, c.version);
    }
    if let Some(due) = bindings.overrides.get(&rule.key) {
        if country.is_some_and(|c| c.binding && &c.due != due) {
            blockers.insert("Binding country restriction requires review".into());
        } else {
            effective.due = due.clone();
            origin = "company override".into();
        }
    }
    let d = &effective.due;
    if d.days.unsigned_abs() > 3660
        || d.extension_days > 3660
        || d.from != rule.due.from
        || d.exceptions.len() > 120
    {
        return Err("Invalid offset or adjustment".into());
    }
    for key in serde_json::to_value(rule)
        .map_err(|_| "Invalid template")?
        .as_object()
        .ok_or("Invalid rule")?
        .keys()
    {
        settings.insert(
            key.clone(),
            if key == "due" {
                origin.clone()
            } else {
                "tenant template".into()
            },
        );
    }
    for (name, series) in &bindings.facts {
        if !identifier(name) || series.windows(2).any(|p| p[0].since >= p[1].since) {
            return Err("Ambiguous fact history".into());
        }
        if let Some(f) = pack.fields.get(name) {
            for fact in series {
                if f.unit != fact.unit
                    || fact.value.is_some()
                        && (f.min.is_some() || f.max.is_some())
                        && !matches!(&fact.value,Some(Scalar::Integer(n)) if f.min.is_none_or(|a|*n>=a)&& f.max.is_none_or(|b|*n<=b))
                {
                    return Err("Invalid custom field value".into());
                }
            }
        }
        settings.insert(format!("fact.{name}"), "company history".into());
    }
    for key in bindings
        .country
        .keys()
        .chain(bindings.overrides.keys())
        .chain(bindings.workflows.keys())
    {
        if !pack.rules.iter().any(|r| &r.key == key) {
            return Err("Unknown rule reference".into());
        }
    }
    if d.calendar.is_some() || d.roll != Roll::None || d.unit == DayUnit::Working {
        match d.calendar.as_ref().and_then(|k| bindings.calendars.get(k)) {
            Some(c) if identifier(&c.version) => {
                settings.insert("calendar".into(), c.version.clone());
            }
            _ => {
                blockers.insert("Missing calendar".into());
            }
        }
    }
    Ok(Plan {
        effective,
        provenance: settings,
        blockers,
        dates: vec![],
        removed: vec![],
        changed_owner: false,
    })
}
