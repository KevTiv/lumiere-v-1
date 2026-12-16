use super::*;
use chrono::{Datelike, Days, Duration, LocalResult, Months, NaiveTime, TimeZone};
use chrono_tz::Tz;

fn matches(c: &Condition, b: &Bindings, at: Date, missing: &mut Set<String>) -> Option<bool> {
    let lookup = |key: &str| b.facts.get(key)?.iter().rev().find(|f| f.since <= at);
    match c {
        Condition::Any { any: items } | Condition::All { all: items } => {
            let all = matches!(c, Condition::All { .. });
            let mut unknown = Set::new();
            for item in items {
                if matches(item, b, at, &mut unknown) == Some(!all) {
                    return Some(!all);
                }
            }
            if unknown.is_empty() {
                Some(all)
            } else {
                missing.extend(unknown);
                None
            }
        }
        Condition::Equal { fact, eq } => {
            let value = lookup(fact).and_then(|f| f.value.as_ref());
            if let Some(v) =
                value.filter(|v| std::mem::discriminant(*v) == std::mem::discriminant(eq))
            {
                Some(v == eq)
            } else {
                missing.insert(fact.clone());
                None
            }
        }
        Condition::Range {
            fact,
            unit,
            min,
            max,
        } => {
            if let Some(Fact {
                value: Some(Scalar::Integer(v)),
                unit: Some(u),
                ..
            }) = lookup(fact).filter(|f| f.unit.as_ref() == Some(unit))
            {
                return Some(
                    u == unit && min.is_none_or(|a| *v >= a) && max.is_none_or(|a| *v <= a),
                );
            }
            missing.insert(fact.clone());
            None
        }
    }
}

fn boundary(p: &Period, index: u32) -> Result<Date, String> {
    let months = match p.unit {
        PeriodUnit::Month => 1,
        PeriodUnit::Quarter => 3,
        PeriodUnit::Year | PeriodUnit::Fiscal => 12,
        PeriodUnit::Once => 0,
    };
    let n = index
        .checked_mul(months * p.step as u32)
        .ok_or("Date overflow")?;
    let date = p
        .anchor
        .checked_add_months(Months::new(n))
        .ok_or("Date overflow")?;
    match p.month_end {
        Some(MonthEnd::Strict) if date.day() != p.anchor.day() => {
            Err("Invalid month boundary".into())
        }
        Some(MonthEnd::LastDay) => date
            .with_day(1)
            .and_then(|d| d.checked_add_months(Months::new(1)))
            .and_then(|d| d.pred_opt())
            .ok_or_else(|| "Date overflow".into()),
        _ => Ok(date),
    }
}
fn interval(r: &Rule, b: &Bindings, i: u32) -> Result<Option<(Date, Date, String)>, String> {
    let (start, end, key) = if let Some(event) = &r.event {
        if i != 0 {
            return Ok(None);
        }
        let date = *b
            .events
            .get(event)
            .ok_or_else(|| format!("Fact required: {event}"))?;
        (date, date, event.clone())
    } else if let Some(p) = &r.period {
        if p.unit == PeriodUnit::Once {
            if i != 0 {
                return Ok(None);
            }
            (p.anchor, p.anchor, "once".into())
        } else {
            let start = boundary(p, i)?;
            let end = boundary(p, i.checked_add(1).ok_or("Date overflow")?)?
                .pred_opt()
                .ok_or("Date overflow")?;
            (start, end, start.to_string())
        }
    } else if let Some(date) = r.dates.get(i as usize) {
        (*date, *date, date.to_string())
    } else {
        return Ok(None);
    };
    if r.until.is_some_and(|last| start > last) {
        return Ok(None);
    }
    Ok(Some((start, end, format!("{}:{key}", r.key))))
}

