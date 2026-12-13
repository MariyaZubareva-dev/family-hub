import { useEffect, useState } from 'react'
import { apiFetch } from './lib/api'
import { isTelegram } from './lib/browserAuth'

type Channel = 'PUSH' | 'TELEGRAM' | 'BOTH'
type ChannelPreference = {has_telegram: boolean; channel: Channel}
type PushConfig = {public_key: string | null; subscribed: boolean}
type Device = {registration: ServiceWorkerRegistration; subscription: PushSubscription | null; config: PushConfig}

function supportsApplePush() {
  const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const standalone = matchMedia('(display-mode: standalone)').matches
    || (navigator as Navigator & {standalone?: boolean}).standalone
  return appleMobile && standalone && !isTelegram() && 'serviceWorker' in navigator
    && 'PushManager' in window && 'Notification' in window
}

function applicationKey(value: string) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0))
}

export default function ReminderPushSettings() {
  const [preference, setPreference] = useState<ChannelPreference | null>(null)
  const [device, setDevice] = useState<Device | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState(false)
  const supported = supportsApplePush()

  useEffect(() => {
    if (!supported) return
    let cancelled = false
    const load = async () => {
      const config = await apiFetch<PushConfig>('/web-push')
      if (!config.public_key) return
      const registration = await navigator.serviceWorker.ready
      const subscription = await registration.pushManager.getSubscription()
      if (!cancelled) setDevice({registration, subscription, config})
    }
    void load().catch(() => {
      if (!cancelled) {
        setError(true)
        setMessage('Не удалось загрузить настройки уведомлений. Откройте календарь заново.')
      }
    })
    return () => { cancelled = true }
  }, [supported])

  useEffect(() => {
    let cancelled = false
    void apiFetch<ChannelPreference>('/calendar-notification-channel').then(value => {
      if (!cancelled) setPreference(value)
    }).catch(() => {
      if (!cancelled) {
        setError(true)
        setMessage('Не удалось загрузить доступные каналы уведомлений.')
      }
    })
    return () => { cancelled = true }
  }, [])

  const saveChannel = async (channel: Channel) => {
    if (busy) return
    setBusy(true)
    setMessage('')
    setError(false)
    try {
      setPreference(await apiFetch<ChannelPreference>('/calendar-notification-channel', {
        method: 'PATCH',
        body: JSON.stringify({channel}),
      }))
    } catch {
      setError(true)
      setMessage('Не удалось сохранить канал уведомлений. Попробуйте ещё раз.')
    } finally {
      setBusy(false)
    }
  }

  const enabled = !!(device?.config.subscribed && device.subscription)
  const change = async () => {
    if (!device?.config.public_key || busy) return
    setBusy(true)
    setMessage('')
    setError(false)
    try {
      if (enabled) {
        await apiFetch('/web-push', {method: 'DELETE'})
        setDevice({...device, config: {...device.config, subscribed: false}})
        if (await device.subscription?.unsubscribe()) {
          setDevice({...device, subscription: null, config: {...device.config, subscribed: false}})
        }
      } else {
        const key = applicationKey(device.config.public_key)
        const existingKey = device.subscription?.options.applicationServerKey
        if (existingKey && (existingKey.byteLength !== key.length || new Uint8Array(existingKey).some((byte, index) => byte !== key[index]))) {
          await device.subscription?.unsubscribe()
          setDevice({...device, subscription: null})
          setMessage('Подписка обновлена. Включите переключатель ещё раз.')
          return
        }
        // Keep subscribe directly in the tap handler for iOS permission prompts.
        const subscription = device.subscription || await device.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        })
        setDevice({...device, subscription})
        await apiFetch('/web-push', {method: 'PUT', body: JSON.stringify(subscription.toJSON())})
        setDevice({...device, subscription, config: {...device.config, subscribed: true}})
      }
    } catch (failure) {
      setError(true)
      setMessage(Notification.permission === 'denied'
        ? 'Разрешите уведомления Family Hub в настройках iPhone.'
        : failure instanceof Error && !/API error|fetch/i.test(failure.message)
          ? failure.message
          : 'Не удалось изменить настройку уведомлений. Попробуйте ещё раз.')
    } finally {
      setBusy(false)
    }
  }

  if (!device && !message && !preference?.has_telegram) return null
  return <section className="card c-push-settings" aria-label="Уведомления календаря">
    {preference?.has_telegram && <label className="c-push-channel">
      <span>Канал уведомлений</span>
      <select value={preference.channel} disabled={busy} onChange={event => void saveChannel(event.target.value as Channel)}>
        <option value="PUSH">Только пуш</option>
        <option value="TELEGRAM">Только Telegram</option>
        <option value="BOTH">Пуш и Telegram</option>
      </select>
    </label>}
    {preference?.has_telegram && preference.channel !== 'TELEGRAM' && !enabled &&
      <p className="c-message">{device
        ? 'Включите пуши на этом iPhone, чтобы получать их здесь.'
        : 'Для доставки пушей включите их на iPhone в Family Hub с экрана «Домой».'}</p>}
    {device && preference?.channel === 'TELEGRAM' &&
      <p className="c-message">Пуши приостановлены выбранным каналом.</p>}
    {device && preference?.channel !== 'TELEGRAM' && <button className="c-push-switch" type="button" role="switch" aria-checked={enabled}
      disabled={busy} onClick={() => void change()}>
      <span>Уведомления о напоминаниях и встречах</span>
      <span className="c-push-switch-track" aria-hidden="true" />
    </button>}
    {message && <p className={error ? 'c-message c-error' : 'c-message'} role={error ? 'alert' : 'status'}>{message}</p>}
  </section>
}
