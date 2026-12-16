//! Inclusive UTC dates. Hours on an undated portion of a booking are distributed
//! evenly across its working days, including when a forecast clips either end.

use chrono::{Datelike, NaiveDate};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Period {
    pub start: i64,
    pub end: i64,
}

impl Period {
    pub fn contains(self, day: i64) -> bool {
        (self.start..=self.end).contains(&day)
    }

    pub fn intersect(self, other: Self) -> Option<Self> {
        let start = self.start.max(other.start);
        let end = self.end.min(other.end);
        (start <= end).then_some(Self { start, end })
    }
}

pub struct Calendar {
    weekdays: [bool; 7],
    hours_per_day: f64,
    holidays: BTreeSet<i64>,
    // Month/day -> earliest year the holiday applies. Never backdate a recurrence.
    annual: BTreeMap<(u32, u32), i32>,
}

impl Calendar {
    pub fn new(
        weekdays: [bool; 7],
        default_hours: f64,
        weekly_hours: Option<f64>,
        efficiency: f64,
        holidays: impl IntoIterator<Item = (i64, bool)>,
    ) -> Self {
        // The schedule stores only weekly hours. Spread them across the normal
        // working week before taking holidays off, so a holiday still reduces hours.
        let working_days = weekdays.iter().filter(|&&d| d).count().max(1) as f64;
        let hours_per_day =
            weekly_hours.map_or(default_hours, |hours| hours / working_days) * efficiency;
        let mut calendar = Self {
            weekdays,
            hours_per_day,
            holidays: BTreeSet::new(),
            annual: BTreeMap::new(),
        };
        for (day, recurring) in holidays {
            if recurring {
                if let Some(date) = NaiveDate::from_epoch_days(day as i32) {
                    calendar
                        .annual
                        .entry((date.month(), date.day()))
                        .and_modify(|first| *first = (*first).min(date.year()))
                        .or_insert(date.year());
                    continue;
                }
            }
            calendar.holidays.insert(day);
        }
        calendar
    }

    fn annual_closures(&self, period: Period, works: impl Fn(i64) -> bool) -> i64 {
        if self.annual.is_empty() {
            return 0;
        }
        let year = |day: i64| {
            NaiveDate::from_epoch_days((day as i32).clamp(
                NaiveDate::MIN.to_epoch_days(),
                NaiveDate::MAX.to_epoch_days(),
            ))
            .unwrap()
            .year()
        };
        let start = year(period.start);
        let end = year(period.end);
        let mut closed = 0;
        for (&(month, day), &first) in &self.annual {
            // Invalid dates such as 29 February in a non-leap year are skipped.
            for date in
                (start.max(first)..=end).filter_map(|y| NaiveDate::from_ymd_opt(y, month, day))
            {
                let day = i64::from(date.to_epoch_days());
                if period.contains(day) && works(day) && !self.holidays.contains(&day) {
                    closed += 1;
                }
            }
        }
        closed
    }

    fn working_days(&self, period: Period) -> f64 {
        // Unix day zero was Thursday. Count full weeks without walking long bookings.
        let works = |day: i64| self.weekdays[(day + 3).rem_euclid(7) as usize];
        let days = period.end - period.start + 1;
        if days <= 0 {
            return 0.0;
        }
        let weeks = days / 7 * self.weekdays.iter().filter(|&&d| d).count() as i64;
        let remainder = (0..days % 7).filter(|d| works(period.start + d)).count() as i64;
        let fixed = self
            .holidays
            .range(period.start..=period.end)
            .filter(|&&day| works(day))
            .count() as i64;
        (weeks + remainder - fixed - self.annual_closures(period, works)) as f64
    }

    pub fn hours(&self, period: Period) -> f64 {
        self.working_days(period) * self.hours_per_day
    }

    pub fn leave_hours(
        &self,
        window: Period,
        requests: impl IntoIterator<Item = (Period, f64)>,
    ) -> f64 {
        // A request may be fractional. Combine fractions at interval boundaries
        // and cap them per working date so overlapping approvals cannot remove
        // hours from other dates. No need to enumerate each day of a long leave.
        let mut changes = BTreeMap::<i64, f64>::new();
        for (leave, days) in requests {
            let Some(overlap) = window.intersect(leave) else {
                continue;
            };
            let total = self.working_days(leave);
            if total == 0.0 || !days.is_finite() || days <= 0.0 {
                continue;
            }
            let fraction = (days / total).min(1.0);
            *changes.entry(overlap.start).or_default() += fraction;
            *changes.entry(overlap.end + 1).or_default() -= fraction;
        }
        let mut previous = window.start;
        let mut on_leave = 0.0_f64;
        let mut hours = 0.0;
        for (day, change) in changes {
            if on_leave > 0.0 {
                hours += self.hours(Period {
                    start: previous,
                    end: day - 1,
                }) * on_leave.min(1.0);
            }
            previous = day;
            on_leave += change;
        }
        hours
    }

