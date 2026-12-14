import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import { FileInput, FileInputTrigger } from "@ui-sdk/react/file-input";
import { DownloadIcon, UploadIcon, Trash2Icon } from "lucide-react";
import { changedKeys, changeLabels, exportSettings, importSettings, loadProfiles, PROFILE_KEY, type Profile } from "@/lib/settings-profiles";
import type { UserSettings } from "@/lib/user-settings";

type Patch = Partial<UserSettings>;

export function SettingsProfiles({ settings, update }: { settings: UserSettings; update: (patch: Patch) => void }) {
  const { t } = useTranslation();
  const [profiles, setProfiles] = useState(loadProfiles);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState<{ name: string; patch: Patch } | null>(null);
  const [remove, setRemove] = useState<string>();
  const changes = pending && changedKeys(settings, pending.patch);

  function save(next: Profile[]) {
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(next));
      setProfiles(next);
      setError("");
      setName("");
      setRemove(undefined);
    } catch {
      setError("settings.storageError");
    }
  }

  async function read(file: File) {
    setPending(null);
    setError("");
    try {
      if (file.size > 1024 * 1024) throw new Error();
      setPending({ name: file.name, patch: importSettings(await file.text()) });
    } catch {
      setError("settings.invalidFile");
    }
  }

  function download() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([exportSettings(settings)], { type: "application/json" }));
    link.download = "agent-vision-settings.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  const duplicate = profiles.some((p) => p.name === name.trim());
  return (
    <div className="flex flex-col gap-4 text-sm">
      <p className="text-muted-fg">{t("settings.profilesHint")}</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={download}><DownloadIcon aria-hidden />{t("settings.export")}</Button>
        <FileInput accept=".json" value={[]} onReject={() => setError("settings.invalidFile")}
          onValueChange={([file]) => { if (file) void read(file); }}>
          <FileInputTrigger><UploadIcon aria-hidden />{t("settings.import")}</FileInputTrigger>
        </FileInput>
      </div>
      <form className="flex gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (!duplicate && name.trim()) save([...profiles, { name: name.trim(), settings }]);
      }}>
        <Input className="min-w-0 flex-1" maxLength={64} aria-label={t("settings.profileName")}
          placeholder={t("settings.profileName")} value={name} onChange={(e) => setName(e.currentTarget.value)} />
        <Button type="submit" disabled={duplicate || !name.trim()}>{t("settings.saveProfile")}</Button>
      </form>
      {duplicate && <p role="status">{t("settings.duplicateProfile")}</p>}
      {error && <p role="alert" className="text-failed">{t(error)}</p>}
      {pending && changes && (
        <div className="border-primary/50 bg-muted flex flex-col gap-3 rounded-lg border p-4">
          <strong className="break-all">{pending.name}</strong>
          <p>{changes.length ? changeLabels(changes).map((key) => t(key)).join(", ") : t("settings.identical")}</p>
          {changes.includes("autonomy") && pending.patch.autonomy === "full" && (
            <p role="alert" className="text-failed">{t("settings.profileFull")}</p>
          )}
          <div className="flex gap-2">
            <Button disabled={!changes.length} onClick={() => { update(pending.patch); setPending(null); }}
              className="bg-primary text-primary-fg">{t("settings.apply")}</Button>
            <Button onClick={() => setPending(null)}>{t("settings.cancelProfile")}</Button>
          </div>
        </div>
      )}
      {profiles.map((profile) => (
        <div key={profile.name} className="border-line flex items-center gap-2 border-t pt-3">
          <span className="min-w-0 flex-1 break-all font-medium">{profile.name}</span>
          {remove === profile.name ? (
            <>
              <Button className="text-failed" data-agent-confirm={t("settings.deleteProfile", { name: profile.name })}
                onClick={() => { save(profiles.filter((p) => p !== profile)); setPending(null); }}>{t("settings.confirmDelete")}</Button>
              <Button onClick={() => setRemove(undefined)}>{t("settings.cancelProfile")}</Button>
            </>
          ) : (
            <>
              <Button onClick={() => setPending({ name: profile.name, patch: profile.settings })}>{t("settings.review")}</Button>
              <Button aria-label={t("settings.deleteProfile", { name: profile.name })} onClick={() => setRemove(profile.name)}>
                <Trash2Icon aria-hidden />
              </Button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
