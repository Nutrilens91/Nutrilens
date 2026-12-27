# How NutriLens decides whether a product suits you (rules 2026.11.12)

This document covers the product assessment and recommendation algorithm in `packages/rules`. It is written for the team and for the dietitian who signs off each rules version. Product information, not medical advice.

## The flow

1. **Find the product.** You scan a barcode, type a barcode or search by name, and get the live product version from the catalogue. Unknown barcodes come from Open Food Facts and are marked unverified.
2. **Normalise the label** (`label.ts`). Everything is converted to per 100 g (food) or per 100 ml (drink). kJ becomes kcal, sodium becomes salt (× 2.5), and per-serving values are scaled using the serving size. Implausible values are flagged for a reviewer.
3. **Assess** (`assess.ts` + `signals.ts`). The steps run in a fixed order:

| Step | Uses | Effect |
|---|---|---|
| A. Safety gate | Ingredients at every depth, allergy advice, "may contain", your allergies, intolerances and words to avoid | An allergen or avoid word gives **Not suitable** with no score. An intolerance, a trace or a possible source gives **Caution**. If there's no ingredient list, or the list isn't in English, it **can't be checked**. |
| B. Nutrient score | Fat, saturates, sugars and salt for everyone; calories too for weight loss and fatty liver. Banded with UK FSA front-of-pack thresholds. Your conditions raise the weight of the nutrients that matter most for them, and never remove one. | A 0–100 score from continuous points. The **red cap (45)** applies when a key nutrient is red or any nutrient is over twice the high level. **Any other red value caps the score at 70**, so it can't be a Good match. If key data is missing, the result is **Not enough data**. |
| C. Positives *(new)* | Fibre, carbohydrate-to-fibre ratio, wholegrain as the first ingredient, protein share of calories | Up to **+10**. A bonus never lifts a capped score above 45. |
| D. Ingredient signals *(new)* | The ingredients list, read for things the nutrition panel can't show | Up to **−30**, or **Caution**, depending on your conditions |
| E. Explanations *(new)* | Ingredient order, pack size, carbohydrate | Information lines only. They never change the score. |

4. **Recommend** (`alternatives.ts`). Alternatives must be in the same category and of the same kind (food or drink), verified, with completeness of at least 5 of 6, an ingredient list in English, and the status Scored (not Caution). They must score at least 10 points higher (not required when the scanned product is Caution), be at least a **Moderate match (50)**, and have a **general score no lower** than the scanned product's (when it has a personal score). They are ranked by score only, and offers and commission can't affect the ranking. Reasons include "No partially hydrogenated oil", "No phosphate additives" and "More fibre". "Passes your allergy and intolerance checks" is shown only when an allergy, intolerance, trace or avoid-word check is what failed for the scanned product. When the scanned product is Not suitable the section is called "Options that pass your checks"; when it is Not enough data, "Options we could check for you".

   Since 2026-11-23 this is one pipeline, `recommend()`, which returns the verified tier, the unverified tier and, when both are empty, the reason. `alternatives()` and `unverifiedOptions()` are its two tiers. Eligibility is unchanged; what changed:

   | | Before | Now |
   |---|---|---|
   | Reasons | 35% of the options offered on the dev catalogue had no reason (the scanned product had no values to compare with) | Every option has one: comparisons first, otherwise what is good about the option ("Low salt: 0.1 g per 100 g"), otherwise its match label |
   | No options | One line for every case ("We don't have a better match in … yet") | The result records why (`noOptions`): not in a category, the only product of its kind, the others lack data, none pass the checks, none is a Moderate match, or none is clearly better |
   | Equal scores | Ordered by product id | By general score, then by how alike the names are, then by id. Score is still the only thing that ranks one option above another |
   | "Good match" level | 75 written out in three places | `wantsBetterOption()` / `GOOD_MATCH_SCORE` |

   `npm run catalogue:recommendation-audit -w @nutrilens/web` reports, per profile, how many products that need a better option get one and why the rest don't, and fails if an option is ever offered without a reason, with a status other than Scored, or from another category. On the dev catalogue (647 products, 53 verified) about 11% get an option: 72% of the misses are uncategorised products and 8 categories have no product with usable data. These are catalogue gaps, not ranking ones. Tests: `test/recommend.test.ts`.

The general score on public pages is the same assessment run with no needs, so a public page and a needs-free result always agree.

## Ordering options with a model (2026-12-05; no rules change)

`recommend()` is now three steps: `eligible()` (who may be offered), an ordering, and `present()`
(tiers, reasons, limits). With `RECOMMENDER` unset the ordering is `rankByScore()` and results
are byte-for-byte what they were (baseline: `docs/baselines/recommendation-audit-2026-12.json`).
With `RECOMMENDER=ml` a service may reorder the eligible list; it cannot add to it. See
[recommender.md](recommender.md).

## Filing uncategorised products (2026-11-23; no rules change)

A product with no category gets no options at all, and 446 of the 647 products in the dev catalogue had none: 72% of the scans that needed a better option. 331 of those had no Open Food Facts tag either, so the category has to come from the name.

**How** (`categorise.ts`; no model). Ordered rules on the product's name, most specific first ("plantain chips" before "plantain", "ice tea" before "tea"), plus a few more Open Food Facts tags. Three outcomes:

| Outcome | Dev catalogue | Examples |
|---|---|---|
| Filed | 274 | Thai Jasmine Rice → rice; Maggi star cube → seasoning cubes; Golden Morn → breakfast cereals; RC Cola → soft drinks |
| Recognised, deliberately not filed | 102 | alcoholic drinks 21, not a food 16, ready meals 12, supplements 11, cakes and pastries 10, baby food 6, cheese 5, and others |
| No guess: left for staff | 70 | "Declan", "Golden penny", "Milk", bare barcodes |

A name that fits nothing is never forced into the nearest category. Two categories were added (migration `0011_yoghurt_nuts`): Yoghurt (40 products; yoghurt drinks already had one) and Nuts and seeds (10).

**Food or drink.** 43 of the 274 were drinks imported as food (no pack unit on the record), so a cola's 10.6 g of sugar was judged on the food thresholds. A product filed in a category that is always liquid becomes a drink and its label is normalised again.

