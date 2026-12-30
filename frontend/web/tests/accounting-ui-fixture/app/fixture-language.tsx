"use client"

import { useTranslation } from "@lumiere/i18n"
import { useEffect } from "react"

/** `?lang=fr` shows any fixture in another language. Runs after the page's own provider has set English. */
export function FixtureLanguage() {
  const { i18n } = useTranslation()
  useEffect(() => {
    const language = new URLSearchParams(window.location.search).get("lang")
    void (language ? i18n.changeLanguage(language) : Promise.resolve())
      .then(() => { document.documentElement.dataset.fixtureReady = "true" })
  }, [i18n])
  return null
}
