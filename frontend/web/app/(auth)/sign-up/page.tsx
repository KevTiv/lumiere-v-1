"use client"

import { apiFetch } from '@/lib/api-fetch'
import { useState } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui"
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from "@lumiere/ui/components/card"
import { Input } from "@lumiere/ui/components/input"
import { Label } from "@lumiere/ui/components/label"
import { redirectToWorkOsSignUp } from "@/app/actions/workos-auth"
import { phCapture, phCaptureException } from "@/lib/posthog-browser"

import { useWorkOsAuthMode } from '@/lib/auth-mode-context'
import { ValidatedForm } from "@lumiere/ui/components/validated-form"

export default function SignUpPage() {
  const useWorkOsAuth = useWorkOsAuthMode()
  const { t } = useTranslation()
  const router = useRouter()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (password !== confirm) {
      setError(t("auth.errors.passwordMismatch"))
      return
    }
    setLoading(true)
    try {
      const res = await apiFetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      })
      const data = await res.json()
      if (!res.ok) {
        phCapture("user_sign_up_failed")
        setError(data.error ?? t("auth.errors.signUpFailed"))
        return
      }
      phCapture("user_signed_up", { method: "email" })
      router.push(data.redirectTo ?? "/onboarding")
    } catch {
      phCaptureException()
      setError(t("auth.errors.generic"))
    } finally {
      setLoading(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("auth.signUp.title")}</CardTitle>
        <CardDescription>{t("auth.signUp.description")}</CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {!useWorkOsAuth && (
          <ValidatedForm onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="email">{t("auth.fields.email")}</Label>
            <Input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="email"
              placeholder={t("auth.fields.emailPlaceholder")}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="password">{t("auth.fields.password")}</Label>
            <Input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={8}
              autoComplete="new-password"
              placeholder={t("auth.fields.passwordPlaceholder")}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="confirm">{t("auth.fields.confirmPassword")}</Label>
            <Input
              id="confirm"
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
              autoComplete="new-password"
            />
          </div>

          {error && (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}

          <Button type="submit" size="lg" className="w-full" disabled={loading}>
            {loading ? t("auth.signUp.submitting") : t("auth.signUp.submit")}
          </Button>
          </ValidatedForm>
        )}

        {useWorkOsAuth && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Access requires an approved invitation and organization membership.</p>
            <form action={redirectToWorkOsSignUp} className="space-y-2">
              <input type="hidden" name="returnTo" value="/onboarding" />
              <Button type="submit" size="lg" className="w-full">
                {t("auth.signUp.continueWithWorkOs")}
              </Button>
            </form>
            <p className="text-center text-xs text-muted-foreground">
              {t("auth.signIn.workOsProvidersHint")}
            </p>
          </div>
        )}
      </CardContent>

      <CardFooter className="justify-center">
        <p className="text-sm text-muted-foreground">
          {t("auth.signUp.hasAccount")}{" "}
          <Link href="/sign-in" className="font-medium text-foreground hover:underline">
            {t("auth.signUp.signIn")}
          </Link>
        </p>
      </CardFooter>
    </Card>
  )
}