**The check.** The rules were run on the names of the 201 products that already had a category: they agree on 136, differ on 20 and have no guess for 45 (87% agreement where they guess). Of the 20 differences, about half are the existing filing being wrong, which staff should fix: a yoghurt under energy drinks (verified), "Chicken caesar wrap" under malt drinks, noodles under flour, three wine-based drinks under soft drinks, a liquid supplement under juice drinks (verified). Five are crackers filed as snacks where the rules say biscuits (either is defensible). The script prints this list on every run.

**Who it applies to.** Unverified products only, the same ones the import already files from Open Food Facts tags without staff. Each gets a new live version (versions are immutable) with the note "Category worked out from the product's name; not yet checked by NutriLens." Verified products are never touched; their category goes through the editor and the four-eyes rule. New imports use the same rules.

**Effect** (recommendation audit on a copy of the dev catalogue, before → after filing):

| | Before | After |
|---|---|---|
| Uncategorised products | 446 | 172 |
| Scans needing a better option that get a verified one | 10–14% | 25–32% |
| ...that get any option (verified or not yet verified) | 10–14% | 31–45% |
| Options offered across 13 profiles | 1,648 | 5,442 |

What still stops the rest: 9 categories have no product with usable data at all (flour, cooking oil, pasta, sauces, custard, bread, sugar, tomato paste, canned fish), because their products have no ingredient list; and the new yoghurt category has 40 products and none verified.

Run it: `npm run catalogue:categorise -w @nutrilens/web` reports; `-- --apply` files; `-- --list` shows every name. Tests: `src/server/categorise.test.ts`.

**Reviewed corrections.** Some products were filed in the wrong place by their Open Food Facts tags (a yoghurt drink tagged "energy drinks", crackers tagged "salty snacks", wine drinks tagged "beverages"). `CORRECTIONS` in `categorise.ts` lists the filing a person decided for each barcode, with the reason. It wins over every tag and name rule on import, on refresh and in the script, so a re-import cannot undo it. `--apply` moves the products already in the catalogue: unverified ones, and ones verified in bulk from Open Food Facts data (they stay verified on the same terms). A product staff verified is reported and never moved; its category changes in the editor. Each corrected product carries the note "Category corrected by NutriLens: …". The decisions were made from label text and nutrition values, not from the pack. 14 products were moved on 2026-11-23; after that the name rules agree with 99% of existing filings. Moving the mis-tagged yoghurt drink left energy drinks with no usable product, which is the true state of that category.

## The profile side (2026-11-23; no rules change)

The engine checks concepts and written words. The profile side is about getting the person's own "anything else to avoid" words into that shape, with the person deciding. It changes no result by itself, so the rules version is unchanged.

**Without a model** (`interpret.ts` in the rules package), each typed word is read as one of:

| Typed | Read as | What the form offers |
|---|---|---|
| groundnut | understood: peanut | Nothing to do: "checked as peanut, under every name it goes by" |
| penut, diary, glutten, plam oil | one edit from a name: a typo | "Did you mean 'peanut'?" Use it |
| arachide | two edits from a less common name (arachis): another language | "'arachide' is 'peanut' on labels." Use it |
| prawn, butter, tuna, tofu | one item of a ticked-box list | "Found as written. It is one of the crustaceans foods; to avoid them all, tick that box." |
| diabetic, high blood pressure, salt | a condition, not an ingredient | "Tick it above so products are rated for it." ("salt" as an avoid word would rule out nearly every product.) |
| onion, beet, fig | none of these | Matched as written, as before |

Words of four letters or fewer are never "corrected" (one letter turns beet into beef), and a suggestion must start with the same letter.

**With the word interpreter** (`WORD_INTERPRETER=anthropic`, `word-interpreter.ts`): only a word none of the above understands is put to a model, which maps it onto the vocabulary: another name for a concept ("ajinomoto" is MSG), one item of one ("chicharrón" is a kind of pork, "feta" of milk), a condition, a food under its English label name ("oignon" is "onion"), or unclear ("junk food": "NutriLens can't check this against a label"). Answers that name a concept or condition that doesn't exist are dropped.

**Nothing is applied automatically.** Every reading is a line under the field with a button. Taking one replaces the word or ticks the box and removes the word; the profile is then saved as usual, in the same three lists as before. The rules engine never calls a model.

**Privacy.** An avoid word can reveal an allergy, so it is health data. What leaves the server is the bare word, in a batch of other unknown words: no user id, no session, nothing else from the profile, not even the person's understood words. The answer is kept by the word alone (`avoid_word_meanings`, migration 0010), so a word is sent once ever, and the table can't say who typed it. Its `asked` count shows which words people type most: the to-do list for the vocabulary. The form says a word may be sent when the interpreter is on. Each account can cause at most 20 interpreter calls an hour; past that, and whenever the provider fails, words are matched as written.

**Not done yet.** The interpreter has run only on test fixtures (no API credentials where this was built), so its real answers, especially for Yoruba, Hausa, Igbo and Pidgin words, haven't been checked. Suggestions appear when the field is focused or left, not on first load. Guests have no profile, so this is for signed-in people only.

Tests: `test/interpret.test.ts` (rules), `src/server/word-interpreter.test.ts` (web, PGlite).

## Changes in 2026.12.1 (recommendation audit, 2026-12-04)

Every option the result page served was checked against the data behind it: all 293 live products on the dev catalogue, 37 profiles, through `buildResult`. The allergy checks and the arithmetic of the reasons held. What "better" meant, and the data of the products being recommended, did not: 48% of the 6,001 options served had a defect below, and 67% of the results that showed options showed at least one of them.

