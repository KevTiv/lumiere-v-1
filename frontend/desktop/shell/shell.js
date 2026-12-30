// Checks that the hosted ERP answers before leaving this page, so an outage
// shows a retry button instead of the WebView's own error page.
const appUrl = new URL(new URLSearchParams(location.search).get("app"))
const title = document.getElementById("title")
const detail = document.getElementById("detail")
const retry = document.getElementById("retry")

async function connect() {
  title.textContent = "Connecting…"
  detail.textContent = appUrl.host
  retry.hidden = true
  try {
    // `no-cors` hides the response, but still fails if the server is unreachable.
    await fetch(new URL("/icon.svg", appUrl), {
      mode: "no-cors",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    })
    location.replace(appUrl)
  } catch {
    title.textContent = "Can’t reach Lumiere"
    detail.textContent = `Check your connection to ${appUrl.host}, then try again.`
    retry.hidden = false
    retry.focus()
  }
}

retry.addEventListener("click", connect)
connect()
