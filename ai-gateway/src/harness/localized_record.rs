//! Lexicon-based record locators for the opt-in planner. Only an authoritative
//! lookup can turn a locator into a visible record.
use super::{
    lexicon::{self, Folded, Merged},
    read_plan::{Locator, RecordKind},
};
use chrono::NaiveDate;
use lumiere_policy_core::assistant_records;

fn primary_clause(query: &str) -> &str {
    query.split(['?', ';', '\n']).next().unwrap_or_default()
}

/// Find supported record references. Longer compound names take precedence
/// over their generic components, including "expense journal entry".
fn identify(
    lex: &Merged,
    query: &str,
    ui_module: Option<&str>,
) -> Option<(RecordKind, usize, usize)> {
    let text = Folded::new(query.split('"').next()?);
    let cutoff = lex
        .named
        .iter()
        .filter_map(|word| text.find(word).map(|p| p.0))
        .min()
        .unwrap_or(text.text.len());
    let module_aliases = ui_module
        .and_then(|m| lex.module_aliases.get(m))
        .into_iter()
        .flatten();
    lex.aliases
        .iter()
        .chain(module_aliases)
        .filter_map(|(name, kind)| {
            let (start, end) = text.find(name)?;
            (end <= cutoff).then_some((*kind, start, end))
        })
        .min_by_key(|(_, start, end)| (std::cmp::Reverse(end - start), *start))
}

fn explicit_id(lex: &Merged, query: &str) -> Option<u64> {
    let source = Folded::new(query.trim_start_matches(|c: char| c.is_whitespace() || c == ':'));
    let prefix = source.strip_start_any(&lex.id);
    let value = source.text[prefix.unwrap_or(0)..].trim_start();
    let marked = value.starts_with('#') || prefix.is_some();
    let value = value.strip_prefix('#').unwrap_or(value).trim_start();
    let end = value.bytes().take_while(u8::is_ascii_digit).count();
    let tail = &value[end..];
    // A hyphenated ISO date, decimal number, and business reference with a
    // numeric prefix cannot become an authoritative record ID.
    let ends_sentence = tail
        .strip_prefix('.')
        .is_some_and(|next| next.is_empty() || next.starts_with(char::is_whitespace));
    if !tail.is_empty()
        && !ends_sentence
        && !tail
            .chars()
            .next()
            .is_some_and(|c| c.is_whitespace() || matches!(c, ',' | ')' | ']'))
    {
        return None;
    }
    let id: u64 = value[..end].parse().ok()?;
    // A bare year is not an ID. Use # or id to expressly select a
    // four-digit record whose number could be a year.
    (id > 0 && (marked || !(1900..=2100).contains(&id))).then_some(id)
}

fn dates(lex: &Merged, text: &str) -> Vec<NaiveDate> {
    let words: Vec<_> = text
        .split(|c: char| !c.is_alphanumeric() && c != '-')
        .filter(|word| !word.is_empty())
        .collect();
    let mut dates = Vec::new();
    for word in &words {
        if word.len() != 10 {
            continue;
        }
        if let Ok(date) = NaiveDate::parse_from_str(word, "%Y-%m-%d") {
            dates.push(date);
        }
    }
    for parts in words.windows(3) {
        if let Some(day) = localized_day(lex, parts) {
            dates.push(day);
            continue;
        }
        let candidate = parts.join(" ");
        for format in ["%B %e %Y", "%e %B %Y", "%b %e %Y", "%e %b %Y"] {
            if parts[2].len() == 4 {
                if let Ok(date) = NaiveDate::parse_from_str(&candidate, format) {
                    dates.push(date);
                    break;
                }
            }
        }
    }
    dates.sort_unstable();
    dates.dedup();
    dates
}

fn localized_day(lex: &Merged, words: &[&str]) -> Option<NaiveDate> {
    let [first, second, year] = words else {
        return None;
    };
    if year.len() != 4 {
        return None;
    }
    let month = |name: &str| {
        lex.months
            .iter()
            .find(|(word, _)| word == &lexicon::fold(name))
            .map(|(_, n)| *n)
    };
    let (day, m) = if let Some(m) = month(first) {
        (*second, m)
    } else {
        (*first, month(second)?)
    };
    NaiveDate::from_ymd_opt(year.parse().ok()?, m, day.parse().ok()?)
}

fn locator_label(lex: &Merged, after: &str) -> Option<String> {
    let text = Folded::new(after.trim_start_matches(|c: char| c.is_whitespace() || c == ':'));
    let named = text.strip_start_any(&lex.named);
    let value = text.text[named.unwrap_or(0)..].trim_start();
    if let Some(quote) = value.chars().next().filter(|c| matches!(c, '"' | '\'')) {
        let quoted = value[1..].split_once(quote)?.0.trim();
        return (!quoted.is_empty()).then(|| quoted.to_owned());
    }
    let text = Folded::new(value.split([',', '?', ';', '!']).next()?);
    let end = lex
        .label_stop
        .iter()
        .filter_map(|word| text.find(word).map(|p| p.0))
        .filter(|&start| start > 0 && text.text[..start].ends_with(char::is_whitespace))
        .min()
        .unwrap_or(text.text.len());
    let label = text.text[..end].trim().trim_matches(['.', ':']);
    let likely_reference = !label.contains(char::is_whitespace)
        && label.chars().any(|c| c.is_ascii_digit())
        && label.chars().any(|c| matches!(c, '/' | '-' | '_'));
    (named.is_some() || likely_reference)
        .then(|| label.to_owned())
        .filter(|label| !label.is_empty())
}