| Finding | Before | Now |
|---|---|---|
| A scanned product with no score | Counted as 0, so anything in the category scoring 50 passed. Coca-Cola Zero Sugar (no panel on record) was offered Coca-Cola Original and Pepsi (70 each), with "Low fat: 0 g per 100 ml". 75% of all options went to products with no score | Only a Good match (75, `UNSCORED_MIN_SCORE`) is offered, and never a sugary drink, as an option or a near match. A scored product is still offered a Moderate match that beats it by the margin |
| A drink with no sugar value | Left out of the score: Capri-Sun Orange (sugar is ingredient 2, 12.6 g carbohydrate) scored 100 on fat, saturates and salt and was the top juice option | No score: "No sugar value on record, and this score depends on it." Plain water, and a liquid that is nearly all fat, are unchanged |
| 0 g saturated fat with fat present | Chin chin with 24 g fat and margarine as ingredient 2 got full marks for saturated fat (67) | With 5 g of fat or more, a 0 is a blank: left out of the score (56), and Not enough data where saturated fat decides (cholesterol). Pack-checked records keep their values |
| "As prepared" values among powders | Stockwell Instant Hot Chocolate (47 kcal per 100 g; powders have about 400) scored 92 and was the top option for every Milo and Bournvita | A chocolate drink powder outside 300–560 kcal per 100 g is Data under review. Ready-to-drink ones (per 100 ml) aren't held to it |
| Comparisons with values under review | "95% less sugar" than a corn flakes record whose values the engine had itself flagged as wrong (942 options) | No "% less" or "More fibre" against a record under review; the option says what is good about itself |
| "Low fat" for a drink with no fat | The reason given for colas and squashes about 1,000 times | For a drink under 0.5 g fat, fat and saturated fat aren't reasons |
| Not the same kind of thing | Semolina was the top option for every breakfast cereal; Gino tomato seasoning mixes, rated as a 4 g "cube" (100), were offered for stock cubes and for mayonnaise | Reviewed corrections (`CORRECTIONS` in `categorise.ts`): semolina to flour, the six Gino mixes to tomato paste. Apply with `catalogue:categorise -- --apply` |

Effect on a copy of the dev catalogue: options served 6,001 → 3,550; options with one of these defects 48% → 5%; results showing one 67% → 7%. Coverage falls with it (a guest gets an option on 50% of products that need one, from 55%; diabetes 29%, from 31%): what went was not credible.

**Still open, not rule changes.**
- No product is pack-checked, so the verified tier is always empty and every option is "not yet checked".
- 27% of options are records with no proof they are the Nigerian recipe (Lucozade Energy at 4.5 g sugar is the most-served product, Ribena at 4.3 g the top juice option). Decide whether such a record may be an option at all.
- Most categories have one to three products that can be an option, so the same product answers everything.
- Nine conditions (pregnancy, breastfeeding, sickle cell, G6PD, ulcer, anaemia, halal, vegetarian, vegan) have the general weights; their results differ from a guest's only through ingredient signals.
- A seasoning cube with 21 g salt per 100 g rates 90 per 4 g cube. Whether one cube (0.84 g salt) is a Good match is a dietitian decision.
- Cooking oils are recorded as drinks, so seven of the eight are Data under review ("looks like a powder or concentrate") and none is rated.

**This needs dietitian sign-off** like every rules version. Publish a fresh version so the recorded version matches the engine. Tests: `test/recaudit-2026-12-04.test.ts`.

## Changes in 2026.11.12 (products NutriLens doesn't rate, 2026-11-23)

**Changed in rules 2026.12.6 (product owner, 2026-12-27).** Baby food is now rated, by the baby and toddler rules (strict on sugar and salt) whoever looks at it. Infant formula and follow-on milk are checked against allergies and diet but get no score. Alcohol is no longer kept in the catalogue: it is not imported, not offered as a category, and migration `0030` removes what was there. The text below describes the rules before that.

The thresholds and weights are made for everyday packaged food and drink eaten by adults. On alcohol, supplements and medicines, and baby food they produce a number that looks like advice and isn't (a "green" infant formula, a "Good match" wine drink). So products in the categories `alcohol`, `supplements` and `baby-food` (`scope.ts` in the rules package, migration `0012`) are not rated:

- The result is **Not rated**: no score, no verdict, and one line saying why. No traffic lights on the nutrition values, no better options, no offers. The ingredients and label values are still shown.
- The allergy, intolerance and avoid-word checks don't run either. Anyone who has some is told "It wasn't checked against your allergies or the things you avoid. Read the label.", and the result counts as "couldn't be checked" for safety alerts. Half a verdict on a product we otherwise refuse to judge would be read as the whole one.
- These products are never offered as an option to anything.

Nothing else changes: no threshold, weight or word list moved, so every other result is the same as under 2026.11.11. **This needs dietitian sign-off**, in particular the choice not to run allergy checks on these products.

The catalogue side, same day: the categoriser files these three kinds (the name wins over a loose tag, so a wine drink tagged "soda" is alcohol), and two ordinary categories were added, Cakes and pastries and Cheese. Things that aren't food at all (soap, shampoo, eye drops) are no longer imported, and the 16 already in the dev catalogue were taken out (status `rejected`; nothing is deleted). Ready meals, spices, baking mixes, dried or canned fruit, frozen potato products, ice cream and cereal bars stay uncategorised: ready meals are too mixed to compare, and the others have five products or fewer. On the dev catalogue: 54 filed, 16 removed, 104 left uncategorised (34 recognised, 70 with names that say nothing).

## Changes in 2026.11.11 (the product side, 2026-11-23)

Two things stopped the right data being pulled from a product: brackets were flattened away, and a list that isn't in English couldn't be read at all (56 of the 227 lists in the dev catalogue).

**1. Each ingredient is read with its own sub-ingredients** (`matchNodes` in `ingredients.ts`; no model). A word that doesn't say what it is made from is a possible source only when its own ingredient doesn't say either:

| The person avoids | The label says | Before | Now |
|---|---|---|---|
| palm oil | Vegetable oil (sunflower seed) | Caution | Good match |
| palm oil | Vegetable oil (contains antioxidant E319) | Caution | Caution: the bracket doesn't name the oil |
| palm oil | Vegetable oil (sunflower, palm) | Not suitable | Not suitable |
| pork | Gelatine (beef) | Caution | Good match |
| pork | Seasoning (beef fat, gelatine) | Caution | Caution: the gelatine is its own ingredient |
| barley | Noodles (wheat flour, salt) | Caution | Good match |

Members of a group are each other's alternatives automatically (beef for pork); palm oil lists the other oils (`otherwise` in `vocabulary.ts`). This replaced the thousands of "word next to word" phrases 2026.11.10 used, and is faster. On the dev catalogue, palm oil Cautions fell from 38 to 35 and barley from 15 to 12, with the same Not suitable counts. This applies to a person's own avoid words; the ticked allergies still read the flattened text (the safe side), unchanged.

