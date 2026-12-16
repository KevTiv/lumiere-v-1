//! A date in the count wizard is a calendar date, encoded as UTC midnight.
//! Resolve that date in the chosen zone only when calculating the alert instant.
use chrono::{DateTime, Datelike, Days, NaiveDate, NaiveTime, TimeZone, Utc, Weekday};
use chrono_tz::Tz;
use lumiere_report_schedule::ReportSchedule;
use serde::{Deserialize, Serialize};

const DAY: i64 = 86_400_000_000;
pub(super) const PREFIX: &str = "count-request:rotation-v1:";

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Schedule {
    pub request: String,
    pub zone: String,
    pub hour: u8,
    pub minute: u8,
    pub remaining: u8,
    pub weekdays: bool,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Progress {
    pub due: i64,
    pub notified: Option<u64>,
    pub escalated: Option<u64>,
    pub successor: Option<u64>,
    pub paused: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Effect {
    Notify,
    Escalate,
    Repeat,
}

impl Schedule {
    fn calendar(&self, frequency: &str) -> Result<(ReportSchedule, Tz), &'static str> {
        if self.request.is_empty()
            || self.request.len() > 128
            || !self
                .request
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'/' | b'-'))
            || !(1..=12).contains(&self.remaining)
        {
            return Err("invalid rotation request or occurrence limit");
        }
        let zone: Tz = self.zone.parse().map_err(|_| "invalid rotation timezone")?;
        Ok((
            ReportSchedule::new(frequency, self.hour, self.minute, zone)?,
            zone,
        ))
    }

    pub fn first(&self, frequency: &str, midnight: i64) -> Result<Progress, &'static str> {
        let (_, zone) = self.calendar(frequency)?;
        let day = DateTime::from_timestamp_micros(midnight)
            .ok_or("invalid count date")?
            .date_naive();
        if midnight.rem_euclid(DAY) != 0 || (self.weekdays && weekend(day)) {
            return Err("expected an eligible calendar date");
        }
        let time = NaiveTime::from_hms_opt(self.hour.into(), self.minute.into(), 0)
            .ok_or("invalid count time")?;
        let local = day.and_time(time);
        let instant = zone
            .from_local_datetime(&local)
            .earliest()
            .or_else(|| {
                zone.from_local_datetime(&(local + chrono::Duration::hours(1)))
                    .earliest()
            })
            .ok_or("count time is not valid in this timezone")?;
        Ok(Progress {
            due: instant.timestamp_micros(),
            ..Progress::default()
        })
    }

    /// Produce at most one outstanding draft. Do not replay all missed days after an outage.
    pub fn next_date(&self, frequency: &str, previous: i64, now: i64) -> Result<i64, &'static str> {
        let (schedule, zone) = self.calendar(frequency)?;
        let instant =
            |t| DateTime::<Utc>::from_timestamp_micros(t).ok_or("invalid rotation instant");
        let next = schedule.next_run(instant(previous)?, instant(now)?)?;
        let mut day = next.with_timezone(&zone).date_naive();
        while self.weekdays && weekend(day) {
            day = day
                .checked_add_days(Days::new(1))
                .ok_or("rotation date out of range")?;
        }
        Ok(day.and_time(NaiveTime::MIN).and_utc().timestamp_micros())
    }
}

fn weekend(day: NaiveDate) -> bool {
    matches!(day.weekday(), Weekday::Sat | Weekday::Sun)
}

impl Progress {
    pub fn effect(&self, state: &str, now: i64, remaining: u8) -> Option<Effect> {
        if self.paused || self.successor.is_some() {
            return None;
        }
        match state {
            "posted" if remaining > 1 => Some(Effect::Repeat),
            "draft" | "in_progress" if now >= self.due && self.notified.is_none() => {
                Some(Effect::Notify)
            }
            "draft" | "in_progress"
                if now >= self.due.saturating_add(DAY) && self.escalated.is_none() =>
            {
                Some(Effect::Escalate)
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn at(s: &str) -> i64 {
        s.parse::<DateTime<Utc>>().unwrap().timestamp_micros()
    }
    fn schedule() -> Schedule {
        Schedule {
            request: "a-1/3".into(),
            zone: "Africa/Kigali".into(),
            hour: 8,
            minute: 0,
            remaining: 3,
            weekdays: true,
        }
    }
    #[test]
    fn kigali_weekdays_coalesce_and_skip_expired_slots() {
        let spec = schedule();
        let fri = spec.first("daily", at("2026-12-11T00:00:00Z")).unwrap();
        assert_eq!(fri.due, at("2026-12-11T06:00:00Z"));
        assert_eq!(
            spec.next_date("daily", fri.due, fri.due).unwrap(),
            at("2026-12-14T00:00:00Z")
        );
        assert_eq!(
            spec.next_date("daily", fri.due, at("2026-12-21T07:00:00Z"))
                .unwrap(),
            at("2026-12-22T00:00:00Z")
        );
    }
    #[test]
    fn amsterdam_clock_changes_match_report_scheduler() {
        let spec = Schedule {
            zone: "Europe/Amsterdam".into(),
            hour: 2,
            minute: 30,
            weekdays: false,
            ..schedule()
        };
        for (day, due) in [
            ("2026-03-29", "2026-03-29T01:30:00Z"),
            ("2026-10-25", "2026-10-25T00:30:00Z"),
        ] {
            assert_eq!(
                spec.first("daily", at(&format!("{day}T00:00:00Z")))
                    .unwrap()
                    .due,
                at(due)
            );
        }
    }
    #[test]
    fn effect_receipts_close_replays_and_never_repeat_an_open_batch() {
        let mut p = Progress {
            due: DAY,
            ..Progress::default()
        };
        assert_eq!(p.effect("draft", DAY - 1, 3), None);
        assert_eq!(p.effect("draft", DAY, 3), Some(Effect::Notify));
        p.notified = Some(1);
        assert_eq!(p.effect("in_progress", DAY, 3), None);
        assert_eq!(p.effect("draft", 2 * DAY, 3), Some(Effect::Escalate));
        p.escalated = Some(2);
        for state in ["draft", "cancelled", "validated", "in_progress"] {
            assert_eq!(p.effect(state, 4 * DAY, 3), None);
        }
        assert_eq!(p.effect("posted", 3 * DAY, 1), None);
        p.paused = true;
        assert_eq!(p.effect("posted", 3 * DAY, 3), None);
        p.paused = false;
        assert_eq!(p.effect("posted", 3 * DAY, 3), Some(Effect::Repeat));
        p.successor = Some(10);
        assert_eq!(p.effect("posted", 3 * DAY, 3), None);
    }
    #[test]
    fn rejects_bad_configuration() {
        for spec in [
            Schedule {
                remaining: 0,
                ..schedule()
            },
            Schedule {
                remaining: 13,
                ..schedule()
            },
            Schedule {
                zone: "Bogus".into(),
                ..schedule()
            },
            Schedule {
                hour: 24,
                ..schedule()
            },
        ] {
            assert!(spec.first("weekly", 0).is_err());
        }
        assert!(schedule().first("manual", 0).is_err());
    }
}
