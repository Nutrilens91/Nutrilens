/**
 * Fixed messages for result codes passed in the URL (?e= / ?m=).
 * The URL never carries free text, so nothing a user types is ever reflected into a page.
 */
const ERRORS: Record<string, string> = {
  invalid_input: "Please check what you entered and try again.",
  weak_password: "Use at least 10 characters, and avoid common passwords.",
  captcha: "Please complete the security check and try again.",
  rate_limited: "Too many attempts. Please wait a few minutes and try again.",
  bad_credentials: "That email and password don't match an account.",
  bad_token: "That link has expired or was already used. Please request a new one.",
  bad_code: "That code is incorrect or has expired.",
  email_taken: "There's already an account with that email. Sign in instead.",
  invite_required: "NutriLens is invite-only during the beta. Check your invite code, or sign in if you already have an account.",
  age: "You need to be 18 or over to use NutriLens.",
  consent: "Tick the box to agree, or choose “Not now” to use general ratings only.",
  rec_consent: "Tick the box first if you want your activity used to improve recommendations.",
  ai_consent: "Tick the box first if you want advice written by AI.",
  person: "That name can't be used. Use a first name or nickname of up to 30 letters that isn't on your list yet.",
  people_full: "You can add up to 6 people. Remove one to add another.",
  confirm_delete: "Type DELETE in capitals to confirm.",
  // UX audit 2026-11-28.
  bad_phone: "Enter an 11-digit Nigerian number, e.g. 0803 123 4567.",
  diabetes_conflict: "Choose only one of type 1 diabetes, type 2 diabetes or prediabetes.",
  bad_current_password: "Your current password isn't right. Check it and try again.",
  no_password: "This account signs in with a phone code, so it has no password to change.",
  phone_taken: "That number is already used by another NutriLens account. Sign in with it there, or use a different number.",
  phone_exists: "This account already has a phone number.",
};

const NOTICES: Record<string, string> = {
  signed_out_all: "You've been signed out on all devices.",
  account_deleted: "Your account and all its data have been deleted.",
  consent_granted: "Thanks. You can now add your health needs.",
  consent_withdrawn: "Consent withdrawn. Your health data has been deleted and you'll see general ratings.",
  health_deleted: "Your health data has been deleted.",
  ai_consent_granted: "Thanks. Your results now come with advice written for you.",
  ai_consent_withdrawn: "Turned off. Nothing more about you is sent to the AI service.",
  person_added: "Added. Tell NutriLens about them below, so their results use their own limits and checks.",
  person_removed: "Removed, with what was logged for them.",
  rec_consent_granted: "Thanks. From now on NutriLens notes which options you're shown and which you open, save or log.",
  rec_consent_withdrawn: "Turned off. The record of the options you were shown and picked has been deleted.",
  password_changed: "Password changed. You've been signed out on your other devices.",
  phone_code_sent: "If that number can receive texts, a 6-digit code is on its way. It works for 10 minutes.",
  phone_added: "Phone number added. You can now also sign in with a code sent to it.",
  // Registration emails, 2026-12-21.
  email_confirm_sent: "We've emailed you a link. Open it to confirm your address. It works for 3 days; check spam if it doesn't arrive.",
  email_confirmed: "Your email is confirmed.",
};

export function errorMessage(code: string | string[] | undefined): string | null {
  return typeof code === "string" ? (ERRORS[code] ?? null) : null;
}
export function noticeMessage(code: string | string[] | undefined): string | null {
  return typeof code === "string" ? (NOTICES[code] ?? null) : null;
}

/**
 * What each condition checks, in a line (fix plan P2-18…P3-19). The full list, with thresholds,
 * sources and what isn't checked, is on /rules/<id>.
 */
