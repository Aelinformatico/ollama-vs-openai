"use client"

import { useEffect, useRef, useState } from "react"
import type { BoopFace, BoopFaceAction } from "boopface"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"

async function playAction(avatar: BoopFace, action: BoopFaceAction): Promise<unknown> {
  if (action === "waiting") return avatar.startWaiting({ variant: "spin" })
  if (action === "speaking") return avatar.startSpeaking()
  return avatar.play(action)
}

export function BoopFaceAvatar({
  name,
  color,
  roleLabel,
  action,
  playbackKey,
  label,
}: {
  name: string
  color: string
  roleLabel?: string
  action: BoopFaceAction
  playbackKey: number
  label: string
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const avatarRef = useRef<BoopFace | null>(null)
  const actionRef = useRef(action)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    actionRef.current = action
    const avatar = avatarRef.current
    if (avatar) {
      void playAction(avatar, action).catch(() => setError(true))
    }
  }, [action, playbackKey])

  useEffect(() => {
    let active = true

    void import("boopface/lite")
      .then(() => {
        if (!active || !hostRef.current) return
        const avatar = document.createElement("boop-face")
        avatar.setAttribute("size", "80")
        avatar.setAttribute("color", color)
        hostRef.current.append(avatar)
        avatarRef.current = avatar
        setReady(true)
        void playAction(avatar, actionRef.current).catch(() => setError(true))
      })
      .catch(() => {
        if (active) setError(true)
      })

    return () => {
      active = false
      avatarRef.current?.remove()
      avatarRef.current = null
    }
  }, [color])

  const statusLabel = error ? "Avatar animado no disponible; se muestra la imagen estática." : label

  return (
    <div className="chat-avatar-wrap">
      <Avatar className="chat-avatar" role="img" aria-label={`${name}${roleLabel ? `, ${roleLabel}` : ""}: ${statusLabel}`}>
        {(!ready || error) && (
          <AvatarImage src="/boopface-102-512.png" alt="" />
        )}
        {error && <AvatarFallback className="chat-avatar-fallback">BF</AvatarFallback>}
        <div className="chat-avatar-host" ref={hostRef} hidden={error} />
      </Avatar>
      <strong className="chat-avatar-name">
        <span className="chat-avatar-color" style={{ backgroundColor: color }} aria-hidden="true" />
        {name}
      </strong>
      {roleLabel && <span className="chat-avatar-role">{roleLabel}</span>}
      <span className="chat-avatar-status">{statusLabel}</span>
    </div>
  )
}