fn date_description(lex: &Merged, before: &str) -> Option<String> {
    let prefix = before.rsplit_once(',').map_or(before, |(_, suffix)| suffix);
    let mut words: Vec<_> = prefix
        .split(|c: char| !c.is_alphanumeric() && c != '-')
        .filter(|word| !word.is_empty() && !lex.date_filler.contains(&lexicon::fold(word)))
        .collect();
    if words.len() > 1
        && words
            .last()
            .is_some_and(|word| lex.date_trailing_noise.contains(&lexicon::fold(word)))
    {
        words.pop();
    }
    (!words.is_empty() && words.len() <= 6).then(|| words.join(" "))
}

// Match the entire date phrase. Dropping an unsupported employee or register
// qualifier could silently select a different person's only visible entry.
fn workspace_date(lex: &Merged, before: &str, after: &str, date: NaiveDate) -> bool {
    let before = before.trim().to_ascii_lowercase();
    let before = ["please ", "can you ", "could you ", "would you "]
        .iter()
        .find_map(|prefix| before.strip_prefix(prefix))
        .unwrap_or(&before);
    if !lex.read_verbs.contains(&lexicon::fold(before))
        && !matches!(
            before,
            "" | "open"
                | "open the"
                | "show"
                | "show the"
                | "show me"
                | "show me the"
                | "find"
                | "find the"
                | "view"
                | "view the"
                | "go to"
                | "go to the"
                | "take me to"
                | "take me to the"
                | "navigate to"
                | "navigate to the"
                | "ouvre la"
                | "affiche la"
        )
    {
        return false;
    }
    let tail = after
        .trim()
        .trim_end_matches(['.', '!'])
        .to_ascii_lowercase();
    let localized = Folded::new(&tail);
    let end = localized
        .strip_start_any(&lex.on)
        .or_else(|| localized.strip_start_any(&lex.dated));
    let local = localized.text[end.unwrap_or(0)..]
        .trim_start()
        .replace(',', "");
    if local.parse::<NaiveDate>() == Ok(date)
        || localized_day(lex, &local.split_whitespace().collect::<Vec<_>>()) == Some(date)
    {
        return true;
    }
    let value = ["on ", "dated ", "for ", "le ", "du "]
        .iter()
        .find_map(|prefix| tail.strip_prefix(prefix))
        .unwrap_or(&tail)
        .replace(',', "");
    ["%Y-%m-%d", "%B %e %Y", "%e %B %Y", "%b %e %Y", "%e %b %Y"]
        .iter()
        .any(|format| NaiveDate::parse_from_str(&value, format) == Ok(date))
}

pub(crate) fn parse_lookup_in(
    lex: &Merged,
    query: &str,
    ui_module: Option<&str>,
) -> Option<(RecordKind, Locator)> {
    let clause = primary_clause(query.trim()).trim();
    if clause.len() > 512 {
        return None;
    }
    let normalized = Folded::new(clause);
    let (kind, start, end) = identify(lex, &normalized.text, ui_module)?;
    let after = Folded::new(&normalized.text[end..]);
    let before = &normalized.text[..start];
    if let Some((_, _, other_end)) = identify(lex, before, ui_module) {
        let other = &before[other_end..];
        if explicit_id(lex, other).is_some() || locator_label(lex, other).is_some() {
            return None;
        }
    }
    for word in &lex.and {
        if let Some((_, end)) = after.find(word) {
            let alternate = after.text[end..].trim_start();
            if identify(lex, alternate, ui_module).is_some()
                || explicit_id(lex, alternate).is_some()
            {
                return None;
            }
        }
    }
    if normalized.has_any(&lex.compare) || normalized.has_any(&lex.aggregate) {
        return None;
    }
    let posted = kind.move_kind.is_some() && Folded::new(before).has_any(&lex.posted);
    let dates = dates(lex, &normalized.text);
    let dated = after.has_any(&lex.dated);
    let date_requested = dated || after.has_any(&lex.on);
    let after = after.text.as_str();
    let date = match dates.as_slice() {
        [] => None,
        [date] => Some(*date),
        _ => return None,
    };
    let workspace_day = matches!(
        kind.entity_type,
        "project_timesheet" | "hr_leave" | "pos_session"
    );
    if let Some(id) = explicit_id(lex, after) {
        let date = date.filter(|_| workspace_day || dated);
        return Some((kind, Locator::Id { id, date, posted }));
    }
    if workspace_day {
        if let Some(day) = date {
            return workspace_date(lex, before, after, day).then_some((
                kind,
                Locator::Label {
                    label: None,
                    date: Some(day),
                    posted: false,
                },
            ));
        }
        if kind.entity_type != assistant_records::POS_SESSION.entity {
            return None;
        }
    }
    let label = locator_label(lex, after);
    if assistant_records::by_entity(kind.entity_type).is_some() {
        return label.map(|label| {
            (
                kind,
                Locator::Label {
                    label: Some(label),
                    date: None,
                    posted: false,
                },
            )
        });
    }
    let label = label.or_else(|| {
        (date.is_some() && date_requested)
            .then(|| date_description(lex, before))
            .flatten()
    });
    if label.is_none() && !(date.is_some() && date_requested) {
        return None;
    }
    Some((
        kind,
        Locator::Label {
            label,
            date: date.filter(|_| date_requested),
            posted,
        },
    ))
}
