import type { BoopFaceAction } from "boopface"
import type { Moderation } from "./chat"

export type DebateAvatarReaction = {
  action: Extract<BoopFaceAction, "affirm" | "shake" | "ponder">
  label: string
}

export function getDebateAvatarReaction(
  moderation: Pick<Moderation, "agreements" | "disagreements">
): DebateAvatarReaction {
  const hasAgreements = moderation.agreements.length > 0
  const hasDisagreements = moderation.disagreements.length > 0

  if (hasAgreements && hasDisagreements) {
    return { action: "ponder", label: "El debate combina acuerdos y desacuerdos" }
  }
  if (hasDisagreements) {
    return { action: "shake", label: "El moderador detecta desacuerdos" }
  }
  if (hasAgreements) {
    return { action: "affirm", label: "El moderador detecta acuerdos" }
  }
  return { action: "ponder", label: "El moderador plantea una cuestión abierta" }
}
