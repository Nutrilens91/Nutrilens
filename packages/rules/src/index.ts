export * from "./types";
export { DEFAULT_RULES, upgradeRulesConfig } from "./config";
export { CONDITION_NAMES, SENSITIVITY_NAMES, ADVICE, adviceFor, lookFor } from "./advice";
export type { Advice, LookFor } from "./advice";
export { findTerms, normalize } from "./lexicon";
export {
  assess,
  band,
  points,
  scoreWith,
  generalScore,
  weightsFor,
  isPersonal,
  ingredientConflicts,
  allergyAdviceText,
  isUnchecked,
  MIN_SCORED_NUTRIENTS,
  matchLabel,
  generalLabel,
  hasValue,
  unitFor,
  formatNutrient,
  NUTRIENT_LABEL,
} from "./assess";
export type { MatchLabel, ScoreDetail } from "./assess";
export { lowerIn, LOWER_SHARE } from "./alternatives";
export type { LowerOption } from "./alternatives";
export { dailyTargets, personalKcal, ADULT_AGE, MIN_TARGET_AGE, analyseIntake, todaySoFar, amountText, dayLabel, watDay, TRACKED, TRACKED_NAME, NEAR_SHARE } from "./targets";
export { dayFit, dayAmount, portionChoices } from "./dayfit";
export type { DayBar, DayFit, DayFitOptions, DayVerdict, PortionChoice, PortionChoices } from "./dayfit";
export type { DailyTarget, Targets, TrackedEntry, TrackedNutrient, Contributor, TrackStatus, NutrientReport, IntakeReport } from "./targets";
export { relatedOptions, RELATED_CATEGORIES } from "./alternatives";
export { recommend, eligible, rankByScore, present, alternatives, unverifiedOptions, wantsBetterOption, passesConditionLimits, conditionLimitFailures, MIN_ALTERNATIVE_SCORE, UNSCORED_MIN_SCORE, UNVERIFIED_MIN_SCORE, GOOD_MATCH_SCORE, MAX_SWAPS } from "./alternatives";
export {
  clearImplausibleZeros,
  hasNigerianBarcode,
  isNafdacNumber,
  originOf,
  plausibilityIssues,
  trustOf,
  NIGERIA_GS1_PREFIX,
  ORIGIN_WARNING,
  UNDER_REVIEW_TEXT,
} from "./quality";
export type { OriginInput, Sibling, ZeroFix } from "./quality";
export { portionFor, portionView, SMALL_PORTION, PORTION_THRESHOLDS } from "./portion";
export type { PortionBasis, PortionRule } from "./portion";
export { evaluateExtended, servingOf, isSugaryDrink, CARB_BANDS, EXTENDED_LIMITS, SUGARY_DRINK_SUGAR, SUGARY_DRINK_NOT_SUITABLE } from "./extended";
export type { ExtendedResult } from "./extended";
export { CONDITION_TITLES } from "./names";
export type { Recommendation, RecommendOptions, RecommendationFunnel, NoOptionsReason, Eligible, EligibleResult, EligibleOptions } from "./alternatives";
export { avoidConcepts, avoidWordMeanings, checkConcept, concept, conceptsIn, coveredBy, sameWord, VOCABULARY, CONCEPT_GROUPS } from "./vocabulary";
export type { Concept, ConceptCheck, ConceptList, ConceptWords, WordLists } from "./vocabulary";
export { interpretAvoidWord, interpretAvoidWords, conditionLabel } from "./interpret";
export type { AvoidWordReading } from "./interpret";
export { NOT_ASSESSED, notAssessed, notAssessedText } from "./scope";
export { foreignIngredientLanguage, UNRECOGNISED_LANGUAGE } from "./language";
export { estimateIntake, compareNutrients } from "./intake";
export type { IntakeEstimate, CompareRow } from "./intake";
export { parseBarcode, hasValidCheckDigit, gtinCheckDigit, expandUpcE, barcodeProblemText } from "./barcode";
export type { BarcodeProblem, BarcodeResult } from "./barcode";
export { parseIngredients, matchText, matchNodes, joinPrecautions, precautionsIn } from "./ingredients";
export type { IngredientParse, ParsedIngredient } from "./ingredients";
export { normaliseLabel, completenessOf, columnMismatches, columnsDisagree, COLUMN_FIELDS, KJ_PER_KCAL, SALT_PER_SODIUM } from "./label";
export type { LabelBasis, LabelInput, NormalisedLabel, CompletenessInput, ColumnField, ColumnValues } from "./label";
export { LEXICONS } from "./lexicons";
export { evaluateSignals, stripNutritionPanel, SIGNAL_LEXICONS, SIGNAL_EFFECTS, POSITIVE_RULES, SIGNAL_REASON, DAILY } from "./signals";
export type { SignalResult } from "./signals";
export { classifyWater, waterEvidence, waterSodiumConcern, PLAIN_WATER } from "./water";
export type { WaterClass, WaterType } from "./water";
export { labelFlags, unusualForCategory } from "./checks";
export type { FieldFlag, LabelField } from "./checks";
export { rulesImpact, profilesToCheck } from "./impact";
export type { ImpactReport, ProfileImpact } from "./impact";
export { validateRulesConfig, nextRulesVersion } from "./validate-rules";
export type { RulesResult } from "./validate-rules";
export { RULE_SOURCES, GENERAL_RULES, REVIEW } from "./rule-sources";
export type { RuleSource } from "./rule-sources";
export { abvFromName, inferFromName, ALCOHOL_NOT_SUITABLE } from "./infer";
export type { Inferred } from "./infer";
