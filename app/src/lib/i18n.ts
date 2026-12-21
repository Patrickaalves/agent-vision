import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { en as foundationEn, pt as foundationPt } from "@/locales/foundation";
import { en as homeEn, pt as homePt } from "@/locales/home";
import { en as projectsEn, pt as projectsPt } from "@/locales/projects";
import { en as taskEn, pt as taskPt } from "@/locales/task";
import { en as botLinksEn, pt as botLinksPt } from "@/locales/bot-links";
import { en as botsEn, pt as botsPt } from "@/locales/bots";
import { en as vaultEn, pt as vaultPt } from "@/locales/vault";
import { en as approvalsEn, pt as approvalsPt } from "@/locales/approvals";
import { en as isolationEn, pt as isolationPt } from "@/locales/isolation";
import { en as pendingEn, pt as pendingPt } from "@/locales/pending";
import { en as memoryEn, pt as memoryPt } from "@/locales/memory";
import { en as workflowsEn, pt as workflowsPt } from "@/locales/workflows";
import { en as appsEn, pt as appsPt } from "@/locales/apps";
import { en as casesEn, pt as casesPt } from "@/locales/cases";
import { en as automationsEn, pt as automationsPt } from "@/locales/automations";
import { en as environmentsEn, pt as environmentsPt } from "@/locales/environments";
import { en as difyEn, pt as difyPt } from "@/locales/dify";
import { loadUserSettings, type LanguagePreference } from "@/lib/user-settings";

function resolveLanguage(preference: LanguagePreference): Exclude<LanguagePreference, "system"> {
  if (preference !== "system") return preference;
  const language = typeof navigator === "undefined" ? "" : navigator.language;
  return /^pt(?:-|$)/i.test(language) ? "pt-BR" : "en";
}

export function applyLanguage(preference: LanguagePreference) {
  const language = resolveLanguage(preference);
  if (language !== i18n.language) void i18n.changeLanguage(language);
}

i18n.on("languageChanged", (language) => {
  if (typeof document !== "undefined") document.documentElement.lang = language;
});

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: { ...foundationEn, ...homeEn, ...projectsEn, ...taskEn, ...botLinksEn, ...botsEn, ...approvalsEn, ...isolationEn, ...pendingEn, ...memoryEn, ...workflowsEn, ...vaultEn, ...appsEn, ...difyEn, ...casesEn, ...environmentsEn, ...automationsEn } },
    "pt-BR": { translation: { ...foundationPt, ...homePt, ...projectsPt, ...taskPt, ...botLinksPt, ...botsPt, ...approvalsPt, ...isolationPt, ...pendingPt, ...memoryPt, ...workflowsPt, ...vaultPt, ...appsPt, ...difyPt, ...casesPt, ...environmentsPt, ...automationsPt } },
  },
  lng: resolveLanguage(loadUserSettings().language),
  fallbackLng: "en",
  supportedLngs: ["en", "pt-BR"],
  initAsync: false,
  keySeparator: false,
  interpolation: { escapeValue: false },
});

// No Vite, a árvore React pode atualizar sem reinicializar o catálogo usado pelo i18next.
if (import.meta.hot) {
  import.meta.hot.accept(["@/locales/foundation", "@/locales/home", "@/locales/projects", "@/locales/task", "@/locales/bot-links", "@/locales/bots", "@/locales/approvals", "@/locales/isolation", "@/locales/pending", "@/locales/memory", "@/locales/workflows", "@/locales/vault", "@/locales/apps", "@/locales/dify", "@/locales/cases", "@/locales/environments", "@/locales/automations"], () => {
    window.location.reload();
  });
}

export default i18n;
