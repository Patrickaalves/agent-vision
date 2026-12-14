import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@ui-sdk/react/button";
import {
  ColorPicker, ColorPickerArea, ColorPickerAreaThumb, ColorPickerChannelInput,
  ColorPickerInput, ColorPickerSlider, ColorPickerSliderThumb, ColorPickerSwatch,
} from "@ui-sdk/react/color-picker";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { hexColor } from "@/lib/main-surface";

export function SurfaceColor({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string>();
  const [saved, setSaved] = usePersistentState<string[]>("av.settings.colors", []);
  const recent = Array.isArray(saved) ? [...new Set(saved.map(hexColor).filter(Boolean))].slice(0, 8) : [];

  function commit(input: string) {
    const color = hexColor(input);
    setDraft(undefined);
    if (!color) return;
    setSaved([color, ...recent.filter((item) => item !== color)].slice(0, 8));
    onChange(color);
  }

  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="grid w-full max-w-xl gap-4 sm:grid-cols-2">
        <ColorPicker aria-label={t("settings.mainSurface.picker")} value={draft ?? value}
          onValueChange={setDraft} onValueCommit={commit} className="flex w-full flex-col gap-2">
          <ColorPickerArea className="h-28 w-full"><ColorPickerAreaThumb /></ColorPickerArea>
          <ColorPickerSlider channel="hue" aria-label={t("settings.hue")} className="w-full"><ColorPickerSliderThumb /></ColorPickerSlider>
        </ColorPicker>
        <ColorPicker space="srgb" format="hex" value={draft ?? value} aria-label={t("settings.mainSurface")}
          onValueChange={setDraft} onValueCommit={commit} className="flex w-full min-w-0 flex-col justify-center gap-2">
          <div className="flex items-center gap-2">
            <ColorPickerSwatch className="size-8 shrink-0 rounded-md" />
            <ColorPickerInput className="min-w-0 flex-1 font-mono" aria-label={t("settings.mainSurface.hex")} />
          </div>
          <div className="grid grid-cols-3 gap-2">
            {(["red", "green", "blue"] as const).map((channel) => (
              <label key={channel} className="text-muted-fg flex min-w-0 flex-col gap-1 text-xs">
                {t(`settings.rgb.${channel}`)}
                <ColorPickerChannelInput channel={channel} className="w-full min-w-0 px-1" />
              </label>
            ))}
          </div>
        </ColorPicker>
      </div>
      {recent.length > 0 && (
        <div className="text-muted-fg flex flex-wrap items-center gap-2 text-xs">
          {t("settings.recentColors")}
          {recent.map((color) => (
            <Button key={color} title={color} aria-label={color} onClick={() => commit(color)}
              className="border-line size-6 rounded-md p-0" style={{ backgroundColor: color }} />
          ))}
        </div>
      )}
      <p className="text-muted-fg text-xs">{t("settings.mainSurface.hint")}</p>
    </div>
  );
}