fn cutoff(d: &Due, b: &Bindings, end: Date, trace: &mut Vec<String>) -> Result<i64, String> {
    let calendar = d.calendar.as_ref().and_then(|key| b.calendars.get(key));
    let working = |date: Date| {
        date.weekday().number_from_monday() <= 5
            && calendar.is_none_or(|c| !c.holidays.contains(&date))
    };
    let mut date = end;
    if d.unit == DayUnit::Working {
        let mut remaining = d.days.unsigned_abs();
        for _ in 0..8000 {
            if remaining == 0 {
                break;
            }
            date = date
                .checked_add_signed(Duration::days(d.days.signum() as i64))
                .ok_or("Date overflow")?;
            if working(date) {
                remaining -= 1
            }
        }
        if remaining != 0 {
            return Err("Calendar exhausted".into());
        }
    } else {
        date = date
            .checked_add_signed(Duration::days(d.days as i64))
            .ok_or("Date overflow")?;
    }
    trace.push(format!("{:+} {:?} → {date}", d.days, d.unit));
    if let Some(replacement) = d.exceptions.get(&date) {
        date = *replacement;
        trace.push(format!("exception → {date}"))
    }
    date = date
        .checked_add_days(Days::new(d.extension_days.into()))
        .ok_or("Date overflow")?;
    trace.push(format!("extension +{} → {date}", d.extension_days));
    if d.roll != Roll::None {
        let sign = if d.roll == Roll::NextWorkingDay {
            1
        } else {
            -1
        };
        for _ in 0..366 {
            if working(date) {
                break;
            }
            date = date
                .checked_add_signed(Duration::days(sign))
                .ok_or("Date overflow")?;
        }
        if !working(date) {
            return Err("Calendar exhausted".into());
        }
        trace.push(format!(
            "{:?} {} → {date}",
            d.roll,
            calendar.ok_or("Missing calendar")?.version
        ));
    }
    let zone: Tz = d.zone.parse().map_err(|_| "Invalid time zone")?;
    let mut local =
        date.and_time(NaiveTime::parse_from_str(&d.at, "%H:%M").map_err(|_| "Invalid cutoff")?);
    for _ in 0..=180 {
        let resolved = match (zone.from_local_datetime(&local), &d.clock_policy) {
            (LocalResult::Single(v), _) => v,
            (LocalResult::Ambiguous(a, _), Some(ClockPolicy::Earlier)) => a,
            (LocalResult::Ambiguous(_, b), Some(ClockPolicy::Later)) => b,
            (LocalResult::None, Some(ClockPolicy::NextValid)) => {
                local = local
                    .checked_add_signed(Duration::minutes(1))
                    .ok_or("Date overflow")?;
                continue;
            }
            _ => return Err("Local cutoff needs an explicit clock policy".into()),
        };
        trace.push(format!(
            "{} {} {:?} → {}",
            d.at,
            zone,
            d.clock_policy,
            resolved.to_utc()
        ));
        return Ok(resolved.timestamp_micros());
    }
    Err("Invalid local cutoff".into())
}

pub struct Window {
    pub plan: Plan,
    pub cursor: u32,
    pub next_micros: Option<i64>,
}

/// Same path for preview and the worker. A worker stops before the next
/// horizon and does not advance over unknown facts. The cursor counts periods,
/// including inapplicable ones, so catch-up remains bounded.
pub fn window(
    pack: &Pack,
    b: &Bindings,
    rule: &Rule,
    mut cursor: u32,
    now: Option<i64>,
) -> Result<Window, String> {
    let mut plan = resolve(pack, b, rule)?;
    let r = &plan.effective;
    let limit = if now.is_some() {
        3
    } else if !r.dates.is_empty() {
        120
    } else {
        12
    };
    let mut next = Some(0);
    for _ in 0..240 {
        if !plan.blockers.is_empty() || plan.dates.len() >= limit {
            break;
        }
        let (start, end, key) = match interval(r, b, cursor) {
            Ok(Some(v)) => v,
            Ok(None) => {
                next = None;
                break;
            }
            Err(message) => {
                plan.blockers.insert(message);
                break;
            }
        };
        if start >= r.effective_from {
            let mut missing = Set::new();
            match matches(&r.when, b, end, &mut missing) {
                None => {
                    plan.blockers
                        .extend(missing.into_iter().map(|k| format!("Fact required: {k}")));
                    break;
                }
                Some(false) => (),
                Some(true) => {
                    let mut trace = vec![
                        format!("{start} … {end}"),
                        format!("applicable as of {end}"),
                    ];
                    let due_micros = match cutoff(&r.due, b, end, &mut trace) {
                        Ok(due) => due,
                        Err(reason) => {
                            plan.blockers.insert(reason);
                            break;
                        }
                    };
                    let lead = r
                        .reminders
                        .iter()
                        .map(|m| m.days_before)
                        .max()
                        .unwrap_or(0)
                        .max(r.target_days_before);
                    let day = 86_400_000_000i64;
                    let wake = due_micros.saturating_sub((30 + lead as i64) * day);
                    if now.is_some_and(|now| wake > now) {
                        next = Some(wake);
                        break;
                    }
                    let hash = digest(&(r, b, &key, &trace, due_micros))?;
                    plan.dates.push(Slot {
                        key,
                        start,
                        end,
                        due_micros,
                        target_micros: due_micros.saturating_sub(day * r.target_days_before as i64),
                        trace,
                        hash,
                    });
                }
            }
        }
        cursor = cursor.checked_add(1).ok_or("Period limit")?;
    }
    if plan.dates.is_empty() && next == Some(0) && plan.blockers.is_empty() {
        // No applicable period in a full bounded scan. Never busy-loop into
        // subsequent centuries when a registration is explicitly inactive.
        next = now.map(|n| n.saturating_add(86_400_000_000));
    }
    Ok(Window {
        plan,
        cursor,
        next_micros: next,
    })
}
