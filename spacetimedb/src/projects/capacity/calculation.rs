//! Inclusive UTC dates. Hours on an undated portion of a booking are distributed
//! evenly across its working days, including when a forecast clips either end.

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
    pub weekdays: [bool; 7],
    pub hours_per_day: f64,
    /// Sorted, distinct UTC dates.
    pub holidays: Vec<i64>,
}

impl Calendar {
    fn working_days(&self, period: Period) -> f64 {
        // Unix day zero was Thursday. Count full weeks without walking long bookings.
        let works = |day: i64| self.weekdays[(day + 3).rem_euclid(7) as usize];
        let days = period.end - period.start + 1;
        if days <= 0 {
            return 0.0;
        }
        let weeks = days / 7 * self.weekdays.iter().filter(|&&d| d).count() as i64;
        let remainder = (0..days % 7).filter(|d| works(period.start + d)).count() as i64;
        let first = self.holidays.partition_point(|&d| d < period.start);
        let holidays = self.holidays[first..]
            .iter()
            .take_while(|&&d| d <= period.end)
            .filter(|&&d| works(d))
            .count() as i64;
        (weeks + remainder - holidays) as f64
    }

    pub fn hours(&self, period: Period) -> f64 {
        self.working_days(period) * self.hours_per_day
    }

    pub fn leave_hours(&self, window: Period, leave: Period, days: f64) -> f64 {
        let Some(overlap) = window.intersect(leave) else {
            return 0.0;
        };
        let total = self.working_days(leave);
        if total == 0.0 || !days.is_finite() {
            return 0.0;
        }
        // Keep fractional requests but never charge a weekend or holiday as leave.
        self.hours(overlap) * (days / total).clamp(0.0, 1.0)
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
        Calendar {
            weekdays: [true, true, true, true, true, false, false],
            hours_per_day: 8.0,
            holidays: vec![],
        }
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
        let leave = c.leave_hours(WEEK, Period { start: 4, end: 4 }, 1.0);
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
            holidays: vec![8, 9],
            ..calendar()
        }; // Friday and Saturday
        let span = Period { start: 7, end: 12 }; // Thursday through Tuesday
        let next = Period { start: 11, end: 17 };
        assert_eq!(c.hours(WEEK), 32.0);
        assert_eq!(c.leave_hours(WEEK, span, 4.0), 8.0);
        assert_eq!(c.leave_hours(next, span, 4.0), 16.0);
        assert_eq!(c.leave_hours(next, span, 1.5), 8.0);
        assert_eq!(c.leave_hours(next, WEEK, 4.0), 0.0);
        assert_eq!(c.booked_hours(WEEK, span, 12.0, 0.0), 4.0);
        assert_eq!(c.booked_hours(next, span, 12.0, 0.0), 8.0);
        assert_eq!(c.booked_hours(WEEK, span, 0.0, 50.0), 4.0);
        assert_eq!(c.booked_hours(next, span, 0.0, 50.0), 8.0);
    }

    #[test]
    fn short_calendar_weeks_and_part_time_leave_use_resource_hours() {
        let c = Calendar {
            weekdays: [false, true, true, true, true, true, false],
            hours_per_day: 4.0,
            holidays: vec![4, 9],
        };
        // The observed Monday is already closed and the Saturday is a working day.
        assert_eq!(c.hours(WEEK), 16.0);
        assert_eq!(c.leave_hours(WEEK, Period { start: 5, end: 5 }, 0.5), 2.0);
        assert_eq!(c.booked_hours(WEEK, WEEK, 0.0, 50.0), 8.0);
        assert_eq!(c.hours(Period { start: 4, end: 31 }), 76.0);
        assert_eq!(c.hours(Period { start: 3, end: 2 }), 0.0);
    }

    #[test]
    fn closed_dates_do_not_hide_explicit_hours() {
        let c = calendar();
        let weekend = Period { start: 9, end: 10 };
        assert_eq!(c.hours(weekend), 0.0);
        assert_eq!(c.leave_hours(WEEK, weekend, 2.0), 0.0);
        assert_eq!(c.booked_hours(WEEK, weekend, 2.0, 0.0), 2.0);
        assert_eq!(c.booked_hours(WEEK, weekend, 0.0, 50.0), 0.0);
    }
}