**2. Lists NutriLens can't read get a reading in English** (`label-reader.ts`, `label-readings.ts`, migration `0009_label_readings`).

| State | Where it comes from | What a person with an allergy sees |
|---|---|---|
| No reading | – | Not enough data: "couldn't be fully checked" (as before) |
| Machine reading | `LABEL_READER=anthropic`: Claude translates the list into English label format. From the product's admin page ("Read this label") or in bulk with `npm run catalogue:read-labels -w @nutrilens/web` | An allergen the reading finds is **Not suitable** (or Caution for a trace) straight away. Finding nothing is still Not enough data, and the result says a machine translation found none and staff haven't confirmed it. The product is never offered as an option. |
| Confirmed | Staff compare the English list with the pack on the admin page, correct it if needed, and confirm | The product is read from the English list like any other, and can be an option. Its page says it was translated and checked. |
| Rejected | Staff | Ignored; the text isn't read again |

How it is kept: by a hash of the label text, not by product version. Versions are immutable, the same text on another pack size has the same reading, and edited text has none (it must be read again). The stored text is never changed. Only the label text and the product's name go to the provider, never health data. Confirming queues the safety re-check for people who saved or ate the product, and is written to the audit log.

What the reader is told (the prompt is in `label-reader.ts`): translate faithfully into the everyday English label name of each ingredient, keep order, brackets, percentages and E-numbers, keep "may contain" apart, never add, drop or guess, and leave a word it can't translate as written with a note and a lower confidence. A reading that the engine's own language check still can't read is thrown away.

**Not done yet.**
- The reader has been run only on test fixtures: no API credentials were available where this was built. The dry run (`catalogue:read-labels` without `--run`) finds 55 distinct label texts to read in the dev catalogue (16,130 characters). Some aren't food at all (eye drops, a soap); the reader marks those "not an ingredient list".
- The 420 products with no ingredient list have nothing to read. They need the list from the pack (a photo through the existing submission flow, or typed in).
- Confirming a reading needs one staff member, not two. An unverified product's English list from Open Food Facts is used with no staff check at all, so this is no weaker; decide whether four-eyes should apply before launch.
- The new provider needs the same privacy-policy entry as `OCR_PROVIDER`.

Tests: `test/reading.test.ts`, `test/vocabulary.test.ts` (rules) and `src/server/label-readings.test.ts` (web, against PGlite).

## Changes in 2026.11.10 (shared vocabulary, 2026-11-23)

The product's label and the person's own avoid words are now both read into one list of concepts (`vocabulary.ts`), and the check compares concept with concept. All sixteen test words from 2026.11.9 below now give Not suitable, including the five that were still missed (wheat, pork, beef, meat, palm oil).

**What a concept is.** It has the names a person may type for it, the words to look for on a label, and optionally a parent. The words come from a reviewed list in the rules where there is one (the allergens, intolerances, added sugar, alcohol, sweeteners, trans fat), so admin edits and stored versions apply. New in this version, with their own built-in words:

| Concept | Under | Examples of label words |
|---|---|---|
| Meat (land animals and birds) | – | meat, gelatine (E441), sausage, salami, animal fat, tripe, liver; possible: stock, broth, rennet, collagen |
| Pork | meat | pork, pig, ham, bacon, lard, gammon, pancetta, porcine |
| Beef | meat | beef, bovine, veal, ox, tallow, suet, cow skin (ponmo), shaki |
| Poultry | meat | chicken, turkey, duck, goose, hen, fowl |
| Lamb, mutton or goat | meat | lamb, mutton, goat, sheep |
| Palm oil | – | palm oil, palm olein, palm stearin, palm kernel oil, "(palm)"; possible: vegetable oil, vegetable fat, shortening, margarine |
| Wheat, barley, rye | gluten | wheat: semolina, durum, spelt, couscous; barley: malt |
| Almond, cashew, hazelnut, walnut, pecan, pistachio, macadamia, Brazil nut, pine nut | tree nuts | the nut and its pastes (marzipan, gianduja) |

**What the levels do.**

| The person avoids | The label says | Result |
|---|---|---|
| meat | lard, beef extract, chicken fat, gelatine | Not suitable: a group finds every member |
| pork | beef, chicken, tallow | Good match: a member doesn't find the ones beside it |
| pork | gelatine, sausage | Caution: "sometimes pork" |
| pork | beef gelatine, halal gelatine, chicken stock, white meat chicken | Good match: the label says which animal |
| cashew | almonds | Good match |
| cashew | mixed nuts; "may contain nuts" | Caution |
| wheat | flour | Caution; but barley avoided and "wheat flour" on the label is a Good match |
| palm oil | vegetable oil | Caution: the oil isn't named |

A word that names a concept is no longer also matched letter for letter, so the concept's exclusions hold: "meat" doesn't find "coconut meat" or "soya meat", "beef" doesn't find "beef tomatoes", "milk" doesn't find "coconut milk". Words that name no concept ("onion", "bacon", "butter") are matched as written, as before.

**How the new lists were reviewed.** Each was run against every readable ingredient list in the dev catalogue (171 of 647 products) and every match read. That changed the lists:

| Found | Fix |
|---|---|
| "Vegetable Fat (Palm)", "Vegetable oil palm", "canola, palm, soybean" were only "possibly palm oil" (5 products) | A bare "palm" is palm oil; palm sugar, palm wine, hearts of palm and date palm are excluded |
| "suya" matched the spice mix in a product with no meat | Removed |
| "white meat chicken" was "possibly pork" | A general word next to another member's name belongs to that member (also "wheat flour", "beef gelatine", "chicken stock") |
| "contains gluten" on wheat noodles was "possibly barley" (26 products) | A summary word counts for one member only when the label names no other member |
| "hamburger bun" was "possibly pork" | "hamburger" removed |
| "palm oil free" left a bare "palm" | Excluded |

On that catalogue the result per avoid word is: pork 0 Not suitable and 1 Caution (a yoghurt with gelatine E441), beef 3 and 1, meat 6 and 0, wheat 38 and 6, palm oil 20 and 38, cashew 0 and 3.

