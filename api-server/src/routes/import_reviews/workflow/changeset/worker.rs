use super::{limit, ApiError};
use serde_json::Value;
use std::{process::Stdio, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const OUTPUT_LIMIT: u64 = 32 * 1024 * 1024;

fn unavailable() -> ApiError {
    ApiError::Unavailable("Could not compare the saved review. Retry this preview.".into())
}

pub(super) async fn compare(input: Value) -> Result<Value, ApiError> {
    let script = if cfg!(debug_assertions) {
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../scripts/import_changeset.py"
        )
    } else {
        "/app/scripts/import_changeset.py"
    };
    let mut child = tokio::process::Command::new("python3")
        .args(["-B", "-I", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| unavailable())?;
    let mut stdin = child.stdin.take().ok_or_else(unavailable)?;
    let stdout = child.stdout.take().ok_or_else(unavailable)?;
    let bytes = serde_json::to_vec(&input).map_err(ApiError::internal)?;
    let company = input["companyId"].clone();
    let task = input["taskId"].clone();
    drop(input);
    let output = tokio::time::timeout(Duration::from_secs(20), async {
        let write = async move {
            stdin.write_all(&bytes).await?;
            drop(stdin);
            Ok::<_, std::io::Error>(())
        };
        let read = async move {
            let mut output = Vec::new();
            stdout
                .take(OUTPUT_LIMIT + 1)
                .read_to_end(&mut output)
                .await?;
            Ok::<_, std::io::Error>(output)
        };
        let (_, output) = tokio::try_join!(write, read).map_err(|_| unavailable())?;
        if output.len() as u64 > OUTPUT_LIMIT {
            return Err(limit());
        }
        if !child.wait().await.map_err(|_| unavailable())?.success() {
            return Err(unavailable());
        }
        Ok(output)
    })
    .await
    .map_err(|_| unavailable())??;
    let result: Value = serde_json::from_slice(&output).map_err(|_| unavailable())?;
    if result["version"] != 1
        || result["companyId"] != company
        || result["taskId"] != task
        || !result["groups"].is_array()
    {
        return Err(unavailable());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn preview_is_scoped_and_excludes_unrelated_evidence() {
        let result = compare(json!({
            "version": 1, "taskId": "a".repeat(32), "companyId": "42",
            "items": [{"companyId": "42", "proposed": {"privateNote": "unrelated"}}],
            "records": [], "journals": []
        }))
        .await
        .unwrap();
        assert_eq!(result["groups"], json!([]));
        assert_eq!(result["companyId"], "42");
        assert!(!result.to_string().contains("unrelated"));
    }
}
