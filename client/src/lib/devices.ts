import { useEffect, useState } from 'react'

export const canPickSpeaker = 'setSinkId' in HTMLMediaElement.prototype

/** Lists microphones, cameras and speakers, and keeps up when something is plugged in. */
export function useDevices() {
  const [list, setList] = useState<MediaDeviceInfo[]>([])
  const load = () => navigator.mediaDevices?.enumerateDevices().then(setList, () => {})
  useEffect(() => {
    void load()
    navigator.mediaDevices?.addEventListener?.('devicechange', load)
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', load)
  }, [])
  const of = (kind: MediaDeviceKind) => list.filter((d) => d.kind === kind)
  // Names stay hidden until the person has allowed the microphone or camera once.
  return { mics: of('audioinput'), cameras: of('videoinput'), speakers: of('audiooutput'), canPickSpeaker, named: list.some((d) => d.label), reload: load }
}
