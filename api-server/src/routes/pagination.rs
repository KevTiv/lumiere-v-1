use serde_json::{json, Value};

pub(super) fn paginate_limit_offset(limit: Option<u64>, offset: Option<u64>) -> (usize, usize) {
    let limit = limit.unwrap_or(50).clamp(1, 100) as usize;
    let offset = offset.unwrap_or(0) as usize;
    (limit, offset)
}

pub(super) fn list_meta(total: usize, offset: usize, limit: usize) -> Value {
    json!({
        "total": total,
        "page": (offset / limit).saturating_add(1),
        "limit": limit,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_limits_and_keeps_offsets() {
        assert_eq!(paginate_limit_offset(None, None), (50, 0));
        assert_eq!(paginate_limit_offset(Some(0), Some(7)), (1, 7));
        assert_eq!(paginate_limit_offset(Some(100), Some(0)), (100, 0));
        assert_eq!(paginate_limit_offset(Some(u64::MAX), Some(145)), (100, 145));
    }

    #[test]
    fn pages_are_one_based_even_past_the_end() {
        for (offset, page) in [(0, 1), (49, 1), (50, 2), (151, 4)] {
            assert_eq!(
                list_meta(20, offset, 50),
                json!({"total": 20, "page": page, "limit": 50})
            );
        }
        assert_eq!(list_meta(0, usize::MAX, 1)["page"], usize::MAX);
    }
}
