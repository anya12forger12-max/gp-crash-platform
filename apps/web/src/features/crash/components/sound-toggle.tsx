import { useState } from "react";
import { Switch } from "@gp/ui";
import { t } from "../../../i18n/index.js";
import { setSoundEnabled, soundEnabled } from "../sound.js";

/**
 * Prompt 4 §14 — sound is off until the player turns it on. The preference is
 * stored locally; cues are generated, so there are no third-party audio assets.
 */
export function SoundToggle() {
  const [enabled, setEnabled] = useState(soundEnabled);

  function change(next: boolean) {
    setEnabled(next);
    setSoundEnabled(next);
  }

  return (
    <div className="flex items-center gap-2" data-testid="sound-toggle">
      <span className="text-[var(--text-xs)] font-semibold text-[var(--text-muted)]">
        {t("prompt4.sound")}
      </span>
      <Switch value={enabled} onChange={change} label={t("prompt4.sound")} />
    </div>
  );
}