export const CONDITION_LABEL: Record<string, { label: string; desc: string }> = {
  hypertension: { label: "High blood pressure", desc: "Watches salt and sodium (per serving too), saturated fat, MSG and caffeine" },
  diabetes: { label: "Diabetes (type 2, or not sure)", desc: "Watches sugar, carbohydrate, added sugar and saturated fat" },
  diabetes_t1: { label: "Type 1 diabetes", desc: "Shows carbohydrate per serving for insulin; watches sugar" },
  prediabetes: { label: "Prediabetes", desc: "Watches sugar, carbohydrate and fructose syrups, with milder limits" },
  weight: { label: "Weight loss", desc: "Watches calories (per serving too), fat and sugar; fibre and protein count in favour" },
  cholesterol: { label: "High cholesterol", desc: "Watches saturated fat, trans fat, cholesterol, palm kernel and hydrogenated oils" },
  heart: { label: "Heart disease", desc: "Watches salt, saturated fat, trans fat, cholesterol, sugar and caffeine" },
  kidney: { label: "Kidney disease", desc: "Watches salt, potassium, phosphorus and phosphate additives, and protein, where the label gives them" },
  fatty_liver: { label: "Fatty liver", desc: "Watches sugar, fructose syrups, saturated fat, calories and alcohol" },
  sickle_cell: { label: "Sickle cell disease", desc: "Watches sugary, caffeinated and alcoholic drinks (hydration) and salt" },
  g6pd: { label: "G6PD deficiency", desc: "Flags fava (broad) beans and quinine" },
  ulcer: { label: "Peptic ulcer", desc: "Watches caffeine, alcohol, hot spices and acidic ingredients" },
  gerd: { label: "Acid reflux (GERD)", desc: "Watches caffeine, fizzy drinks, chocolate, mint, spice, citrus and fat" },
  gout: { label: "Gout or high uric acid", desc: "Watches fructose, alcohol, beer and malt, yeast extract, organ meats and sardines" },
  ibs: { label: "Irritable bowel syndrome (IBS)", desc: "Watches sorbitol and other polyols, fructose, lactose, onion, garlic and fat" },
  anaemia: { label: "Anaemia", desc: "Counts iron in favour; notes tea and coffee with meals" },
  pregnancy: { label: "Pregnant", desc: "Watches caffeine, alcohol, liver, high-mercury fish and unpasteurised dairy" },
  breastfeeding: { label: "Breastfeeding", desc: "Watches caffeine and alcohol" },
  infant: { label: "Food for a baby or toddler (under 3)", desc: "Watches added sugar and salt, honey, caffeine, sweeteners and choking risks" },
  elderly: { label: "Older adult (65+)", desc: "Watches salt; counts protein, fibre and calcium in favour" },
  halal: { label: "Halal", desc: "Pork, lard, gelatine, alcohol and carmine are Not suitable; shows halal marks" },
  vegetarian: { label: "Vegetarian", desc: "Meat, fish, crayfish, gelatine and animal rennet are Not suitable" },
  vegan: { label: "Vegan", desc: "All animal products, including milk, egg, honey, whey and E120, are Not suitable" },
  low_carb: { label: "Low carb or keto", desc: "Watches carbohydrate per serving and sugar" },
};

export const CONDITION_GROUP_TITLE: Record<"health" | "life_stage" | "diet", string> = {
  health: "Health conditions",
  life_stage: "Life stage",
  diet: "Diet and faith",
};

export const SENSITIVITY_LABEL: Record<string, string> = {
  fish: "Fish",
  crustaceans: "Crustaceans (crayfish, shrimp, crab)",
  molluscs: "Molluscs (periwinkle, snail, oyster)",
  peanut: "Peanut / groundnut",
  tree_nuts: "Tree nuts (cashew, almond…)",
  milk: "Milk",
  egg: "Egg",
  gluten: "Gluten / coeliac disease",
  soy: "Soy",
  sesame: "Sesame / beniseed",
  mustard: "Mustard",
  celery: "Celery / celeriac",
  lupin: "Lupin",
  sulphites: "Sulphites (E220–E228)",
  maize: "Maize / corn (pap, custard, cornflour)",
  phenylalanine: "Phenylketonuria (PKU): aspartame",
  water: "Reaction to drinking water (aquagenic urticaria)",
  lactose: "Lactose intolerance",
  fructose: "Fructose intolerance",
  msg: "MSG / glutamates (E621)",
  caffeine: "Caffeine (e.g. limiting in pregnancy)",
};
