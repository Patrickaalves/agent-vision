import { tauriCore } from "@/lib/sessions";

/** Como em `app/src-tauri/src/video.rs`. */
export type VideoAcceleration = { enabled: boolean; active: boolean; from_env: boolean };

/** `null` no navegador e no Windows, onde a opção não existe. */
export async function videoAcceleration(): Promise<VideoAcceleration | null> {
  return (await tauriCore()?.invoke<VideoAcceleration | null>("video_acceleration")) ?? null;
}

export async function setVideoAcceleration(enabled: boolean): Promise<VideoAcceleration | null> {
  return (await tauriCore()?.invoke<VideoAcceleration | null>("set_video_acceleration", { enabled })) ?? null;
}