**Known limits.**
- "Meat" doesn't include fish or seafood; they are their own concepts.
- Halal and kosher can't be read from ingredients (they depend on slaughter and certification). Avoiding pork is not the same as halal.
- Additives that are only sometimes animal- or palm-derived (E471, E920, vitamin A palmitate) aren't listed: they are in most fortified products.
- "Vegetable oil (sunflower)" still gave a palm oil Caution (2 products): the flattened ingredient text lost which oil the bracket belongs to. Fixed in 2026.11.11.
- The new lists are built into the code: they aren't editable in `/admin/rules` yet, and they are reached only through a person's own avoid words (there are no tick boxes for them).
- 420 of 647 products have no ingredient list, and 56 lists aren't in English. No vocabulary can read those.

**Sign-off.** The review above checks the words against real labels and against each other (`test/vocabulary.test.ts`: every name is found by its own concept, a member never flags more than the reviewed list above it, no word is both a term and an exclusion). It is not the dietitian's sign-off, which this version needs like every other; the words marked (local) need a native speaker.

## Changes in 2026.11.9 (avoid words, 2026-11-23)

A person's own avoid words were matched letter for letter, so the same thing under another name was missed. Sixteen everyday words were tried against a product that plainly contains the thing; all sixteen gave Good match.

| Typed | On the label | Before | Now |
|---|---|---|---|
| groundnut | Roasted peanuts | Good match | Not suitable |
| peanut | Groundnut oil | Good match | Not suitable |
| shellfish / seafood | Prawn powder / Crayfish | Good match | Not suitable |
| dairy | Skimmed milk powder | Good match | Not suitable |
| egg | Albumen | Good match | Not suitable |
| corn | Maize starch | Good match | Not suitable |
| msg | Flavour enhancer (E621) | Good match | Not suitable |
| nuts | Cashew, almond paste | Good match | Not suitable |
| sugar | Sucrose, glucose syrup | Good match | Not suitable |
| alcohol | Ethanol, rum | Good match | Not suitable |
| wheat | Semolina, durum flour | Good match | Good match (Not suitable since 2026.11.10) |
| pork / beef / meat | Gelatine, lard / tallow / chicken fat | Good match | Good match (Not suitable since 2026.11.10) |
| palm oil | Vegetable oil (palm olein) | Good match | Good match (Not suitable since 2026.11.10) |

How (first `concepts.ts`, now part of `vocabulary.ts`): a typed word that is a *name* for something with a reviewed word list (an allergen, an intolerance, or the added sugar, alcohol, sweetener and trans fat lists) is checked with that whole list, with its exclusions ("coconut milk" isn't dairy), its "may contain" rule (Caution) and its possible sources (Caution). Spaces, hyphens, capitals and plurals don't matter ("Ground-nuts"). "Shellfish" means crustaceans and molluscs, "seafood" adds fish, "nuts" means peanuts and tree nuts. The profile form shows how each word is read.

Only names of the thing itself are widened, never one member of it: "cashew" stays cashew, "butter" isn't all milk, "wheat" isn't barley and rye. The five rows still missed needed word lists that didn't exist; 2026.11.10 adds them.

## Changes in 2026.11.8 (re-audit, 2026-11-23)

| Finding | Before | Now |
|---|---|---|
| R1 Lists we can't read | Only French, Spanish, Portuguese, Italian and German lists of two or more known words were caught. Arabic, Chinese, Dutch, Turkish and Indonesian lists, and one-word lists ("Lait", "Arachides"), gave Good match and "No conflicts found" for a milk or peanut allergy | Three checks: a list mostly in another script (Arabic, Chinese, Cyrillic…); word lists for 8 languages, where one foreign word is enough if the list has no English word; and a list of 6 or more words where almost none is known ("a language NutriLens can't read"). Nigerian local names count as known. On the 223 lists in the product snapshots it flags 56, all of them foreign or not ingredient lists. |
| R2 "X free" | "Pasteurised egg free range" was read as "egg-free": Good match for an egg allergy | "X free" isn't a negation before "range", "from" or "flowing". |
| R3 Unknown need | A profile with an allergy id the code doesn't know crashed the assessment | The result is Not enough data and says part of the profile couldn't be read. |
| R5 Negative values | A negative nutrient scored 100 | Counted as missing. |
| R6, R7 "May contain" in stored text | "Wheat flour (may contain soy)" in a stored ingredient, or "May contain milk" in an allergy statement, gave Not suitable; "Contains traces of milk" left an ingredient called "Contains" | Read as traces (Caution) at assessment time too, not only on import. |
| R8 Declared zero | "Trans fat 0", "Trans fat: nil" and "Trans fat 0%" took 20 points off for heart disease | Removed like "Trans fat: 0g". An amount above zero still counts. |
| R9 Beer that isn't alcohol | Root beer and non-alcoholic malt beer gave Caution for fatty liver | Ginger beer, root beer and alcohol-free beer and wine are excluded. |
| R10 Not water | "Robinsons Barley Water", "Sweet Water Drink" and "Gripe Water" with no panel were "Recommended: plain water" (100), also for coeliac disease and diabetes | A name with barley, malt, drink, sweet, juice, milk, tea, honey, rice and similar words is assessed like any drink. |
| R11 Options for a Caution product | A Caution product scoring 94 got no options, because options had to score 10 points more | For a Caution product, any option that passes the person's checks, is at least a Moderate match and has a general score no lower. The section is called "Options that pass your checks". |
| R12 Plurals | The avoid word "strawberry" didn't match "strawberries" | Words ending in a consonant and "y" also match "-ies". |
| Kind | A drink powder (per 100 g) could be offered against a ready-to-drink product (per 100 ml) | Options must be the same kind (food or drink). |

Also changed in the web app: a stored health profile that can't be decrypted or parsed is no longer treated as "no needs" (results say the checks couldn't run); a safety alert is sent again when a product gets worse after an earlier alert (Caution, then Not suitable); empty values from Open Food Facts and Foodinfo are missing, not zero; drink powders import as food; "12 x 70g" is a 70 g pack; and a stored result shows "rules were updated" when the engine code changed under the same published version.

Regression tests: `test/reaudit-2026-11-23.test.ts` (rules) and `src/server/reaudit-2026-11-23.test.ts` (web).

