const labels = {
  recommend: ["Recommend report", "Proposer le rapport", "Tanga raporo", "Pendekeza ripoti"],
  recommended: ["Recommended", "Proposé", "Yatanzwe", "Imependekezwa"],
  pendingSource: [
    "The report stays on hold until the source is reconciled.",
    "Le rapport reste bloqué jusqu’à vérification de la source.",
    "Raporo irategereza kugenzura inkomoko.",
    "Ripoti inasubiri uthibitisho wa chanzo.",
  ],
  prepared: ["Prepared rows", "Lignes préparées", "Imirongo yateguwe", "Safu zilizoandaliwa"],
  uncovered: [
    "Rows outside this comparison",
    "Lignes hors comparaison",
    "Imirongo itagereranyijwe",
    "Safu nje ya ulinganisho",
  ],
  earlier: [
    "Show earlier decisions",
    "Voir les décisions précédentes",
    "Reba ibyemezo byabanje",
    "Onyesha maamuzi ya awali",
  ],
  draft_amendment: [
    "Draft adjustment",
    "Modification du brouillon",
    "Impinduka ku mbanzirizamushinga",
    "Marekebisho ya rasimu",
  ],
  expense_link: ["Existing expense", "Dépense existante", "Ikiguzi gisanzwe", "Gharama iliyopo"],
  period_sale: [
    "Sales by period",
    "Ventes par période",
    "Ibyagurishijwe mu gihe",
    "Mauzo kwa kipindi",
  ],
  customer_summary: [
    "Customer summary",
    "Résumé client",
    "Inshamake y’umukiriya",
    "Muhtasari wa mteja",
  ],
  physical_count: [
    "Historical count",
    "Inventaire historique",
    "Ibarura rya kera",
    "Hesabu ya awali",
  ],
  customer: ["Customer", "Client", "Umukiriya", "Mteja"],
  location: ["Location", "Emplacement", "Ahantu", "Mahali"],
  pieces: ["Pieces", "Pièces", "Umubare", "Vipande"],
  kilograms: ["Kilograms", "Kilogrammes", "Ibiro", "Kilo"],
  roundingPolicy: [
    "Rounding rule",
    "Règle d’arrondi",
    "Itegeko ryo kuzenguruka",
    "Kanuni ya kuzungusha",
  ],
  computedAmount: [
    "Calculated amount",
    "Montant calculé",
    "Amafaranga yabazwe",
    "Kiasi kilichohesabiwa",
  ],
  state: ["Status", "Statut", "Imiterere", "Hali"],
  draftDelta: ["Change to draft", "Écart du brouillon", "Ikinyuranyo", "Tofauti ya rasimu"],
  debitAccountId: ["Debit account", "Compte débité", "Konti iberewemo", "Akaunti ya debiti"],
  creditAccountId: ["Credit account", "Compte crédité", "Konti ibereyemo", "Akaunti ya krediti"],
  debit: ["Debit", "Débit", "Debi", "Debiti"],
  credit: ["Credit", "Crédit", "Kredi", "Krediti"],
  separate: [
    "Stage this change on its own.",
    "Sélectionnez ce changement seul.",
    "Hitamo iyi mpinduka yonyine.",
    "Chagua badiliko hili pekee.",
  ],
  reviewOnly: [
    "This company has not enabled approval or application here for these operations. You can still stage them for review.",
    "Cette entreprise n’a pas activé l’approbation ni l’application de ces opérations ici. Vous pouvez les sélectionner pour vérification.",
    "Iyi sosiyete ntiyafunguye kwemeza no gushyira mu bikorwa izi mpinduka hano. Ushobora kuzihitamo kugira ngo uzisuzume.",
    "Kampuni hii haijawasha idhini wala utekelezaji wa shughuli hizi hapa. Unaweza kuzichagua ili kuzikagua.",
  ],
  disabled: [
    "Applying these changes is disabled here. You can still review the selection.",
    "Application désactivée ici. La sélection reste consultable.",
    "Ntushobora kwemeza hano. Ushobora gusuzuma ibyatoranyijwe.",
    "Huwezi kutumia mabadiliko hapa. Unaweza kukagua uteuzi.",
  ],
  recover: [
    "Check the original receipt",
    "Vérifier le justificatif initial",
    "Reba icyemezo cya mbere",
    "Kagua risiti ya awali",
  ],
  receipt_missing: [
    "No matching receipt. Review the current values before continuing.",
    "Aucun justificatif correspondant. Vérifiez les valeurs actuelles.",
    "Nta cyemezo gihuye. Suzuma amakuru y’ubu.",
    "Hakuna risiti inayolingana. Kagua thamani za sasa.",
  ],
  posted_correction: [
    "Posted entry. Request a separate correction.",
    "Écriture validée. Demandez une correction séparée.",
    "Byemejwe. Saba ikosora ryihariye.",
    "Imethibitishwa. Omba masahihisho tofauti.",
  ],
  finance_review: [
    "Requires accounting review",
    "À vérifier en comptabilité",
    "Bisuzumwe n’umucungamutungo",
    "Inahitaji ukaguzi wa hesabu",
  ],
  duplicate_expense: [
    "Possible duplicate expense",
    "Dépense potentiellement en double",
    "Ikiguzi gishobora kuba gisubirwamo",
    "Huenda gharama imerudiwa",
  ],
  unverified_expense: [
    "Expense needs evidence",
    "Dépense à justifier",
    "Ikiguzi gisaba gihamya",
    "Gharama inahitaji ushahidi",
  ],
  observationOnly: [
    "Historical evidence only. Live stock and posted totals stay unchanged.",
    "Historique uniquement. Les stocks et écritures restent inchangés.",
    "Amateka gusa. Ububiko n’imari byemejwe ntibihinduka.",
    "Historia pekee. Hisa na jumla zilizothibitishwa hazibadiliki.",
  ],
  stage: ["Stage group", "Sélectionner le groupe", "Hitamo itsinda", "Chagua kundi"],
  stageAll: [
    "Stage all ready groups",
    "Sélectionner tous les groupes prêts",
    "Hitamo amatsinda yose yiteguye",
    "Chagua makundi yote yaliyo tayari",
  ],
  unstage: ["Unstage group", "Retirer de la sélection", "Kuraho ihitamo ry’itsinda", "Ondoa kundi"],
  exclude: ["Exclude", "Exclure", "Heza", "Tenga"],
  include: ["Undo exclusion", "Annuler l’exclusion", "Garura", "Rudisha"],
  excluded: ["Excluded", "Exclus", "Byahejwe", "Zilizotengwa"],
  hidden: [
    "Staged outside this view",
    "Sélectionnés hors de cette vue",
    "Byahiswemo bitagaragara hano",
    "Zilizochaguliwa nje ya mwonekano huu",
  ],
  saveNote: [
    "Save note and resume here",
    "Enregistrer la note et reprendre ici",
    "Bika inyandiko ukomeze hano",
    "Hifadhi maelezo na uendelee hapa",
  ],
  note: ["Review note", "Note de révision", "Igitekerezo cy’isuzuma", "Maelezo ya ukaguzi"],
  financeNote: [
    "How did you verify the postings?",
    "Comment avez-vous vérifié les écritures comptabilisées ?",
    "Wagenzuye ute inyandiko zemejwe?",
    "Ulithibitishaje rekodi za hesabu?",
  ],
  selection: [
    "Selection ID",
    "Identifiant de sélection",
    "Ikimenyetso cy’ihitamo",
    "Kitambulisho cha uteuzi",
  ],
  handoff: ["Hand over review", "Transmettre la révision", "Guha undi isuzuma", "Kabidhi ukaguzi"],
  approve: [
    "Approve selection",
    "Approuver la sélection",
    "Emeza ibyatoranyijwe",
    "Idhinisha uteuzi",
  ],
  approverOnly: [
    "Only the reviewer who approved this selection can apply it.",
    "Seule la personne ayant approuvé la sélection peut l’appliquer.",
    "Uwemeje iri hitamo ni we wenyine ushobora kurikoresha.",
    "Aliyeidhinisha uteuzi huu pekee ndiye anayeweza kuutumia.",
  ],
  merge: [
    "Apply approved selection",
    "Appliquer la sélection approuvée",
    "Koresha ibyemejwe",
    "Tumia uteuzi ulioidhinishwa",
  ],
  cancel: ["Cancel selection", "Annuler la sélection", "Reka ihitamo", "Ghairi uteuzi"],
  resets: [
    "Editing or transferring this review requires a new approval.",
    "Toute modification ou transmission nécessite une nouvelle approbation.",
    "Guhindura cyangwa guha undi iri suzuma bisaba kongera kwemeza.",
    "Kubadili au kuhamisha ukaguzi kutahitaji idhini mpya.",
  ],
  safeEffect: [
    "Historical sales linked to existing postings. No new journal entries, payments or stock movements.",
    "Ventes historiques liées aux écritures existantes. Aucune nouvelle écriture, aucun paiement ni mouvement de stock.",
    "Ibyagurishijwe bihuzwa n’inyandiko ziriho. Nta nyandiko nshya y’imari, ubwishyu cyangwa ihinduka ry’ububiko.",
    "Mauzo ya zamani yanaunganishwa na rekodi zilizopo. Hakuna maingizo mapya ya hesabu, malipo au mabadiliko ya hisa.",
  ],
  changesetDraft: [
    "Review in progress",
    "Révision en cours",
    "Isuzuma rirakomeje",
    "Ukaguzi unaendelea",
  ],
  approved: ["Approved", "Approuvé", "Byemejwe", "Imeidhinishwa"],
  cancelled: [
    "Selection cancelled",
    "Sélection annulée",
    "Ihitamo ryahagaritswe",
    "Uteuzi umeghairiwa",
  ],
  verified: ["Verified", "Vérifié", "Byagenzuwe", "Imethibitishwa"],
  partial: [
    "Partially applied. Check Activity before staging remaining groups.",
    "Application partielle. Vérifiez l’activité avant de sélectionner les autres groupes.",
    "Bimwe byakoreshejwe. Reba ibikorwa mbere yo guhitamo ibisigaye.",
    "Baadhi zimetumika. Kagua shughuli kabla ya kuchagua zilizosalia.",
  ],
  blocked: ["Blocked", "Bloqué", "Byahagaritswe", "Imezuiwa"],
  stale: [
    "The records changed. Review the refreshed selection.",
    "Les écritures ont changé. Vérifiez la sélection actualisée.",
    "Inyandiko zahindutse. Ongera usuzume ihitamo.",
    "Rekodi zimebadilika. Kagua uteuzi uliosasishwa.",
  ],
  rejected: [
    "Check the selection and note.",
    "Vérifiez la sélection et la note.",
    "Genzura ihitamo n’inyandiko.",
    "Kagua uteuzi na maelezo.",
  ],
  uncertain: [
    "Response lost. Check Activity before submitting again.",
    "Réponse perdue. Vérifiez l’activité avant de réessayer.",
    "Igisubizo cyabuze. Reba ibikorwa mbere yo kongera kohereza.",
    "Jibu limepotea. Kagua shughuli kabla ya kutuma tena.",
  ],
  missing_product: [
    "Verify the product first",
    "Vérifier le produit d’abord",
    "Banza ugenzure igicuruzwa",
    "Thibitisha bidhaa kwanza",
  ],
  unverified_journal: [
    "Check the posted entry",
    "Vérifier l’écriture comptabilisée",
    "Genzura inyandiko yemejwe",
    "Kagua rekodi ya hesabu",
  ],
  ambiguous_sale: [
    "Possible duplicate sale",
    "Vente potentiellement en double",
    "Igurisha rishobora kuba ryarasubiwemo",
    "Huenda mauzo yamerudiwa",
  ],
  already_verified: [
    "Already verified",
    "Déjà vérifié",
    "Byaramaze kugenzurwa",
    "Imethibitishwa tayari",
  ],
  unsupported_effect: [
    "This change needs a separate workflow",
    "Un autre processus est nécessaire",
    "Hakenewe indi nzira",
    "Badiliko hili linahitaji mchakato mwingine",
  ],
  preview_limit: [
    "Too many sales to verify in one preview",
    "Trop de ventes à vérifier en un seul aperçu",
    "Ibyagurishijwe ni byinshi cyane ngo bigenzurwe icyarimwe",
    "Mauzo ni mengi mno kuhakikiwa kwa pamoja",
  ],
  review_required: [
    "Check this group before staging it again.",
    "Vérifiez ce groupe avant de le sélectionner à nouveau.",
    "Banza usuzume iri tsinda mbere yo kongera kurihitamo.",
    "Kagua kundi hili kabla ya kulichagua tena.",
  ],
  reviewGroup: ["Review group", "Vérifier le groupe", "Suzuma itsinda", "Kagua kundi"],
  page: ["Page", "Page", "Ipaji", "Ukurasa"],
  shop_sale: ["Sales", "Ventes", "Ibyagurishijwe", "Mauzo"],
  journal: ["Accounting", "Comptabilité", "Ibaruramari", "Uhasibu"],
  missing: ["Missing", "Manquant", "Birabura", "Haipo"],
  unverified: ["Unverified", "À vérifier", "Ntibiragenzurwa", "Haijathibitishwa"],
  invalid: ["Invalid", "Invalide", "Bitemewe", "Si sahihi"],
  formula: ["Formula requires review", "Formule à vérifier", "Genzura imibare", "Kagua fomula"],
  conflicting: [
    "Conflicting values",
    "Valeurs contradictoires",
    "Ibidahuye",
    "Thamani zinakinzana",
  ],
  incomplete: ["Incomplete", "Incomplet", "Ntibyuzuye", "Haijakamilika"],
  duplicate: ["Duplicate", "Doublon", "Byisubiramo", "Imerudiwa"],
  overlapping: ["Overlap", "Chevauchement", "Ibihe bihurirana", "Vinaingiliana"],
  report: ["Report", "Rapport", "Raporo", "Ripoti"],
  date: ["Date", "Date", "Itariki", "Tarehe"],
  period_end: ["End date", "Date de fin", "Itariki isoza", "Tarehe ya mwisho"],
  reference: ["Reference", "Référence", "Nimero", "Rejeleo"],
  issuer: ["Issuer", "Émetteur", "Uwatanze", "Mtoaji"],
  subtotal: ["Subtotal", "Sous-total", "Igiteranyo gito", "Jumla ndogo"],
  line_sum: ["Line total", "Total des lignes", "Igiteranyo cy’imirongo", "Jumla ya safu"],
  heading: ["Heading", "En-tête", "Umutwe", "Kichwa"],
  layout: ["Layout", "Mise en page", "Imiterere", "Mpangilio"],
  coverage: ["Report coverage", "Couverture du rapport", "Ibikubiye muri raporo", "Upeo wa ripoti"],
  mismatch: [
    "Totals differ",
    "Les totaux diffèrent",
    "Ibiteranyo ntibihuye",
    "Jumla zinatofautiana",
  ],
  rounding_policy_required: [
    "Check rounding policy",
    "Vérifier la règle d’arrondi",
    "Genzura ihinamibare",
    "Kagua kanuni ya kukadiria",
  ],
  title: [
    "Compare business records",
    "Comparer les écritures",
    "Gereranya inyandiko z’ubucuruzi",
    "Linganisha rekodi za biashara",
  ],
  example: [
    "Try the sample · simulated only",
    "Essayer la simulation",
    "Gerageza urugero gusa",
    "Jaribu mfano pekee",
  ],
  preview: [
    "Read-only preview. Nothing will be saved to the ERP.",
    "Aperçu en lecture seule. Aucune modification dans l’ERP.",
    "Ni ukureba gusa. Nta gihinduka muri ERP.",
    "Hakiki tu. Hakuna kitakachohifadhiwa kwenye ERP.",
  ],
  sample: [
    "Sample data. Choices last until you close this preview.",
    "Exemple. Les choix sont effacés à la fermeture.",
    "Urugero. Amahitamo asibwa iyo ufunze.",
    "Mfano. Chaguo hufutwa ukifunga hakiki.",
  ],
  loading: [
    "Checking records…",
    "Vérification en cours…",
    "Turagenzura inyandiko…",
    "Inakagua rekodi…",
  ],
  denied: [
    "Check your company and review access.",
    "Vérifiez votre société et vos droits de consultation.",
    "Reba ikigo n’uburenganzira bwawe.",
    "Kagua kampuni na ruhusa zako.",
  ],
  unavailable: [
    "Comparison unavailable for this task.",
    "Comparaison indisponible pour cette tâche.",
    "Kugereranya ntibishoboka kuri uyu murimo.",
    "Ulinganisho haupatikani kwa kazi hii.",
  ],
  staleFocus: [
    "This review link is out of date. Open the current comparison to check what changed.",
    "Ce lien de vérification n’est plus à jour. Ouvrez la comparaison actuelle pour voir les changements.",
    "Uyu muyoboro wo gusuzuma warashaje. Fungura igereranya rigezweho urebe ibyahindutse.",
    "Kiungo hiki cha ukaguzi kimepitwa na wakati. Fungua ulinganisho wa sasa ili kuona kilichobadilika.",
  ],
  openCurrentComparison: [
    "Open current comparison",
    "Ouvrir la comparaison actuelle",
    "Fungura igereranya rigezweho",
    "Fungua ulinganisho wa sasa",
  ],
  refresh: [
    "Refresh comparison",
    "Actualiser la comparaison",
    "Ongera ugereranye",
    "Onyesha upya ulinganisho",
  ],
  summary: ["Summary", "Résumé", "Incamake", "Muhtasari"],
  changes: ["Changes", "Modifications", "Impinduka", "Mabadiliko"],
  conflicts: ["Conflicts", "Conflits", "Ibidahuye", "Migongano"],
  staged: ["Staged", "Sélection", "Byatoranyijwe", "Zilizochaguliwa"],
  activity: ["Activity", "Activité", "Ibyakozwe", "Shughuli"],
  revision: [
    "Comparison version",
    "Version de la comparaison",
    "Verisiyo y’igereranya",
    "Toleo la ulinganisho",
  ],
  empty: ["No groups here.", "Aucun groupe ici.", "Nta matsinda hano.", "Hakuna makundi hapa."],
  groups: ["Record groups", "Groupes d’écritures", "Amatsinda y’inyandiko", "Makundi ya rekodi"],
  all: ["All changes", "Toutes les modifications", "Impinduka zose", "Mabadiliko yote"],
  search: [
    "Find a record, SKU or reference",
    "Rechercher une écriture, un SKU ou une référence",
    "Shaka inyandiko, SKU cyangwa nimero",
    "Tafuta rekodi, SKU au rejeleo",
  ],
  record: ["Choose a group", "Choisir un groupe", "Hitamo itsinda", "Chagua kundi"],
  previous: ["Previous", "Précédent", "Ibanza", "Iliyotangulia"],
  next: ["Next", "Suivant", "Ikurikira", "Inayofuata"],
  current: ["Current ERP", "ERP actuel", "Muri ERP ubu", "ERP sasa"],
  proposed: ["Proposed", "Proposition", "Icyifuzo", "Pendekezo"],
  baseline: [
    "Last accepted",
    "Dernière version acceptée",
    "Ibyemejwe bwa nyuma",
    "Iliyokubaliwa mwisho",
  ],
  sources: ["Source rows", "Lignes sources", "Imirongo y’inkomoko", "Safu za chanzo"],
  target: ["ERP reference", "Référence ERP", "Nimero ya ERP", "Rejeleo la ERP"],
  add: ["New", "Ajouts", "Bishya", "Mpya"],
  update: ["Updates", "Mises à jour", "Bivugururwa", "Masasisho"],
  link: ["Links", "Liens", "Ihuriro", "Viungo"],
  conflict: ["Needs a decision", "Décision requise", "Bisaba icyemezo", "Inahitaji uamuzi"],
  held: ["On hold", "En attente", "Bitegereje", "Inasubiri"],
  unchanged: ["Unchanged", "Sans modification", "Bidahindutse", "Haijabadilika"],
  product: ["Product", "Produit", "Igicuruzwa", "Bidhaa"],
  quantity: ["Quantity", "Quantité", "Ingano", "Kiasi"],
  unitPrice: ["Unit price", "Prix unitaire", "Igiciro kuri kimwe", "Bei ya kipimo"],
  amount: ["Amount", "Montant", "Amafaranga", "Kiasi cha fedha"],
  unit: ["Unit", "Unité", "Igipimo", "Kipimo"],
  currency: ["Currency", "Devise", "Ifaranga", "Sarafu"],
  start: ["Start date", "Date de début", "Itariki itangira", "Tarehe ya kuanza"],
  endExclusive: [
    "End date (excluded)",
    "Date de fin exclue",
    "Itariki isoza itabariwemo",
    "Tarehe ya mwisho haijumuishwi",
  ],
  shop: ["Shop", "Magasin", "Iduka", "Duka"],
  sku: ["SKU", "SKU", "SKU", "SKU"],
  new_fact: [
    "New record in the file",
    "Nouvelle écriture du fichier",
    "Inyandiko nshya muri dosiye",
    "Rekodi mpya kwenye faili",
  ],
  prior_match: ["Already recorded", "Déjà enregistré", "Byanditswe mbere", "Imerekodiwa tayari"],
  source_changed: [
    "The file changed",
    "Le fichier a changé",
    "Dosiye yarahindutse",
    "Faili limebadilika",
  ],
  local_edit: [
    "Edited in the ERP",
    "Modifié dans l’ERP",
    "Byahinduwe muri ERP",
    "Imehaririwa katika ERP",
  ],
  concurrent_edit: [
    "Both versions changed",
    "Les deux versions ont changé",
    "Byombi byarahindutse",
    "Matoleo yote yamebadilika",
  ],
  possible_duplicate: [
    "Possible duplicate. Compare the source rows first.",
    "Doublon possible. Comparez les lignes sources.",
    "Bishobora kuba byisubiramo. Gereranya imirongo.",
    "Huenda imerudiwa. Linganisha safu za chanzo kwanza.",
  ],
  missing_baseline: [
    "No accepted version to compare",
    "Aucune version acceptée à comparer",
    "Nta verisiyo yemejwe yo kugereranya",
    "Hakuna toleo lililokubaliwa kulinganisha",
  ],
  needs_evidence: [
    "More evidence needed",
    "Justificatifs requis",
    "Hakenewe ibindi bimenyetso",
    "Ushahidi zaidi unahitajika",
  ],
  period_overlap: [
    "Reporting periods overlap",
    "Les périodes se chevauchent",
    "Ibihe bya raporo birahurirana",
    "Vipindi vya ripoti vinaingiliana",
  ],
  journal_match: [
    "Matches a journal entry",
    "Correspond à une écriture comptable",
    "Bihuye n’inyandiko y’ibaruramari",
    "Inalingana na rekodi ya hesabu",
  ],
  journal_mismatch: [
    "Journal difference. Finance must review the draft.",
    "Écart comptable. Le service financier doit vérifier le brouillon.",
    "Hari ikinyuranyo. Abashinzwe imari basuzume inyandiko y’agateganyo.",
    "Tofauti ya hesabu. Idara ya fedha ikague rasimu.",
  ],
  linkExisting: [
    "Link existing entry",
    "Lier à l’écriture existante",
    "Huza n’inyandiko isanzwe",
    "Unganisha rekodi iliyopo",
  ],
  reportA: ["Use report A", "Utiliser le rapport A", "Koresha raporo A", "Tumia ripoti A"],
  reportB: ["Use report B", "Utiliser le rapport B", "Koresha raporo B", "Tumia ripoti B"],
  useFile: [
    "Use file for draft",
    "Reprendre le fichier pour le brouillon",
    "Koresha dosiye ku nyandiko y’agateganyo",
    "Tumia faili kwa rasimu",
  ],
  matchSku: [
    "Reuse active SKU",
    "Réutiliser le SKU actif",
    "Koresha SKU iriho",
    "Tumia SKU inayotumika",
  ],
  keepErp: ["Keep ERP", "Garder l’ERP", "Gumana ibya ERP", "Baki na ERP"],
  undo: ["Undo selection", "Annuler la sélection", "Kuraho ihitamo", "Tendua uteuzi"],
  draft: [
    "Draft change",
    "Variation du brouillon",
    "Impinduka ku nyandiko y’agateganyo",
    "Badiliko la rasimu",
  ],
  historical: [
    "Historical sale lines",
    "Lignes de ventes passées",
    "Imirongo y’ibyagurishijwe",
    "Safu za mauzo ya zamani",
  ],
  identities: [
    "Catalog matches",
    "Correspondances du catalogue",
    "Ibicuruzwa bihuye",
    "Bidhaa zinazolingana",
  ],
  posted: [
    "Posted entries",
    "Écritures comptabilisées",
    "Inyandiko zemejwe",
    "Rekodi zilizothibitishwa",
  ],
  payments: ["Payments", "Paiements", "Ubwishyu", "Malipo"],
  stock: [
    "Stock movements",
    "Mouvements de stock",
    "Ihinduka ry’ububiko",
    "Mabadiliko ya hisa za bidhaa",
  ],
} satisfies Record<string, [string, string, string, string]>

