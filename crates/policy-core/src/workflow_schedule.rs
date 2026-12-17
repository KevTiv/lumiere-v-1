//! Numeric five-field local-time cron shared by the workflow worker and the database.
//! Matching is bounded by the field ranges, even for untrusted expressions.

use chrono::{DateTime, Datelike, TimeZone, Timelike};

/// One set of allowed values per field, in minute-to-weekday order.
#[derive(Debug)]
pub struct WorkflowCron {
    fields: [u64; 5],
    either_day: bool,
}

impl WorkflowCron {
    /// Accept wildcards, lists, ranges and steps on wildcards or ranges. Sunday is 0.
    /// Returns an error for malformed fields or a calendar with no possible run.
    pub fn parse(expression: &str) -> Result<Self, &'static str> {
        if expression.len() > 128 {
            return Err("cron expression exceeds 128 bytes");
        }
        let parts: Vec<_> = expression.split_ascii_whitespace().collect();
        if parts.len() != 5 {
            return Err("expected five cron fields");
        }
        let schedule = Self {
            fields: [
                field(parts[0], 0, 59)?,
                field(parts[1], 0, 23)?,
                field(parts[2], 1, 31)?,
                field(parts[3], 1, 12)?,
                field(parts[4], 0, 6)?,
            ],
            either_day: !parts[2].starts_with('*') && !parts[4].starts_with('*'),
        };
        let month_days = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
        if !schedule.either_day
            && !month_days.iter().enumerate().any(|(i, days)| {
                schedule.contains(3, i as u32 + 1) && schedule.fields[2].trailing_zeros() <= *days
            })
        {
            return Err("cron has no possible date");
        }
        Ok(schedule)
    }

    fn contains(&self, field: usize, value: u32) -> bool {
        self.fields[field] & (1u64 << value) != 0
    }

    /// Match an instant projected into the schedule's timezone. Nonexistent
    /// local minutes have no matching instant. When the clock moves back, only
    /// the first occurrence of a repeated local minute can trigger a run.
    pub fn matches<Tz: TimeZone>(&self, time: DateTime<Tz>) -> bool {
        let day = self.contains(2, time.day());
        let weekday = self.contains(4, time.weekday().num_days_from_sunday());
        let matches_day = if self.either_day {
            day || weekday
        } else {
            day && weekday
        };
        matches_day
            && self.contains(0, time.minute())
            && self.contains(1, time.hour())
            && self.contains(3, time.month())
            && time
                .timezone()
                .from_local_datetime(&time.naive_local())
                .earliest()
                .is_some_and(|first| first == time)
    }
}

fn number(text: &str, min: u32, max: u32) -> Result<u32, &'static str> {
    text.parse::<u32>()
        .ok()
        .filter(|value| text.bytes().all(|b| b.is_ascii_digit()) && (min..=max).contains(value))
        .ok_or("invalid cron value")
}

fn field(text: &str, min: u32, max: u32) -> Result<u64, &'static str> {
    let mut mask = 0;
    for part in text.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((range, step)) => (range, number(step, 1, max - min + 1)?),
            None => (part, 1),
        };
        let (from, to) = if range == "*" {
            (min, max)
        } else if let Some((a, b)) = range.split_once('-') {
            (number(a, min, max)?, number(b, min, max)?)
        } else if range == part {
            let value = number(range, min, max)?;
            (value, value)
        } else {
            return Err("cron steps require a range or wildcard");
        };
        if from > to {
            return Err("descending cron range");
        }
        for value in (from..=to).step_by(step as usize) {
            mask |= 1u64 << value;
        }
    }
    Ok(mask)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{FixedOffset, Utc};

    #[test]
    fn matches_utc_weekdays_lists_steps_and_day_union() {
        let monday = Utc.with_ymd_and_hms(2026, 3, 2, 9, 15, 51).unwrap();
        for (expr, expected) in [
            ("*/15 8,9 * * 1-5", true),
            ("0-30/5 9 * 3 0,6", false),
            ("15 9 2 * 0", true),
            ("15 9 3 * 1", true),
            ("15 9 3 * *", false),
            ("15 9 * 4 *", false),
        ] {
            assert_eq!(
                WorkflowCron::parse(expr).unwrap().matches(monday),
                expected,
                "{expr}"
            );
        }
    }

    #[test]
    fn timezone_changes_the_calendar_day_and_minute() {
        let sunday = Utc.with_ymd_and_hms(2026, 3, 1, 18, 30, 42).unwrap();
        let zone = FixedOffset::east_opt(5 * 3600 + 45 * 60).unwrap();
        let monday = WorkflowCron::parse("15 0 * * 1").unwrap();
        assert!(monday.matches(sunday.with_timezone(&zone)));
        assert!(!monday.matches(sunday));
    }

    #[test]
    fn rejects_invalid_and_impossible_schedules() {
        for expr in [
            "",
            "* * * *",
            "0 0 31 2 *",
            "*/0 9 * * *",
            "60 * * * *",
            "1/2 * * * *",
            "0 0 * * 5-1",
            "0 0 * * 7",
            "0 0 * 0 *",
            "1, 0 * * *",
        ] {
            assert!(WorkflowCron::parse(expr).is_err(), "{expr}");
        }
        assert!(WorkflowCron::parse("0 0 29 2 *").is_ok());
    }
}