Not changed (needs a dietitian decision): modified-starch phosphates (E1412, E1414 "distarch phosphate") still count as phosphate additives for kidney disease, though they carry little phosphorus; and the extra weight for sugar in drinks noted below.

## Changes in 2026.11.7 (recommendation audit, medium findings)

| Finding | Before | Now |
|---|---|---|
| M1 Pasted nutrition panel | "Trans fat: 0g" in the ingredients field took 20 points off for heart disease | Panel entries (a nutrient name with an amount in g, mg, kcal or kJ, and headings like "Nutrition facts") are removed before ingredient signals are read. A trans fat amount above zero still counts. Percentages ("Salt (2%)") stay ingredients. |
| M2 Vitamin phosphates | Riboflavin-5'-phosphate took 15 points off fortified flour for kidney disease | Vitamin forms (riboflavin, pyridoxal, thiamine and ascorbyl phosphates) are excluded. Phosphate additives still count. |
| M3 Alcohol | "Benzyl alcohol" and "rum flavour" gave Caution for fatty liver | Solvent alcohols and flavours named after a drink are excluded. Rum, wine, beer and ethyl alcohol still count. |
| M4 Hydrogenated fat | Counted as possible trans fat and again as a processing marker; "fully hydrogenated" was still a marker | Counted once, as trans fat. "Fully hydrogenated" is neither. |
| M5 Water sodium | Soda water with no panel scored 100 for high blood pressure | For people limiting salt, water over 200 mg sodium per litre, or soda water with no sodium value, is capped at 70 and not called "Recommended". |
| M6 Coverage | Nothing stopped a score resting on one or two nutrients | A score needs at least 3 nutrients to be Good (capped at 70 otherwise). With the built-in weights a second missing nutrient already means Not enough data; this holds whatever an admin sets. |
| M7 Alerts | A product that became uncheckable for someone's allergies (list removed, or replaced by one in another language) sent no alert | Results carry `unchecked`, and the nightly re-check alerts when a product becomes uncheckable for that person. Older stored results are read from their evidence. |
| M8 "May contain" in text | Foodinfo imports always had empty "may contain"; a statement inside the ingredient or allergy text was read as "contains" | Precautionary statements ("May contain…", "Traces of…", "Made in a factory that also handles…") are taken out of the ingredient and allergy text everywhere and matched as traces (Caution). Foodinfo has no separate field for them. |
| M9 Stored versions | Signal word lists from a published version replaced the built-in ones, and effects merged per condition only | Signal word lists gain the built-in words like the allergen lists; effects merge per signal; bonus settings field by field. Each result records `engineVersion`, shown as "rules version X (engine Y)" when they differ, and the admin rules page says when the live version is older than the code. The result cache key includes the engine version. |
| M10 Pack notes | "A whole pack (500 g) has about 380 g of carbohydrate" for a bag of flour | Food packs up to 250 g, drinks up to 600 ml. Sugar note says the label counts all sugars. |
| L Not-nuts | Tiger nut, kola nut and shea nut gave Caution for a peanut allergy (their "nut" matched the possible-peanut word); "cola nut" did the same for tree nuts | Peanut and tree nuts share one exclusion list: tiger nut, kola nut, cola nut, shea nut (with plurals and joined forms). A bare "nuts", or a real nut in the same list, still warns. Kola nut still counts as caffeine. |

Word matching: exclusion phrases now match whatever mix of spaces and hyphens joins their words ("riboflavin 5'-phosphate"), and curly apostrophes are read as straight ones.

Regression tests: `test/audit-m-2026-11-20.test.ts` and `test/audit-l-2026-11-20.test.ts` (rules), `phase6-alerts.test.ts` and `foodinfo.test.ts` (web).

## Changes in 2026.11.6 (recommendation audit, 2026-11-20)

| Finding | Before | Now |
|---|---|---|
| C1 Ingredient lists in other languages | A French list ("farine de blé, lait…") matched nothing: Good match, "No conflicts found", for a milk allergy | `language.ts` detects French, Spanish, Portuguese, Italian and German lists (bilingual labels with more English words still count as English). With an allergy, intolerance or avoid word the result is Not enough data; otherwise a note says ingredients weren't checked. Such products are never alternatives. Open Food Facts imports also read `ingredients_lc`. |
| C2 Open Food Facts `en:nuts` | Became "nuts", a *possible* tree nut: Caution | An allergy statement's bare "nuts" means tree nuts (EU/UK FIC Annex II): Not suitable. OFF allergen and trace tags, including common French and Spanish ones, are mapped to our words. |
| C3 Plain "flour" | No gluten match: Good match for coeliac disease | Flour, noodles, pasta, spaghetti, macaroni, vermicelli and bread are possible gluten sources (Caution), unless named as rice, cassava, corn, plantain, yam, soy, buckwheat or other gluten-free flours. |
| H1 Condition weights | Replaced the general weights: a 55 g-salt stock cube scored Good (80) for diabetes | Added to the general weights: every condition still checks fat, saturates, sugars and salt. The stock cube is capped at 45. |
| H2 Alternatives worse overall | A 45 g-sugar product was offered for high blood pressure | An alternative's general score must be at least the scanned product's. |
| H3 Poor "healthier" options | For a Not suitable or Not enough data product, anything scoring 10+ qualified | Minimum Moderate match (50) in both tiers, and section titles that don't claim "healthier". |
| H4 One red value averaged away | A juice with 12 g sugar per 100 ml scored Good (84) | Any red value caps the score at 70 (`anyRedCap`, editable, between `redCap` and 100). |
| H5 Allergy reason | Shown after a kidney Caution from potassium salt | Only when an allergy, intolerance, trace or avoid-word check failed. |

