import { useEffect } from "react";
import type { UserSettings } from "./user-settings";

const changed = "av:glass-wallpaper";

// Uma única imagem por instalação. A foto não passa pelo JSON de preferências nem pelo daemon.
export function wallpaper(file?: Blob | null): Promise<Blob | undefined> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("av.appearance", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("images");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("images", file === undefined ? "readonly" : "readwrite");
      const images = tx.objectStore("images");
      const read = file === undefined ? images.get("glass") : undefined;
      if (file === null) images.delete("glass");
      else if (file) images.put(file, "glass");
      tx.oncomplete = () => {
        if (!read) window.dispatchEvent(new Event(changed));
        resolve(read?.result);
      };
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}

export async function storeWallpaper(file: File) {
  if (file.size > 12 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    throw new Error("Imagem incompatível");
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const photo = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(blob => blob ? resolve(blob) : reject(), "image/webp", 0.9));
    await wallpaper(photo);
  } finally {
    bitmap.close();
  }
}

export function useGlassWallpaper({ preset, glassBackdrop }: UserSettings) {
  const active = glassBackdrop === "image" && (preset === "glass" || preset === "glass3d");
  useEffect(() => {
    if (!active) return;
    let url: string | undefined;
    let version = 0;
    const style = document.documentElement.style;
    const clear = () => {
      style.removeProperty("--av-photo");
      if (url) URL.revokeObjectURL(url);
      url = undefined;
    };
    const refresh = async () => {
      const current = ++version;
      const photo = await wallpaper().catch(() => undefined);
      if (current !== version) return;
      clear();
      if (photo instanceof Blob) {
        url = URL.createObjectURL(photo);
        style.setProperty("--av-photo", `url("${url}")`);
      }
    };
    void refresh();
    window.addEventListener(changed, refresh);
    return () => {
      version++;
      window.removeEventListener(changed, refresh);
      clear();
    };
  }, [active]);
}