export function reviewLabels(language?: string) {
  const locale = language?.toLowerCase().split(/[-_]/)[0]
  const index = locale === "fr" ? 1 : locale === "rw" ? 2 : locale === "sw" ? 3 : 0
  return (key: keyof typeof labels) => labels[key][index]
}

export function holdLabel(code: string, label: ReturnType<typeof reviewLabels>) {
  switch (code) {
    case "possible_duplicate":
    case "period_overlap":
    case "posted_correction":
    case "finance_review":
    case "duplicate_expense":
    case "unverified_expense":
    case "receipt_missing":
    case "missing_product":
    case "unverified_journal":
    case "ambiguous_sale":
    case "already_verified":
    case "unsupported_effect":
    case "preview_limit":
    case "review_required":
      return label(code)
  }
  if (code === "rounding_policy_required") return label(code)
  if (code === "amount_mismatch" || code === "subtotal_mismatch") return label("mismatch")
  const [issue, ...parts] = code.split("_")
  const field = parts.join("_")
  const key =
    field === "unit_price"
      ? "unitPrice"
      : field === "period_start"
        ? "start"
        : field === "reports"
          ? "report"
          : field
  const known = (key: string): key is keyof typeof labels => Object.hasOwn(labels, key)
  if (!known(key) || !known(issue)) return label("needs_evidence")
  return label(key) + " · " + label(issue)
}
