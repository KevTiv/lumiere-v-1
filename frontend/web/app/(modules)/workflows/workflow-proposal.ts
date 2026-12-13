import { builderModels, isBuilderModel, type BuilderModel } from "@lumiere/query-hooks/hooks/workflow-builder"
import { modelStates, templates, type Template } from "./builder-graph"

export interface Proposal {
  model: BuilderModel | ""
  template: Template
  state: string
  seconds: string
}

const normalize = (text: string) =>
  " " +
  text
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim() +
  " "

/** Match the active locale's labels or stable keys. Ambiguous values require a choice. */
export function suggestProposal(text: string, label: (model: BuilderModel) => string): Proposal {
  const prompt = normalize(text)
  const matches = builderModels.filter((model) =>
    [model, label(model)].some((name) => prompt.includes(normalize(name))),
  )
  const model = matches.length === 1 ? matches[0]! : ""
  // "purchase order" contains a real state code. Remove subject labels before matching codes.
  const remaining = model
    ? prompt.replaceAll(normalize(model), " ").replaceAll(normalize(label(model)), " ")
    : prompt
  const states = model ? modelStates[model].filter((status) => remaining.includes(normalize(status))) : []
  const times = [
    ...text.matchAll(/(?:^|\s)([1-9]\d{0,7})\s*(s|sec|seconds?|m|min|minutes?|h|hours?|d|days?)\b/gi),
  ]
  const time = times.length === 1 ? times[0] : undefined
  const multiplier: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 }
  const seconds = time ? Number(time[1]) * multiplier[time[2]![0]!.toLowerCase()]! : 0
  const state = states.length === 1 ? states[0]! : ""
  return {
    model,
    template:
      times.length && states.length
        ? "waitState"
        : times.length
          ? "wait"
          : states.length
            ? "state"
            : "signal",
    state,
    seconds: seconds ? String(seconds) : "",
  }
}

/** Never send the text, tenant or record identifiers in a builder URL. */
export function proposalHref({ model, template, seconds, state }: Proposal) {
  if (!isBuilderModel(model) || !templates.includes(template)) return null
  const query = new URLSearchParams({ tab: "builder", model, template })
  if (template === "wait" || template === "waitState") {
    if (!/^[1-9]\d{0,7}$/.test(seconds) || Number(seconds) > 31_536_000) return null
    query.set("delaySeconds", seconds)
  }
  if (template === "state" || template === "waitState") {
    if (!modelStates[model].includes(state)) return null
    query.set("state", state)
  }
  return "/workflows?" + query.toString()
}
