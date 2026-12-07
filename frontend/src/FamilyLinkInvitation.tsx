import { useEffect, useState } from 'react'
import { post } from './lib/api'

type InvitationPreview = {
  family_name: string
  inviter_name: string
  expires_at: string
}

export default function FamilyLinkInvitation({ token, onAccepted, onDismiss }: {
  token: string
  onAccepted: () => Promise<void>
  onDismiss: () => void
}) {
  const [invitation, setInvitation] = useState<InvitationPreview | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    post<{ data: InvitationPreview }>('/family/invitation-link/preview', { token })
      .then(({ data }) => { if (active) setInvitation(data) })
      .catch(error => { if (active) setError(error.message) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [token])

  async function accept() {
    setBusy(true)
    setError('')
    try {
      if (!accepted) {
        await post('/family/invitation-link/accept', { token })
        setAccepted(true)
      }
      await onAccepted()
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Не удалось открыть семейное пространство.')
    } finally {
      setBusy(false)
    }
  }

  return <section className="card family-incoming stack" aria-labelledby="family-link-title">
    <h2 id="family-link-title">Приглашение в семью</h2>
    {loading && <p role="status">Проверяем приглашение…</p>}
    {invitation && <div>
      <h3>{invitation.family_name}</h3>
      <p>Приглашает {invitation.inviter_name} · до {new Date(invitation.expires_at).toLocaleDateString('ru-RU')}</p>
    </div>}
    {error && <div className="family-alert" role="alert">{error}</div>}
    {invitation && <button className="button primary full" disabled={busy} onClick={accept}>
      {busy ? 'Открываем семью…' : accepted ? 'Открыть семейное пространство' : 'Принять приглашение'}
    </button>}
    <button className="button secondary full" disabled={busy} onClick={onDismiss}>Вернуться в Family Hub</button>
  </section>
}