    pub fn booked_hours(&self, window: Period, booking: Period, hours: f64, percent: f64) -> f64 {
        let Some(overlap) = window.intersect(booking) else {
            return 0.0;
        };
        if hours <= 0.0 {
            return self.hours(overlap) * (percent / 100.0);
        }
        let total = self.working_days(booking);
        if total > 0.0 {
            hours * (self.working_days(overlap) / total)
        } else {
            // Explicit hours on closed dates still consume capacity and can be rejected.
            hours
                * ((overlap.end - overlap.start + 1) as f64
                    / (booking.end - booking.start + 1) as f64)
        }
    }
}

pub struct Booking {
    pub period: Period,
    pub project: u64,
    pub task: Option<u64>,
    pub hours: f64,
    pub pipeline: bool,
}

pub struct Actual {
    pub day: i64,
    pub project: u64,
    pub task: Option<u64>,
    pub hours: f64,
}

pub struct Projection {
    pub gross: f64,
    pub leave: f64,
    pub actual: f64,
    pub committed: f64,
    pub pipeline: f64,
}

impl Projection {
    pub fn remaining(&self) -> f64 {
        self.gross - self.leave - self.actual - self.committed - self.pipeline
    }
}

pub fn project(
    gross: f64,
    leave: f64,
    mut bookings: Vec<Booking>,
    mut worked: Vec<Actual>,
) -> Projection {
    // Fulfil dated, task-specific work before general project bookings. Consume
    // each timesheet once. Speculative pipeline hours are separate from firm work.
    bookings.sort_by_key(|b| (b.task.is_none(), b.period.end, b.period.start));
    worked.sort_by_key(|a| (a.day, a.project, a.task));
    let actual = worked.iter().map(|a| a.hours).sum();
    let mut committed = 0.0;
    let mut pipeline = 0.0;
    for booking in bookings {
        if booking.pipeline {
            pipeline += booking.hours;
            continue;
        }
        let mut outstanding = booking.hours;
        let first = worked.partition_point(|entry| entry.day < booking.period.start);
        for entry in &mut worked[first..] {
            if outstanding <= 0.0 || entry.day > booking.period.end {
                break;
            }
            if entry.project == booking.project
                && (booking.task.is_none() || booking.task == entry.task)
            {
                let fulfilled = outstanding.min(entry.hours);
                entry.hours -= fulfilled;
                outstanding -= fulfilled;
            }
        }
        committed += outstanding;
    }
    Projection {
        gross,
        leave: leave.min(gross),
        actual,
        committed,
        pipeline,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const WEEK: Period = Period { start: 4, end: 10 }; // Monday to Sunday
    fn calendar() -> Calendar {
        Calendar::new(
            [true, true, true, true, true, false, false],
            8.0,
            None,
            1.0,
            [],
        )
    }
    fn booking() -> Booking {
        Booking {
            period: WEEK,
            project: 1,
            task: None,
            hours: 24.0,
            pipeline: false,
        }
    }
    fn worked(hours: f64) -> Actual {
        Actual {
            day: 6,
            project: 1,
            task: Some(3),
            hours,
        }
    }

    #[test]
    fn recording_work_reduces_the_commitment_once() {
        let c = calendar();
        let gross = c.hours(WEEK);
        let leave = c.leave_hours(WEEK, [(Period { start: 4, end: 4 }, 1.0)]);
        assert_eq!((gross, leave), (40.0, 8.0));
        let before = project(gross, leave, vec![booking()], vec![]);
        assert_eq!(before.remaining(), 8.0);
        let after = project(gross, leave, vec![booking()], vec![worked(6.0)]);
        assert_eq!(
            (after.actual, after.committed, after.remaining()),
            (6.0, 18.0, 8.0)
        );
        let cancelled = project(gross, 0.0, vec![booking()], vec![worked(6.0)]);
        assert_eq!((cancelled.committed, cancelled.remaining()), (18.0, 16.0));
        let extra = project(gross, leave, vec![booking()], vec![worked(26.0)]);
        assert_eq!((extra.committed, extra.remaining()), (0.0, 6.0));
    }

    #[test]
    fn matching_requires_project_task_and_date_and_excludes_pipeline() {
        let bookings = vec![
            Booking {
                task: Some(4),
                hours: 2.0,
                ..booking()
            },
            Booking {
                period: Period { start: 7, end: 8 },
                hours: 3.0,
                ..booking()
            },
            Booking {
                pipeline: true,
                hours: 4.0,
                ..booking()
            },
            Booking {
                project: 2,
                hours: 1.0,
                ..booking()
            },
        ];
        let result = project(40.0, 0.0, bookings, vec![worked(6.0)]);
        assert_eq!(
            (result.committed, result.pipeline, result.remaining()),
            (6.0, 4.0, 24.0)
        );
    }

    #[test]
    fn task_booking_has_priority_over_general_and_actuals_are_not_reused() {
        let bookings = vec![
            Booking {
                hours: 6.0,
                ..booking()
            },
            Booking {
                task: Some(3),
                hours: 4.0,
                ..booking()
            },
        ];
        let result = project(
            40.0,
            0.0,
            bookings,
            vec![
                worked(6.0),
                Actual {
                    task: Some(4),
                    ..worked(3.0)
                },
            ],
        );
        assert_eq!(
            (result.committed, result.actual, result.remaining()),
            (1.0, 9.0, 30.0)
        );
    }

    #[test]
    fn holiday_and_leave_crossing_week_boundary_use_only_working_dates() {
        let c = Calendar {
            holidays: BTreeSet::from([8, 9]),
            ..calendar()
        }; // Friday and Saturday
        let span = Period { start: 7, end: 12 }; // Thursday through Tuesday
        let next = Period { start: 11, end: 17 };
        assert_eq!(c.hours(WEEK), 32.0);
        assert_eq!(c.leave_hours(WEEK, [(span, 4.0)]), 8.0);
        assert_eq!(c.leave_hours(next, [(span, 4.0)]), 16.0);
        assert_eq!(c.leave_hours(next, [(span, 1.5)]), 8.0);
        assert_eq!(c.leave_hours(next, [(WEEK, 4.0)]), 0.0);
        assert_eq!(c.booked_hours(WEEK, span, 12.0, 0.0), 4.0);
        assert_eq!(c.booked_hours(next, span, 12.0, 0.0), 8.0);
        assert_eq!(c.booked_hours(WEEK, span, 0.0, 50.0), 4.0);
        assert_eq!(c.booked_hours(next, span, 0.0, 50.0), 8.0);
    }

    #[test]
    fn short_calendar_weeks_and_part_time_leave_use_resource_hours() {
        let c = Calendar::new(
            [false, true, true, true, true, true, false],
            8.0,
            Some(20.0),
            1.0,
            [(4, false), (9, false)],
        );
        // The observed Monday is already closed and the Saturday is a working day.
        assert_eq!(c.hours(WEEK), 16.0);
        assert_eq!(
            c.leave_hours(WEEK, [(Period { start: 5, end: 5 }, 0.5)]),
            2.0
        );
        assert_eq!(c.booked_hours(WEEK, WEEK, 0.0, 50.0), 8.0);
        assert_eq!(c.hours(Period { start: 4, end: 31 }), 76.0);
        assert_eq!(c.hours(Period { start: 3, end: 2 }), 0.0);
    }

    #[test]
    fn annual_closures_do_not_backdate_or_stack_and_skip_missing_leap_dates() {
        let day = |year, month, day| {
            i64::from(
                NaiveDate::from_ymd_opt(year, month, day)
                    .unwrap()
                    .to_epoch_days(),
            )
        };
        let c = Calendar::new(
            [true; 7],
            8.0,
            None,
            1.0,
            [
                (day(2024, 2, 29), true),
                (day(2024, 3, 1), true),
                (day(2026, 3, 1), true),
                (day(2027, 3, 1), false),
            ],
        );
        let span = |year| Period {
            start: day(year, 2, 28),
            end: day(year, 3, 2),
        };
        assert_eq!(c.hours(span(2023)), 24.0);
        assert_eq!(c.hours(span(2024)), 16.0);
        assert_eq!(c.hours(span(2025)), 16.0);
        assert_eq!(c.hours(span(2027)), 16.0);
        assert_eq!(c.hours(span(2028)), 16.0);
        let leap_day = Period {
            start: day(2028, 2, 29),
            end: day(2028, 2, 29),
        };
        assert_eq!(c.leave_hours(span(2028), [(leap_day, 1.0)]), 0.0);
        assert_eq!(c.booked_hours(span(2028), span(2028), 0.0, 50.0), 8.0);
    }

    #[test]
    fn overlapping_approvals_do_not_use_up_unrelated_dates() {
        let c = calendar();
        let monday = Period { start: 4, end: 4 };
        let both = Period { start: 4, end: 5 };
        assert_eq!(c.leave_hours(WEEK, [(monday, 1.0), (monday, 1.0)]), 8.0);
        assert_eq!(c.leave_hours(WEEK, [(both, 1.0), (monday, 1.0)]), 12.0);
        assert_eq!(c.leave_hours(WEEK, [(monday, 0.25), (monday, 0.5)]), 6.0);
    }

    #[test]
    fn closed_dates_do_not_hide_explicit_hours() {
        let c = calendar();
        let weekend = Period { start: 9, end: 10 };
        assert_eq!(c.hours(weekend), 0.0);
        assert_eq!(c.leave_hours(WEEK, [(weekend, 2.0)]), 0.0);
        assert_eq!(c.booked_hours(WEEK, weekend, 2.0, 0.0), 2.0);
        assert_eq!(c.booked_hours(WEEK, weekend, 0.0, 50.0), 0.0);
    }
}
