import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { AlertTriangleIcon, KeyRoundIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { toast } from "@ui-sdk/react/toast";
import type { VaultEntry, VaultUse } from "@/api";
import { cx } from "@/lib/cx";
import { useDeleteVaultSecret, useSetVaultSecret, useVault } from "@/lib/daemon/vault";
import { dateTime } from "@/lib/format";

/** Os tipos de uso que o app sabe dizer; um tipo que ele ainda não conhece aparece como veio. */
const USE_LABELS: Record<string, string> = {
  connection: "vault.use.connection",
  app_source: "vault.use.appSource",
  app: "vault.use.app",
};

/** O texto de um uso ("conexão jira", "fonte da loja plataforma", "app plataforma/gh"). */
function vaultUseLabel(t: TFunction, use: VaultUse): string {
  const key = USE_LABELS[use.kind];
  return key ? t(key, { name: use.name }) : `${use.kind} ${use.name}`;
}

/**
 * O cofre de segredos: os nomes que o daemon conhece (registrados e citados pelas conexões), se cada um tem
 * valor e quem o usa. Definir pede o nome digitado de novo; apagar mostra antes o que fica sem credencial.
 * O valor só sai daqui uma vez, no envio, e nunca volta do daemon.
 */
export function VaultPanel() {
  const { t } = useTranslation();
  const vault = useVault();
  // `undefined`: fechado; `null`: segredo novo; um nome: trocar o valor dele.
  const [editing, setEditing] = useState<string | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<VaultEntry | null>(null);
  const list = vault.data?.secrets ?? [];

  return (
    <section aria-labelledby="vault-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 id="vault-title" className="text-sm font-medium">{t("vault.title")}</h3>
          <p className="text-muted-fg text-sm">{t("vault.description")}</p>
        </div>
        <Button onClick={() => setEditing(null)} className="bg-primary text-primary-fg border-primary shrink-0">
          <PlusIcon aria-hidden className="size-4" /> {t("vault.new")}
        </Button>
      </div>

      {vault.data && !vault.data.keyring && (
        <p role="note" className="border-line bg-muted flex items-start gap-2 rounded-lg border p-3 text-sm">
          <AlertTriangleIcon aria-hidden className="text-failed mt-0.5 size-4 shrink-0" />
          <span>{t("vault.noKeyring")}</span>
        </p>
      )}

      {vault.isError ? (
        <p role="alert" className="text-failed text-sm">{vault.error.message}</p>
      ) : vault.isPending ? (
        <p role="status" className="av-shimmer text-muted-fg text-sm">{t("vault.loading")}</p>
      ) : list.length === 0 ? (
        <p className="text-muted-fg text-sm">{t("vault.empty")}</p>
      ) : (
        <ul aria-label={t("vault.list")} className="flex flex-col gap-2">
          {list.map((entry) => (
            <VaultRow
              key={entry.name}
              entry={entry}
              keyring={vault.data?.keyring ?? true}
              onEdit={() => setEditing(entry.name)}
              onDelete={() => setDeleting(entry)}
            />
          ))}
        </ul>
      )}

      <SecretDialog name={editing} onClose={() => setEditing(undefined)} />
      <DeleteSecretDialog entry={deleting} onClose={() => setDeleting(null)} />
    </section>
  );
}

function VaultRow({ entry, keyring, onEdit, onDelete }: { entry: VaultEntry; keyring: boolean; onEdit: () => void; onDelete: () => void }) {
  const { t } = useTranslation();
  const missing = !entry.defined && entry.used_by.length > 0;
  const state = entry.defined ? t("vault.defined") : missing ? t("vault.missing") : t("vault.notDefined");
  const edit = t(entry.defined ? "vault.changeLabel" : "vault.setLabel", { name: entry.name });
  const remove = t("vault.deleteLabel", { name: entry.name });
  // Um nome só citado (sem registro e sem valor) não tem o que apagar.
  const removable = entry.created_at !== null || entry.defined;
  return (
    <li aria-label={entry.name} className="border-line flex flex-col gap-1.5 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <KeyRoundIcon aria-hidden className="text-muted-fg size-3.5 shrink-0" />
        <span className="font-mono text-sm font-medium break-all">{entry.name}</span>
        <span className={cx("rounded-pill px-2 py-0.5 text-xs", missing ? "bg-failed/10 text-failed" : "bg-muted")}>{state}</span>
        <span className="ml-auto flex items-center gap-1">
          <Button onClick={onEdit} aria-label={edit} title={edit}>
            <PencilIcon aria-hidden className="size-4" />
          </Button>
          {removable && (
            <Button onClick={onDelete} aria-label={remove} title={remove} className="text-failed">
              <Trash2Icon aria-hidden className="size-4" />
            </Button>
          )}
        </span>
      </div>
      <p className="text-muted-fg text-xs">
        {entry.used_by.length > 0
          ? t("vault.usedBy", { list: entry.used_by.map((use) => vaultUseLabel(t, use)).join(", ") })
          : t("vault.unused")}
        {entry.created_at && <> · <span className="tabular-nums">{t("vault.createdAt", { date: dateTime(entry.created_at) })}</span></>}
      </p>
      {!keyring && <code className="text-muted-fg font-mono text-xs break-all">{t("vault.envVar", { var: entry.env_var })}</code>}
    </li>
  );
}

/**
 * Define ou troca o valor. `name` nulo: segredo novo, com o campo do nome. O valor fica só no estado deste
 * diálogo e some ao fechar; o nome tem de ser digitado de novo para confirmar (o daemon confere também).
 */
export function SecretDialog({ name, onClose }: { name: string | null | undefined; onClose: () => void }) {
  const { t } = useTranslation();
  const save = useSetVaultSecret();
  const [newName, setNewName] = useState("");
  const [value, setValue] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const target = name ?? newName.trim();
  const valid = target !== "" && value.trim() !== "" && confirm === target;

  const close = () => {
    setNewName("");
    setValue("");
    setConfirm("");
    setError(null);
    save.reset();
    onClose();
  };
  const submit = async () => {
    if (!valid || save.isPending) return;
    setError(null);
    try {
      await save.mutateAsync({ name: target, value, confirmName: confirm });
      toast.success(t("vault.saved", { name: target }));
      close();
    } catch (e) {
      // A mutação não guarda o valor depois de terminar.
      save.reset();
      setError(e instanceof Error && e.message ? e.message : t("vault.dialog.error"));
    }
  };

  return (
    <Dialog open={name !== undefined} onOpenChange={(next) => !next && close()}>
      <DialogBackdrop />
      <DialogContent className="modal-sm">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1">
            <DialogTitle className="text-lg font-semibold">
              {name ? t("vault.dialog.editTitle", { name }) : t("vault.dialog.newTitle")}
            </DialogTitle>
            <DialogDescription className="text-muted-fg text-sm">{t("vault.dialog.description")}</DialogDescription>
          </div>
          {name === null && (
            <Field>
              <FieldLabel>{t("vault.dialog.name")}</FieldLabel>
              <Input value={newName} onChange={(e) => setNewName(e.currentTarget.value)} placeholder="jira_token" autoComplete="off" spellCheck={false} className="font-mono" />
              <FieldDescription>{t("vault.dialog.nameHint")}</FieldDescription>
            </Field>
          )}
          <Field>
            <FieldLabel>{t("vault.dialog.value")}</FieldLabel>
            <Input type="password" value={value} onChange={(e) => setValue(e.currentTarget.value)} autoComplete="new-password" spellCheck={false} />
          </Field>
          <Field>
            <FieldLabel>{t("vault.dialog.confirm")}</FieldLabel>
            <Input value={confirm} onChange={(e) => setConfirm(e.currentTarget.value)} autoComplete="off" spellCheck={false} className="font-mono" />
            <FieldDescription>{t("vault.dialog.confirmHint", { name: target || "…" })}</FieldDescription>
          </Field>
          {error && <p role="alert" className="text-failed text-sm break-words">{error}</p>}
          <div className="flex justify-end gap-2">
            <DialogClose type="button">{t("vault.dialog.cancel")}</DialogClose>
            <Button type="submit" disabled={!valid || save.isPending} className="bg-primary text-primary-fg border-primary">
              {t("vault.dialog.save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Apaga o segredo depois de mostrar quem fica sem credencial. */
function DeleteSecretDialog({ entry, onClose }: { entry: VaultEntry | null; onClose: () => void }) {
  const { t } = useTranslation();
  const remove = useDeleteVaultSecret();
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setError(null);
    remove.reset();
    onClose();
  };
  const confirm = async () => {
    if (!entry || remove.isPending) return;
    setError(null);
    try {
      await remove.mutateAsync(entry.name);
      toast.success(t("vault.deleted", { name: entry.name }));
      close();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : t("vault.delete.error"));
    }
  };

  return (
    <Dialog open={entry !== null} onOpenChange={(next) => !next && close()}>
      <DialogBackdrop />
      <DialogContent className="modal-sm">
        {entry && (
          <div className="flex flex-col gap-4">
            <div className="space-y-1">
              <DialogTitle className="text-lg font-semibold">{t("vault.delete.title", { name: entry.name })}</DialogTitle>
              <DialogDescription className="text-muted-fg text-sm">{t("vault.delete.description")}</DialogDescription>
            </div>
            {entry.used_by.length > 0 ? (
              <div className="flex flex-col gap-1 text-sm">
                <p>{t("vault.delete.uses")}</p>
                <ul aria-label={t("vault.delete.uses")} className="list-disc pl-5">
                  {entry.used_by.map((use) => (
                    <li key={`${use.kind}:${use.name}`}>{vaultUseLabel(t, use)}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-muted-fg text-sm">{t("vault.delete.noUses")}</p>
            )}
            {error && <p role="alert" className="text-failed text-sm break-words">{error}</p>}
            <div className="flex justify-end gap-2">
              <DialogClose>{t("vault.dialog.cancel")}</DialogClose>
              <Button onClick={() => void confirm()} disabled={remove.isPending} className="bg-failed text-white border-failed">
                {t("vault.delete.confirm")}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