Word matching: exclusions are now removed longest first (so "gluten-free flour" isn't cut to "flour") and cover plurals ("tiger nuts").

Stored rules versions: when a published version loads, each lexicon now gains the built-in terms, possible terms and exclusions it lacks (only adds; an exclusion is never added over a stored term). Publish a fresh version so the recorded version matches the behaviour.

Golden results that change (all intended, recorded in `test/golden.test.ts`): the malt drink (red sugar) goes from Good 80–96 to Moderate 70; noodles for diabetes 70 → 54; noodlesB for high blood pressure 58 → 62; small moves of 1–3 points elsewhere. Regression tests: `test/audit-2026-11-20.test.ts`.

Not changed yet (needs a dietitian decision): extra weight for sugar in drinks. Cola (10.6 g sugar per 100 ml) is amber under FSA and still scores Good.

## What was missing before this version

| Data on record | Before | Now |
|---|---|---|
| Calories, fat, saturates, sugars, salt | Scored | Scored (unchanged) |
| Carbohydrate | Stored, never used | Carbohydrate quality (10:1 fibre ratio) and carbohydrate per pack for diabetes |
| Protein | Stored, never used | Bonus by share of calories. With kidney disease there's no bonus, and high protein gets a note. |
| Fibre | Not captured | New column (migration `0007_fibre`), imported from Open Food Facts `fiber_100g` and read from labels, forms, CSV and OCR, then used as a bonus |
| Ingredients | Allergens only | Allergens, plus 10 health signals and ingredient order |
| Pack size | Intake log only | Share of the daily limit in one pack (packs up to 600 g/ml) |

## Ingredient signals and who they affect

When several of your conditions apply to the same signal, the strongest effect wins: effects are not added together. A "possible" match, such as plain "hydrogenated", gets half the penalty and never causes Caution.

| Signal | Example terms | Everyone | Condition-specific | Basis |
|---|---|---|---|---|
| Trans fat | partially hydrogenated, vanaspati (possible: hydrogenated, shortening) | −10 | heart and cholesterol −20 | WHO REPLACE; NAFDAC Fats & Oils Regulations 2022 (≤ 2 g/100 g fat) |
| Phosphate additives | phosphoric acid, E338–E343, E450–E452, *phosphate | – | kidney −15 | KDOQI 2020: additive phosphate is far more bioavailable and isn't on labels |
| Potassium salts | potassium chloride (E508), salt substitute | – | kidney **Caution** | WHO 2025 lower-sodium salt substitute guideline excludes kidney impairment (hyperkalaemia risk) |
| Added fructose | HFCS, glucose-fructose syrup, invert sugar, agave | – | fatty liver −10; diabetes and weight −5 | EASL–EASD–EASO 2024 MASLD guideline: avoid sugary drinks and added fructose |
| Alcohol | alcohol, rum, wine (not wine vinegar or sugar alcohols) | – | fatty liver **Caution** | EASL 2024 |
| Ultra-processing | 3 or more different kinds of marker: enhancers, flavourings, modified starch, emulsifiers, thickeners, colours, sweeteners, glucose syrups | −5 | weight and fatty liver −8 | NOVA classification; EASL 2024 advises limiting UPF |
| Caffeine | caffeine, coffee, guarana, kola nut | – | hypertension and heart: note | Raises blood pressure briefly |
| Non-sugar sweeteners | aspartame, acesulfame, sucralose, stevia | – | weight: note | WHO 2023 NSS guideline (people with diabetes excluded) |
| Added sugar | sugar, glucose syrup, dextrose, honey… | – | diabetes, weight and fatty liver: note on position (1st–3rd) | The amount is already scored as sugars, so this only explains |
| Wholegrain | wholewheat, oats, brown rice, millet, sorghum, acha | +3 if first ingredient and no fibre value | | Fallback for the fibre bonus |

## Positive nutrients

| Nutrient | Level | Bonus | Basis |
|---|---|---|---|
| Fibre (food) | ≥ 3 g / ≥ 6 g per 100 g | +3 / +6 | EU Reg. 1924/2006 "source of" / "high" fibre |
| Fibre (drink) | ≥ 1.5 g / ≥ 3 g per 100 ml | +3 / +6 | EU per-100 kcal equivalent |
| Carbohydrate quality | ≥ 10 g carbohydrate and carbohydrate:fibre ≤ 10:1 | at least +3 | AHA 10:1 wholegrain ratio |
| Protein | ≥ 12% / ≥ 20% of calories | +1 / +3 (not with kidney disease) | EU "source of" / "high" protein |

## Portion notes (explanations only)

The notes cover single-serve packs only (food up to 250 g, drinks up to 600 ml; a 500 g bag of flour isn't eaten at once) and compare one whole pack with WHO adult daily limits: salt 5 g, free sugars 50 g and 2,000 kcal. Labels give total sugars, so the sugar note says it counts all sugars, including any from milk or fruit. They appear when the pack gives at least 25% of a limit, and only for the related conditions. Salt notes are for hypertension, heart and kidney. Sugar notes are for diabetes, weight and fatty liver. The calorie note is for weight. With diabetes, the carbohydrate per pack is always shown, to help with carb counting.

## Water (`water.ts`)

Plain water is recommended to everyone, because everyone needs to stay hydrated. Before this change, 11 of the 16 waters in the catalogue showed "Not enough data". Most bottles have no nutrition panel, and anyone with an allergy got "couldn't be checked" when there was no ingredient list.

**What counts as plain water.** The product must be named or categorised as water. Its ingredients may be only water, carbon dioxide and minerals (or nothing on record), with no calories or sugar. Foods packed in water (mushrooms, tuna), watermelon, waterleaf and water crackers are excluded. If a record has a nutrition panel pasted into its ingredients field, it is still recognised as water.

| Type | Result | Notes shown |
|---|---|---|
| Still (table, spring, mineral, sachet) | **Recommended**: scored 100 for every condition | Daily amount (EFSA: 2.0 L women / 2.5 L men from food and drinks, more in heat); NAFDAC number and seal |
| Sparkling | **Recommended**: 100 | Hydrates like still water. Slightly acidic: plain sparkling water is unlikely to harm teeth, but flavoured sparkling water with citric acid can. Bubbles may cause bloating or reflux. |
| Soda water / club soda | 100 | Usually has added sodium salts. For people limiting salt (high blood pressure, kidney or heart disease), plain still or sparkling water is better. |
| Tonic water | Scored like any drink | Not plain water: added sugar and quinine (≤ 83 mg/L); avoid if told to avoid quinine (e.g. G6PD deficiency) |
| Flavoured water | Scored like any drink; an empty panel still means Not enough data | Check for sugar, sweeteners and acids |
| Coconut water | Scored like any drink | With kidney disease: naturally high in potassium (≈ 250 mg/100 ml) |

**Condition-specific lines:**
- **Kidney or heart disease:** "count every drink, water included, towards any fluid limit your doctor or dialysis team has set". This replaces the daily-amount line, because fluid limits of 1.5–2 L/day are common with dialysis and severe heart failure (ESC 2021, HFA 2024, KDOQI 2020). Other drinks get a shorter version of the same reminder.
- **High blood pressure, kidney or heart disease:** mineral water sodium is checked against EU Directive 2009/54/EC. Over 200 mg/L counts as "contains sodium"; under 20 mg/L is "suitable for a low-sodium diet". Since 2026.11.7, water over 200 mg/L, and soda water with no sodium value on record, isn't "Recommended" to these people and is capped at 70 (Moderate).
- **Diabetes, weight loss or fatty liver:** "the best swap for sugary drinks".
- **Sugary drinks:** sugar above the red level, or above the green level for those three conditions, gets the line "Plain water is the best swap".

**Water allergy (aquagenic urticaria).** This is a new option in the health profile. With it declared, or with "water" as an avoid word, plain water is **Not suitable** and never shows "Recommended". It isn't matched against other foods and drinks, because nearly all of them contain water. Most people with the condition react to water on the skin and can drink it, but severe cases can react to drinking. The advice tells them to ask their doctor how to stay hydrated.

**Imports.** Open Food Facts products with no category whose name is clearly bottled water ("table water", "spring water", "sachet water"…) are now filed as Water drinks.

## Library audit

`npm run catalogue:health-audit -w @nutrilens/web` (with `DATABASE_URL`, or `DATABASE_DIR` for PGlite) reports, read-only, for the live catalogue:
- results per condition
- which ingredient signals fire
- how each water product is classified
- the data gaps that stop products being assessed

Run it after every rules change or large import. On 2026-11-19 the dev catalogue had 647 live products (51 verified):

| Gap | Products |
|---|---|
| No ingredient list | 422 |
| Incomplete nutrition panel | 351 |
| Uncategorised (so no alternatives) | 447 |
| No fibre value (not yet refreshed) | all 647 |

These gaps, not the rules, are why about 250 products still show "Not enough data". All 18 water products now show Good match.

## Guarantees (tested in `test/signals.test.ts` and `test/water.test.ts`)

- The safety gate always runs first. A bonus can't turn Not suitable or Not enough data into a score.
- Scores stay between 0 and 100. The bonus is at most 10 and the penalty at most 30, and a capped score stays at its cap (45 or 70).
- A nutrient over twice the high level caps the score at 45 for every profile, and any red value keeps it below Good (tested in `test/audit-2026-11-20.test.ts`).
- Alternatives are at least a Moderate match and never have a lower general score than the scanned product.
- More fibre never lowers a score, and lowering any scored nutrient never lowers a score.
- Without an ingredient list, no signal fires and no penalty or bonus is guessed.
- The general score equals the needs-free assessment.

## Changes from 2026.11.4

The only change to existing results is Wholewheat Veg Noodles (demo), which gains +3 for wholegrain as its first ingredient (82 → 85). Two scenarios gain explanations: diabetes on the malt drink shows sugar's position and the share of the daily sugar limit in one pack. The golden tests record these changes.

## Before launch

- **A dietitian must sign off** every word list, penalty, bonus and note. Publishing a new rules version resets the sign-off gate.
- In `/admin/rules`, signal word lists can be changed by a draft (validated). Effects and bonus levels carry over from the previous version and aren't editable in the UI yet.
- A rules version that is **already published in the database** is upgraded with these built-in signals when it loads, as new allergens already are. Publish a fresh version so the recorded version number matches the behaviour.
- Products already imported have no fibre value until they're refreshed (`scripts/ops/refresh-verify-off.ts`) or edited. About 200 of the ~616 products in the Nigeria snapshot have fibre in Open Food Facts.

## Sources

- WHO, *Use of non-sugar sweeteners: WHO guideline* (2023). https://www.who.int/news/item/15-05-2023-who-advises-not-to-use-non-sugar-sweeteners-for-weight-control-in-newly-released-guideline
- WHO, *Use of lower-sodium salt substitutes* (2025). https://www.who.int/publications/i/item/9789240105591
- NAFDAC, Fats, Oils and Foods Containing Fats and Oils Regulations 2022 (trans fat ≤ 2 g/100 g). https://guardian.ng/news/nafdac-gazettes-2-regulations-on-fat-oil-to-safeguard-nigerians-health/
- KDOQI Clinical Practice Guideline for Nutrition in CKD, 2020 update, as summarised in https://pmc.ncbi.nlm.nih.gov/articles/PMC7792658 and https://edis.ifas.ufl.edu/publication/FS273
- EASL–EASD–EASO Clinical Practice Guidelines on MASLD (2024). https://link.springer.com/doi/10.1007/s00125-024-06196-3
- Nutri-Score 2023 update (Merz et al., *Nature Food* 2024). https://www.nature.com/articles/s43016-024-00920-3
- EU Regulation (EC) No 1924/2006, nutrition claims annex (fibre and protein levels).
- Mozaffarian et al. (2013), carbohydrate-to-fibre ratio ≤ 10:1 as a wholegrain indicator (AHA).
- UK FSA front-of-pack guidance (existing thresholds); WHO healthy diet fact sheet (daily limits).
- EFSA (2010) dietary reference values for water (adequate intakes), as tabulated in https://pmc.ncbi.nlm.nih.gov/articles/PMC4713949/table/Tab1
- Directive 2009/54/EC Annex III (sodium indications on mineral water). https://legislation.gov.uk/eudr/2009/54/annex/III/adopted/data.xht
- Brown, Smith, Shaw, Parry, Smith (2007), erosive potential of flavoured sparkling water. https://pubmed.ncbi.nlm.nih.gov/17263857/
- Mullens et al. (2024), HFA clinical consensus on sodium and fluid in heart failure. https://pmc.ncbi.nlm.nih.gov/articles/PMC11277838/
- DermNet, aquagenic urticaria. https://www.dermnetnz.org/topics/aquagenic-urticaria
- US 21 CFR 172.575 (quinine in carbonated beverages ≤ 83 ppm).
