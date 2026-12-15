//! Portable declarative rules. Identity, document pins and holidays are local
//! bindings, never grants or review decisions in the exchanged configuration.
use chrono::NaiveDate as Date;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap as Map, BTreeSet as Set};

mod evaluate;
mod validation;
pub use evaluate::*;
pub use validation::{decode, identifier, resolve, strict};
#[cfg(test)]
mod tests;

macro_rules! model {
    ($($item:item)*) => { $(
        #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
        #[cfg_attr(test, derive(schemars::JsonSchema))]
        #[serde(rename_all="camelCase", deny_unknown_fields)]
        $item
    )* };
}
model! {
    pub struct Pack {
        pub schema_version:u8,
        pub rules:Vec<Rule>,
        #[serde(default)] pub fields:Map<String,Field>,
    }
    pub struct Field {
        pub labels:Map<String,String>,
        pub unit:Option<String>,
        pub min:Option<i64>,
        pub max:Option<i64>,
    }
    pub struct Rule {
        pub key:String, pub source:String, pub effective_from:Date,
        pub until:Option<Date>,
        pub when:Condition, pub period:Option<Period>, pub event:Option<String>,
        #[serde(default)] pub dates:Vec<Date>,
        pub due:Due, pub reminders:Vec<Reminder>,
        pub workflow:Template, pub owner:String, pub reviewer:String,
        pub backup:Option<String>, pub proof:Vec<String>,
        #[serde(default)] pub labels:Map<String,String>,
        #[serde(default)] pub target_days_before:u16,
    }
    #[serde(untagged)]
    pub enum Condition {
        All{all:Vec<Condition>}, Any{any:Vec<Condition>},
        Equal{fact:String,eq:Scalar},
        Range{fact:String,unit:String,min:Option<i64>,max:Option<i64>},
    }
    #[serde(untagged)]
    pub enum Scalar { Boolean(bool), Integer(i64), Text(String) }
    pub enum PeriodUnit {Month,Quarter,Year,Fiscal,Once}
    pub enum MonthEnd {Clamp,Strict,LastDay}
    pub struct Period {
        pub unit:PeriodUnit, pub step:u16, pub anchor:Date, pub month_end:Option<MonthEnd>,
    }
    pub enum Roll {None,NextWorkingDay,PriorWorkingDay}
    pub enum ClockPolicy {Earlier,Later,NextValid}
    pub enum Basis {
        #[serde(rename="period.end")] PeriodEnd,
        #[serde(rename="event.date")] EventDate,
    }
    pub enum DayUnit {Calendar,Working}
    pub struct Due {
        pub from:Basis, pub days:i32, pub unit:DayUnit, pub roll:Roll,
        pub calendar:Option<String>, pub zone:String, pub at:String,
        pub clock_policy:Option<ClockPolicy>,
        #[serde(default)] pub exceptions:Map<Date,Date>,
        #[serde(default)] pub extension_days:u16,
    }
    pub struct Reminder { pub days_before:u16 }
    pub enum Template {
        #[serde(rename="prepare-review-file")] PrepareReviewFile,
        #[serde(rename="decide-renewal")] DecideRenewal,
    }
    pub struct Fact {
        pub since:Date, pub value:Option<Scalar>, pub unit:Option<String>,
    }
    pub struct Calendar { pub version:String, pub holidays:Set<Date> }
    pub struct Source { pub document_id:u64, pub version_id:u64 }
    pub struct Defaults {
        pub jurisdiction:String, pub version:String,
        pub due:Due, pub binding:bool,
    }
    #[derive(Default)]
    pub struct Bindings {
        #[serde(default)] pub roles:Map<String,String>,
        #[serde(default)] pub sources:Map<String,Source>,
        #[serde(default)] pub calendars:Map<String,Calendar>,
        #[serde(default)] pub facts:Map<String,Vec<Fact>>,
        #[serde(default)] pub events:Map<String,Date>,
        #[serde(default)] pub country:Map<String,Defaults>,
        #[serde(default)] pub overrides:Map<String,Due>,
        #[serde(default)] pub workflows:Map<String,u64>,
    }
}

pub fn digest(value: &impl Serialize) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let encoded = serde_json::to_vec(value).map_err(|_| "Invalid rule data")?;
    Ok(hex::encode(Sha256::digest(encoded)))
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub effective: Rule,
    pub provenance: Map<String, String>,
    pub blockers: Set<String>,
    pub dates: Vec<Slot>,
    pub removed: Vec<String>,
    pub changed_owner: bool,
}
impl Plan {
    pub fn compare(&mut self, before: &Plan, owner_changed: bool) {
        self.changed_owner = owner_changed;
        self.removed = before
            .dates
            .iter()
            .filter(|old| !self.dates.iter().any(|d| d.key == old.key))
            .map(|s| s.key.clone())
            .collect();
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Slot {
    pub key: String,
    pub start: Date,
    pub end: Date,
    pub due_micros: i64,
    pub target_micros: i64,
    pub trace: Vec<String>,
    pub hash: String,
}
