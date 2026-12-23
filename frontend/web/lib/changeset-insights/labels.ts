const messages = {
  observations: [
    "Historical observations",
    "Observations historiques",
    "Amakuru y’ahashize",
    "Taarifa za awali",
  ],
  partial: [
    "Incomplete periods excluded",
    "Périodes partielles exclues",
    "Ibihe bituzuye byakuweho",
    "Vipindi visivyokamilika vimetengwa",
  ],
  overlap: [
    "Overlapping periods excluded",
    "Chevauchements exclus",
    "Ibihe byahuye byakuweho",
    "Vipindi vinavyopishana vimetengwa",
  ],
  superseded: [
    "Covered by daily records",
    "Couvert par les ventes journalières",
    "Biri mu nyandiko za buri munsi",
    "Zimo kwenye rekodi za kila siku",
  ],
  separate: ["Shown separately", "Affiché séparément", "Byerekanwa ukwabyo", "Inaonyeshwa kando"],
  history: [
    "Verified import history",
    "Historique des imports vérifiés",
    "Amakuru yinjiye yagenzuwe",
    "Historia iliyothibitishwa",
  ],
  noObservations: [
    "No observations for these dates.",
    "Aucune observation à ces dates.",
    "Nta makuru kuri aya matariki.",
    "Hakuna taarifa kwa tarehe hizi.",
  ],
  title: [
    "Verified shop sales",
    "Ventes en boutique vérifiées",
    "Ibyagurishijwe mu iduka byagenzuwe",
    "Mauzo ya dukani yaliyothibitishwa",
  ],
  ledger: [
    "Shop sales linked to posted entries",
    "Ventes en boutique liées aux écritures comptabilisées",
    "Ibyagurishijwe bihujwe n’inyandiko z’imari",
    "Mauzo ya dukani yaliyounganishwa na maingizo yaliyorekodiwa",
  ],
  scope: [
    "Only verified historical sales are included. Each link points to an existing journal entry.",
    "Seules les ventes historiques vérifiées sont incluses. Chaque lien renvoie à une écriture existante.",
    "Harimo gusa ibyagurishijwe byagenzuwe. Buri murongo uhujwe n’inyandiko y’imari isanzwe.",
    "Mauzo ya zamani yaliyothibitishwa pekee yamejumuishwa. Kila kiungo kinaelekeza kwenye ingizo lililopo.",
  ],
  from: ["From", "Du", "Kuva", "Kuanzia"],
  through: ["Through", "Au", "Kugeza", "Hadi"],
  apply: ["Apply dates", "Appliquer les dates", "Koresha amatariki", "Tumia tarehe"],
  loading: [
    "Checking verified links…",
    "Vérification des liens…",
    "Ihuza riragenzurwa…",
    "Inakagua viungo…",
  ],
  denied: [
    "You don’t have access to this history.",
    "Vous n’avez pas accès à cet historique.",
    "Ntiwemerewe kureba aya makuru.",
    "Huna ruhusa ya kuona historia hii.",
  ],
  unavailable: [
    "History is unavailable.",
    "Historique indisponible.",
    "Amakuru ntabonetse.",
    "Historia haipatikani.",
  ],
  refresh: ["Refresh", "Actualiser", "Ongera urebe", "Onyesha upya"],
  incomplete: [
    "Coverage is incomplete. Try a shorter period or check again later.",
    "La couverture est incomplète. Réduisez la période ou réessayez plus tard.",
    "Amakuru ntiyuzuye. Hitamo igihe gito cyangwa wongere ugerageze nyuma.",
    "Taarifa hazijakamilika. Chagua kipindi kifupi au ujaribu tena baadaye.",
  ],
  empty: [
    "No verified sales for these dates.",
    "Aucune vente vérifiée sur cette période.",
    "Nta byagurishijwe byagenzuwe muri aya matariki.",
    "Hakuna mauzo yaliyothibitishwa kwa tarehe hizi.",
  ],
  lines: ["Sales lines", "Lignes de vente", "Imirongo y’ibyagurishijwe", "Mistari ya mauzo"],
  entries: ["Linked entries", "Écritures liées", "Inyandiko zihujwe", "Maingizo yaliyounganishwa"],
  asOf: ["Last verified", "Dernière vérification", "Igenzura rya nyuma", "Uthibitisho wa mwisho"],
  record: ["Shop record", "Vente en boutique", "Icyagurishijwe", "Rekodi ya duka"],
  journal: ["Journal entry", "Écriture comptable", "Inyandiko y’imari", "Ingizo la hesabu"],
  source: ["Source row", "Ligne source", "Umurongo w’inkomoko", "Mstari wa chanzo"],
  previous: ["Previous", "Précédent", "Ibanza", "Iliyotangulia"],
  next: ["Next", "Suivant", "Ikurikira", "Inayofuata"],
} as const satisfies Record<string, readonly [string, string, string, string]>

export function insightLabels(language: string) {
  const locale = language.toLowerCase().split(/[-_]/)[0]
  const index = locale === "fr" ? 1 : locale === "rw" ? 2 : locale === "sw" ? 3 : 0
  return (key: keyof typeof messages) => messages[key][index]
}
